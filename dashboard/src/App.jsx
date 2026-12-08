import { useState, useEffect, useCallback } from 'react';
import './App.css';
import { usePositions } from './hooks/usePositions';
import { useAlerts } from './hooks/useAlerts';
import { useMetrics } from './hooks/useMetrics';
import { zones as defaultZones, getZoneCenter } from './utils/zones';
import MapView from './components/MapView';
import MetricsPanel from './components/MetricsPanel';
import AlertPanel from './components/AlertPanel';
import JitterControl from './components/JitterControl';
import Toast from './components/Toast';

const API_BASE = 'http://localhost:8080';
const POSITIONS_WS = 'ws://localhost:8080/ws/positions';
const ALERTS_WS = 'ws://localhost:8080/ws/alerts';
const METRICS_URL = `${API_BASE}/metrics`;
const ALERTS_SNAPSHOT_URL = `${API_BASE}/api/alerts`;
const ZONES_URL = `${API_BASE}/api/zones`;

export default function App() {
  const { status: positionsStatus, geoJson: positionsGeoJson, vesselCount, getTrack } =
    usePositions(POSITIONS_WS);
  const { status: alertsStatus, alerts, droppedCount, corroboratedNotice } =
    useAlerts(ALERTS_WS, ALERTS_SNAPSHOT_URL);
  const metrics = useMetrics(METRICS_URL);

  const [zonesGeoJson, setZonesGeoJson] = useState(defaultZones);
  const [selectedAlertId, setSelectedAlertId] = useState(null);
  const [selectedVessel, setSelectedVessel] = useState(null);
  const [flyToTarget, setFlyToTarget] = useState(null);
  const [actionNotice, setActionNotice] = useState(null);
  const [layerVisibility, setLayerVisibility] = useState({
    zones: true,
    tracks: true,
    cones: true,
    labels: true,
  });

  // Sync shared GeoJSON zones from backend when available
  useEffect(() => {
    let active = true;
    fetch(ZONES_URL)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data && Array.isArray(data.features) && data.features.length > 0) {
          setZonesGeoJson(data);
        }
      })
      .catch(() => {
        // Keep static zones fallback
      });
    return () => {
      active = false;
    };
  }, []);

  const notify = useCallback((text) => {
    setActionNotice({ text, ts: Date.now() });
  }, []);

  const handleFocusPoint = useCallback((center, zoom = 6.5) => {
    setFlyToTarget({ center, zoom, ts: Date.now() });
  }, []);

  const handleFocusAlert = useCallback((alert) => {
    if (!alert?.position) return;
    setFlyToTarget({
      center: [alert.position.lon, alert.position.lat],
      zoom: alert.type === 'identity_conflict' ? 4.2 : 7.5,
      ts: Date.now(),
    });
  }, []);

  const handleZoneSelect = (e) => {
    const val = e.target.value;
    if (val === 'global') {
      handleFocusPoint([75.0, 20.0], 2.4);
      return;
    }
    if (val === 'theatre') {
      handleFocusPoint([92.0, 9.5], 4.3);
      return;
    }
    const feat = zonesGeoJson.features.find((f) => f.properties?.name === val);
    if (feat) {
      handleFocusPoint(getZoneCenter(feat), 5.6);
    }
  };

  const toggleLayer = (key) => {
    setLayerVisibility((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const triggerForVessel = async (endpoint, label) => {
    if (!selectedVessel) return;
    try {
      const sep = endpoint.includes('?') ? '&' : '?';
      const res = await fetch(`${API_BASE}${endpoint}${sep}vessel=${encodeURIComponent(selectedVessel.vessel_id)}`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error(await res.text());
      notify(`${label}: ${selectedVessel.vessel_id}`);
    } catch (err) {
      notify(`Action failed: ${err.message}`);
    }
  };

  const isConnected = positionsStatus === 'CONNECTED' && alertsStatus === 'CONNECTED';
  const isReconnecting = positionsStatus === 'RECONNECTING' || alertsStatus === 'RECONNECTING';

  return (
    <div className="app-container">
      {/* Live Map */}
      <div className="map-layer">
        <MapView
          positionsGeoJson={positionsGeoJson}
          zonesGeoJson={zonesGeoJson}
          alerts={alerts}
          selectedAlertId={selectedAlertId}
          selectedVesselId={selectedVessel?.vessel_id}
          onSelectVessel={setSelectedVessel}
          flyToTarget={flyToTarget}
          layerVisibility={layerVisibility}
          getTrack={getTrack}
        />
      </div>

      {/* HUD Overlay */}
      <div className="ui-layer">
        {/* Top Command Bar */}
        <header className="top-bar glass-panel">
          <div className="brand-group">
            <div className="brand-beacon" />
            <div>
              <div className="brand-title">VARUNA</div>
              <div className="brand-subtitle">REAL-TIME MARITIME SURVEILLANCE</div>
            </div>
          </div>

          <div className="top-controls">
            <select className="zone-select" defaultValue="theatre" onChange={handleZoneSelect}>
              <option value="theatre">Indian Ocean / Malacca</option>
              <option value="global">Global View (All 8 Zones)</option>
              {zonesGeoJson.features.map((f) => (
                <option key={f.properties.name} value={f.properties.name}>
                  {f.properties.name} ({f.properties.zone_type})
                </option>
              ))}
            </select>

            <div className="layer-toggles">
              {[
                { key: 'zones', label: 'Zones' },
                { key: 'tracks', label: 'Tracks' },
                { key: 'cones', label: 'Cones' },
                { key: 'labels', label: 'Labels' },
              ].map((item) => (
                <button
                  key={item.key}
                  onClick={() => toggleLayer(item.key)}
                  className={`layer-pill ${layerVisibility[item.key] ? 'active' : ''}`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className={`conn-pill ${isConnected ? 'live' : isReconnecting ? 'warn' : 'down'}`}>
              <span className="conn-dot" />
              <span className="mono">
                {isConnected
                  ? 'LIVE STREAM'
                  : isReconnecting
                    ? 'RECONNECTING…'
                    : 'CONNECTING…'}
              </span>
            </div>
          </div>
        </header>

        {/* Main Workspace Columns */}
        <div className="workspace-grid">
          <aside className="left-panel">
            <MetricsPanel metrics={metrics} liveVesselCount={vesselCount} />
            <JitterControl
              alerts={alerts}
              onNotify={notify}
              onFocusPoint={handleFocusPoint}
            />
          </aside>

          <aside className="right-panel">
            <AlertPanel
              alerts={alerts}
              selectedAlertId={selectedAlertId}
              onSelectAlert={setSelectedAlertId}
              onFocusAlert={handleFocusAlert}
            />
          </aside>
        </div>

        {/* Selected Vessel Floating Inspector */}
        {selectedVessel && (
          <div className="vessel-inspector glass-panel">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
              <div>
                <span className="mono" style={{ fontWeight: 700, fontSize: '13px', color: '#38bdf8' }}>
                  {selectedVessel.vessel_id}
                </span>
                <span className="mono" style={{ fontSize: '11px', color: 'var(--text-secondary)', marginLeft: '8px' }}>
                  MMSI {selectedVessel.mmsi || 'N/A'}
                </span>
              </div>
              <button
                onClick={() => setSelectedVessel(null)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  fontSize: '13px',
                }}
              >
                ✕
              </button>
            </div>
            <div className="mono" style={{ fontSize: '11px', color: '#cbd5e1', display: 'flex', gap: '12px', marginBottom: '8px' }}>
              <span>{Number(selectedVessel.lat).toFixed(3)}, {Number(selectedVessel.lon).toFixed(3)}</span>
              <span>{Number(selectedVessel.speed_knots).toFixed(1)} kn</span>
              <span>{Math.round(selectedVessel.heading)}°</span>
              <span style={{ color: selectedVessel.trust_score < 0.5 ? '#ef4444' : '#34d399' }}>
                Trust {Math.round((selectedVessel.trust_score ?? 1) * 100)}%
              </span>
            </div>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button onClick={() => triggerForVessel('/api/trigger/dark_transit?silence_s=16', 'Dark Transit')} className="mini-action">
                Go Dark
              </button>
              <button onClick={() => triggerForVessel('/api/trigger/loitering?duration_s=60', 'Loitering')} className="mini-action">
                Loiter
              </button>
              <button onClick={() => triggerForVessel('/api/trigger/geofence_crossing?zone=Strait+of+Malacca', 'Crossing')} className="mini-action">
                Cross Zone
              </button>
              <button onClick={() => triggerForVessel('/api/trigger/reset', 'Reset')} className="mini-action">
                Reset
              </button>
            </div>
          </div>
        )}

        {/* Non-blocking Toasts */}
        <div className="toast-container">
          <Toast
            droppedCount={droppedCount}
            corroboratedNotice={corroboratedNotice}
            actionNotice={actionNotice}
          />
        </div>
      </div>
    </div>
  );
}
