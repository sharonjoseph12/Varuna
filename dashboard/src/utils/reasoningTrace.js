// Translates machine reasoning_trace + evidence into clear human-readable English.
export function translateReasoning(trace, evidence = {}, alert = {}) {
  if (!trace || !Array.isArray(trace.inputs_evaluated) || trace.inputs_evaluated.length === 0) {
    return 'Alert raised by deterministic surveillance rules.';
  }

  const thresholds = trace.thresholds_used || {};
  const fragments = [];

  for (const input of trace.inputs_evaluated) {
    switch (input) {
      case 'silence_ratio': {
        const dur = evidence.silence_duration_s;
        const tol = thresholds.zone_tolerance_s ?? evidence.zone_tolerance_s;
        if (dur !== undefined && tol) {
          const ratio = (dur / tol).toFixed(1);
          fragments.push(
            `AIS silence lasted ${dur}s (${ratio}x the zone tolerance of ${tol}s)`
          );
        } else if (dur !== undefined) {
          fragments.push(`AIS transponder remained silent for ${dur}s`);
        }
        break;
      }
      case 'boundary_proximity': {
        if (evidence.boundary_proximity_km !== undefined) {
          const buf = thresholds.boundary_buffer_km;
          fragments.push(
            buf !== undefined
              ? `last known position was ${evidence.boundary_proximity_km} km from the zone edge (inside ${buf} km watch buffer)`
              : `last known position was ${evidence.boundary_proximity_km} km from the zone boundary`
          );
        }
        break;
      }
      case 'historical_gap_pattern':
        fragments.push("this silence gap deviates from the vessel's historical reporting cadence");
        break;
      case 'time_of_day':
        fragments.push('the gap timing fell within elevated-risk enforcement hours');
        break;
      case 'unreturned_dark_window':
        fragments.push(
          `vessel never reappeared within the ${thresholds.unresolved_window_s ?? 45}s unresolved threshold`
        );
        break;
      case 'zone_membership_transition': {
        const dir = evidence.transition === 'exit' ? 'exited' : 'entered';
        fragments.push(`vessel state transitioned and ${dir} ${alert.zone || 'the protected zone'}`);
        break;
      }
      case 'hysteresis_check': {
        const margin = thresholds.hysteresis_margin_deg;
        const dist = evidence.distance_to_edge_deg;
        if (margin !== undefined && dist !== undefined) {
          fragments.push(
            `position cleared the ${margin}° hysteresis deadband (${Number(dist).toFixed(4)}° past edge), ruling out GPS noise`
          );
        } else if (margin !== undefined) {
          fragments.push(`position cleared the ${margin}° hysteresis buffer`);
        }
        break;
      }
      case 'grid_cell_change':
        fragments.push('vessel moved completely outside the zone spatial grid cells');
        break;
      case 'mmsi_match':
      case 'position_pair':
      case 'kinematic_feasibility':
      case 'kinematic_plausibility':
      case 'kinematic_check':
        if (input === 'kinematic_feasibility' || input === 'kinematic_plausibility' || input === 'kinematic_check') {
          const dist = evidence.distance_km;
          const maxKm = evidence.max_possible_km;
          const maxSpd = thresholds.max_vessel_speed_knots ?? evidence.max_vessel_speed_knots ?? 50;
          if (dist !== undefined && maxKm !== undefined) {
            fragments.push(
              `two reports were separated by ${dist} km when max reachable distance at ${maxSpd} kn was ${maxKm} km`
            );
          } else {
            fragments.push('reported positions are kinematically impossible to reach in the elapsed time');
          }
        }
        break;
      case 'reappearance_plausibility':
        if (evidence.plausibility_score !== undefined) {
          fragments.push(`reappearance plausibility scored ${(evidence.plausibility_score * 100).toFixed(0)}%`);
        }
        break;
      case 'boundary_crossing_during_dark':
        fragments.push('the vessel reappeared on the opposite side of the protected boundary while silent');
        break;
      case 'speed_threshold':
        fragments.push(
          `speed dropped to ${evidence.avg_speed_knots ?? '<3'} kn (below ${thresholds.loiter_speed_threshold_knots ?? 3} kn threshold)`
        );
        break;
      case 'radius_check':
        fragments.push(
          `vessel stayed within a ${evidence.loiter_radius_m ?? 0} m radius (limit ${thresholds.loiter_radius_m ?? 500} m)`
        );
        break;
      case 'duration_check':
        fragments.push(
          `loitering persisted for ${evidence.loiter_duration_s ?? Math.round((evidence.loiter_duration_min ?? 0) * 60)}s`
        );
        break;
      case 'TrustScore':
        if (evidence.trust_score !== undefined) {
          fragments.push(`kinematic trust score fell to ${Math.round(evidence.trust_score * 100)}%`);
        }
        break;
      case 'IntentScore':
        if (evidence.intent_score !== undefined) {
          fragments.push(`intent classifier risk reached ${Math.round(evidence.intent_score * 100)}%`);
        }
        break;
      default:
        break;
    }
  }

  const deduped = [...new Set(fragments)];
  if (deduped.length === 0) {
    return `Alert triggered by ${trace.engine_version || 'varuna-engine'} after evaluating ${trace.inputs_evaluated.join(', ')}.`;
  }

  const mods = (trace.modalities_available || ['ais']).join(' + ');
  return `Alert fired because ${deduped.join('; ')}. Evaluated by ${trace.engine_version || 'varuna-engine'} using [${mods}].`;
}
