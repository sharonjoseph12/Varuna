package engine

import (
	"math"
	"strings"
	"time"
)

// effectiveSilenceToleranceSec returns the zone-dependent silence tolerance in seconds,
// honoring DemoSilenceCapSec for coastal zones when configured for live demos.
func (e *Engine) effectiveSilenceToleranceSec(zone *Zone) int64 {
	tol := zone.SilenceToleranceSec
	if e.cfg.DemoSilenceCapSec > 0 && zone.Type == "coastal" && tol > e.cfg.DemoSilenceCapSec {
		return e.cfg.DemoSilenceCapSec
	}
	return tol
}

// runAbsenceChecks scans all vessels for silence gaps on each tick.
func (e *Engine) runAbsenceChecks() {
	now := time.Now().UnixMilli()

	e.vesselsMu.RLock()
	vessels := make([]*VesselState, 0, len(e.vessels))
	for _, vs := range e.vessels {
		vessels = append(vessels, vs)
	}
	e.vesselsMu.RUnlock()

	for _, vs := range vessels {
		if vs.LastSeen == 0 || strings.HasPrefix(vs.VesselID, "V-JITTER") {
			continue
		}

		// Promote long-running dark vessels to unresolved_dark_vessel
		if vs.AbsState == AbsenceSuspiciousDark && vs.DarkSince > 0 {
			unresolvedWinMs := e.cfg.UnresolvedWindowSec * 1000
			if unresolvedWinMs <= 0 {
				unresolvedWinMs = 45000
			}
			if now-vs.DarkSince > unresolvedWinMs {
				vs.AbsState = AbsenceUnresolved
				zoneName := vs.DarkZoneName
				if zoneName == "" {
					zoneName = "Maritime Zone"
				}
				alert := Alert{
					AlertID:    e.newAlertID(),
					Type:       "unresolved_dark_vessel",
					VesselID:   vs.VesselID,
					Timestamp:  time.Now().UTC().Format(time.RFC3339),
					Position:   LatLon{Lat: vs.LastLat, Lon: vs.LastLon},
					Zone:       zoneName,
					Confidence: 0.85,
					Evidence: map[string]interface{}{
						"silence_duration_s": math.Round(float64(now-vs.LastSeen)/100) / 10,
						"last_heading":       vs.lastHeading(),
						"last_speed_knots":   vs.lastSpeed(),
					},
					ReasoningTrace: ReasoningTrace{
						InputsEvaluated:     []string{"silence_ratio", "unreturned_dark_window"},
						ThresholdsUsed:      map[string]float64{"unresolved_window_s": float64(unresolvedWinMs) / 1000},
						ModalitiesAvailable: []string{"ais"},
						EngineVersion:       "absence-engine-v1",
					},
					Corroboration: Corroboration{Status: "none"},
					TrackHistory:  vs.TrackSlice(),
				}
				e.emitAlert(alert, time.Now())
			}
			continue
		}

		if vs.AbsState != AbsencePresent {
			continue
		}

		silenceMs := now - vs.LastSeen
		zone := e.findNearestZone(vs.LastLat, vs.LastLon)
		if zone == nil {
			continue
		}

		tolSec := e.effectiveSilenceToleranceSec(zone)
		toleranceMs := tolSec * 1000
		if silenceMs <= toleranceMs {
			continue
		}

		boundaryProximityKm := e.boundaryProximityKm(vs.LastLat, vs.LastLon, zone)
		if boundaryProximityKm > zone.BoundaryBufferKm {
			continue
		}

		confidence := e.scoreAbsenceConfidence(vs, silenceMs, toleranceMs, boundaryProximityKm, zone)

		vs.AbsState = AbsenceSuspiciousDark
		vs.IsDark = true
		vs.DarkSince = now
		vs.DarkZoneName = zone.Name

		lastHdg := vs.lastHeading()
		lastSpd := vs.lastSpeed()

		alert := Alert{
			AlertID:    e.newAlertID(),
			Type:       "suspected_dark_transit",
			VesselID:   vs.VesselID,
			Timestamp:  time.Now().UTC().Format(time.RFC3339),
			Position:   LatLon{Lat: vs.LastLat, Lon: vs.LastLon},
			Zone:       zone.Name,
			Confidence: math.Round(confidence*100) / 100,
			Evidence: map[string]interface{}{
				"silence_duration_s":    math.Round(float64(silenceMs)/100) / 10,
				"boundary_proximity_km": math.Round(boundaryProximityKm*100) / 100,
				"zone_tolerance_s":      tolSec,
				"last_heading":          lastHdg,
				"last_speed_knots":      lastSpd,
				"projected_reentry_cone": map[string]interface{}{
					"heading_deg":  lastHdg,
					"speed_knots":  lastSpd,
					"spread_deg":   25.0,
					"elapsed_sec":  float64(silenceMs) / 1000.0,
				},
			},
			ReasoningTrace: ReasoningTrace{
				InputsEvaluated: []string{
					"silence_ratio", "boundary_proximity",
					"historical_gap_pattern", "time_of_day",
				},
				ThresholdsUsed: map[string]float64{
					"zone_tolerance_s":   float64(tolSec),
					"boundary_buffer_km": zone.BoundaryBufferKm,
					"silence_duration_s": math.Round(float64(silenceMs)/100) / 10,
				},
				ModalitiesAvailable: []string{"ais"},
				EngineVersion:       "absence-engine-v1",
			},
			Corroboration: Corroboration{Status: "none"},
			TrackHistory:  vs.TrackSlice(),
		}
		e.emitAlert(alert, time.Now())

		// Run fusion scoring as secondary enrichment (cooldown-guarded)
		e.EvaluateVessel(vs, time.Now())
	}
}

// handleReappearance processes a vessel reappearing after a dark period.
func (e *Engine) handleReappearance(vs *VesselState, prevPos AISMessage, hadPrev bool, msg AISMessage, ingestTime time.Time) {
	if vs.AbsState == AbsencePresent {
		return
	}

	if vs.AbsState == AbsenceSuspiciousDark || vs.AbsState == AbsenceUnresolved {
		if !hadPrev {
			vs.AbsState = AbsencePresent
			vs.IsDark = false
			vs.DarkSince = 0
			return
		}

		distKm := haversineKm(prevPos.Lat, prevPos.Lon, msg.Lat, msg.Lon)
		elapsedHrs := float64(msg.TimestampMs-prevPos.TimestampMs) / 3600000.0
		if elapsedHrs < 0 {
			elapsedHrs = 0
		}
		maxPossibleKm := e.cfg.MaxVesselSpeedKnots * 1.852 * elapsedHrs

		zone := e.findNearestZone(prevPos.Lat, prevPos.Lon, msg.Lat, msg.Lon)
		crossedBoundary := false
		if zone != nil {
			wasInside := PointInPolygon(prevPos.Lat, prevPos.Lon, zone.Polygon)
			nowInside := PointInPolygon(msg.Lat, msg.Lon, zone.Polygon)
			crossedBoundary = wasInside != nowInside
		}

		plausibility := 1.0
		if maxPossibleKm > 0 {
			ratio := distKm / maxPossibleKm
			if ratio > 1 {
				plausibility = math.Max(0.05, 1.0/ratio)
			}
		} else if distKm > 0.5 {
			plausibility = 0.05
		}

		isAnomaly := distKm > maxPossibleKm*1.5 && distKm > 5.0
		if isAnomaly || crossedBoundary {
			ev := map[string]interface{}{
				"plausibility_score": math.Round(plausibility*100) / 100,
				"previous_position":  LatLon{Lat: prevPos.Lat, Lon: prevPos.Lon},
				"last_heading":       prevPos.HeadingDeg,
				"last_speed_knots":   prevPos.SpeedKnots,
				"silence_duration_s": math.Round(float64(msg.TimestampMs-prevPos.TimestampMs)/100) / 10,
			}
			inputs := []string{"reappearance_plausibility"}
			thresholds := map[string]float64{}
			conf := 0.87

			if isAnomaly {
				ev["kinematic_anomaly"] = true
				ev["distance_km"] = math.Round(distKm*10) / 10
				ev["max_possible_km"] = math.Round(maxPossibleKm*10) / 10
				inputs = append(inputs, "kinematic_check")
				thresholds["max_vessel_speed_knots"] = e.cfg.MaxVesselSpeedKnots
				conf = 0.92
			}
			if crossedBoundary {
				ev["suspected_zone_crossing"] = true
				ev["crossed_boundary"] = true
				inputs = append(inputs, "boundary_crossing_during_dark", "reappearance_position")
				thresholds["boundary_buffer_km"] = zone.BoundaryBufferKm
				if isAnomaly {
					conf = 0.96
				}
			}

			alert := Alert{
				AlertID:    e.newAlertID(),
				Type:       "suspected_dark_transit",
				VesselID:   msg.VesselID,
				Timestamp:  time.UnixMilli(msg.TimestampMs).UTC().Format(time.RFC3339),
				Position:   LatLon{Lat: msg.Lat, Lon: msg.Lon},
				Zone:       e.zoneName(zone),
				Confidence: conf,
				Evidence:   ev,
				ReasoningTrace: ReasoningTrace{
					InputsEvaluated:     inputs,
					ThresholdsUsed:      thresholds,
					ModalitiesAvailable: []string{"ais"},
					EngineVersion:       "absence-engine-v1",
				},
				Corroboration: Corroboration{Status: "none"},
				TrackHistory:  append(vs.TrackSlice(), LatLon{Lat: msg.Lat, Lon: msg.Lon}),
			}
			e.emitAlert(alert, ingestTime)
		}

		vs.AbsState = AbsencePresent
		vs.IsDark = false
		vs.DarkSince = 0
		vs.DarkZoneName = ""
	}
}

func (e *Engine) scoreAbsenceConfidence(vs *VesselState, silenceMs, toleranceMs int64, boundaryProximityKm float64, zone *Zone) float64 {
	score := 0.0

	silenceRatio := float64(silenceMs) / float64(toleranceMs)
	if silenceRatio > 3 {
		score += 0.3
	} else if silenceRatio > 2 {
		score += 0.2
	} else {
		score += 0.15
	}

	if boundaryProximityKm < 1 {
		score += 0.3
	} else if boundaryProximityKm < 3 {
		score += 0.2
	} else {
		score += 0.1
	}

	if len(vs.GapHistory) > 3 {
		avgGap := avgInt64(vs.GapHistory)
		if silenceMs > avgGap*3 {
			score += 0.25
		} else {
			score += 0.05
		}
	} else {
		score += 0.15
	}

	hour := time.Now().UTC().Hour()
	if hour >= 20 || hour < 6 {
		score += 0.15
	} else {
		score += 0.05
	}

	if score > 1.0 {
		score = 1.0
	}
	return score
}

func (e *Engine) findNearestZone(coords ...float64) *Zone {
	var nearest *Zone
	minDist := math.MaxFloat64

	for i := range e.zones {
		for j := 0; j < len(coords)-1; j += 2 {
			lat, lon := coords[j], coords[j+1]
			dist := DistToPolygonEdgeDeg(lat, lon, e.zones[i].Polygon)
			distKm := dist * 111.0
			if distKm <= e.zones[i].BoundaryBufferKm && distKm < minDist {
				minDist = distKm
				nearest = &e.zones[i]
			}
		}
	}
	return nearest
}

func (e *Engine) minDistToAnyZoneKm(lat, lon float64) float64 {
	minDist := math.MaxFloat64
	for i := range e.zones {
		if PointInPolygon(lat, lon, e.zones[i].Polygon) {
			return 0.0
		}
		d := DistToPolygonEdgeDeg(lat, lon, e.zones[i].Polygon) * 111.0
		if d < minDist {
			minDist = d
		}
	}
	if minDist == math.MaxFloat64 {
		return 100.0
	}
	return minDist
}

func (e *Engine) boundaryProximityKm(lat, lon float64, zone *Zone) float64 {
	dist := DistToPolygonEdgeDeg(lat, lon, zone.Polygon)
	return dist * 111.0
}

func (e *Engine) zoneName(zone *Zone) string {
	if zone == nil {
		return "unknown"
	}
	return zone.Name
}

func (vs *VesselState) lastHeading() float64 {
	if pos, ok := vs.LastPosition(); ok {
		return pos.HeadingDeg
	}
	return 0
}

func (vs *VesselState) lastSpeed() float64 {
	if pos, ok := vs.LastPosition(); ok {
		return pos.SpeedKnots
	}
	return 0
}

func avgInt64(vals []int64) int64 {
	if len(vals) == 0 {
		return 0
	}
	var sum int64
	for _, v := range vals {
		sum += v
	}
	return sum / int64(len(vals))
}

// haversineKm calculates the great-circle distance between two lat/lon points in km.
func haversineKm(lat1, lon1, lat2, lon2 float64) float64 {
	const R = 6371.0
	dLat := (lat2 - lat1) * math.Pi / 180
	dLon := (lon2 - lon1) * math.Pi / 180
	a := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(lat1*math.Pi/180)*math.Cos(lat2*math.Pi/180)*
			math.Sin(dLon/2)*math.Sin(dLon/2)
	c := 2 * math.Atan2(math.Sqrt(a), math.Sqrt(1-a))
	return R * c
}
