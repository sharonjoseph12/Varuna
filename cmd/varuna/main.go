package main

import (
	"context"
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/sharonjoseph12/Varuna/benchmark"
	"github.com/sharonjoseph12/Varuna/corroboration"
	"github.com/sharonjoseph12/Varuna/generator"
	"github.com/sharonjoseph12/Varuna/internal/engine"
	"github.com/sharonjoseph12/Varuna/zones"
)

func main() {
	port := flag.Int("port", 8080, "HTTP/WebSocket server port")
	triggerPort := flag.Int("trigger-port", 8081, "standalone trigger server port")
	vessels := flag.Int("vessels", 200, "number of simulated vessels")
	targetRate := flag.Int("rate", 60000, "target AIS messages/sec")
	zonesPath := flag.String("zones", "zones/zones.geojson", "path to zones GeoJSON")
	dataDir := flag.String("data", "data", "path to SAR/model data directory")
	dbPath := flag.String("db", "varuna.db", "bbolt persistence path (empty disables)")
	stubMode := flag.Bool("stub", false, "run with in-memory non-persistent engine settings")
	sarTick := flag.Duration("sar-tick", 15*time.Second, "SAR corroboration poll interval")
	viirsTick := flag.Duration("viirs-tick", 25*time.Second, "VIIRS stub poll interval")
	flag.Parse()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// Load shared 8-zone GeoJSON (with fallback to DefaultZones)
	zoneList, err := zones.LoadZones(*zonesPath)
	rawZones, rawErr := zones.RawGeoJSON(*zonesPath)
	var engZones []engine.Zone
	if err == nil && len(zoneList) > 0 {
		engZones = benchmark.ToEngineZones(zoneList)
		log.Printf("[varuna] loaded %d zones from %s", len(engZones), *zonesPath)
	} else {
		log.Printf("[varuna] fallback to DefaultZones (%v)", err)
		engZones = engine.DefaultZones()
	}

	cfg := engine.DefaultConfig()
	cfg.DemoSilenceCapSec = 10   // coastal dark transit fires within ~10s during live demo
	cfg.LoiterTimeWindowSec = 25 // loitering fires within ~25s during live demo
	cfg.UnresolvedWindowSec = 45
	if *stubMode {
		cfg.StorePath = ""
	} else {
		cfg.StorePath = *dbPath
	}

	eng := engine.NewEngine(cfg, engZones)
	defer eng.Close()

	// Synthetic AIS generator (200+ vessels, >=50k msg/sec sustained)
	genCfg := generator.Config{
		VesselCount:  *vessels,
		OutputBuffer: 50000,
		TriggerPort:  *triggerPort,
		DataDir:      *dataDir,
		TargetRate:   *targetRate,
		MotionScale:  25.0,
	}
	gen := generator.NewGenerator(genCfg)
	genCh := make(chan generator.AISMessage, genCfg.OutputBuffer)
	engIn := make(chan engine.AISMessage, 100000)

	go gen.Run(ctx, genCh)
	go eng.Ingest(engIn)

	// Bridge generator channel -> engine channel
	go func() {
		defer close(engIn)
		for {
			select {
			case <-ctx.Done():
				return
			case msg, ok := <-genCh:
				if !ok {
					return
				}
				select {
				case engIn <- engine.AISMessage{
					VesselID:    msg.VesselID,
					MMSI:        msg.MMSI,
					Lat:         msg.Lat,
					Lon:         msg.Lon,
					HeadingDeg:  msg.HeadingDeg,
					SpeedKnots:  msg.SpeedKnots,
					TimestampMs: msg.TimestampMs,
				}:
				case <-ctx.Done():
					return
				}
			}
		}
	}()

	// Isolated background corroboration jobs (SAR + VIIRS stub)
	sarAlerts := make(chan corroboration.AlertRef, 128)
	viirsAlerts := make(chan corroboration.AlertRef, 128)
	corrFn := corroboration.CorroborateFunc(func(alertID, source string, evidence map[string]interface{}) {
		eng.Corroborate(alertID, source, evidence)
	})
	sarTile := corroboration.SARTile{
		TileID:   "S1A_IW_GRDH_1SDV_20260710T123456",
		FilePath: *dataDir + "/sar/S1A_IW_GRDH_1SDV_20260710T123456.tiff",
		MinLat:   1.0, MaxLat: 6.5,
		MinLon:   99.0, MaxLon: 104.5,
	}
	go corroboration.RunSARJob(ctx, sarAlerts, corrFn, sarTile, *dataDir+"/models/sar_infer.py", *sarTick)
	go corroboration.RunVIIRSStub(ctx, viirsAlerts, corrFn, *viirsTick)

	// Standalone HTTP trigger server on :8081 (Member 3 CLI compatibility)
	zoneLookup := zones.ZoneLookup(zoneList)
	ts := generator.NewTriggerServer(gen, zoneLookup)
	go func() {
		if err := ts.ListenAndServe(ctx, *triggerPort); err != nil {
			log.Printf("[varuna] trigger server stopped: %v", err)
		}
	}()

	// Multi-client WebSocket + SSE fan-out hubs
	alertHub := newStreamHub(256)
	posHub := newStreamHub(8) // coalesced frames; small queue prevents lag

	// Alert fan-out & corroboration dispatch goroutine
	go func() {
		for alert := range eng.Alerts() {
			data, err := json.Marshal(alert)
			if err != nil {
				continue
			}
			alertHub.Broadcast(data, true)

			// Forward uncorroborated dark/unresolved alerts to isolated corroboration jobs
			if alert.Corroboration.Status == "none" &&
				(alert.Type == "suspected_dark_transit" || alert.Type == "unresolved_dark_vessel") {
				ref := corroboration.AlertRef{
					AlertID: alert.AlertID,
					Lat:     alert.Position.Lat,
					Lon:     alert.Position.Lon,
				}
				select {
				case sarAlerts <- ref:
				default:
				}
				select {
				case viirsAlerts <- ref:
				default:
				}
			}
		}
	}()

	// Position coalescing fan-out goroutine (~30 Hz UI frames while engine processes full 60k+/sec)
	go func() {
		latest := make(map[string]engine.PositionUpdate, 512)
		flushTicker := time.NewTicker(33 * time.Millisecond)
		defer flushTicker.Stop()
		posCh := eng.Positions()

		for {
			select {
			case <-ctx.Done():
				return
			case pos, ok := <-posCh:
				if !ok {
					return
				}
				latest[pos.VesselID] = pos
			case <-flushTicker.C:
				if len(latest) == 0 || posHub.ClientCount() == 0 {
					// Clear map periodically even when no clients so memory stays bounded
					if len(latest) > 2000 {
						latest = make(map[string]engine.PositionUpdate, 512)
					}
					continue
				}
				for _, pos := range latest {
					data, err := json.Marshal(pos)
					if err == nil {
						posHub.Broadcast(data, false)
					}
				}
				for k := range latest {
					delete(latest, k)
				}
			}
		}
	}()

	// HTTP routes
	mux := http.NewServeMux()
	mux.HandleFunc("/metrics", withCORS(metricsHandler(eng)))
	mux.HandleFunc("/api/metrics", withCORS(metricsHandler(eng)))
	mux.HandleFunc("/zones", withCORS(zonesHandler(rawZones, rawErr, engZones)))
	mux.HandleFunc("/api/zones", withCORS(zonesHandler(rawZones, rawErr, engZones)))
	mux.HandleFunc("/api/alerts", withCORS(recentAlertsHandler(eng)))
	mux.HandleFunc("/api/status", withCORS(statusHandler(gen, eng, alertHub, posHub)))
	mux.HandleFunc("/api/ingest", withCORS(ingestHandler(engIn)))
	mux.HandleFunc("/api/corroborate", withCORS(corroborateHandler(eng)))
	mux.HandleFunc("/api/trigger/", withCORS(triggerHandler(gen, eng, engIn, zoneList, zoneLookup)))
	mux.HandleFunc("/trigger/", withCORS(triggerHandler(gen, eng, engIn, zoneList, zoneLookup)))
	mux.HandleFunc("/ws/alerts", func(w http.ResponseWriter, r *http.Request) {
		serveStream(w, r, alertHub)
	})
	mux.HandleFunc("/ws/positions", func(w http.ResponseWriter, r *http.Request) {
		serveStream(w, r, posHub)
	})
	mux.HandleFunc("/", withCORS(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]interface{}{
			"status":  "ok",
			"service": "varuna-core",
			"zones":   len(engZones),
			"vessels": *vessels,
		})
	}))

	srv := &http.Server{
		Addr:    fmtPort(*port),
		Handler: mux,
	}

	go func() {
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
		<-sig
		log.Println("[varuna] shutting down gracefully...")
		cancel()
		_ = srv.Shutdown(context.Background())
	}()

	log.Printf("[varuna] engine online on :%d (trigger port :%d, %d vessels, target %d msg/s)",
		*port, *triggerPort, *vessels, *targetRate)
	log.Printf("[varuna] streams: ws://localhost:%d/ws/positions, ws://localhost:%d/ws/alerts, GET /metrics",
		*port, *port)

	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

func fmtPort(p int) string {
	return ":" + itoa(p)
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [12]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}

func withCORS(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next(w, r)
	}
}

func writeJSON(w http.ResponseWriter, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func metricsHandler(eng *engine.Engine) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, eng.Metrics())
	}
}

func zonesHandler(raw []byte, rawErr error, engZones []engine.Zone) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if rawErr == nil && len(raw) > 0 {
			_, _ = w.Write(raw)
			return
		}
		type feat struct {
			Type       string                 `json:"type"`
			Properties map[string]interface{} `json:"properties"`
			Geometry   map[string]interface{} `json:"geometry"`
		}
		feats := make([]feat, 0, len(engZones))
		for _, z := range engZones {
			ring := make([][2]float64, 0, len(z.Polygon)+1)
			for _, pt := range z.Polygon {
				ring = append(ring, [2]float64{pt[1], pt[0]})
			}
			if len(ring) > 0 {
				ring = append(ring, ring[0])
			}
			feats = append(feats, feat{
				Type: "Feature",
				Properties: map[string]interface{}{
					"name":                z.Name,
					"zone_type":           z.Type,
					"silence_tolerance_s": z.SilenceToleranceSec,
					"boundary_buffer_km":  z.BoundaryBufferKm,
				},
				Geometry: map[string]interface{}{
					"type":        "Polygon",
					"coordinates": [][][2]float64{ring},
				},
			})
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"type":     "FeatureCollection",
			"features": feats,
		})
	}
}

func recentAlertsHandler(eng *engine.Engine) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, eng.RecentAlerts(100))
	}
}

func statusHandler(gen *generator.Generator, eng *engine.Engine, alertHub, posHub *streamHub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]interface{}{
			"ok":               true,
			"active_events":    gen.ActiveEventsSnapshot(),
			"metrics":          eng.Metrics(),
			"alert_clients":    alertHub.ClientCount(),
			"position_clients": posHub.ClientCount(),
		})
	}
}

type corroborateRequest struct {
	AlertID  string                 `json:"alert_id"`
	Source   string                 `json:"source"`
	Evidence map[string]interface{} `json:"evidence"`
}

func corroborateHandler(eng *engine.Engine) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", http.StatusMethodNotAllowed)
			return
		}
		var req corroborateRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		eng.Corroborate(req.AlertID, req.Source, req.Evidence)
		writeJSON(w, map[string]string{"status": "corroborated", "alert_id": req.AlertID})
	}
}

func ingestHandler(engIn chan<- engine.AISMessage) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", http.StatusMethodNotAllowed)
			return
		}
		var msg engine.AISMessage
		if err := json.NewDecoder(r.Body).Decode(&msg); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if msg.TimestampMs == 0 {
			msg.TimestampMs = time.Now().UnixMilli()
		}
		select {
		case engIn <- msg:
			w.WriteHeader(http.StatusAccepted)
			_, _ = w.Write([]byte(`{"ok":true}`))
		default:
			http.Error(w, "engine backpressure: queue full", http.StatusServiceUnavailable)
		}
	}
}

var scriptMu sync.Mutex

func triggerHandler(
	gen *generator.Generator,
	eng *engine.Engine,
	engIn chan<- engine.AISMessage,
	zoneList []zones.Zone,
	zoneLookup func(string) (float64, float64, bool),
) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", http.StatusMethodNotAllowed)
			return
		}
		event := strings.TrimPrefix(r.URL.Path, "/api/trigger/")
		event = strings.TrimPrefix(event, "/trigger/")
		q := r.URL.Query()

		switch event {
		case "dark_transit", "dark-transit":
			vessel := q.Get("vessel")
			if vessel == "" {
				vessel = "vessel-0000"
			}
			variant := generator.VariantPlausible
			if q.Get("variant") == "jump" {
				variant = generator.VariantJump
			}
			silenceS := 18
			if v := q.Get("silence_s"); v != "" {
				if parsed, err := strconv.Atoi(v); err == nil && parsed > 0 {
					silenceS = parsed
				}
			}
			if !gen.TriggerDarkTransit(vessel, silenceS, variant) {
				http.Error(w, "vessel not found", http.StatusNotFound)
				return
			}
			writeJSON(w, map[string]interface{}{
				"ok": true, "triggered": "dark_transit", "vessel_id": vessel,
				"silence_s": silenceS, "variant": variant,
			})

		case "boundary_jitter":
			go scriptBoundaryJitter(engIn, zoneList)
			writeJSON(w, map[string]interface{}{"ok": true, "triggered": "boundary_jitter", "vessel_id": "V-JITTER-001"})

		case "mmsi_conflict", "duplicate-mmsi":
			vessel := q.Get("vessel")
			if vessel == "" {
				vessel = "vessel-0001"
			}
			targetMMSI := q.Get("target_mmsi")
			if targetMMSI == "" {
				targetMMSI = "200000000" // vessel-0000's MMSI (in Strait of Malacca vs vessel-0001 in Arabian Sea)
			}
			if !gen.TriggerDuplicateMMSI(vessel, targetMMSI) {
				http.Error(w, "vessel not found", http.StatusNotFound)
				return
			}
			writeJSON(w, map[string]interface{}{
				"ok": true, "triggered": "mmsi_conflict", "vessel_id": vessel, "target_mmsi": targetMMSI,
			})

		case "loiter", "loitering":
			vessel := q.Get("vessel")
			if vessel == "" {
				vessel = "vessel-0002"
			}
			durationS := 60
			if v := q.Get("duration_s"); v != "" {
				if parsed, err := strconv.Atoi(v); err == nil && parsed > 0 {
					durationS = parsed
				}
			}
			if !gen.TriggerLoitering(vessel, durationS) {
				http.Error(w, "vessel not found", http.StatusNotFound)
				return
			}
			writeJSON(w, map[string]interface{}{
				"ok": true, "triggered": "loitering", "vessel_id": vessel, "duration_s": durationS,
			})

		case "geofence_crossing", "geofence-crossing":
			vessel := q.Get("vessel")
			if vessel == "" {
				vessel = "vessel-0003"
			}
			zoneName := q.Get("zone")
			if zoneName == "" {
				zoneName = "Strait of Malacca"
			}
			lat, lon, ok := zoneLookup(zoneName)
			if !ok {
				lat, lon = 1.0, 101.75
			}
			if !gen.TriggerGeofenceCrossing(vessel, zoneName, lat, lon) {
				http.Error(w, "vessel not found", http.StatusNotFound)
				return
			}
			writeJSON(w, map[string]interface{}{
				"ok": true, "triggered": "geofence_crossing", "vessel_id": vessel, "zone": zoneName,
			})

		case "corroborate_latest":
			source := q.Get("source")
			if source == "" {
				source = "sar"
			}
			alertID := q.Get("alert_id")
			if alertID == "" {
				recent := eng.RecentAlerts(20)
				for _, a := range recent {
					if a.Corroboration.Status != "corroborated" {
						alertID = a.AlertID
						break
					}
				}
				if alertID == "" && len(recent) > 0 {
					alertID = recent[0].AlertID
				}
			}
			if alertID == "" {
				http.Error(w, "no alert available to corroborate", http.StatusNotFound)
				return
			}
			ev := map[string]interface{}{
				"tile_id":              "S1A_IW_GRDH_1SDV_20260710T123456",
				"detection_confidence": 0.91,
				"bounding_box_pixels":  []int{312, 418, 42, 28},
				"model_version":        "yolov8n-sar-ssdd-v1",
			}
			if source == "viirs" {
				ev = map[string]interface{}{
					"tile_id":              "VNP46A1.STUB.2026-07-11",
					"detection_confidence": 0.71,
					"stub":                 true,
				}
			}
			eng.Corroborate(alertID, source, ev)
			writeJSON(w, map[string]interface{}{"ok": true, "corroborated": alertID, "source": source})

		case "reset":
			vessel := q.Get("vessel")
			if vessel == "" || vessel == "all" {
				gen.ResetAll()
				writeJSON(w, map[string]interface{}{"ok": true, "reset": "all"})
				return
			}
			if !gen.ResetVessel(vessel) {
				http.Error(w, "vessel not found", http.StatusNotFound)
				return
			}
			writeJSON(w, map[string]interface{}{"ok": true, "reset": vessel})

		default:
			http.Error(w, "unknown event: "+event, http.StatusBadRequest)
		}
	}
}

func scriptBoundaryJitter(ch chan<- engine.AISMessage, zoneList []zones.Zone) {
	scriptMu.Lock()
	defer scriptMu.Unlock()

	ts := time.Now().UnixMilli()
	boundary := 1.0 // Strait of Malacca southern edge
	lon := 101.5
	if len(zoneList) == 0 {
		boundary = 8.5
		lon = 78.5
	}

	for i := 0; i < 20; i++ {
		offset := 0.0003
		if i%2 == 0 {
			offset = -0.0003
		}
		select {
		case ch <- engine.AISMessage{
			VesselID:    "V-JITTER-001",
			MMSI:        "999000002",
			Lat:         boundary + offset,
			Lon:         lon,
			HeadingDeg:  0,
			SpeedKnots:  2,
			TimestampMs: ts + int64(i)*1000,
		}:
		default:
		}
		time.Sleep(40 * time.Millisecond)
	}
	log.Printf("[SCRIPT] boundary_jitter: V-JITTER-001 jittered 20x across %.2f edge (within hysteresis)", boundary)
}
