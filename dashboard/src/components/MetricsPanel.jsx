import { Line } from 'react-chartjs-2';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Filler,
  Tooltip,
  Legend,
} from 'chart.js';

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Filler,
  Tooltip,
  Legend
);

export default function MetricsPanel({ metrics, liveVesselCount }) {
  const slaPass = metrics.throughput_per_sec >= 50000;
  const latencyPass = metrics.p99_latency_ms < 50;

  const chartData = {
    labels: metrics.history.map((_, i) => i),
    datasets: [
      {
        label: 'p99 (ms)',
        data: metrics.history.map((m) => m.p99_latency_ms),
        borderColor: '#fb7185',
        backgroundColor: 'rgba(251, 113, 133, 0.14)',
        borderWidth: 2,
        fill: true,
        tension: 0.35,
        pointRadius: 0,
      },
      {
        label: 'p50 (ms)',
        data: metrics.history.map((m) => m.p50_latency_ms),
        borderColor: '#38bdf8',
        backgroundColor: 'rgba(56, 189, 248, 0.12)',
        borderWidth: 2,
        fill: true,
        tension: 0.35,
        pointRadius: 0,
      },
      {
        label: '50ms SLA',
        data: metrics.history.map(() => 50),
        borderColor: 'rgba(245, 158, 11, 0.55)',
        borderWidth: 1,
        borderDash: [4, 4],
        fill: false,
        pointRadius: 0,
      },
    ],
  };

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: {
        position: 'bottom',
        labels: {
          color: '#94a3b8',
          boxWidth: 10,
          boxHeight: 2,
          padding: 10,
          font: { size: 10, family: "'JetBrains Mono', monospace" },
        },
      },
      tooltip: {
        backgroundColor: 'rgba(8, 17, 32, 0.95)',
        borderColor: 'rgba(56, 189, 248, 0.3)',
        borderWidth: 1,
      },
    },
    scales: {
      x: { display: false },
      y: {
        beginAtZero: true,
        suggestedMax: 55,
        grid: { color: 'rgba(148, 163, 184, 0.08)' },
        ticks: {
          color: '#64748b',
          font: { size: 10, family: "'JetBrains Mono', monospace" },
        },
      },
    },
  };

  return (
    <div className="glass-panel" style={{ padding: '14px 16px' }}>
      {/* Header + Throughput */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
        <span style={{ fontSize: '11px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-secondary)' }}>
          Ingestion Throughput
        </span>
        <span
          className="mono"
          style={{
            fontSize: '10px',
            fontWeight: 700,
            padding: '2px 7px',
            borderRadius: '999px',
            backgroundColor: slaPass ? 'rgba(16, 185, 129, 0.16)' : 'rgba(245, 158, 11, 0.16)',
            color: slaPass ? '#34d399' : '#fbbf24',
            border: `1px solid ${slaPass ? 'rgba(16, 185, 129, 0.35)' : 'rgba(245, 158, 11, 0.35)'}`,
          }}
        >
          {slaPass ? '≥50K SLA OK' : metrics.online ? 'WARMING UP' : 'OFFLINE'}
        </span>
      </div>

      <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', marginBottom: '10px' }}>
        <span className="mono" style={{ fontSize: '30px', fontWeight: 700, letterSpacing: '-0.02em', color: '#f8fafc' }}>
          {metrics.throughput_per_sec.toLocaleString()}
        </span>
        <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>msgs/sec</span>
      </div>

      {/* Sub-counters */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: '8px',
          marginBottom: '12px',
          padding: '8px 10px',
          borderRadius: '8px',
          background: 'rgba(6, 13, 24, 0.55)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div>
          <div style={{ fontSize: '10px', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Processed</div>
          <div className="mono" style={{ fontSize: '12px', fontWeight: 600, color: '#e2e8f0' }}>
            {metrics.total_processed >= 1_000_000
              ? `${(metrics.total_processed / 1_000_000).toFixed(2)}M`
              : metrics.total_processed.toLocaleString()}
          </div>
        </div>
        <div>
          <div style={{ fontSize: '10px', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Vessels</div>
          <div className="mono" style={{ fontSize: '12px', fontWeight: 600, color: '#38bdf8' }}>
            {metrics.active_vessels || liveVesselCount || 0}
          </div>
        </div>
        <div>
          <div style={{ fontSize: '10px', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Alerts</div>
          <div className="mono" style={{ fontSize: '12px', fontWeight: 600, color: '#fbbf24' }}>
            {metrics.total_alerts}
          </div>
        </div>
      </div>

      {/* Latency Numeric Readouts */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
        <span style={{ fontSize: '11px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-secondary)' }}>
          End-to-End Latency
        </span>
        <span className="mono" style={{ fontSize: '10px', color: latencyPass ? '#34d399' : '#fb7185' }}>
          {latencyPass ? 'p99 < 50ms' : 'p99 > 50ms'}
        </span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', marginBottom: '10px' }}>
        <div style={{ padding: '6px 8px', borderRadius: '8px', background: 'rgba(56, 189, 248, 0.08)', border: '1px solid rgba(56, 189, 248, 0.2)' }}>
          <div style={{ fontSize: '10px', color: '#7dd3fc' }}>p50</div>
          <div className="mono" style={{ fontSize: '14px', fontWeight: 700, color: '#f8fafc' }}>
            {metrics.p50_latency_ms} <span style={{ fontSize: '10px', fontWeight: 400, color: 'var(--text-secondary)' }}>ms</span>
          </div>
        </div>
        <div style={{ padding: '6px 8px', borderRadius: '8px', background: 'rgba(148, 163, 184, 0.08)', border: '1px solid var(--border-subtle)' }}>
          <div style={{ fontSize: '10px', color: '#cbd5e1' }}>p95</div>
          <div className="mono" style={{ fontSize: '14px', fontWeight: 700, color: '#f8fafc' }}>
            {metrics.p95_latency_ms} <span style={{ fontSize: '10px', fontWeight: 400, color: 'var(--text-secondary)' }}>ms</span>
          </div>
        </div>
        <div
          style={{
            padding: '6px 8px',
            borderRadius: '8px',
            background: latencyPass ? 'rgba(251, 113, 133, 0.08)' : 'rgba(239, 68, 68, 0.2)',
            border: '1px solid rgba(251, 113, 133, 0.3)',
          }}
        >
          <div style={{ fontSize: '10px', color: '#fda4af' }}>p99</div>
          <div className="mono" style={{ fontSize: '14px', fontWeight: 700, color: '#f8fafc' }}>
            {metrics.p99_latency_ms} <span style={{ fontSize: '10px', fontWeight: 400, color: 'var(--text-secondary)' }}>ms</span>
          </div>
        </div>
      </div>

      {/* Latency Trend Chart */}
      <div style={{ height: '120px' }}>
        <Line data={chartData} options={chartOptions} />
      </div>
    </div>
  );
}
