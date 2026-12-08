import { useMemo, useState } from 'react';
import AlertDetail from './AlertDetail';
import { getAlertMeta } from '../utils/alertMeta';

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'suspected_dark_transit', label: 'Dark' },
  { id: 'geofence_breach', label: 'Geofence' },
  { id: 'identity_conflict', label: 'MMSI' },
  { id: 'suspected_illegal_fishing', label: 'Loiter' },
];

export default function AlertPanel({ alerts, selectedAlertId, onSelectAlert, onFocusAlert }) {
  const [filter, setFilter] = useState('all');

  const filteredAlerts = useMemo(() => {
    if (filter === 'all') return alerts;
    return alerts.filter((a) => a.type === filter);
  }, [alerts, filter]);

  const formatTime = (isoString) => {
    if (!isoString) return '--:--:--';
    return new Date(isoString).toLocaleTimeString([], { hour12: false });
  };

  return (
    <div className="glass-panel alerts-container">
      {/* Header */}
      <div style={{ padding: '14px 16px 10px', borderBottom: '1px solid var(--border-subtle)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <h2 style={{ fontSize: '14px', fontWeight: 700, letterSpacing: '0.02em', color: '#f8fafc' }}>
              Active Investigative Leads
            </h2>
            <span
              className="mono"
              style={{
                fontSize: '11px',
                padding: '1px 7px',
                borderRadius: '999px',
                background: 'rgba(56, 189, 248, 0.15)',
                color: '#38bdf8',
                fontWeight: 600,
              }}
            >
              {alerts.length}
            </span>
          </div>
          {selectedAlertId && (
            <button
              onClick={() => onSelectAlert(null)}
              style={{
                fontSize: '11px',
                color: '#94a3b8',
                background: 'transparent',
                border: '1px solid var(--border-subtle)',
                borderRadius: '6px',
                padding: '2px 8px',
                cursor: 'pointer',
              }}
            >
              Clear
            </button>
          )}
        </div>

        {/* Filter Chips */}
        <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
          {FILTERS.map((f) => {
            const active = filter === f.id;
            return (
              <button
                key={f.id}
                onClick={() => setFilter(f.id)}
                style={{
                  fontSize: '11px',
                  fontWeight: 500,
                  padding: '3px 9px',
                  borderRadius: '999px',
                  cursor: 'pointer',
                  border: active ? '1px solid rgba(56, 189, 248, 0.5)' : '1px solid var(--border-subtle)',
                  background: active ? 'rgba(56, 189, 248, 0.16)' : 'rgba(6, 13, 24, 0.45)',
                  color: active ? '#7dd3fc' : 'var(--text-secondary)',
                  transition: 'all 0.15s',
                }}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Feed */}
      <div style={{ flexGrow: 1, overflowY: 'auto', padding: '10px' }}>
        {filteredAlerts.length === 0 ? (
          <div style={{ padding: '32px 16px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '12px' }}>
            <div style={{ fontSize: '20px', marginBottom: '6px', opacity: 0.5 }}>📡</div>
            Monitoring live AIS stream…
            <div style={{ color: 'var(--text-muted)', marginTop: '4px', fontSize: '11px' }}>
              Trigger a scenario below or wait for anomalies.
            </div>
          </div>
        ) : (
          filteredAlerts.map((alert) => {
            const meta = getAlertMeta(alert.type);
            const isSelected = selectedAlertId === alert.alert_id;
            const isCorroborated = alert.corroboration?.status === 'corroborated';
            const confPct = Math.round((alert.confidence || 0) * 100);

            return (
              <div key={alert.alert_id} style={{ marginBottom: '8px', animation: 'slideInRight 0.2s ease-out' }}>
                <div
                  onClick={() => {
                    const nextId = isSelected ? null : alert.alert_id;
                    onSelectAlert(nextId);
                    if (nextId && onFocusAlert) onFocusAlert(alert);
                  }}
                  style={{
                    padding: '10px 12px',
                    borderRadius: '10px',
                    cursor: 'pointer',
                    backgroundColor: isSelected ? 'var(--bg-card-hover)' : 'var(--bg-card)',
                    border: `1px solid ${isSelected ? meta.color : 'var(--border-subtle)'}`,
                    borderLeft: `3px solid ${meta.color}`,
                    transition: 'all 0.15s ease',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px' }}>
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        color: meta.color,
                        backgroundColor: meta.bg,
                        padding: '2px 7px',
                        borderRadius: '6px',
                        letterSpacing: '0.02em',
                      }}
                    >
                      {meta.label}
                    </span>
                    <span className="mono" style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                      {formatTime(alert.timestamp)}
                    </span>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', marginBottom: '5px' }}>
                    <span className="mono" style={{ fontWeight: 600, color: '#f1f5f9' }}>
                      {alert.vessel_id}
                    </span>
                    <span style={{ fontSize: '11px', color: 'var(--text-secondary)', maxWidth: '170px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {alert.zone || 'Maritime Sector'}
                    </span>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                    <div style={{ flexGrow: 1, height: '4px', background: 'rgba(255,255,255,0.08)', borderRadius: '999px', overflow: 'hidden' }}>
                      <div style={{ width: `${confPct}%`, height: '100%', backgroundColor: meta.color }} />
                    </div>
                    <span className="mono" style={{ fontSize: '11px', color: '#cbd5e1' }}>
                      {confPct}%
                    </span>
                    {isCorroborated && (
                      <span
                        className="mono"
                        style={{
                          fontSize: '10px',
                          fontWeight: 700,
                          color: '#34d399',
                          backgroundColor: 'rgba(16, 185, 129, 0.16)',
                          border: '1px solid rgba(16, 185, 129, 0.35)',
                          padding: '1px 6px',
                          borderRadius: '4px',
                          textTransform: 'uppercase',
                        }}
                      >
                        ✓ {alert.corroboration.source}
                      </span>
                    )}
                  </div>
                </div>

                {isSelected && (
                  <AlertDetail alert={alert} meta={meta} onFocusAlert={onFocusAlert} />
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
