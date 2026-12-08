// Shared 8-zone GeoJSON definitions matching zones/zones.geojson verbatim
export const zones = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: {
        name: 'Bay of Bengal EEZ',
        zone_type: 'offshore',
        silence_tolerance_s: 2400,
        boundary_buffer_km: 5.0,
        fill_color: 'rgba(56, 189, 248, 0.14)',
        stroke_color: '#38bdf8',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [[[80.0, 5.0], [100.0, 5.0], [100.0, 22.0], [80.0, 22.0], [80.0, 5.0]]],
      },
    },
    {
      type: 'Feature',
      properties: {
        name: 'Strait of Malacca',
        zone_type: 'coastal',
        silence_tolerance_s: 120,
        boundary_buffer_km: 2.0,
        fill_color: 'rgba(249, 115, 22, 0.18)',
        stroke_color: '#fb923c',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [[[99.0, 1.0], [104.5, 1.0], [104.5, 6.5], [99.0, 6.5], [99.0, 1.0]]],
      },
    },
    {
      type: 'Feature',
      properties: {
        name: 'Persian Gulf',
        zone_type: 'coastal',
        silence_tolerance_s: 120,
        boundary_buffer_km: 3.0,
        fill_color: 'rgba(249, 115, 22, 0.18)',
        stroke_color: '#fb923c',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [[[48.0, 22.0], [60.0, 22.0], [60.0, 30.0], [48.0, 30.0], [48.0, 22.0]]],
      },
    },
    {
      type: 'Feature',
      properties: {
        name: 'South China Sea',
        zone_type: 'offshore',
        silence_tolerance_s: 3600,
        boundary_buffer_km: 8.0,
        fill_color: 'rgba(56, 189, 248, 0.14)',
        stroke_color: '#38bdf8',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [[[109.0, 0.0], [122.0, 0.0], [122.0, 22.0], [109.0, 22.0], [109.0, 0.0]]],
      },
    },
    {
      type: 'Feature',
      properties: {
        name: 'Gulf of Guinea',
        zone_type: 'offshore',
        silence_tolerance_s: 3600,
        boundary_buffer_km: 5.0,
        fill_color: 'rgba(56, 189, 248, 0.14)',
        stroke_color: '#38bdf8',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [[[-5.0, -5.0], [10.0, -5.0], [10.0, 5.0], [-5.0, 5.0], [-5.0, -5.0]]],
      },
    },
    {
      type: 'Feature',
      properties: {
        name: 'Mediterranean EEZ West',
        zone_type: 'coastal',
        silence_tolerance_s: 180,
        boundary_buffer_km: 2.0,
        fill_color: 'rgba(249, 115, 22, 0.18)',
        stroke_color: '#fb923c',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [[[-5.5, 35.0], [6.0, 35.0], [6.0, 44.0], [-5.5, 44.0], [-5.5, 35.0]]],
      },
    },
    {
      type: 'Feature',
      properties: {
        name: 'North Sea',
        zone_type: 'offshore',
        silence_tolerance_s: 2400,
        boundary_buffer_km: 4.0,
        fill_color: 'rgba(56, 189, 248, 0.14)',
        stroke_color: '#38bdf8',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [[[2.0, 51.0], [9.0, 51.0], [9.0, 58.0], [2.0, 58.0], [2.0, 51.0]]],
      },
    },
    {
      type: 'Feature',
      properties: {
        name: 'Barents Sea Approach',
        zone_type: 'open_ocean',
        silence_tolerance_s: 18000,
        boundary_buffer_km: 15.0,
        fill_color: 'rgba(129, 140, 248, 0.14)',
        stroke_color: '#818cf8',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [[[15.0, 70.0], [40.0, 70.0], [40.0, 78.0], [15.0, 78.0], [15.0, 70.0]]],
      },
    },
  ],
};

export function styleZonesGeoJson(fc) {
  if (!fc || !Array.isArray(fc.features)) return zones;
  return {
    type: 'FeatureCollection',
    features: fc.features.map((f) => {
      const zt = f.properties?.zone_type || 'offshore';
      const fill =
        f.properties?.fill_color ||
        (zt === 'coastal'
          ? 'rgba(249, 115, 22, 0.18)'
          : zt === 'open_ocean'
            ? 'rgba(129, 140, 248, 0.14)'
            : 'rgba(56, 189, 248, 0.14)');
      const stroke =
        f.properties?.stroke_color ||
        (zt === 'coastal' ? '#fb923c' : zt === 'open_ocean' ? '#818cf8' : '#38bdf8');
      return {
        ...f,
        properties: {
          ...f.properties,
          fill_color: fill,
          stroke_color: stroke,
        },
      };
    }),
  };
}

export function getZoneCenter(feature) {
  const ring = feature?.geometry?.coordinates?.[0];
  if (!ring || ring.length === 0) return [90, 10];
  const end = ring.length > 1 ? ring.length - 1 : ring.length;
  let lon = 0;
  let lat = 0;
  for (let i = 0; i < end; i++) {
    lon += ring[i][0];
    lat += ring[i][1];
  }
  return [lon / end, lat / end];
}
