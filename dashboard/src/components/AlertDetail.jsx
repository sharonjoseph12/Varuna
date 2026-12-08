import { useState } from 'react';
import { translateReasoning } from '../utils/reasoningTrace';
import { exportLeadPackage } from '../utils/exportLead';

export default function AlertDetail({ alert, meta, onFocusAlert }) {
  const [showRaw, setShowRaw] = useState(false);
  const reasoningText = translateReasoning(alert.reasoning_trace, alert.evidence, alert);
  const ev = alert.evidence || {};
  const corrStatus = alert.corroboration?.status || 'none';
  const isCorroborated = corrStatus === 'corroborated';
  const isStub = Boolean(ev.stub);

  return (
    <div
      style={{
        marginTop: '6px',
        padding: '12px',
        backgroundColor: 'rgba(6, 13, 24, 0.85)',
        borderRadius: '10px',
        border: '1px solid var(--border-subtle)',
        borderLeft: `3px solid ${meta.color}`,
        fontSize: '12px',
      }}
    >
      {/* Human-Readable Reasoning Trace */}
      <div style={{ marginBottom: '10px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
          <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#cbd5e1' }}>
            Reasoning Trace
          </span>
          <button
            onClick={(e) => {
              e.stopPropagation();
              setShowRaw((v) => !v);
            }}
            style={{
              fontSize: '10px',
              color: '#38bdf8',
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              textDecoration: 'underline',
            }}
          >
            {showRaw ? 'Hide Raw' : 'Raw Trace'}
          </button>
        </div>
        <p style={{ color: '#e2e8f0', lineHeight: 1.55 }}>{reasoningText}</p>
        {showRaw && (
          <pre
            className="mono"
            style={{
              marginTop: '8px',
              padding: '8px',
              borderRadius: '6px',
              background: 'rgba(0,0,0,0.45)',
              fontSize: '10px',
              color: '#94a3b8',
              overflowX: 'auto',
            }}
          >
            {JSON.stringify(alert.reasoning_trace, null, 2)}
          </pre>
        )}
      </div>

      {/* Evidence Telemetry Badges */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, 1fr)',
          gap: '6px',
          marginBottom: '10px',
        }}
      >
        <div style={{ padding: '6px 8px', borderRadius: '6px', background: 'rgba(255,255,255,0.04)' }}>
          <div style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Coordinates</div>
          <div className="mono" style={{ fontSize: '11px', color: '#f1f5f9' }}>
            {alert.position?.lat?.toFixed(4)}, {alert.position?.lon?.toFixed(4)}
          </div>
        </div>
        <div style={{ padding: '6px 8px', borderRadius: '6px', background: 'rgba(255,255,255,0.04)' }}>
          <div style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Zone</div>
          <div style={{ fontSize: '11px', color: '#f1f5f9', fontWeight: 500 }}>{alert.zone || 'Open Ocean'}</div>
        </div>

        {ev.silence_duration_s !== undefined && (
          <div style={{ padding: '6px 8px', borderRadius: '6px', background: 'rgba(245, 158, 11, 0.08)' }}>
            <div style={{ fontSize: '10px', color: '#fbbf24' }}>Silence Window</div>
            <div className="mono" style={{ fontSize: '11px', color: '#f1f5f9' }}>{ev.silence_duration_s}s</div>
          </div>
        )}

        {ev.boundary_proximity_km !== undefined && (
          <div style={{ padding: '6px 8px', borderRadius: '6px', background: 'rgba(245, 158, 11, 0.08)' }}>
            <div style={{ fontSize: '10px', color: '#fbbf24' }}>Edge Distance</div>
            <div className="mono" style={{ fontSize: '11px', color: '#f1f5f9' }}>{ev.boundary_proximity_km} km</div>
          </div>
        )}

        {ev.distance_km !== undefined && (
          <div style={{ padding: '6px 8px', borderRadius: '6px', background: 'rgba(239, 68, 68, 0.1)' }}>
            <div style={{ fontSize: '10px', color: '#fca5a5' }}>Separation vs Max</div>
            <div className="mono" style={{ fontSize: '11px', color: '#f1f5f9' }}>
              {ev.distance_km} / {ev.max_possible_km} km
            </div>
          </div>
        )}

        {ev.conflicting_vessel_id && (
          <div style={{ padding: '6px 8px', borderRadius: '6px', background: 'rgba(239, 68, 68, 0.1)' }}>
            <div style={{ fontSize: '10px', color: '#fca5a5' }}>Conflicting Vessel</div>
            <div className="mono" style={{ fontSize: '11px', color: '#f1f5f9' }}>{ev.conflicting_vessel_id}</div>
          </div>
        )}

        {ev.plausibility_score !== undefined && (
          <div style={{ padding: '6px 8px', borderRadius: '6px', background: 'rgba(56, 189, 248, 0.1)' }}>
            <div style={{ fontSize: '10px', color: '#7dd3fc' }}>Reappearance Plausibility</div>
            <div className="mono" style={{ fontSize: '11px', color: '#f1f5f9' }}>
              {Math.round(ev.plausibility_score * 100)}%
              {ev.kinematic_anomaly ? ' · JUMP' : ''}
              {ev.suspected_zone_crossing ? ' · CROSSED' : ''}
            </div>
          </div>
        )}

        {ev.loiter_duration_s !== undefined && (
          <div style={{ padding: '6px 8px', borderRadius: '6px', background: 'rgba(192, 132, 252, 0.1)' }}>
            <div style={{ fontSize: '10px', color: '#d8b4fe' }}>Loiter Radius / Dur</div>
            <div className="mono" style={{ fontSize: '11px', color: '#f1f5f9' }}>
              {ev.loiter_radius_m}m · {ev.loiter_duration_s}s
            </div>
          </div>
        )}
      </div>

      {/* Fusion Trust/Intent Scores if present */}
      {(ev.trust_score !== undefined || ev.intent_score !== undefined) && (
        <div
          style={{
            marginBottom: '10px',
            padding: '8px 10px',
            borderRadius: '8px',
            backgroundColor: 'rgba(255, 255, 255, 0.04)',
            border: '1px solid var(--border-subtle)',
            display: 'flex',
            justifyContent: 'space-between',
          }}
        >
          {ev.trust_score !== undefined && (
            <span>
              Trust:{' '}
              <strong className="mono" style={{ color: ev.trust_score < 0.5 ? '#ef4444' : '#34d399' }}>
                {Math.round(ev.trust_score * 100)}%
              </strong>
            </span>
          )}
          {ev.intent_score !== undefined && (
            <span>
              Intent Risk:{' '}
              <strong className="mono" style={{ color: ev.intent_score > 0.8 ? '#ef4444' : '#fbbf24' }}>
                {Math.round(ev.intent_score * 100)}%
              </strong>
            </span>
          )}
        </div>
      )}

      {alert.recommended_action && (
        <div
          style={{
            marginBottom: '10px',
            padding: '8px 10px',
            backgroundColor: 'rgba(245, 158, 11, 0.1)',
            border: '1px solid rgba(245, 158, 11, 0.3)',
            borderRadius: '8px',
          }}
        >
          <div style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', color: '#fbbf24', marginBottom: '2px' }}>
            Recommended Action
          </div>
          <div style={{ color: '#f8fafc' }}>{alert.recommended_action}</div>
        </div>
      )}

      {/* Corroboration Status */}
      <div
        style={{
          marginBottom: '10px',
          padding: '8px 10px',
          borderRadius: '8px',
          background: isCorroborated ? 'rgba(16, 185, 129, 0.1)' : 'rgba(255, 255, 255, 0.03)',
          border: `1px solid ${isCorroborated ? 'rgba(16, 185, 129, 0.35)' : 'var(--border-subtle)'}`,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ color: 'var(--text-secondary)', fontSize: '11px' }}>Corroboration</span>
          {isCorroborated ? (
            <span className="mono" style={{ color: '#34d399', fontWeight: 700, fontSize: '11px' }}>
              CORROBORATED · {(alert.corroboration.source || 'SAR').toUpperCase()}
              {isStub ? ' (STUB)' : ''}
            </span>
          ) : (
            <span style={{ color: 'var(--text-muted)', fontSize: '11px' }}>No corroboration available</span>
          )}
        </div>
        {isCorroborated && ev.tile_id && (
          <div className="mono" style={{ marginTop: '4px', fontSize: '10px', color: '#94a3b8' }}>
            Tile: {ev.tile_id} · Det Conf: {Math.round((ev.detection_confidence || 0.85) * 100)}%
          </div>
        )}
      </div>

      {/* Actions */}
      <div style={{ display: 'flex', gap: '8px' }}>
        {onFocusAlert && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onFocusAlert(alert);
            }}
            style={{
              padding: '7px 10px',
              backgroundColor: 'rgba(56, 189, 248, 0.14)',
              border: '1px solid rgba(56, 189, 248, 0.35)',
              color: '#7dd3fc',
              borderRadius: '8px',
              cursor: 'pointer',
              fontSize: '11px',
              fontWeight: 600,
            }}
          >
            Locate
          </button>
        )}
        <button
          onClick={(e) => {
            e.stopPropagation();
            exportLeadPackage(alert);
          }}
          style={{
            flexGrow: 1,
            padding: '7px 10px',
            backgroundColor: 'rgba(255, 255, 255, 0.08)',
            border: '1px solid rgba(255, 255, 255, 0.18)',
            color: '#f8fafc',
            borderRadius: '8px',
            cursor: 'pointer',
            fontSize: '11px',
            fontWeight: 600,
          }}
        >
          Export Lead Package (JSON)
        </button>
      </div>
      <div style={{ marginTop: '5px', fontSize: '10px', color: 'var(--text-muted)', textAlign: 'center' }}>
        Watermark: &ldquo;investigative lead — not legal evidence&rdquo;
      </div>
    </div>
  );
}
