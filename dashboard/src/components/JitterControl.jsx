import { useState, useRef } from 'react';

const API_BASE = 'http://localhost:8080';

// Strait of Malacca southern edge is lat = 1.000, hysteresis margin = 0.001 deg (~111m)
const BOUNDARY_LAT = 1.0;
const JITTER_LON = 101.5;

export default function JitterControl({ alerts, onNotify, onFocusPoint }) {
  const [tab, setTab] = useState('jitter'); // 'jitter' | 'scenarios'
  const [collapsed, setCollapsed] = useState(false);
  const [sliderVal, setSliderVal] = useState(20); // 0..100 -> 50 = exact edge (1.000)
  const [busy, setBusy] = useState(false);
  const lastTsRef = useRef(Date.now());

  const jitterAlertsCount = alerts.filter(
    (a) => a.vessel_id === 'V-JITTER-LIVE' && a.type === 'geofence_breach'
  ).length;

  // Map 0..100 -> -0.004°..+0.004° (~ -440m outside .. +440m inside)
  const offsetDeg = ((sliderVal - 50) / 50) * 0.004;
  const offsetMeters = Math.round(offsetDeg * 111000);
  const insideDeadband = Math.abs(offsetDeg) <= 0.001;

  async function sendJitterPoint(val) {
    const off = ((val - 50) / 50) * 0.004;
    const lat = BOUNDARY_LAT + off;
    const now = Math.max(Date.now(), lastTsRef.current + 100);
    lastTsRef.current = now;

    try {
      await fetch(`${API_BASE}/api/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vessel_id: 'V-JITTER-LIVE',
          mmsi: '999888777',
          lat,
          lon: JITTER_LON,
          heading: off >= 0 ? 0 : 180,
          speed_knots: 4.5,
          timestamp_ms: now,
        }),
      });
    } catch {
      // ignore if offline
    }
  }

  const handleSliderChange = (e) => {
    const val = Number(e.target.value);
    setSliderVal(val);
    sendJitterPoint(val);
  };

  const runRapidJitterBurst = async () => {
    setBusy(true);
    if (onFocusPoint) onFocusPoint([JITTER_LON, BOUNDARY_LAT], 11.5);
    // Oscillate 20 times across raw edge (45..55 = ±44m) inside ±111m hysteresis deadband
    for (let i = 0; i < 20; i++) {
      const val = i % 2 === 0 ? 45 : 55;
      setSliderVal(val);
      await sendJitterPoint(val);
      await new Promise((r) => setTimeout(r, 35));
    }
    setBusy(false);
    if (onNotify) {
      onNotify('20x boundary jitter inside ±100m deadband sent — hysteresis blocked alert spam.');
    }
  };

  const runFullCrossing = async () => {
    setBusy(true);
    if (onFocusPoint) onFocusPoint([JITTER_LON, BOUNDARY_LAT], 11.5);
    for (const val of [10, 35, 50, 65, 90]) {
      setSliderVal(val);
      await sendJitterPoint(val);
      await new Promise((r) => setTimeout(r, 90));
    }
    setBusy(false);
    if (onNotify) {
      onNotify('V-JITTER-LIVE cleared hysteresis margin into Strait of Malacca (1 crossing alert).');
    }
  };

  const triggerScenario = async (path, label, focusCoords) => {
    setBusy(true);
    try {
      const res = await fetch(`${API_BASE}${path}`, { method: 'POST' });
      if (!res.ok) throw new Error(await res.text());
      if (focusCoords && onFocusPoint) onFocusPoint(focusCoords, 7.2);
      if (onNotify) onNotify(`Triggered: ${label}`);
    } catch (err) {
      if (onNotify) onNotify(`Trigger error: ${err.message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="glass-panel" style={{ padding: '12px 14px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: collapsed ? 0 : '10px' }}>
        <div style={{ display: 'flex', gap: '6px' }}>
          <button
            onClick={() => {
              setTab('jitter');
              setCollapsed(false);
            }}
            style={{
              fontSize: '11px',
              fontWeight: 600,
              padding: '3px 9px',
              borderRadius: '6px',
              cursor: 'pointer',
              border: '1px solid var(--border-subtle)',
              background: tab === 'jitter' && !collapsed ? 'rgba(56, 189, 248, 0.18)' : 'transparent',
              color: tab === 'jitter' && !collapsed ? '#7dd3fc' : 'var(--text-secondary)',
            }}
          >
            Hysteresis Jitter
          </button>
          <button
            onClick={() => {
              setTab('scenarios');
              setCollapsed(false);
            }}
            style={{
              fontSize: '11px',
              fontWeight: 600,
              padding: '3px 9px',
              borderRadius: '6px',
              cursor: 'pointer',
              border: '1px solid var(--border-subtle)',
              background: tab === 'scenarios' && !collapsed ? 'rgba(245, 158, 11, 0.18)' : 'transparent',
              color: tab === 'scenarios' && !collapsed ? '#fbbf24' : 'var(--text-secondary)',
            }}
          >
            Demo Triggers
          </button>
        </div>

        <button
          onClick={() => setCollapsed((c) => !c)}
          style={{
            fontSize: '11px',
            color: 'var(--text-secondary)',
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
          }}
        >
          {collapsed ? 'Expand' : 'Hide'}
        </button>
      </div>

      {!collapsed && tab === 'jitter' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', marginBottom: '6px' }}>
            <span style={{ color: 'var(--text-secondary)' }}>
              Test Vessel: <span className="mono" style={{ color: '#fb7185' }}>V-JITTER-LIVE</span>
            </span>
            <span className="mono" style={{ color: '#34d399', fontWeight: 600 }}>
              Alerts: {jitterAlertsCount}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
            <span className="mono" style={{ fontSize: '10px', color: 'var(--text-muted)' }}>OUT</span>
            <input
              type="range"
              min="0"
              max="100"
              value={sliderVal}
              onChange={handleSliderChange}
              style={{ flexGrow: 1, accentColor: insideDeadband ? '#fbbf24' : '#38bdf8', cursor: 'pointer' }}
            />
            <span className="mono" style={{ fontSize: '10px', color: 'var(--text-muted)' }}>IN</span>
          </div>

          <div
            className="mono"
            style={{
              fontSize: '10px',
              textAlign: 'center',
              marginBottom: '8px',
              color: insideDeadband ? '#fbbf24' : '#94a3b8',
            }}
          >
            {offsetMeters >= 0 ? `+${offsetMeters}m` : `${offsetMeters}m`} from edge{' '}
            {insideDeadband ? '(INSIDE ±111m DEADBAND)' : '(PAST BUFFER)'}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
            <button
              disabled={busy}
              onClick={runRapidJitterBurst}
              style={{
                padding: '6px 8px',
                borderRadius: '7px',
                border: '1px solid rgba(245, 158, 11, 0.35)',
                background: 'rgba(245, 158, 11, 0.14)',
                color: '#fbbf24',
                fontSize: '11px',
                fontWeight: 600,
                cursor: busy ? 'wait' : 'pointer',
              }}
            >
              Jitter ×20
            </button>
            <button
              disabled={busy}
              onClick={runFullCrossing}
              style={{
                padding: '6px 8px',
                borderRadius: '7px',
                border: '1px solid rgba(56, 189, 248, 0.35)',
                background: 'rgba(56, 189, 248, 0.14)',
                color: '#7dd3fc',
                fontSize: '11px',
                fontWeight: 600,
                cursor: busy ? 'wait' : 'pointer',
              }}
            >
              Cross Edge
            </button>
          </div>
        </div>
      )}

      {!collapsed && tab === 'scenarios' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
          <button
            disabled={busy}
            onClick={() => triggerScenario('/api/trigger/geofence_crossing?vessel=vessel-0003&zone=Strait+of+Malacca', 'Geofence Crossing', [101.75, 1.5])}
            style={btnStyle('#fb7185')}
          >
            Geofence Breach
          </button>
          <button
            disabled={busy}
            onClick={() => triggerScenario('/api/trigger/dark_transit?vessel=vessel-0000&silence_s=16&variant=plausible', 'Dark Transit (Plausible)', [101.5, 1.0])}
            style={btnStyle('#f59e0b')}
          >
            Dark Transit
          </button>
          <button
            disabled={busy}
            onClick={() => triggerScenario('/api/trigger/dark_transit?vessel=vessel-0000&silence_s=14&variant=jump', 'Dark Transit (Jump)', [101.5, 1.0])}
            style={btnStyle('#fb923c')}
          >
            Dark + Jump
          </button>
          <button
            disabled={busy}
            onClick={() => triggerScenario('/api/trigger/mmsi_conflict?vessel=vessel-0001&target_mmsi=200000000', 'Duplicate MMSI Conflict', [84.0, 8.0])}
            style={btnStyle('#ef4444')}
          >
            Duplicate MMSI
          </button>
          <button
            disabled={busy}
            onClick={() => triggerScenario('/api/trigger/loitering?vessel=vessel-0002&duration_s=60', 'Illegal Fishing Loiter', [102.2, 1.0])}
            style={btnStyle('#c084fc')}
          >
            Loitering
          </button>
          <button
            disabled={busy}
            onClick={() => triggerScenario('/api/trigger/corroborate_latest?source=sar', 'SAR Corroboration')}
            style={btnStyle('#34d399')}
          >
            SAR Match
          </button>
          <button
            disabled={busy}
            onClick={() => triggerScenario('/api/trigger/corroborate_latest?source=viirs', 'VIIRS Stub Corroboration')}
            style={btnStyle('#38bdf8')}
          >
            VIIRS (Stub)
          </button>
          <button
            disabled={busy}
            onClick={() => triggerScenario('/api/trigger/reset?vessel=all', 'Reset Active Events')}
            style={btnStyle('#94a3b8')}
          >
            Reset Events
          </button>
        </div>
      )}
    </div>
  );
}

function btnStyle(color) {
  return {
    padding: '6px 8px',
    borderRadius: '7px',
    border: `1px solid ${color}55`,
    background: `${color}1f`,
    color,
    fontSize: '11px',
    fontWeight: 600,
    cursor: 'pointer',
    textAlign: 'center',
  };
}
