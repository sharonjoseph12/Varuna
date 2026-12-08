import { WebSocketServer } from 'ws';
import http from 'http';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const zonesPath = path.resolve(__dirname, '..', 'zones', 'zones.geojson');
const rawZones = fs.existsSync(zonesPath) ? fs.readFileSync(zonesPath, 'utf8') : null;

const vessels = Array.from({ length: 120 }, (_, i) => {
  const inMalacca = i % 3 === 0;
  return {
    vessel_id: `vessel-${String(i).padStart(4, '0')}`,
    mmsi: String(200000000 + i),
    lat: inMalacca ? 0.988 + Math.random() * 4.5 : 4.0 + Math.random() * 14.0,
    lon: inMalacca ? 97.5 + Math.random() * 5.0 : 81.0 + Math.random() * 14.0,
    heading: Math.random() * 360,
    speed_knots: 8 + Math.random() * 10,
    trust_score: 1.0,
    status: 'Verified',
    is_dark: false,
  };
});

const alertsStore = [];
let totalProcessed = 0;

function readBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function broadcastAlert(alert) {
  alertsStore.unshift(alert);
  if (alertsStore.length > 100) alertsStore.length = 100;
  const payload = JSON.stringify(alert);
  wssAlerts.clients.forEach((client) => {
    if (client.readyState === 1) client.send(payload);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost:8080');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if ((url.pathname === '/metrics' || url.pathname === '/api/metrics') && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        throughput_per_sec: 54200 + Math.floor(Math.random() * 4500),
        p50_latency_ms: 9 + Math.floor(Math.random() * 4),
        p95_latency_ms: 19 + Math.floor(Math.random() * 6),
        p99_latency_ms: 28 + Math.floor(Math.random() * 9),
        total_processed: totalProcessed,
        total_alerts: alertsStore.length,
        active_vessels: vessels.length,
      })
    );
    return;
  }

  if ((url.pathname === '/api/zones' || url.pathname === '/zones') && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(rawZones || JSON.stringify({ type: 'FeatureCollection', features: [] }));
    return;
  }

  if (url.pathname === '/api/alerts' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(alertsStore));
    return;
  }

  if (url.pathname === '/api/ingest' && req.method === 'POST') {
    const msg = await readBody(req);
    const existing = vessels.find((v) => v.vessel_id === msg.vessel_id);
    if (existing) {
      Object.assign(existing, msg);
    } else if (msg.vessel_id) {
      vessels.push({ ...msg, trust_score: 1.0, status: 'Verified', is_dark: false });
    }
    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (url.pathname.startsWith('/api/trigger/') && req.method === 'POST') {
    const ev = url.pathname.replace('/api/trigger/', '');
    const v = vessels[0];
    if (ev === 'corroborate_latest' && alertsStore.length > 0) {
      const target = { ...alertsStore[0], corroboration: { status: 'corroborated', source: 'sar' } };
      alertsStore[0] = target;
      wssAlerts.clients.forEach((c) => c.readyState === 1 && c.send(JSON.stringify(target)));
    } else if (ev !== 'boundary_jitter' && ev !== 'reset') {
      const typeMap = {
        dark_transit: 'suspected_dark_transit',
        geofence_crossing: 'geofence_breach',
        mmsi_conflict: 'identity_conflict',
        loitering: 'suspected_illegal_fishing',
      };
      broadcastAlert({
        alert_id: crypto.randomUUID(),
        type: typeMap[ev] || 'geofence_breach',
        vessel_id: url.searchParams.get('vessel') || v.vessel_id,
        timestamp: new Date().toISOString(),
        position: { lat: v.lat, lon: v.lon },
        zone: 'Strait of Malacca',
        confidence: 0.88,
        evidence: {
          silence_duration_s: 45,
          boundary_proximity_km: 1.1,
          last_heading: v.heading,
          last_speed_knots: v.speed_knots,
        },
        reasoning_trace: {
          inputs_evaluated: ['silence_ratio', 'boundary_proximity', 'historical_gap_pattern'],
          thresholds_used: { zone_tolerance_s: 12, boundary_buffer_km: 2.0 },
          modalities_available: ['ais'],
          engine_version: 'absence-engine-v1',
        },
        corroboration: { status: 'none', source: null },
      });
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, triggered: ev }));
    return;
  }

  res.writeHead(404);
  res.end();
});

const wssPositions = new WebSocketServer({ noServer: true });
const wssAlerts = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  if (request.url === '/ws/positions') {
    wssPositions.handleUpgrade(request, socket, head, (ws) => {
      wssPositions.emit('connection', ws, request);
    });
  } else if (request.url === '/ws/alerts') {
    wssAlerts.handleUpgrade(request, socket, head, (ws) => {
      wssAlerts.emit('connection', ws, request);
    });
  } else {
    socket.destroy();
  }
});

setInterval(() => {
  totalProcessed += 1800;
  for (const v of vessels) {
    v.lat += Math.cos((v.heading * Math.PI) / 180) * 0.0005 * v.speed_knots;
    v.lon += Math.sin((v.heading * Math.PI) / 180) * 0.0005 * v.speed_knots;
    if (v.lat > 20 || v.lat < 0.5) v.heading = (180 - v.heading + 360) % 360;
    if (v.lon > 104 || v.lon < 80) v.heading = (360 - v.heading) % 360;
    const msg = JSON.stringify({ ...v, timestamp_ms: Date.now() });
    wssPositions.clients.forEach((c) => {
      if (c.readyState === 1) c.send(msg);
    });
  }
}, 33);

setInterval(() => {
  const types = ['geofence_breach', 'suspected_dark_transit', 'suspected_illegal_fishing', 'identity_conflict'];
  const type = types[Math.floor(Math.random() * types.length)];
  const v = vessels[Math.floor(Math.random() * vessels.length)];
  broadcastAlert({
    alert_id: crypto.randomUUID(),
    type,
    vessel_id: v.vessel_id,
    timestamp: new Date().toISOString(),
    position: { lat: v.lat, lon: v.lon },
    zone: 'Strait of Malacca',
    confidence: 0.72 + Math.random() * 0.25,
    evidence: {
      silence_duration_s: 36,
      boundary_proximity_km: 0.9,
      last_heading: v.heading,
      last_speed_knots: v.speed_knots,
      conflicting_position: type === 'identity_conflict' ? { lat: v.lat + 4.5, lon: v.lon - 6.0 } : null,
      distance_km: type === 'identity_conflict' ? 812 : undefined,
      max_possible_km: type === 'identity_conflict' ? 2.4 : undefined,
    },
    reasoning_trace: {
      inputs_evaluated:
        type === 'identity_conflict'
          ? ['mmsi_match', 'position_pair', 'kinematic_feasibility']
          : ['silence_ratio', 'boundary_proximity', 'historical_gap_pattern'],
      thresholds_used: { zone_tolerance_s: 12, boundary_buffer_km: 2.0 },
      modalities_available: ['ais'],
      engine_version: 'absence-engine-v1',
    },
    corroboration: { status: 'none', source: null },
  });
}, 8000);

server.listen(8080, () => {
  console.log('Varuna mock server listening on :8080');
});
