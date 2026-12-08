package engine

import (
	"fmt"
	"log"
	"math"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/sharonjoseph12/Varuna/internal/ml"
)

// Engine is the core processing engine.
type Engine struct {
	cfg   Config
	zones []Zone
	grid  *Grid
	store *Store

	TrustModel  *ml.ONNXModel
	IntentModel *ml.ONNXModel

	vessels   map[string]*VesselState // vesselID → state
	vesselsMu sync.RWMutex

	// O(1) MMSI lookup + conflict cooldown (hot-path single writer in Ingest)
	mmsiLast         map[string]mmsiState
	conflictCooldown map[string]int64

	// Alert storage for corroboration lookups and resync
	alertStore   map[string]*Alert
	recentAlerts []Alert
	alertStoreMu sync.RWMutex

	alertCh    chan Alert
	positionCh chan PositionUpdate

	// Metrics tracking
	totalProcessed atomic.Int64
	totalAlerts    atomic.Int64
	alertSeq       atomic.Int64
	latencies      []float64 // ring buffer of latencies in ms
	latIdx         int
	latCount       int
	latMu          sync.Mutex
	throughputLog  []throughputSample
	tpMu           sync.Mutex

	startTime time.Time
}

type throughputSample struct {
	timestamp time.Time
	count     int64
}

const latencyBufSize = 10000

// NewEngine creates and initializes the engine with precomputed grid.
func NewEngine(cfg Config, zones []Zone) *Engine {
	e := &Engine{
		cfg:              cfg,
		zones:            zones,
		grid:             NewGrid(cfg.GridCellSizeDeg, zones),
		vessels:          make(map[string]*VesselState),
		mmsiLast:         make(map[string]mmsiState),
		conflictCooldown: make(map[string]int64),
		alertStore:       make(map[string]*Alert),
		recentAlerts:     make([]Alert, 0, 100),
		alertCh:          make(chan Alert, cfg.AlertChannelSize),
		positionCh:       make(chan PositionUpdate, cfg.PositionChannelSize),
		latencies:        make([]float64, latencyBufSize),
		throughputLog:    make([]throughputSample, 0, 64),
		startTime:        time.Now(),
	}

	// Initialize Models via ML Wrapper
	var err error
	e.TrustModel, err = ml.LoadModel("models/trajectory_ae.onnx", []string{"input"}, []string{"output"})
	if err != nil {
		log.Printf("warning: TrustModel init failed: %v", err)
	}

	e.IntentModel, err = ml.LoadModel("models/intent_model.onnx", []string{"input"}, []string{"output"})
	if err != nil {
		log.Printf("warning: IntentModel init failed (mock mode active): %v", err)
	}

	// Initialize store (async, non-blocking)
	if cfg.StorePath != "" {
		e.store, err = NewStore(cfg.StorePath, cfg.StoreWriteBufferSize)
		if err != nil {
			log.Printf("warning: store init failed: %v (continuing without persistence)", err)
		}
	}

	return e
}

// Ingest consumes AIS messages from the input channel using batched-tick processing.
// Blocks until the input channel is closed.
func (e *Engine) Ingest(in <-chan AISMessage) {
	tickMs := e.cfg.TickIntervalMs
	if tickMs <= 0 {
		tickMs = 20
	}
	ticker := time.NewTicker(time.Duration(tickMs) * time.Millisecond)
	defer ticker.Stop()

	batch := make([]AISMessage, 0, 2048)
	ingestTimes := make([]time.Time, 0, 2048)

	for {
		select {
		case msg, ok := <-in:
			if !ok {
				if len(batch) > 0 {
					e.processBatch(batch, ingestTimes)
				}
				return
			}
			batch = append(batch, msg)
			ingestTimes = append(ingestTimes, time.Now())
			// Bound batch size so sustained 50k+ msg/sec streams flush well below 50ms p99
			if len(batch) >= 2048 {
				e.processBatch(batch, ingestTimes)
				batch = batch[:0]
				ingestTimes = ingestTimes[:0]
			}

		case <-ticker.C:
			if len(batch) > 0 {
				e.processBatch(batch, ingestTimes)
				batch = batch[:0]
				ingestTimes = ingestTimes[:0]
			}
			e.recordThroughputSample()
			e.runAbsenceChecks()
		}
	}
}

func (e *Engine) recordThroughputSample() {
	now := time.Now()
	total := e.totalProcessed.Load()
	e.tpMu.Lock()
	e.throughputLog = append(e.throughputLog, throughputSample{timestamp: now, count: total})
	// Keep samples within a 3-second rolling window (plus at least 2 samples)
	cutoff := now.Add(-3 * time.Second)
	trim := 0
	for trim < len(e.throughputLog)-2 && e.throughputLog[trim].timestamp.Before(cutoff) {
		trim++
	}
	if trim > 0 {
		e.throughputLog = append([]throughputSample(nil), e.throughputLog[trim:]...)
	}
	e.tpMu.Unlock()
}

// processBatch handles a batch of messages.
func (e *Engine) processBatch(batch []AISMessage, ingestTimes []time.Time) {
	for i, msg := range batch {
		e.processMessage(msg, ingestTimes[i])
	}
}

func (e *Engine) processMessage(msg AISMessage, ingestTime time.Time) {
	e.totalProcessed.Add(1)

	vs := e.getOrCreateVessel(msg.VesselID, msg.MMSI)

	// Skip genuinely stale out-of-order messages (>1s older than last seen)
	if vs.LastSeen > 0 && msg.TimestampMs < vs.LastSeen-1000 {
		return
	}

	// Capture previous position before appending current message
	prevPos, hadPrev := vs.LastPosition()

	// Record gap for absence engine
	if vs.LastSeen > 0 && msg.TimestampMs > vs.LastSeen {
		gap := msg.TimestampMs - vs.LastSeen
		vs.GapHistory = append(vs.GapHistory, gap)
		// ponytail: cap gap history at 100, trim oldest
		if len(vs.GapHistory) > 100 {
			vs.GapHistory = vs.GapHistory[len(vs.GapHistory)-100:]
		}
	}

	// --- Intelligence Fusion ---
	acceleration := float32(0.0)
	if vs.LastSeen > 0 && msg.TimestampMs > vs.LastSeen {
		dt := float32(msg.TimestampMs-vs.LastSeen) / 1000.0
		if dt > 0 && hadPrev {
			dv := float32(msg.SpeedKnots) - float32(prevPos.SpeedKnots)
			acceleration = dv / dt
		}
	}

	if vs.TrustBufferIdx >= 10 {
		vs.TrustBufferIdx = 9
	}
	vs.TrustBuffer[vs.TrustBufferIdx] = [3]float32{
		float32(msg.SpeedKnots) / 30.0,
		float32(msg.HeadingDeg) / 360.0,
		acceleration,
	}
	vs.TrustBufferIdx++

	vs.DistToMPA = float32(e.minDistToAnyZoneKm(msg.Lat, msg.Lon))
	e.EvaluateVessel(vs, ingestTime)
	// --- End Intelligence Fusion ---

	// Handle reappearance BEFORE overwriting ring buffer / LastSeen
	e.handleReappearance(vs, prevPos, hadPrev, msg, ingestTime)

	vs.AddPosition(msg)
	vs.LastSeen = msg.TimestampMs
	vs.LastLat = msg.Lat
	vs.LastLon = msg.Lon
	vs.MMSI = msg.MMSI

	// Emit position update
	e.emitPosition(vs, msg, ingestTime)

	// Identity conflict check (O(1) MMSI index)
	e.checkIdentityConflict(msg, ingestTime)

	// Geofence check
	e.checkGeofence(vs, msg, ingestTime)

	// Loitering check
	e.checkLoitering(vs, msg, ingestTime)

	// Persist track asynchronously
	if e.store != nil {
		e.store.WriteTrack(msg)
	}
}

func (e *Engine) getOrCreateVessel(vesselID, mmsi string) *VesselState {
	e.vesselsMu.RLock()
	vs, ok := e.vessels[vesselID]
	e.vesselsMu.RUnlock()
	if ok {
		return vs
	}

	e.vesselsMu.Lock()
	vs, ok = e.vessels[vesselID]
	if !ok {
		vs = &VesselState{
			VesselID:       vesselID,
			MMSI:           mmsi,
			ZoneMembership: make(map[string]MembershipState),
			AbsState:       AbsencePresent,
			TrustScore:     1.0,
			BehaviorStatus: "Verified",
			Priority:       "NORMAL",
		}
		e.vessels[vesselID] = vs
	}
	e.vesselsMu.Unlock()
	return vs
}

func (e *Engine) emitPosition(vs *VesselState, msg AISMessage, ingestTime time.Time) {
	pu := PositionUpdate{
		VesselID:       msg.VesselID,
		MMSI:           msg.MMSI,
		Lat:            msg.Lat,
		Lon:            msg.Lon,
		HeadingDeg:     msg.HeadingDeg,
		SpeedKnots:     msg.SpeedKnots,
		TimestampMs:    msg.TimestampMs,
		TrustScore:     vs.TrustScore,
		BehaviorStatus: vs.BehaviorStatus,
		IsDark:         vs.IsDark,
		IntentScore:    vs.IntentScore,
		Priority:       vs.Priority,
		CaseLabel:      vs.CaseLabel,
		Action:         vs.Action,
	}
	select {
	case e.positionCh <- pu:
	default:
		// ponytail: drop if channel full, never block hot path
	}
	e.recordLatency(ingestTime)
}

func (e *Engine) emitAlert(alert Alert, ingestTime time.Time) {
	e.totalAlerts.Add(1)

	// Store for corroboration lookup and recent-alert snapshot
	e.alertStoreMu.Lock()
	alertCopy := alert
	e.alertStore[alert.AlertID] = &alertCopy
	e.recentAlerts = append([]Alert{alertCopy}, e.recentAlerts...)
	if len(e.recentAlerts) > 100 {
		e.recentAlerts = e.recentAlerts[:100]
	}
	e.alertStoreMu.Unlock()

	select {
	case e.alertCh <- alert:
	default:
		// ponytail: drop if channel full, never block hot path
	}

	if e.store != nil {
		e.store.WriteAlert(alert)
	}

	e.recordLatency(ingestTime)
}

func (e *Engine) recordLatency(ingestTime time.Time) {
	latMs := float64(time.Since(ingestTime).Nanoseconds()) / 1e6
	e.latMu.Lock()
	e.latencies[e.latIdx] = latMs
	e.latIdx = (e.latIdx + 1) % latencyBufSize
	if e.latCount < latencyBufSize {
		e.latCount++
	}
	e.latMu.Unlock()
}

// Alerts returns the read-only alert channel for teammate 2.
func (e *Engine) Alerts() <-chan Alert {
	return e.alertCh
}

// Positions returns the read-only position channel for teammate 2.
func (e *Engine) Positions() <-chan PositionUpdate {
	return e.positionCh
}

// Corroborate upgrades an alert's corroboration status and broadcasts the update.
func (e *Engine) Corroborate(alertID string, source string, evidence map[string]interface{}) {
	e.alertStoreMu.Lock()
	a, ok := e.alertStore[alertID]
	if !ok {
		e.alertStoreMu.Unlock()
		return
	}
	srcCopy := source
	a.Corroboration.Status = "corroborated"
	a.Corroboration.Source = &srcCopy
	if a.Evidence == nil {
		a.Evidence = make(map[string]interface{})
	}
	for k, v := range evidence {
		a.Evidence[k] = v
	}
	// Record corroboration modality in reasoning trace
	hasSource := false
	for _, m := range a.ReasoningTrace.ModalitiesAvailable {
		if m == source {
			hasSource = true
			break
		}
	}
	if !hasSource {
		a.ReasoningTrace.ModalitiesAvailable = append(a.ReasoningTrace.ModalitiesAvailable, source)
	}
	updated := *a
	for i := range e.recentAlerts {
		if e.recentAlerts[i].AlertID == alertID {
			e.recentAlerts[i] = updated
			break
		}
	}
	e.alertStoreMu.Unlock()

	// Broadcast upgraded alert to subscribers so live UI updates immediately
	select {
	case e.alertCh <- updated:
	default:
	}
	if e.store != nil {
		e.store.WriteAlert(updated)
	}
}

// GetAlert returns an alert by ID (for corroboration verification).
func (e *Engine) GetAlert(alertID string) (Alert, bool) {
	e.alertStoreMu.RLock()
	defer e.alertStoreMu.RUnlock()
	a, ok := e.alertStore[alertID]
	if !ok {
		return Alert{}, false
	}
	return *a, true
}

// RecentAlerts returns up to limit most recent alerts (newest first).
func (e *Engine) RecentAlerts(limit int) []Alert {
	e.alertStoreMu.RLock()
	defer e.alertStoreMu.RUnlock()
	n := len(e.recentAlerts)
	if limit > 0 && n > limit {
		n = limit
	}
	out := make([]Alert, n)
	copy(out, e.recentAlerts[:n])
	return out
}

// Metrics returns a snapshot of current rolling throughput and latency stats.
func (e *Engine) Metrics() Metrics {
	total := e.totalProcessed.Load()
	throughput := 0.0

	e.tpMu.Lock()
	if len(e.throughputLog) >= 2 {
		first := e.throughputLog[0]
		last := e.throughputLog[len(e.throughputLog)-1]
		dt := last.timestamp.Sub(first.timestamp).Seconds()
		if dt >= 0.1 {
			throughput = float64(last.count-first.count) / dt
		}
	}
	e.tpMu.Unlock()

	if throughput == 0 && total > 0 {
		elapsed := time.Since(e.startTime).Seconds()
		if elapsed > 0 {
			throughput = float64(total) / elapsed
		}
	}

	p50, p95, p99 := e.computeLatencyPercentiles()

	e.vesselsMu.RLock()
	activeVessels := len(e.vessels)
	e.vesselsMu.RUnlock()

	return Metrics{
		ThroughputMsgsSec: math.Round(throughput),
		LatencyP50Ms:      math.Round(p50*100) / 100,
		LatencyP95Ms:      math.Round(p95*100) / 100,
		LatencyP99Ms:      math.Round(p99*100) / 100,
		TotalProcessed:    total,
		TotalAlerts:       e.totalAlerts.Load(),
		ActiveVessels:     activeVessels,
	}
}

func (e *Engine) computeLatencyPercentiles() (p50, p95, p99 float64) {
	e.latMu.Lock()
	n := e.latCount
	if n == 0 {
		e.latMu.Unlock()
		return 0, 0, 0
	}
	lats := make([]float64, n)
	copy(lats, e.latencies[:n])
	e.latMu.Unlock()

	sort.Float64s(lats)
	p50 = percentile(lats, 0.50)
	p95 = percentile(lats, 0.95)
	p99 = percentile(lats, 0.99)
	return
}

func percentile(sorted []float64, p float64) float64 {
	idx := int(math.Ceil(p*float64(len(sorted)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(sorted) {
		idx = len(sorted) - 1
	}
	return sorted[idx]
}

func (e *Engine) newAlertID() string {
	seq := e.alertSeq.Add(1)
	return fmt.Sprintf("alert-%d-%d", time.Now().UnixMilli(), seq)
}

func newAlertID() string {
	return fmt.Sprintf("alert-%d", time.Now().UnixNano())
}

// Close shuts down the engine and store.
func (e *Engine) Close() {
	if e.store != nil {
		e.store.Close()
	}
}
