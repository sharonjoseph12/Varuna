package engine

import (
	"fmt"
	"time"
)

func (e *Engine) EvaluateVessel(v *VesselState, ingestTime time.Time) {
	// 1. MODEL 1: Check if the ship is lying (Spoofing) - Trust Model
	if v.TrustBufferIdx == 10 {
		if e.TrustModel != nil {
			points := make([]float32, 0, 30)
			for i := 0; i < 10; i++ {
				points = append(points, v.TrustBuffer[i][0], v.TrustBuffer[i][1], v.TrustBuffer[i][2])
			}

			out, err := e.TrustModel.RunInference(points, []int64{1, 30})
			if err == nil && len(out) == 30 {
				var mse float32
				for i := 0; i < len(points); i++ {
					diff := points[i] - out[i]
					mse += diff * diff
				}
				mse /= float32(len(points))

				impact := float32(0.05)
				if mse > 0.05 {
					impact = -0.2
				}
				v.TrustScore += impact
				if v.TrustScore > 1.0 {
					v.TrustScore = 1.0
				}
				if v.TrustScore < 0.0 {
					v.TrustScore = 0.0
				}
			}
		}

		// Shift sliding window
		for i := 1; i < 10; i++ {
			v.TrustBuffer[i-1] = v.TrustBuffer[i]
		}
		v.TrustBufferIdx = 9
	}

	if v.TrustScore < 0.4 {
		v.BehaviorStatus = "Spoofed"
	} else if v.TrustScore < 0.8 {
		v.BehaviorStatus = "Suspicious"
	} else {
		v.BehaviorStatus = "Verified"
	}

	// 2. MODEL 2: Intent Model if vessel is dark
	if v.IsDark {
		if e.IntentModel != nil {
			var speed float32 = 12.0
			if lp, ok := v.LastPosition(); ok {
				speed = float32(lp.SpeedKnots)
			}
			inputs := []float32{speed, v.DistToMPA, v.DistToPort, v.Type}
			out, err := e.IntentModel.RunInference(inputs, []int64{1, 4})
			if err == nil && len(out) == 1 {
				v.IntentScore = out[0]
			}
		} else {
			if v.DistToMPA < 10 {
				v.IntentScore = 0.85
			} else {
				v.IntentScore = 0.2
			}
		}
	}

	v.Priority = "NORMAL"
	v.CaseLabel = ""
	v.Action = ""

	// 3. Intelligence Fusion rules (avoid duplicating suspected_dark_transit near MPA)
	if v.TrustScore < 0.4 && v.IsDark {
		v.Priority = "CRITICAL"
		v.CaseLabel = "CONFIRMED EVASION"
		v.Action = "Dispatch Interceptor to last known coordinates immediately."
		e.emitFusionAlert(v, "identity_conflict", ingestTime)
	} else if v.IsDark && v.IntentScore > 0.8 {
		v.Priority = "HIGH"
		v.CaseLabel = "SUSPECTED DARK TRANSIT"
		v.Action = "Task coastal patrol / SAR pass for last known coordinates."
	} else if v.TrustScore > 0.9 && v.IsDark && v.DistToMPA > 50 {
		v.Priority = "EMERGENCY"
		v.CaseLabel = "VESSEL IN DISTRESS"
		v.Action = "Initiate Search & Rescue protocol. AIS lost in open sea."
		e.emitFusionAlert(v, "unresolved_dark_vessel", ingestTime)
	}
}

func (e *Engine) emitFusionAlert(v *VesselState, alertType string, ingestTime time.Time) {
	nowMs := time.Now().UnixMilli()
	if v.LastFusionAlertType == alertType && nowMs-v.LastFusionAlertMs < 15000 {
		return
	}
	v.LastFusionAlertType = alertType
	v.LastFusionAlertMs = nowMs

	zoneName := v.DarkZoneName
	if zoneName == "" {
		zoneName = "Open Maritime Corridor"
	}

	alert := Alert{
		AlertID:    fmt.Sprintf("fusion-%s-%d", v.VesselID, nowMs),
		Type:       alertType,
		VesselID:   v.VesselID,
		Timestamp:  time.Now().UTC().Format(time.RFC3339),
		Position:   LatLon{Lat: v.LastLat, Lon: v.LastLon},
		Zone:       zoneName,
		Confidence: 0.91,
		Evidence: map[string]interface{}{
			"trust_score":  v.TrustScore,
			"intent_score": v.IntentScore,
			"is_dark":      v.IsDark,
			"dist_to_mpa":  v.DistToMPA,
			"case_label":   v.CaseLabel,
		},
		ReasoningTrace: ReasoningTrace{
			InputsEvaluated:     []string{"TrustScore", "IntentScore", "IsDark", "DistToMPA"},
			ThresholdsUsed:      map[string]float64{"Trust_Min": 0.4, "Intent_Min": 0.8},
			ModalitiesAvailable: []string{"ais", "Trajectory Autoencoder", "Intent Classifier"},
			EngineVersion:       "v2.0.0-fusion",
		},
		Corroboration:     Corroboration{Status: "none"},
		RecommendedAction: v.Action,
		TrackHistory:      v.TrackSlice(),
	}
	e.emitAlert(alert, ingestTime)
}
