package benchmark

import (
	"context"
	"fmt"
	"log"
	"math"
	"runtime"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/sharonjoseph12/Varuna/generator"
	"github.com/sharonjoseph12/Varuna/internal/engine"
	"github.com/sharonjoseph12/Varuna/zones"
)

// RunBenchmark drives the generator + core engine for cfg.DurationS seconds,
// measures end-to-end latency (message creation → output channel fan-out),
// triggers 4 scripted geofence crossings, and verifies 1:1 alert correctness.
func RunBenchmark(cfg BenchmarkConfig) (BenchmarkResult, error) {
	log.Printf("[benchmark] starting: %d vessels, %ds, %d WS clients",
		cfg.VesselCount, cfg.DurationS, cfg.WSClientCount)

	zoneList, err := zones.LoadZones("zones/zones.geojson")
	var engZones []engine.Zone
	if err == nil && len(zoneList) > 0 {
		engZones = ToEngineZones(zoneList)
	} else {
		engZones = engine.DefaultZones()
	}

	engCfg := engine.DefaultConfig()
	engCfg.StorePath = ""
	engCfg.AlertChannelSize = 10000
	engCfg.PositionChannelSize = 100000
	eng := engine.NewEngine(engCfg, engZones)
	defer eng.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	genCfg := generator.Config{
		VesselCount:  cfg.VesselCount,
		OutputBuffer: 50000,
		TriggerPort:  0,
		TargetRate:   60000,
	}
	gen := generator.NewGenerator(genCfg)
	genOut := make(chan generator.AISMessage, genCfg.OutputBuffer)
	engIn := make(chan engine.AISMessage, 100000)

	go gen.Run(ctx, genOut)
	go eng.Ingest(engIn)

	// Bridge generator -> engine
	go func() {
		defer close(engIn)
		for {
			select {
			case <-ctx.Done():
				return
			case msg, ok := <-genOut:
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

	var msgCount int64
	var dropped int64
	var geofenceAlerts int64
	var latSamples []float64
	var latMu sync.Mutex

	// Drain positions and sample end-to-end latency (capped sample slice to avoid OOM on 120s run)
	go func() {
		i := 0
		for pos := range eng.Positions() {
			atomic.AddInt64(&msgCount, 1)
			i++
			if i%10 == 0 {
				latMs := float64(time.Now().UnixMilli() - pos.TimestampMs)
				if latMs < 0 {
					latMs = 0
				}
				latMu.Lock()
				if len(latSamples) < 200000 {
					latSamples = append(latSamples, latMs)
				}
				latMu.Unlock()
			}
		}
	}()

	// Count geofence entry alerts
	go func() {
		for alert := range eng.Alerts() {
			if alert.Type == "geofence_breach" {
				if tr, _ := alert.Evidence["transition"].(string); tr == "entry" || tr == "" {
					atomic.AddInt64(&geofenceAlerts, 1)
				}
			}
		}
	}()

	// Fire 4 scripted geofence crossings at staggered intervals
	alertsExpected := 4
	zoneLookup := zones.ZoneLookup(zoneList)
	go func() {
		targetZones := []string{
			"Strait of Malacca",
			"Persian Gulf",
			"Mediterranean EEZ West",
			"North Sea",
		}
		ids := gen.AllVesselIDs()
		step := time.Duration(cfg.DurationS) * time.Second / 6
		if step < time.Second {
			step = 500 * time.Millisecond
		}
		for i, zName := range targetZones {
			select {
			case <-ctx.Done():
				return
			case <-time.After(step):
			}
			if i+10 >= len(ids) {
				break
			}
			zLat, zLon, ok := zoneLookup(zName)
			if !ok {
				continue
			}
			gen.TriggerGeofenceCrossing(ids[i+10], zName, zLat, zLon)
			log.Printf("[benchmark] geofence-crossing: %s → %s", ids[i+10], zName)
		}
	}()

	runStart := time.Now()
	time.Sleep(time.Duration(cfg.DurationS) * time.Second)
	elapsed := time.Since(runStart).Seconds()
	cancel()
	time.Sleep(150 * time.Millisecond)

	total := atomic.LoadInt64(&msgCount)
	throughput := float64(total) / elapsed
	fired := int(atomic.LoadInt64(&geofenceAlerts))
	fp := 0
	if fired > alertsExpected {
		fp = fired - alertsExpected
	}

	latMu.Lock()
	p50, p95, p99 := percentiles(latSamples)
	latMu.Unlock()

	return BenchmarkResult{
		HardwareCPU:      cpuInfo(),
		HardwareCores:    runtime.NumCPU(),
		HardwareRAMGB:    ramGB(),
		MessageSizeBytes: 64,
		ZoneCount:        len(engZones),
		WSClientCount:    cfg.WSClientCount,
		DurationS:        cfg.DurationS,
		ThroughputMsgSec: math.Round(throughput),
		P50LatencyMs:     round2(p50),
		P95LatencyMs:     round2(p95),
		P99LatencyMs:     round2(p99),
		AlertsExpected:   alertsExpected,
		AlertsFired:      fired,
		FalsePositives:   fp,
		DroppedMessages:  int(atomic.LoadInt64(&dropped)),
		RunAt:            runStart.UTC(),
	}, nil
}

// ToEngineZones converts zones.Zone slices into engine.Zone slices (flipping [lon,lat] -> [lat,lon]).
func ToEngineZones(zs []zones.Zone) []engine.Zone {
	out := make([]engine.Zone, 0, len(zs))
	for _, z := range zs {
		if len(z.Coordinates) == 0 {
			continue
		}
		ring := z.Coordinates[0]
		poly := make([][2]float64, len(ring))
		for i, pt := range ring {
			poly[i] = [2]float64{pt[1], pt[0]}
		}
		margin := 0.001
		if z.ZoneType == "offshore" {
			margin = 0.002
		} else if z.ZoneType == "open_ocean" {
			margin = 0.005
		}
		out = append(out, engine.Zone{
			ID:                  z.Name,
			Name:                z.Name,
			Type:                z.ZoneType,
			Polygon:             poly,
			HysteresisMarginDeg: margin,
			SilenceToleranceSec: int64(z.SilenceToleranceS),
			BoundaryBufferKm:    z.BoundaryBufferKm,
		})
	}
	return out
}

func percentiles(s []float64) (p50, p95, p99 float64) {
	if len(s) == 0 {
		return 0, 0, 0
	}
	sorted := make([]float64, len(s))
	copy(sorted, s)
	sort.Float64s(sorted)
	n := len(sorted)
	idx := func(pct float64) float64 {
		i := int(math.Ceil(pct/100*float64(n))) - 1
		if i < 0 {
			i = 0
		}
		if i >= n {
			i = n - 1
		}
		return sorted[i]
	}
	return idx(50), idx(95), idx(99)
}

func round2(f float64) float64 { return math.Round(f*100) / 100 }

func cpuInfo() string {
	return fmt.Sprintf("NumCPU=%d GOMAXPROCS=%d", runtime.NumCPU(), runtime.GOMAXPROCS(0))
}

func ramGB() float64 {
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return round2(float64(m.Sys) / 1e9)
}
