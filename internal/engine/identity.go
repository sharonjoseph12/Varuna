package engine

import (
	"math"
	"time"
)

// mmsiState tracks the last known position per MMSI for identity-conflict detection.
type mmsiState struct {
	lat, lon    float64
	timestampMs int64
	vesselID    string
}

// checkIdentityConflict detects same MMSI broadcasting from kinematically impossible positions.
// Uses O(1) mmsiLast index instead of scanning all vessels.
func (e *Engine) checkIdentityConflict(msg AISMessage, ingestTime time.Time) {
	if msg.MMSI == "" {
		return
	}

	prev, exists := e.mmsiLast[msg.MMSI]
	if !exists {
		e.mmsiLast[msg.MMSI] = mmsiState{
			lat:         msg.Lat,
			lon:         msg.Lon,
			timestampMs: msg.TimestampMs,
			vesselID:    msg.VesselID,
		}
		return
	}

	// Update latest sighting if this is same vessel or newer timestamp
	if prev.vesselID == msg.VesselID {
		e.mmsiLast[msg.MMSI] = mmsiState{
			lat:         msg.Lat,
			lon:         msg.Lon,
			timestampMs: msg.TimestampMs,
			vesselID:    msg.VesselID,
		}
		return
	}

	elapsedMs := msg.TimestampMs - prev.timestampMs
	if elapsedMs < 0 {
		return // out of order
	}

	distKm := haversineKm(prev.lat, prev.lon, msg.Lat, msg.Lon)
	elapsedHrs := float64(elapsedMs) / 3600000.0
	maxPossibleKm := e.cfg.MaxVesselSpeedKnots * 1.852 * elapsedHrs

	// If same timestamp (elapsedMs == 0), any separation > 1km is physically impossible
	if elapsedMs == 0 && distKm <= 1.0 {
		return
	}
	if elapsedMs > 0 && distKm <= maxPossibleKm {
		e.mmsiLast[msg.MMSI] = mmsiState{
			lat:         msg.Lat,
			lon:         msg.Lon,
			timestampMs: msg.TimestampMs,
			vesselID:    msg.VesselID,
		}
		return
	}

	// Cooldown per (MMSI, vessel pair) so high-rate spoofing doesn't flood identical alerts
	pairKey := msg.MMSI + "|" + prev.vesselID + "|" + msg.VesselID
	if lastAlert, ok := e.conflictCooldown[pairKey]; ok && msg.TimestampMs-lastAlert < 5000 {
		return
	}
	e.conflictCooldown[pairKey] = msg.TimestampMs

	alert := Alert{
		AlertID:    e.newAlertID(),
		Type:       "identity_conflict",
		VesselID:   msg.VesselID,
		Timestamp:  time.UnixMilli(msg.TimestampMs).UTC().Format(time.RFC3339),
		Position:   LatLon{Lat: msg.Lat, Lon: msg.Lon},
		Zone:       "Cross-Zone MMSI",
		Confidence: 0.95,
		Evidence: map[string]interface{}{
			"mmsi":                   msg.MMSI,
			"conflicting_vessel_id":  prev.vesselID,
			"conflicting_position":   LatLon{Lat: prev.lat, Lon: prev.lon},
			"distance_km":            math.Round(distKm*10) / 10,
			"elapsed_seconds":        math.Round(float64(elapsedMs)/100) / 10,
			"max_possible_km":        math.Round(maxPossibleKm*100) / 100,
			"max_vessel_speed_knots": e.cfg.MaxVesselSpeedKnots,
		},
		ReasoningTrace: ReasoningTrace{
			InputsEvaluated: []string{
				"mmsi_match", "position_pair", "kinematic_feasibility",
			},
			ThresholdsUsed: map[string]float64{
				"max_vessel_speed_knots": e.cfg.MaxVesselSpeedKnots,
				"distance_km":            math.Round(distKm*10) / 10,
				"max_possible_km":        math.Round(maxPossibleKm*100) / 100,
			},
			ModalitiesAvailable: []string{"ais"},
			EngineVersion:       "identity-v1",
		},
		Corroboration: Corroboration{Status: "none"},
	}
	e.emitAlert(alert, ingestTime)
}
