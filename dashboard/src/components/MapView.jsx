import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import { zones as defaultZones, styleZonesGeoJson } from '../utils/zones';

const EARTH_RADIUS_KM = 6371.0;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function toDeg(rad) {
  return (rad * 180) / Math.PI;
}

function projectPoint(lat, lon, bearingDeg, distanceKm) {
  const delta = distanceKm / EARTH_RADIUS_KM;
  const theta = toRad(bearingDeg);
  const phi1 = toRad(lat);
  const lambda1 = toRad(lon);

  const phi2 = Math.asin(
    Math.sin(phi1) * Math.cos(delta) + Math.cos(phi1) * Math.sin(delta) * Math.cos(theta)
  );
  const lambda2 =
    lambda1 +
    Math.atan2(
      Math.sin(theta) * Math.sin(delta) * Math.cos(phi1),
      Math.cos(delta) - Math.sin(phi1) * Math.sin(phi2)
    );

  return [toDeg(lambda2), toDeg(phi2)]; // [lon, lat]
}

function buildReentryCone(lat, lon, headingDeg, radiusKm, spreadDeg = 25) {
  const pts = [[lon, lat]];
  const steps = 16;
  const startAngle = headingDeg - spreadDeg;
  const endAngle = headingDeg + spreadDeg;
  for (let i = 0; i <= steps; i++) {
    const angle = startAngle + ((endAngle - startAngle) * i) / steps;
    pts.push(projectPoint(lat, lon, angle, radiusKm));
  }
  pts.push([lon, lat]);
  return {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [pts],
    },
    properties: {},
  };
}

function createVesselArrowImage() {
  const size = 36;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(size / 2, 3); // Bow (pointing North = 0 deg)
  ctx.lineTo(size - 7, size - 6); // Starboard stern
  ctx.lineTo(size / 2, size - 12); // Center notch
  ctx.lineTo(7, size - 6); // Port stern
  ctx.closePath();
  ctx.fill();

  return ctx.getImageData(0, 0, size, size);
}

const FALLBACK_STYLE = {
  version: 8,
  sources: {},
  layers: [
    {
      id: 'ocean-bg',
      type: 'background',
      paint: { 'background-color': '#060e1c' },
    },
  ],
};

export default function MapView({
  positionsGeoJson,
  zonesGeoJson,
  alerts,
  selectedAlertId,
  selectedVesselId,
  onSelectVessel,
  flyToTarget,
  layerVisibility,
  getTrack,
}) {
  const mapContainer = useRef(null);
  const map = useRef(null);
  const popupRef = useRef(null);
  const layersReady = useRef(false);
  const latestPositionsRef = useRef(positionsGeoJson);
  const latestZonesRef = useRef(zonesGeoJson || defaultZones);
  const onSelectVesselRef = useRef(onSelectVessel);

  latestPositionsRef.current = positionsGeoJson;
  latestZonesRef.current = zonesGeoJson || defaultZones;
  onSelectVesselRef.current = onSelectVessel;

  useEffect(() => {
    if (map.current) return;

    const m = new maplibregl.Map({
      container: mapContainer.current,
      style: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
      center: [92.0, 9.5], // Bay of Bengal & Strait of Malacca primary theatre
      zoom: 4.3,
      attributionControl: false,
      interactive: true,
    });
    map.current = m;

    m.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-left');

    let fallbackApplied = false;
    m.on('error', (e) => {
      if (!fallbackApplied && e?.error?.message && !layersReady.current) {
        fallbackApplied = true;
        m.setStyle(FALLBACK_STYLE);
      }
    });

    function setupLayers() {
      if (layersReady.current && m.getSource('vessels')) return;

      if (!m.hasImage('vessel-arrow')) {
        m.addImage('vessel-arrow', createVesselArrowImage(), { sdf: true });
      }

      // 1. Maritime Enforcement Zones (8 polygons)
      const styledZones = styleZonesGeoJson(latestZonesRef.current);
      if (!m.getSource('zones')) {
        m.addSource('zones', { type: 'geojson', data: styledZones });
      }

      m.addLayer({
        id: 'zones-fill',
        type: 'fill',
        source: 'zones',
        paint: {
          'fill-color': ['get', 'fill_color'],
          'fill-opacity': 0.85,
        },
      });

      m.addLayer({
        id: 'zones-outline',
        type: 'line',
        source: 'zones',
        paint: {
          'line-color': ['get', 'stroke_color'],
          'line-width': [
            'case',
            ['==', ['get', 'zone_type'], 'coastal'],
            2.2,
            1.6,
          ],
          'line-opacity': 0.85,
        },
      });

      m.addLayer({
        id: 'zones-labels',
        type: 'symbol',
        source: 'zones',
        layout: {
          'text-field': ['concat', ['get', 'name'], '\n', ['upcase', ['get', 'zone_type']]],
          'text-size': 11,
          'text-letter-spacing': 0.06,
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': '#cbd5e1',
          'text-halo-color': 'rgba(6, 13, 24, 0.9)',
          'text-halo-width': 1.5,
        },
      });

      // 2. Re-entry Cone Polygon (translucent sector for suspected_dark_transit)
      m.addSource('alert-cone', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      m.addLayer({
        id: 'alert-cone-fill',
        type: 'fill',
        source: 'alert-cone',
        paint: {
          'fill-color': '#f59e0b',
          'fill-opacity': 0.22,
        },
      });

      m.addLayer({
        id: 'alert-cone-outline',
        type: 'line',
        source: 'alert-cone',
        paint: {
          'line-color': '#fbbf24',
          'line-width': 1.5,
          'line-dasharray': [3, 3],
          'line-opacity': 0.85,
        },
      });

      // 3. Historical Vessel Track (solid line up to alert)
      m.addSource('alert-track', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      m.addLayer({
        id: 'alert-track-layer',
        type: 'line',
        source: 'alert-track',
        paint: {
          'line-color': '#38bdf8',
          'line-width': 2.5,
          'line-opacity': 0.9,
        },
      });

      // 4. Dotted Projected Path during silence (NEVER solid)
      m.addSource('alert-path', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      m.addLayer({
        id: 'alert-path-layer',
        type: 'line',
        source: 'alert-path',
        paint: {
          'line-color': '#fbbf24',
          'line-width': 3,
          'line-dasharray': [1.5, 2],
        },
      });

      // 5. Identity Conflict Pair (two positions + dashed red connector)
      m.addSource('identity-conflict-line', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      m.addLayer({
        id: 'identity-conflict-line-layer',
        type: 'line',
        source: 'identity-conflict-line',
        paint: {
          'line-color': '#ef4444',
          'line-width': 2.2,
          'line-dasharray': [4, 3],
        },
      });

      m.addSource('identity-conflict', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      m.addLayer({
        id: 'identity-conflict-layer',
        type: 'circle',
        source: 'identity-conflict',
        paint: {
          'circle-radius': 8,
          'circle-color': '#ef4444',
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#ffffff',
        },
      });

      // 6. Live Vessels (oriented chevron icons + radar pulse halo)
      m.addSource('vessels', {
        type: 'geojson',
        data: latestPositionsRef.current || { type: 'FeatureCollection', features: [] },
      });

      m.addLayer({
        id: 'vessels-pulse-layer',
        type: 'circle',
        source: 'vessels',
        filter: [
          'any',
          ['<', ['get', 'trust_score'], 0.5],
          ['==', ['get', 'is_dark'], true],
          ['==', ['get', 'vessel_id'], 'V-JITTER-LIVE'],
        ],
        paint: {
          'circle-radius': 12,
          'circle-color': [
            'case',
            ['==', ['get', 'vessel_id'], 'V-JITTER-LIVE'], '#fb7185',
            ['<', ['get', 'trust_score'], 0.5], '#ef4444',
            '#f59e0b',
          ],
          'circle-opacity': 0.3,
          'circle-pitch-alignment': 'map',
        },
      });

      m.addLayer({
        id: 'vessels-layer',
        type: 'symbol',
        source: 'vessels',
        layout: {
          'icon-image': 'vessel-arrow',
          'icon-size': [
            'case',
            ['==', ['get', 'vessel_id'], 'V-JITTER-LIVE'], 0.85,
            ['<', ['get', 'trust_score'], 0.5], 0.72,
            0.55,
          ],
          'icon-rotate': ['get', 'heading'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
        paint: {
          'icon-color': [
            'case',
            ['==', ['get', 'vessel_id'], 'V-JITTER-LIVE'], '#fb7185',
            ['<', ['get', 'trust_score'], 0.5], '#ef4444',
            ['==', ['get', 'is_dark'], true], '#f59e0b',
            ['<=', ['get', 'trust_score'], 0.8], '#f59e0b',
            '#38bdf8',
          ],
          'icon-opacity': [
            'case',
            ['==', ['get', 'is_dark'], true], 0.55,
            0.95,
          ],
        },
      });

      // Hover & Click Interactions
      const popup = new maplibregl.Popup({
        closeButton: false,
        closeOnClick: false,
        offset: 12,
      });
      popupRef.current = popup;

      m.on('mouseenter', 'vessels-layer', (e) => {
        m.getCanvas().style.cursor = 'pointer';
        const feat = e.features?.[0];
        if (!feat) return;
        const p = feat.properties;
        const coords = feat.geometry.coordinates.slice();
        popup
          .setLngLat(coords)
          .setHTML(
            `<div style="font-weight:700;color:#38bdf8;margin-bottom:3px;">${p.vessel_id}</div>
             <div style="color:#94a3b8;font-size:11px;line-height:1.5;">
               MMSI: <span style="color:#f1f5f9">${p.mmsi || 'N/A'}</span><br/>
               SOG: <span style="color:#f1f5f9">${Number(p.speed_knots).toFixed(1)} kn</span> · HDG: <span style="color:#f1f5f9">${Math.round(p.heading)}°</span><br/>
               Trust: <span style="color:${p.trust_score < 0.5 ? '#ef4444' : '#10b981'}">${Math.round((p.trust_score ?? 1) * 100)}%</span> (${p.status})
             </div>`
          )
          .addTo(m);
      });

      m.on('mouseleave', 'vessels-layer', () => {
        m.getCanvas().style.cursor = '';
        popup.remove();
      });

      m.on('click', 'vessels-layer', (e) => {
        const feat = e.features?.[0];
        if (feat && onSelectVesselRef.current) {
          onSelectVesselRef.current(feat.properties);
        }
      });

      m.on('click', 'zones-fill', (e) => {
        // Don't hijack if a vessel was clicked directly on top
        const vFeats = m.queryRenderedFeatures(e.point, { layers: ['vessels-layer'] });
        if (vFeats.length > 0) return;
        const feat = e.features?.[0];
        if (!feat) return;
        const p = feat.properties;
        new maplibregl.Popup({ closeButton: true, offset: 8 })
          .setLngLat(e.lngLat)
          .setHTML(
            `<div style="font-weight:700;color:${p.stroke_color};margin-bottom:4px;">${p.name}</div>
             <div style="color:#94a3b8;font-size:11px;line-height:1.5;">
               Tier: <span style="color:#f1f5f9;text-transform:uppercase">${p.zone_type}</span><br/>
               Silence Tolerance: <span style="color:#f1f5f9">${p.silence_tolerance_s}s</span><br/>
               Boundary Buffer: <span style="color:#f1f5f9">${p.boundary_buffer_km} km</span>
             </div>`
          )
          .addTo(m);
      });

      layersReady.current = true;
    }

    m.on('style.load', setupLayers);
    m.on('load', setupLayers);

    return () => {
      m.remove();
      map.current = null;
      layersReady.current = false;
    };
  }, []);

  // Update zones GeoJSON if fetched dynamically
  useEffect(() => {
    if (!map.current || !layersReady.current) return;
    const src = map.current.getSource('zones');
    if (src && zonesGeoJson) {
      src.setData(styleZonesGeoJson(zonesGeoJson));
    }
  }, [zonesGeoJson]);

  // Update vessels on rAF flush
  useEffect(() => {
    if (!map.current || !layersReady.current) return;
    const src = map.current.getSource('vessels');
    if (src) {
      src.setData(positionsGeoJson);
    }
  }, [positionsGeoJson]);

  // Layer visibility toggles
  useEffect(() => {
    if (!map.current || !layersReady.current || !layerVisibility) return;
    const m = map.current;
    const setVis = (id, vis) => {
      if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', vis ? 'visible' : 'none');
    };
    setVis('zones-fill', layerVisibility.zones);
    setVis('zones-outline', layerVisibility.zones);
    setVis('zones-labels', layerVisibility.zones && layerVisibility.labels);
    setVis('alert-track-layer', layerVisibility.tracks);
    setVis('alert-path-layer', layerVisibility.tracks);
    setVis('alert-cone-fill', layerVisibility.cones);
    setVis('alert-cone-outline', layerVisibility.cones);
  }, [layerVisibility]);

  // Smooth pulse animation on dark/spoofed vessels
  useEffect(() => {
    let animationId;
    const animateMarker = (timestamp) => {
      if (map.current && layersReady.current && map.current.getLayer('vessels-pulse-layer')) {
        const phase = (Math.sin(timestamp / 280) + 1) / 2;
        map.current.setPaintProperty('vessels-pulse-layer', 'circle-radius', 10 + phase * 10);
        map.current.setPaintProperty('vessels-pulse-layer', 'circle-opacity', 0.15 + phase * 0.3);
      }
      animationId = requestAnimationFrame(animateMarker);
    };
    animationId = requestAnimationFrame(animateMarker);
    return () => cancelAnimationFrame(animationId);
  }, []);

  // Fly to zone/point when requested
  useEffect(() => {
    if (!map.current || !flyToTarget) return;
    map.current.flyTo({
      center: flyToTarget.center,
      zoom: flyToTarget.zoom ?? 5.5,
      speed: 1.4,
      essential: true,
    });
  }, [flyToTarget]);

  // Render track history, dotted projected path, re-entry cone, and conflict markers for selected alert / vessel
  useEffect(() => {
    if (!map.current || !layersReady.current) return;

    const pathSource = map.current.getSource('alert-path');
    const coneSource = map.current.getSource('alert-cone');
    const trackSource = map.current.getSource('alert-track');
    const idSource = map.current.getSource('identity-conflict');
    const idLineSource = map.current.getSource('identity-conflict-line');

    const empty = { type: 'FeatureCollection', features: [] };

    if (!selectedAlertId) {
      pathSource?.setData(empty);
      coneSource?.setData(empty);
      idSource?.setData(empty);
      idLineSource?.setData(empty);

      if (selectedVesselId && getTrack) {
        const pts = getTrack(selectedVesselId);
        trackSource?.setData(
          pts.length >= 2
            ? {
                type: 'FeatureCollection',
                features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: pts } }],
              }
            : empty
        );
      } else {
        trackSource?.setData(empty);
      }
      return;
    }

    const alert = alerts.find((a) => a.alert_id === selectedAlertId);
    if (!alert) return;

    // 1. Track history (prefer alert.track_history from backend, fallback to client ring buffer)
    let trackCoords = [];
    if (Array.isArray(alert.track_history) && alert.track_history.length >= 2) {
      trackCoords = alert.track_history.map((p) => [p.lon, p.lat]);
    } else if (getTrack) {
      trackCoords = getTrack(alert.vessel_id);
    }
    trackSource?.setData(
      trackCoords.length >= 2
        ? {
            type: 'FeatureCollection',
            features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: trackCoords } }],
          }
        : empty
    );

    // 2. Dark Transit / Unresolved Dark Vessel -> Dotted projected line + Re-entry Cone
    if (alert.type === 'suspected_dark_transit' || alert.type === 'unresolved_dark_vessel') {
      const originLat = alert.evidence?.previous_position?.lat ?? alert.position.lat;
      const originLon = alert.evidence?.previous_position?.lon ?? alert.position.lon;
      const heading = alert.evidence?.last_heading ?? 0;
      const speed = alert.evidence?.last_speed_knots ?? 12;
      const silenceS = alert.evidence?.silence_duration_s ?? 45;
      const spread = alert.evidence?.projected_reentry_cone?.spread_deg ?? 25;

      const projKm = Math.max(15, speed * 1.852 * (silenceS / 3600) * 20);
      const projectedEnd = projectPoint(originLat, originLon, heading, projKm);

      const lineCoords = alert.evidence?.previous_position
        ? [
            [originLon, originLat],
            [alert.position.lon, alert.position.lat],
          ]
        : [[originLon, originLat], projectedEnd];

      pathSource?.setData({
        type: 'FeatureCollection',
        features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: lineCoords } }],
      });
      coneSource?.setData({
        type: 'FeatureCollection',
        features: [buildReentryCone(originLat, originLon, heading, projKm * 1.25, spread)],
      });
      idSource?.setData(empty);
      idLineSource?.setData(empty);
    }
    // 3. Identity Conflict -> Both conflicting points + dashed crimson line
    else if (alert.type === 'identity_conflict' || alert.type === 'IDENTITY_FRAUD') {
      const pts = [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [alert.position.lon, alert.position.lat] },
        },
      ];
      const lineFeatures = [];
      if (alert.evidence?.conflicting_position) {
        const cp = alert.evidence.conflicting_position;
        pts.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [cp.lon, cp.lat] },
        });
        lineFeatures.push({
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [cp.lon, cp.lat],
              [alert.position.lon, alert.position.lat],
            ],
          },
        });
      }
      idSource?.setData({ type: 'FeatureCollection', features: pts });
      idLineSource?.setData({ type: 'FeatureCollection', features: lineFeatures });
      pathSource?.setData(empty);
      coneSource?.setData(empty);
    } else {
      pathSource?.setData(empty);
      coneSource?.setData(empty);
      idSource?.setData(empty);
      idLineSource?.setData(empty);
    }
  }, [selectedAlertId, selectedVesselId, alerts, getTrack]);

  return <div ref={mapContainer} style={{ width: '100%', height: '100%' }} />;
}
