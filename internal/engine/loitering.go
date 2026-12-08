package engine

import (
	"math"
	"time"
)

// checkLoitering detects low-speed + tight-radius behavior near sensitive zones.
// ponytail: pure stateful rule on ring buffer, no ML
func (e *Engine) checkLoitering(vs *VesselState, msg AISMessage, ingestTime time.Time) {
	if msg.SpeedKnots >= e.cfg.LoiterSpeedThreshold {
		vs.LoiterStart = 0
		return
	}

	// Check if near or inside a sensitive zone
	zone := e.findNearestZone(msg.Lat, msg.Lon)
	if zone == nil {
		candidates := e.grid.ZonesAt(msg.Lat, msg.Lon)
		for _, z := range candidates {
			if PointInPolygon(msg.Lat, msg.Lon, z.Polygon) {
				zone = z
				break
			}
		}
		if zone == nil {
			vs.LoiterStart = 0
			return
		}
	}

	if vs.LoiterStart == 0 {
		vs.LoiterStart = msg.TimestampMs
		vs.LoiterAnchor = LatLon{Lat: msg.Lat, Lon: msg.Lon}
		return
	}

	distM := haversineKm(vs.LoiterAnchor.Lat, vs.LoiterAnchor.Lon, msg.Lat, msg.Lon) * 1000
	if distM > e.cfg.LoiterRadiusM {
		vs.LoiterStart = msg.TimestampMs
		vs.LoiterAnchor = LatLon{Lat: msg.Lat, Lon: msg.Lon}
		return
	}

	windowSec := float64(e.cfg.LoiterTimeWindowMin * 60)
	if e.cfg.LoiterTimeWindowSec > 0 {
		windowSec = float64(e.cfg.LoiterTimeWindowSec)
	}
	durationSec := float64(msg.TimestampMs-vs.LoiterStart) / 1000.0
	if durationSec < windowSec {
		return
	}

	durationMin := durationSec / 60.0
	alert := Alert{
		AlertID:    e.newAlertID(),
		Type:       "suspected_illegal_fishing",
		VesselID:   msg.VesselID,
		Timestamp:  time.UnixMilli(msg.TimestampMs).UTC().Format(time.RFC3339),
		Position:   LatLon{Lat: msg.Lat, Lon: msg.Lon},
		Zone:       zone.Name,
		Confidence: 0.65, // ponytail: loitering is low-confidence — anchoring/weather indistinguishable
		Evidence: map[string]interface{}{
			"loiter_duration_min": math.Round(durationMin*10) / 10,
			"loiter_duration_s":   math.Round(durationSec),
			"loiter_radius_m":     math.Round(distM*10) / 10,
			"avg_speed_knots":     math.Round(msg.SpeedKnots*10) / 10,
			"anchor_position":     vs.LoiterAnchor,
		},
		ReasoningTrace: ReasoningTrace{
			InputsEvaluated: []string{"speed_threshold", "radius_check", "duration_check", "zone_proximity"},
			ThresholdsUsed: map[string]float64{
				"loiter_speed_threshold_knots": e.cfg.LoiterSpeedThreshold,
				"loiter_radius_m":              e.cfg.LoiterRadiusM,
				"loiter_time_window_min":       math.Round((windowSec/60.0)*100) / 100,
			},
			ModalitiesAvailable: []string{"ais"},
			EngineVersion:       "loitering-v1",
		},
		Corroboration: Corroboration{Status: "none"},
		TrackHistory:  vs.TrackSlice(),
	}
	e.emitAlert(alert, ingestTime)

	// Reset loiter window so it won't re-fire on every subsequent tick
	vs.LoiterStart = msg.TimestampMs
}
