import { useState, useEffect, useCallback } from 'react';
import { useWebSocket } from './useWebSocket';

export function useAlerts(wsUrl, snapshotUrl) {
  const { status, messageHandlerRef } = useWebSocket(wsUrl);
  const [alerts, setAlerts] = useState([]);
  const [droppedCount, setDroppedCount] = useState(0);
  const [corroboratedNotice, setCorroboratedNotice] = useState(null);

  const syncSnapshot = useCallback(async () => {
    if (!snapshotUrl) return;
    try {
      const res = await fetch(snapshotUrl);
      if (!res.ok) return;
      const list = await res.json();
      if (Array.isArray(list) && list.length > 0) {
        setAlerts((prev) => {
          const byId = new Map();
          for (const a of list) byId.set(a.alert_id, a);
          for (const a of prev) {
            if (!byId.has(a.alert_id)) byId.set(a.alert_id, a);
          }
          return Array.from(byId.values())
            .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
            .slice(0, 100);
        });
      }
    } catch {
      // ignore snapshot failure when offline
    }
  }, [snapshotUrl]);

  useEffect(() => {
    if (status === 'CONNECTED') {
      syncSnapshot();
    }
  }, [status, syncSnapshot]);

  useEffect(() => {
    messageHandlerRef.current = (event) => {
      try {
        const data = JSON.parse(event.data);

        if (data.type === 'alerts_dropped') {
          setDroppedCount((prev) => prev + (data.count || 0));
          syncSnapshot();
          return;
        }

        setAlerts((prev) => {
          const existingIdx = prev.findIndex((a) => a.alert_id === data.alert_id);
          if (existingIdx !== -1) {
            const wasCorroborated = prev[existingIdx]?.corroboration?.status === 'corroborated';
            const nowCorroborated = data?.corroboration?.status === 'corroborated';
            if (!wasCorroborated && nowCorroborated) {
              setCorroboratedNotice({
                alertId: data.alert_id,
                vesselId: data.vessel_id,
                source: data.corroboration.source || 'SAR',
                ts: Date.now(),
              });
            }
            const next = [...prev];
            next[existingIdx] = data;
            return next;
          }
          const next = [data, ...prev];
          if (next.length > 100) next.length = 100;
          return next;
        });
      } catch {
        // Ignore malformed alert payload
      }
    };
  }, [messageHandlerRef, syncSnapshot]);

  return { status, alerts, droppedCount, corroboratedNotice };
}
