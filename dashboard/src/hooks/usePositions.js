import { useEffect, useRef, useState, useCallback } from 'react';
import { useWebSocket } from './useWebSocket';

const MAX_TRACK_POINTS = 32;

export function usePositions(url) {
  const { status, messageHandlerRef } = useWebSocket(url);
  const positionsMap = useRef(new Map());
  const tracksMap = useRef(new Map());
  const dirtyRef = useRef(false);

  const [geoJson, setGeoJson] = useState({
    type: 'FeatureCollection',
    features: [],
  });
  const [vesselCount, setVesselCount] = useState(0);

  useEffect(() => {
    messageHandlerRef.current = (event) => {
      try {
        const parsed = JSON.parse(event.data);
        const batch = Array.isArray(parsed) ? parsed : [parsed];
        for (const data of batch) {
          if (!data || !data.vessel_id || data.lat === undefined || data.lon === undefined) {
            continue;
          }
          positionsMap.current.set(data.vessel_id, data);

          let track = tracksMap.current.get(data.vessel_id);
          if (!track) {
            track = [];
            tracksMap.current.set(data.vessel_id, track);
          }
          const last = track[track.length - 1];
          if (!last || Math.abs(last[0] - data.lon) > 0.0002 || Math.abs(last[1] - data.lat) > 0.0002) {
            track.push([data.lon, data.lat]);
            if (track.length > MAX_TRACK_POINTS) {
              track.shift();
            }
          }
        }
        dirtyRef.current = true;
      } catch {
        // Ignore malformed frame
      }
    };
  }, [messageHandlerRef]);

  useEffect(() => {
    let animationFrameId;
    let lastFlush = 0;

    function flush(ts) {
      if (dirtyRef.current && ts - lastFlush >= 30) {
        dirtyRef.current = false;
        lastFlush = ts;
        const features = [];
        for (const pos of positionsMap.current.values()) {
          features.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [pos.lon, pos.lat] },
            properties: {
              vessel_id: pos.vessel_id,
              mmsi: pos.mmsi || '',
              lat: pos.lat,
              lon: pos.lon,
              heading: pos.heading ?? 0,
              speed_knots: pos.speed_knots ?? 0,
              trust_score: pos.trust_score ?? 1.0,
              status: pos.status || 'Verified',
              is_dark: Boolean(pos.is_dark),
              intent_score: pos.intent_score ?? 0,
              priority: pos.priority || 'NORMAL',
              case_label: pos.case_label || '',
              action: pos.action || '',
              timestamp_ms: pos.timestamp_ms ?? 0,
            },
          });
        }

        setGeoJson({
          type: 'FeatureCollection',
          features,
        });
        setVesselCount(features.length);
      }

      animationFrameId = requestAnimationFrame(flush);
    }

    animationFrameId = requestAnimationFrame(flush);
    return () => cancelAnimationFrame(animationFrameId);
  }, []);

  const getTrack = useCallback((vesselId) => {
    return tracksMap.current.get(vesselId) || [];
  }, []);

  return { status, geoJson, vesselCount, getTrack };
}
