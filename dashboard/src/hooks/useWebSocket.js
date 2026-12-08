import { useState, useEffect, useRef } from 'react';

export function useWebSocket(url) {
  const [status, setStatus] = useState('CONNECTING');
  const wsRef = useRef(null);
  const backoffRef = useRef(1000);
  const hasConnectedOnce = useRef(false);
  const messageHandlerRef = useRef(null);

  useEffect(() => {
    let timeoutId;
    let isActive = true;

    function connect() {
      if (!isActive) return;

      setStatus(hasConnectedOnce.current ? 'RECONNECTING' : 'CONNECTING');
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!isActive) {
          ws.close();
          return;
        }
        hasConnectedOnce.current = true;
        backoffRef.current = 1000;
        setStatus('CONNECTED');
      };

      ws.onmessage = (event) => {
        if (messageHandlerRef.current) {
          messageHandlerRef.current(event);
        }
      };

      ws.onerror = () => {
        // Error will be followed by onclose
      };

      ws.onclose = () => {
        if (!isActive) return;
        setStatus(hasConnectedOnce.current ? 'RECONNECTING' : 'DISCONNECTED');
        timeoutId = setTimeout(connect, backoffRef.current);
        backoffRef.current = Math.min(backoffRef.current * 1.5, 10000);
      };
    }

    connect();

    return () => {
      isActive = false;
      clearTimeout(timeoutId);
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
      }
    };
  }, [url]);

  return { status, wsRef, messageHandlerRef };
}
