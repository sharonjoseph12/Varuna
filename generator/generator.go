package generator

import (
	"context"
	"math"
	"sync"
	"time"
)

// Generator drives N vessels across sharded worker goroutines and writes AISMessages to out.
type Generator struct {
	cfg     Config
	vessels []*VesselState
	mu      sync.RWMutex
}

// NewGenerator initialises a generator with the given config.
func NewGenerator(cfg Config) *Generator {
	if cfg.VesselCount <= 0 {
		cfg.VesselCount = 200
	}
	if cfg.TargetRate <= 0 {
		if cfg.VesselCount >= 50 {
			cfg.TargetRate = 60000
		} else {
			cfg.TargetRate = cfg.VesselCount * 100
		}
	}
	if cfg.MotionScale <= 0 {
		cfg.MotionScale = 25.0
	}

	zoneTypes := []string{"coastal", "coastal", "offshore", "open_ocean"}
	vessels := make([]*VesselState, cfg.VesselCount)
	for i := range vessels {
		vessels[i] = newVessel(i, zoneTypes[i%len(zoneTypes)])
	}
	return &Generator{cfg: cfg, vessels: vessels}
}

// Run starts sharded worker goroutines and writes AISMessages to out until ctx is cancelled.
// Call as: go g.Run(ctx, out)
func (g *Generator) Run(ctx context.Context, out chan<- AISMessage) {
	workers := 8
	if len(g.vessels) < workers {
		workers = len(g.vessels)
	}
	if workers == 0 {
		return
	}

	perWorkerRate := float64(g.cfg.TargetRate) / float64(workers)
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		start := w * len(g.vessels) / workers
		end := (w + 1) * len(g.vessels) / workers
		shard := g.vessels[start:end]

		wg.Add(1)
		go func(shard []*VesselState) {
			defer wg.Done()
			g.runWorker(ctx, shard, perWorkerRate, out)
		}(shard)
	}
	wg.Wait()
}

// runWorker paces a shard of vessels using a time-delta budget so OS timer
// resolution (e.g. Windows 15.6ms) still sustains the exact target throughput.
func (g *Generator) runWorker(ctx context.Context, shard []*VesselState, workerRate float64, out chan<- AISMessage) {
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()

	last := time.Now()
	budget := 0.0
	cursor := 0
	n := len(shard)

	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			elapsed := now.Sub(last)
			last = now

			// Cap catchup window to avoid massive spikes after a scheduler stall
			if elapsed > 200*time.Millisecond {
				elapsed = 200 * time.Millisecond
			}

			// Advance each active vessel once per tick under lock
			msgs := make([]AISMessage, 0, n)
			darkFlags := make([]bool, n)

			g.mu.Lock()
			for i, v := range shard {
				tickEvent(v)
				isDark := v.ActiveEvent == EventDarkTransit && !v.DarkUntil.IsZero() && now.Before(v.DarkUntil)
				darkFlags[i] = isDark
				if !isDark {
					v.advance(elapsed, g.cfg.MotionScale)
				}
				mmsi := v.MMSI
				if v.ActiveEvent == EventDuplicateMMSI && v.DuplicateMMSI != "" {
					mmsi = v.DuplicateMMSI
				}
				msgs = append(msgs, AISMessage{
					VesselID:    v.ID,
					MMSI:        mmsi,
					Lat:         v.Lat,
					Lon:         v.Lon,
					HeadingDeg:  v.HeadingDeg,
					SpeedKnots:  v.SpeedKnots,
					TimestampMs: now.UnixMilli(),
				})
			}
			g.mu.Unlock()

			// Emit at least one message per active vessel per tick, scaled up to hit workerRate
			budget += workerRate * elapsed.Seconds()
			toEmit := int(math.Floor(budget))
			if toEmit > 0 {
				budget -= float64(toEmit)
			}
			if toEmit < n {
				toEmit = n
			}

			for emitted := 0; emitted < toEmit; emitted++ {
				idx := cursor % n
				cursor++
				if darkFlags[idx] {
					continue
				}
				select {
				case out <- msgs[idx]:
				case <-ctx.Done():
					return
				}
			}
		}
	}
}

// GetVessel returns a copy of the named vessel's state, or nil if not found.
func (g *Generator) GetVessel(id string) *VesselState {
	g.mu.RLock()
	defer g.mu.RUnlock()
	for _, v := range g.vessels {
		if v.ID == id {
			cp := *v
			return &cp
		}
	}
	return nil
}

// ApplyEvent applies a scripted event to the named vessel under the generator lock.
func (g *Generator) ApplyEvent(id string, fn func(*VesselState)) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, v := range g.vessels {
		if v.ID == id {
			fn(v)
			return true
		}
	}
	return false
}

// AllVesselIDs returns a snapshot of all vessel IDs.
func (g *Generator) AllVesselIDs() []string {
	g.mu.RLock()
	defer g.mu.RUnlock()
	ids := make([]string, len(g.vessels))
	for i, v := range g.vessels {
		ids[i] = v.ID
	}
	return ids
}

// TriggerDarkTransit starts a dark-transit event on vesselID.
func (g *Generator) TriggerDarkTransit(vesselID string, silenceS int, variant DarkVariant) bool {
	return g.ApplyEvent(vesselID, func(v *VesselState) {
		applyDarkTransit(v, silenceS, variant)
	})
}

// TriggerLoitering starts a loitering event on vesselID.
func (g *Generator) TriggerLoitering(vesselID string, durationS int) bool {
	return g.ApplyEvent(vesselID, func(v *VesselState) {
		applyLoitering(v, durationS)
	})
}

// TriggerDuplicateMMSI starts MMSI impersonation on vesselID.
func (g *Generator) TriggerDuplicateMMSI(vesselID, targetMMSI string) bool {
	return g.ApplyEvent(vesselID, func(v *VesselState) {
		applyDuplicateMMSI(v, targetMMSI)
	})
}

// TriggerGeofenceCrossing directs vesselID toward a zone centroid.
func (g *Generator) TriggerGeofenceCrossing(vesselID, zoneName string, lat, lon float64) bool {
	return g.ApplyEvent(vesselID, func(v *VesselState) {
		applyGeofenceCrossing(v, zoneName, lat, lon)
	})
}

// ResetVessel clears any active scripted event on vesselID.
func (g *Generator) ResetVessel(vesselID string) bool {
	return g.ApplyEvent(vesselID, func(v *VesselState) {
		resetEvent(v)
	})
}

// ResetAll clears active scripted events across all vessels.
func (g *Generator) ResetAll() {
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, v := range g.vessels {
		if v.ActiveEvent != EventNone {
			resetEvent(v)
		}
	}
}

// ActiveEventsSnapshot returns active scripted events for status APIs.
func (g *Generator) ActiveEventsSnapshot() map[string]string {
	g.mu.RLock()
	defer g.mu.RUnlock()
	out := make(map[string]string)
	for _, v := range g.vessels {
		if v.ActiveEvent != EventNone {
			out[v.ID] = eventName(v.ActiveEvent)
		}
	}
	return out
}
