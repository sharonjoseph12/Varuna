import { useState, useEffect } from 'react';

export function useMetrics(url) {
  const [metrics, setMetrics] = useState({
    throughput_per_sec: 0,
    p50_latency_ms: 0,
    p95_latency_ms: 0,
    p99_latency_ms: 0,
    total_processed: 0,
    total_alerts: 0,
    active_vessels: 0,
    online: false,
    history: [],
  });

  useEffect(() => {
    let isMounted = true;

    async function fetchMetrics() {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error('metrics fetch failed');
        const data = await res.json();
        if (!isMounted) return;

        const mappedData = {
          throughput_per_sec: Math.round(data.throughput_msgs_sec ?? data.throughput_per_sec ?? 0),
          p50_latency_ms: Number((data.latency_p50_ms ?? data.p50_latency_ms ?? 0).toFixed(2)),
          p95_latency_ms: Number((data.latency_p95_ms ?? data.p95_latency_ms ?? 0).toFixed(2)),
          p99_latency_ms: Number((data.latency_p99_ms ?? data.p99_latency_ms ?? 0).toFixed(2)),
          total_processed: data.total_processed ?? 0,
          total_alerts: data.total_alerts ?? 0,
          active_vessels: data.active_vessels ?? 0,
        };

        setMetrics((prev) => {
          const newHistory = [...prev.history, mappedData];
          if (newHistory.length > 60) newHistory.shift();
          return {
            ...mappedData,
            online: true,
            history: newHistory,
          };
        });
      } catch {
        if (!isMounted) return;
        setMetrics((prev) => ({ ...prev, online: false }));
      }
    }

    fetchMetrics();
    const intervalId = setInterval(fetchMetrics, 1000);
    return () => {
      isMounted = false;
      clearInterval(intervalId);
    };
  }, [url]);

  return metrics;
}
