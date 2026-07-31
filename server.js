'use strict';

require('dotenv').config();

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const crypto = require('node:crypto');
const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const selfsigned = require('selfsigned');
const { Server } = require('socket.io');
const { JsonStore } = require('./lib/json-store');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const NODE_MODULES_DIR = path.join(ROOT, 'node_modules');
const LEAFLET_DIST_DIR = path.join(NODE_MODULES_DIR, 'leaflet', 'dist');
const SOCKET_IO_CLIENT_DIST_DIR = path.join(NODE_MODULES_DIR, 'socket.io-client', 'dist');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const DB_PATH = path.join(DATA_DIR, 'database.json');
const DB_SEED_PATH = path.join(ROOT, 'data', 'database.json');
const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 3000);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 3443);
const USE_HTTPS = String(process.env.USE_HTTPS || 'false').toLowerCase() === 'true';
const NODE_ENV = String(process.env.NODE_ENV || 'development').toLowerCase();
const IS_PRODUCTION = NODE_ENV === 'production';
const JWT_SECRET = resolveJwtSecret(process.env.JWT_SECRET);
const TOKEN_DAYS = Math.max(1, Number(process.env.TOKEN_DAYS || 30));
const OFFICIAL_PUBLIC_ORIGIN = 'https://circulo-c906.onrender.com';
const CORS_ORIGINS = new Set(String(process.env.CORS_ORIGINS || 'capacitor://localhost,http://localhost,https://localhost,ionic://localhost').split(',').map(value => value.trim().replace(/\/$/, '')).filter(Boolean));
CORS_ORIGINS.add(OFFICIAL_PUBLIC_ORIGIN);
for (const platformOrigin of [
  OFFICIAL_PUBLIC_ORIGIN,
  process.env.PUBLIC_APP_URL,
  process.env.RENDER_EXTERNAL_URL,
  process.env.RENDER_EXTERNAL_HOSTNAME ? `https://${process.env.RENDER_EXTERNAL_HOSTNAME}` : ''
]) {
  const normalized = String(platformOrigin || '').trim().replace(/\/$/, '');
  if (normalized) CORS_ORIGINS.add(normalized);
}

function prepareVendorAssetsAtRuntime() {
  try {
    require('./scripts/vendor-assets').main();
  } catch (error) {
    // O servidor possui rotas de fallback directas para node_modules.
    // Este aviso não impede o arranque caso a cópia para public/vendor falhe.
    console.warn('Aviso ao preparar assets locais:', error.message);
  }
}

prepareVendorAssetsAtRuntime();

function seedDatabaseIfNeeded() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(DB_PATH) && path.resolve(DB_PATH) !== path.resolve(DB_SEED_PATH) && fs.existsSync(DB_SEED_PATH)) {
      fs.copyFileSync(DB_SEED_PATH, DB_PATH);
      console.log(`Base inicial copiada para o armazenamento persistente: ${DB_PATH}`);
    }
  } catch (error) {
    console.warn('Não foi possível preparar a base persistente:', error.message);
  }
}

seedDatabaseIfNeeded();

function resolveJwtSecret(configured) {
  if (configured && configured.length >= 32 && !configured.includes('troque-esta')) return configured;
  const secretPath = path.join(DATA_DIR, 'server-secret.txt');
  try {
    const saved = fs.readFileSync(secretPath, 'utf8').trim();
    if (saved.length >= 32) return saved;
  } catch (_) {}
  const generated = crypto.randomBytes(48).toString('hex');
  fs.mkdirSync(path.dirname(secretPath), { recursive: true });
  fs.writeFileSync(secretPath, generated, { encoding: 'utf8', mode: 0o600 });
  return generated;
}

const ONLINE_WINDOW_MS = 90_000;
const LOCATION_HISTORY_MIN_MS = 20_000;
const LOCATION_HISTORY_MIN_METERS = 8;
const TRIP_MAX_ACCURACY_METERS = 120;
const TRIP_START_MIN_METERS = 60;
const TRIP_START_CONFIRM_MS = 10_000;
const TRIP_END_STATIONARY_MS = 4 * 60_000;
const TRIP_END_RADIUS_METERS = 35;
const TRIP_POINT_MIN_METERS = 8;
const TRIP_POINT_MAX_MS = 20_000;
const TRIP_MAX_REASONABLE_SPEED_KMH = 260;
const ROUTING_BASE_URL = String(process.env.ROUTING_BASE_URL || 'https://router.project-osrm.org').replace(/\/$/, '');
const GEOCODING_BASE_URL = String(process.env.GEOCODING_BASE_URL || 'https://nominatim.openstreetmap.org').replace(/\/$/, '');
const GEOCODING_USER_AGENT = cleanText(process.env.GEOCODING_USER_AGENT || 'Circulo360/5.4 (render-apk)', 180);

const initialData = {
  meta: { version: 5, createdAt: null, updatedAt: null },
  users: [], circles: [], memberships: [], locations: [], places: [], alerts: [], messages: [], history: [], trips: [], sosEvents: [], mobileDevices: []
};
const store = new JsonStore(DB_PATH, initialData);

const app = express();
if (String(process.env.TRUST_PROXY || (IS_PRODUCTION ? 'true' : 'false')).toLowerCase() === 'true') app.set('trust proxy', 1);
app.disable('x-powered-by');

function normalizeOrigin(value) {
  return String(value || '').trim().replace(/\/$/, '');
}
function isAllowedOrigin(origin) {
  if (!origin) return true;
  const normalized = normalizeOrigin(origin);
  if (CORS_ORIGINS.has('*') || CORS_ORIGINS.has(normalized)) return true;
  if (!IS_PRODUCTION && /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(normalized)) return true;
  return normalized === 'capacitor://localhost' || normalized === 'ionic://localhost' || normalized === 'http://localhost' || normalized === 'https://localhost';
}
function requestOrigin(req) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const protocol = forwardedProto || req.protocol || (req.socket?.encrypted ? 'https' : 'http');
  const host = forwardedHost || req.get('host');
  return host ? normalizeOrigin(`${protocol}://${host}`) : '';
}
function isAllowedRequestOrigin(origin, req) {
  if (isAllowedOrigin(origin)) return true;
  return Boolean(origin && normalizeOrigin(origin) === requestOrigin(req));
}
app.use((req, res, next) => {
  const origin = req.headers.origin;
  const allowed = !origin || isAllowedRequestOrigin(origin, req);
  if (origin && allowed) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Requested-With');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
  }
  if (req.method === 'OPTIONS') {
    if (origin && !allowed) return res.status(403).end();
    return res.status(204).end();
  }
  if (origin && !allowed) return res.status(403).json({ error: 'Origem não autorizada.', origin: normalizeOrigin(origin) });
  next();
});
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", 'https://unpkg.com', 'https://cdnjs.cloudflare.com', 'https://cdn.socket.io'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://unpkg.com', 'https://cdnjs.cloudflare.com'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https://*.tile.openstreetmap.org'],
      connectSrc: ["'self'", 'ws:', 'wss:', 'https://*.tile.openstreetmap.org'],
      fontSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"]
    }
  },
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' }
}));
app.use(compression());
app.use((_req, res, next) => { res.setHeader('Permissions-Policy', 'geolocation=(self)'); next(); });
app.use(express.json({ limit: '1mb' }));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false });
app.use('/api/auth', authLimiter);
const geocodingLimiter = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false });

let server;
if (USE_HTTPS) {
  const credentials = ensureCertificate();
  server = https.createServer(credentials, app);
} else {
  server = http.createServer(app);
}

const io = new Server(server, {
  serveClient: true,
  cors: {
    origin(origin, callback) {
      if (isAllowedOrigin(origin)) return callback(null, true);
      return callback(new Error('Origem não autorizada pelo Socket.IO.'), false);
    },
    credentials: true,
    methods: ['GET', 'POST']
  },
  pingInterval: 25_000,
  pingTimeout: 20_000,
  maxHttpBufferSize: 1e6
});

const socketUsers = new Map();

function now() { return new Date().toISOString(); }
function uid(prefix) { return `${prefix}_${crypto.randomUUID()}`; }
function randomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = Array.from({ length: 6 }, () => chars[crypto.randomInt(chars.length)]).join('');
  } while (store.data?.circles?.some(circle => circle.code === code));
  return code;
}
function normalizePhone(value) { return String(value || '').replace(/[\s()-]/g, '').trim(); }
function hashTrackingToken(value) { return crypto.createHash('sha256').update(String(value || '')).digest('hex'); }
function cleanText(value, max = 500) { return String(value || '').trim().slice(0, max); }
function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    phone: user.phone,
    color: user.color,
    createdAt: user.createdAt,
    lastSeenAt: user.lastSeenAt,
    settings: user.settings || defaultSettings()
  };
}
function defaultSettings() {
  return { browserNotifications: false, placeAlerts: true, batteryAlerts: true, speedAlerts: true, dataSaver: false };
}
function signToken(user) {
  return jwt.sign({ sub: user.id, phone: user.phone }, JWT_SECRET, { expiresIn: `${TOKEN_DAYS}d`, issuer: 'circulo360' });
}
function decodeToken(token) {
  return jwt.verify(token, JWT_SECRET, { issuer: 'circulo360' });
}
function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Sessão necessária.' });
  try {
    const payload = decodeToken(token);
    const user = store.data.users.find(item => item.id === payload.sub);
    if (!user) return res.status(401).json({ error: 'Conta não encontrada.' });
    req.user = user;
    req.token = token;
    next();
  } catch (_) {
    return res.status(401).json({ error: 'Sessão inválida ou expirada.' });
  }
}
function membership(circleId, userId) {
  return store.data.memberships.find(item => item.circleId === circleId && item.userId === userId);
}
function requireMembership(req, res, next) {
  const circleId = req.params.circleId;
  const member = membership(circleId, req.user.id);
  if (!member) return res.status(403).json({ error: 'Não pertence a este círculo.' });
  req.membership = member;
  next();
}
function isManager(member, circle) {
  return circle.ownerId === member.userId || member.role === 'Administrador';
}
function requireManager(req, res, next) {
  const circle = store.data.circles.find(item => item.id === req.params.circleId);
  if (!circle || !isManager(req.membership, circle)) return res.status(403).json({ error: 'Apenas proprietários ou administradores podem fazer esta operação.' });
  req.circle = circle;
  next();
}
function distanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371e3;
  const p1 = lat1 * Math.PI / 180;
  const p2 = lat2 * Math.PI / 180;
  const dp = (lat2 - lat1) * Math.PI / 180;
  const dl = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function userCircleIds(userId) {
  return store.data.memberships.filter(item => item.userId === userId).map(item => item.circleId);
}
function emitCircle(circleId, event = 'circle:refresh', payload = {}) {
  io.to(`circle:${circleId}`).emit(event, { circleId, ...payload, at: now() });
}
function emitUser(userId, event, payload = {}) {
  io.to(`user:${userId}`).emit(event, { ...payload, at: now() });
}
function createAlert(data, circleId, type, title, message, options = {}) {
  const alert = {
    id: uid('alert'), circleId, type, title: cleanText(title, 120), message: cleanText(message, 300),
    memberId: options.memberId || null,
    createdAt: now(),
    readBy: options.readBy || []
  };
  data.alerts.push(alert);
  if (data.alerts.length > 20_000) data.alerts.splice(0, data.alerts.length - 20_000);
  return alert;
}
function tripSummary(trip, includePoints = false) {
  const result = {
    id: trip.id,
    circleId: trip.circleId,
    userId: trip.userId,
    status: trip.status,
    startedAt: trip.startedAt,
    endedAt: trip.endedAt || null,
    start: trip.start,
    end: trip.end || null,
    distanceMeters: Math.round(trip.distanceMeters || 0),
    durationSeconds: Math.max(0, Math.round(trip.durationSeconds || 0)),
    maxSpeed: Math.round((trip.maxSpeed || 0) * 10) / 10,
    pointCount: trip.points?.length || 0,
    startLabel: trip.startLabel || 'Ponto de partida',
    endLabel: trip.endLabel || (trip.status === 'active' ? 'Em movimento' : 'Destino')
  };
  if (includePoints) {
    result.points = (trip.points || []).map(point => ({ ...point }));
    result.matchedGeometry = trip.matchedGeometry || null;
  }
  return result;
}

function memberSnapshot(circle, item) {
  const user = store.data.users.find(entry => entry.id === item.userId);
  const location = store.data.locations.find(entry => entry.circleId === circle.id && entry.userId === item.userId);
  const updatedAt = location?.updatedAt || user?.lastSeenAt || item.joinedAt;
  const cutoffOnline = Date.now() - ONLINE_WINDOW_MS;
  const activeTrip = store.data.trips.find(trip => trip.circleId === circle.id && trip.userId === item.userId && trip.status === 'active');
  return {
    id: item.userId,
    userId: item.userId,
    name: user?.name || 'Utilizador',
    phone: user?.phone || '',
    color: user?.color || '#0f6fff',
    role: circle.ownerId === item.userId ? 'Proprietário' : item.role || 'Membro',
    joinedAt: item.joinedAt,
    sharing: item.sharing !== false,
    lat: location?.lat ?? null,
    lng: location?.lng ?? null,
    accuracy: location?.accuracy ?? null,
    battery: location?.battery ?? null,
    speed: location?.speed ?? 0,
    heading: location?.heading ?? null,
    status: location?.status || (item.sharing === false ? 'Partilha pausada' : 'Localização indisponível'),
    updatedAt,
    online: Boolean(updatedAt && new Date(updatedAt).getTime() >= cutoffOnline && socketUsers.get(item.userId)?.size),
    sosActive: store.data.sosEvents.some(event => event.circleId === circle.id && event.userId === item.userId && !event.cancelledAt),
    activeTripId: activeTrip?.id || null
  };
}

function buildSnapshot(circleId, userId, historyHours = 24) {
  const circle = store.data.circles.find(item => item.id === circleId);
  if (!circle) return null;
  const memberships = store.data.memberships.filter(item => item.circleId === circleId);
  const members = memberships.map(item => memberSnapshot(circle, item));
  const cutoff = Date.now() - Math.min(Math.max(Number(historyHours || 24), 1), 168) * 3600_000;
  const recentTrips = store.data.trips
    .filter(item => item.circleId === circleId)
    .sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt))
    .slice(0, 100)
    .map(item => tripSummary(item, false));
  const activeTrips = store.data.trips
    .filter(item => item.circleId === circleId && item.status === 'active')
    .map(item => tripSummary(item, true));
  return {
    circle,
    members,
    places: store.data.places.filter(item => item.circleId === circleId),
    alerts: store.data.alerts
      .filter(item => item.circleId === circleId)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, 500)
      .map(item => ({ ...item, read: item.readBy?.includes(userId) })),
    messages: store.data.messages
      .filter(item => item.circleId === circleId)
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
      .slice(-500),
    history: store.data.history
      .filter(item => item.circleId === circleId && item.userId === userId && new Date(item.createdAt).getTime() >= cutoff)
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)),
    trips: recentTrips,
    activeTrips,
    activeSos: store.data.sosEvents.filter(item => item.circleId === circleId && !item.cancelledAt),
    membership: membership(circleId, userId)
  };
}

function locationPublic(location) {
  return {
    userId: location.userId,
    lat: location.lat,
    lng: location.lng,
    accuracy: location.accuracy,
    speed: location.speed,
    heading: location.heading ?? null,
    battery: location.battery,
    status: location.status,
    updatedAt: location.updatedAt
  };
}

function pointFromLocation({ lat, lng, accuracy, speed, heading, createdAt }) {
  return { lat, lng, accuracy, speed, heading: heading ?? null, createdAt };
}

function pathDistance(points) {
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    total += distanceMeters(points[index - 1].lat, points[index - 1].lng, points[index].lat, points[index].lng);
  }
  return total;
}

function labelForPoint(data, circleId, lat, lng, fallback) {
  const nearest = nearestPlace(data, circleId, lat, lng);
  if (nearest && nearest.distance <= Math.max(nearest.place.radius, 120)) return nearest.place.name;
  return fallback;
}

function resetStationaryState(member, point) {
  member.tripState = {
    mode: 'stationary',
    anchorLat: point.lat,
    anchorLng: point.lng,
    anchorAccuracy: point.accuracy,
    anchorAt: point.createdAt,
    candidateAt: null,
    candidatePoints: [],
    activeTripId: null,
    stationarySince: point.createdAt,
    lastMovementAt: point.createdAt
  };
}

function processTripPoint(data, circleId, user, member, point, previousLocation) {
  if (!Number.isFinite(point.accuracy) || point.accuracy <= 0) point.accuracy = 30;
  if (point.accuracy > TRIP_MAX_ACCURACY_METERS) return { accepted: false, reason: 'accuracy' };

  if (previousLocation?.updatedAt) {
    const elapsedSeconds = Math.max(1, (new Date(point.createdAt) - new Date(previousLocation.updatedAt)) / 1000);
    const jump = distanceMeters(previousLocation.lat, previousLocation.lng, point.lat, point.lng);
    const inferredSpeed = jump / elapsedSeconds * 3.6;
    if (inferredSpeed > TRIP_MAX_REASONABLE_SPEED_KMH && point.accuracy > 25) {
      return { accepted: false, reason: 'gps-jump' };
    }
    if (!point.speed && inferredSpeed < TRIP_MAX_REASONABLE_SPEED_KMH) point.speed = inferredSpeed;
  }

  if (!member.tripState?.anchorAt) resetStationaryState(member, point);
  const state = member.tripState;
  let activeTrip = state.activeTripId ? data.trips.find(item => item.id === state.activeTripId && item.status === 'active') : null;
  if (!activeTrip) {
    const existing = data.trips.find(item => item.circleId === circleId && item.userId === user.id && item.status === 'active');
    if (existing) {
      activeTrip = existing;
      state.activeTripId = existing.id;
      state.mode = 'moving';
    }
  }

  if (activeTrip) {
    const lastPoint = activeTrip.points.at(-1);
    const pointDistance = lastPoint ? distanceMeters(lastPoint.lat, lastPoint.lng, point.lat, point.lng) : 0;
    const pointElapsed = lastPoint ? new Date(point.createdAt) - new Date(lastPoint.createdAt) : TRIP_POINT_MAX_MS;
    const movementThreshold = Math.max(6, Math.min(25, ((lastPoint?.accuracy || point.accuracy) + point.accuracy) * 0.15));
    const moving = pointDistance >= movementThreshold || point.speed >= 2;

    if (pointDistance >= TRIP_POINT_MIN_METERS || pointElapsed >= TRIP_POINT_MAX_MS) {
      activeTrip.points.push(point);
      if (activeTrip.points.length > 5000) activeTrip.points.splice(1, activeTrip.points.length - 5000);
      activeTrip.distanceMeters += pointDistance;
      activeTrip.maxSpeed = Math.max(activeTrip.maxSpeed || 0, point.speed || 0);
      activeTrip.end = { lat: point.lat, lng: point.lng };
      activeTrip.durationSeconds = Math.max(0, Math.round((new Date(point.createdAt) - new Date(activeTrip.startedAt)) / 1000));
      activeTrip.updatedAt = point.createdAt;
    }

    if (moving) {
      state.lastMovementAt = point.createdAt;
      state.stationarySince = null;
    } else {
      state.stationarySince ||= point.createdAt;
    }

    const stationaryFor = state.stationarySince ? new Date(point.createdAt) - new Date(state.stationarySince) : 0;
    const distanceFromLastMovement = lastPoint ? distanceMeters(lastPoint.lat, lastPoint.lng, point.lat, point.lng) : 0;
    if (stationaryFor >= TRIP_END_STATIONARY_MS && distanceFromLastMovement <= Math.max(TRIP_END_RADIUS_METERS, point.accuracy)) {
      activeTrip.status = 'completed';
      activeTrip.endedAt = point.createdAt;
      activeTrip.end = { lat: point.lat, lng: point.lng };
      activeTrip.endLabel = labelForPoint(data, circleId, point.lat, point.lng, 'Destino');
      activeTrip.durationSeconds = Math.max(0, Math.round((new Date(point.createdAt) - new Date(activeTrip.startedAt)) / 1000));
      activeTrip.updatedAt = point.createdAt;
      resetStationaryState(member, point);
      createAlert(data, circleId, 'trip', `${user.name} terminou uma viagem`, `${(activeTrip.distanceMeters / 1000).toFixed(1)} km percorridos até ${activeTrip.endLabel}.`, { memberId: user.id });
      return { accepted: true, event: 'ended', trip: tripSummary(activeTrip, true) };
    }
    return { accepted: true, event: 'updated', trip: tripSummary(activeTrip, true) };
  }

  const anchorDistance = distanceMeters(state.anchorLat, state.anchorLng, point.lat, point.lng);
  const departureThreshold = Math.max(TRIP_START_MIN_METERS, Math.min(150, (Number(state.anchorAccuracy || 20) + point.accuracy) * 1.5));
  if (anchorDistance < departureThreshold) {
    state.candidateAt = null;
    state.candidatePoints = [];
    state.stationarySince ||= point.createdAt;
    // Reposiciona lentamente a âncora para absorver deriva normal do GPS.
    if (anchorDistance < Math.max(15, point.accuracy)) {
      state.anchorLat = state.anchorLat * 0.8 + point.lat * 0.2;
      state.anchorLng = state.anchorLng * 0.8 + point.lng * 0.2;
      state.anchorAccuracy = Math.min(Number(state.anchorAccuracy || point.accuracy), point.accuracy);
    }
    return { accepted: true, event: null };
  }

  if (!state.candidateAt) {
    state.candidateAt = point.createdAt;
    state.candidatePoints = [
      { lat: state.anchorLat, lng: state.anchorLng, accuracy: state.anchorAccuracy || point.accuracy, speed: 0, heading: null, createdAt: state.anchorAt },
      point
    ];
    return { accepted: true, event: 'candidate' };
  }

  const candidateLast = state.candidatePoints.at(-1);
  if (!candidateLast || distanceMeters(candidateLast.lat, candidateLast.lng, point.lat, point.lng) >= TRIP_POINT_MIN_METERS) state.candidatePoints.push(point);
  const candidateFor = new Date(point.createdAt) - new Date(state.candidateAt);
  const candidateDistance = pathDistance(state.candidatePoints);
  if (candidateFor >= TRIP_START_CONFIRM_MS && candidateDistance >= departureThreshold) {
    const trip = {
      id: uid('trip'), circleId, userId: user.id, status: 'active',
      startedAt: state.candidateAt,
      endedAt: null,
      start: { lat: state.anchorLat, lng: state.anchorLng },
      end: { lat: point.lat, lng: point.lng },
      startLabel: labelForPoint(data, circleId, state.anchorLat, state.anchorLng, 'Ponto de partida'),
      endLabel: 'Em movimento',
      points: state.candidatePoints.slice(-5000),
      distanceMeters: candidateDistance,
      durationSeconds: Math.max(0, Math.round((new Date(point.createdAt) - new Date(state.candidateAt)) / 1000)),
      maxSpeed: Math.max(...state.candidatePoints.map(item => Number(item.speed || 0))),
      createdAt: point.createdAt,
      updatedAt: point.createdAt,
      matchedGeometry: null
    };
    data.trips.push(trip);
    if (data.trips.length > 20_000) data.trips.splice(0, data.trips.length - 20_000);
    state.mode = 'moving';
    state.activeTripId = trip.id;
    state.lastMovementAt = point.createdAt;
    state.stationarySince = null;
    state.candidateAt = null;
    state.candidatePoints = [];
    createAlert(data, circleId, 'trip', `${user.name} iniciou uma viagem`, `Saída detectada de ${trip.startLabel}.`, { memberId: user.id });
    return { accepted: true, event: 'started', trip: tripSummary(trip, true) };
  }
  return { accepted: true, event: 'candidate' };
}

async function fetchRoutingJson(url, timeoutMs = 12_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { headers: { 'User-Agent': 'Circulo360/4.2' }, signal: controller.signal });
    if (!response.ok) throw new Error(`Routing HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function downsamplePoints(points, maximum = 90) {
  if (points.length <= maximum) return points;
  const result = [];
  const step = (points.length - 1) / (maximum - 1);
  for (let index = 0; index < maximum; index += 1) result.push(points[Math.round(index * step)]);
  return result;
}

async function matchTripToRoads(trip) {
  if (trip.matchedGeometry?.length >= 2) return trip.matchedGeometry;
  const points = downsamplePoints((trip.points || []).filter(point => Number.isFinite(point.lat) && Number.isFinite(point.lng)), 90);
  if (points.length < 2) return null;
  const coordinates = points.map(point => `${point.lng},${point.lat}`).join(';');
  const radiuses = points.map(point => Math.max(10, Math.min(100, Math.round(point.accuracy || 30)))).join(';');
  const url = `${ROUTING_BASE_URL}/match/v1/driving/${coordinates}?geometries=geojson&overview=full&steps=false&tidy=true&radiuses=${radiuses}`;
  const data = await fetchRoutingJson(url, 15_000);
  const coordinatesOut = data.matchings?.[0]?.geometry?.coordinates;
  if (!Array.isArray(coordinatesOut) || coordinatesOut.length < 2) return null;
  return coordinatesOut.map(([lng, lat]) => [lat, lng]);
}

function ensureCertificate() {
  const certDir = path.join(ROOT, 'certs');
  const keyPath = path.join(certDir, 'server-key.pem');
  const certPath = path.join(certDir, 'server-cert.pem');
  fs.mkdirSync(certDir, { recursive: true });
  if (!fs.existsSync(keyPath) || !fs.existsSync(certPath)) {
    const altNames = [
      { type: 2, value: 'localhost' },
      { type: 7, ip: '127.0.0.1' },
      ...localIps().map(ip => ({ type: 7, ip }))
    ];
    const pems = selfsigned.generate([{ name: 'commonName', value: 'Circulo360 Local' }], {
      days: 3650,
      keySize: 2048,
      algorithm: 'sha256',
      extensions: [{ name: 'subjectAltName', altNames }]
    });
    fs.writeFileSync(keyPath, pems.private, 'utf8');
    fs.writeFileSync(certPath, pems.cert, 'utf8');
  }
  return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
}
function localIps() {
  const result = [];
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const item of addresses || []) if (item.family === 'IPv4' && !item.internal) result.push(item.address);
  }
  return [...new Set(result)];
}

app.get('/api/health', (_req, res) => res.json({ ok: true, version: '5.5.0', serverTime: now(), https: USE_HTTPS || IS_PRODUCTION, publicOrigin: OFFICIAL_PUBLIC_ORIGIN, storage: DB_PATH, environment: NODE_ENV, map: 'Leaflet + OpenStreetMap', assetLoader: 'auth-first-safe-sw-local-cdn-fallback' }));


app.get('/api/geocoding/search', auth, geocodingLimiter, async (req, res) => {
  const query = cleanText(req.query.q, 160);
  if (query.length < 3) return res.status(400).json({ error: 'Digite pelo menos três caracteres para pesquisar.' });
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const params = new URLSearchParams({
    q: query,
    format: 'jsonv2',
    addressdetails: '1',
    namedetails: '1',
    limit: '7',
    dedupe: '1',
    'accept-language': 'pt'
  });
  if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
    const delta = 0.7;
    params.set('viewbox', `${lng - delta},${lat + delta},${lng + delta},${lat - delta}`);
    params.set('bounded', '0');
  }
  try {
    const response = await fetch(`${GEOCODING_BASE_URL}/search?${params}`, {
      headers: {
        Accept: 'application/json',
        'Accept-Language': 'pt',
        'User-Agent': GEOCODING_USER_AGENT
      },
      signal: AbortSignal.timeout(9000)
    });
    if (!response.ok) throw new Error(`Serviço de pesquisa respondeu ${response.status}.`);
    const data = await response.json();
    const results = (Array.isArray(data) ? data : []).map(normalizeGeocodingResult).filter(Boolean);
    res.json({ results });
  } catch (error) {
    console.error('Geocoding search error:', error.message);
    res.status(502).json({ error: 'A pesquisa de lugares está temporariamente indisponível.' });
  }
});

app.get('/api/geocoding/reverse', auth, geocodingLimiter, async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return res.status(400).json({ error: 'Coordenadas inválidas.' });
  }
  const params = new URLSearchParams({
    lat: String(lat),
    lon: String(lng),
    format: 'jsonv2',
    addressdetails: '1',
    zoom: '18',
    'accept-language': 'pt'
  });
  try {
    const response = await fetch(`${GEOCODING_BASE_URL}/reverse?${params}`, {
      headers: {
        Accept: 'application/json',
        'Accept-Language': 'pt',
        'User-Agent': GEOCODING_USER_AGENT
      },
      signal: AbortSignal.timeout(9000)
    });
    if (!response.ok) throw new Error(`Serviço de endereço respondeu ${response.status}.`);
    const result = normalizeGeocodingResult(await response.json());
    res.json({ result });
  } catch (error) {
    console.error('Reverse geocoding error:', error.message);
    res.status(502).json({ error: 'Não foi possível identificar o endereço deste ponto.' });
  }
});

app.post('/api/auth/register', async (req, res) => {
  const name = cleanText(req.body.name, 60);
  const phone = normalizePhone(req.body.phone);
  const password = String(req.body.password || '');
  const color = /^#[0-9a-f]{6}$/i.test(req.body.color || '') ? req.body.color : '#0f6fff';
  if (name.length < 2) return res.status(400).json({ error: 'Informe um nome válido.' });
  if (phone.length < 7) return res.status(400).json({ error: 'Informe um número de telefone válido.' });
  if (password.length < 6) return res.status(400).json({ error: 'A senha deve ter pelo menos 6 caracteres.' });
  if (store.data.users.some(user => user.phone === phone)) return res.status(409).json({ error: 'Este telefone já possui uma conta.' });

  const passwordHash = await bcrypt.hash(password, 12);
  const createdAt = now();
  const user = { id: uid('user'), name, phone, passwordHash, color, createdAt, lastSeenAt: createdAt, settings: defaultSettings() };
  const circle = { id: uid('circle'), name: `Família de ${name.split(' ')[0]}`, code: randomCode(), ownerId: user.id, createdAt };
  const member = { id: uid('membership'), circleId: circle.id, userId: user.id, role: 'Proprietário', sharing: true, joinedAt: createdAt, lastMessageReadAt: createdAt, geofenceState: {}, alertState: {} };
  await store.mutate(data => {
    data.users.push(user);
    data.circles.push(circle);
    data.memberships.push(member);
    createAlert(data, circle.id, 'system', 'Círculo criado', `${name} criou o círculo ${circle.name}.`, { readBy: [user.id] });
  });
  res.status(201).json({ token: signToken(user), user: publicUser(user), circles: [circle] });
});

app.post('/api/auth/login', async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  const password = String(req.body.password || '');
  const user = store.data.users.find(item => item.phone === phone);
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) return res.status(401).json({ error: 'Telefone ou senha incorrectos.' });
  await store.mutate(data => {
    const target = data.users.find(item => item.id === user.id);
    target.lastSeenAt = now();
  });
  res.json({ token: signToken(user), user: publicUser(user), circles: store.data.circles.filter(circle => userCircleIds(user.id).includes(circle.id)) });
});

app.get('/api/me', auth, (req, res) => {
  const circles = store.data.circles.filter(circle => userCircleIds(req.user.id).includes(circle.id));
  res.json({ user: publicUser(req.user), circles });
});

app.patch('/api/me', auth, async (req, res) => {
  const name = cleanText(req.body.name ?? req.user.name, 60);
  const phone = normalizePhone(req.body.phone ?? req.user.phone);
  const color = /^#[0-9a-f]{6}$/i.test(req.body.color || '') ? req.body.color : req.user.color;
  if (name.length < 2 || phone.length < 7) return res.status(400).json({ error: 'Nome ou telefone inválido.' });
  if (store.data.users.some(user => user.phone === phone && user.id !== req.user.id)) return res.status(409).json({ error: 'Este telefone já pertence a outra conta.' });
  let updated;
  await store.mutate(data => {
    updated = data.users.find(user => user.id === req.user.id);
    Object.assign(updated, { name, phone, color });
  });
  for (const circleId of userCircleIds(req.user.id)) emitCircle(circleId);
  res.json({ user: publicUser(updated) });
});

app.patch('/api/me/password', auth, async (req, res) => {
  const currentPassword = String(req.body.currentPassword || '');
  const newPassword = String(req.body.newPassword || '');
  if (!(await bcrypt.compare(currentPassword, req.user.passwordHash))) return res.status(401).json({ error: 'Senha actual incorrecta.' });
  if (newPassword.length < 6) return res.status(400).json({ error: 'A nova senha deve ter pelo menos 6 caracteres.' });
  const passwordHash = await bcrypt.hash(newPassword, 12);
  await store.mutate(data => { data.users.find(user => user.id === req.user.id).passwordHash = passwordHash; });
  res.json({ ok: true });
});

app.patch('/api/me/settings', auth, async (req, res) => {
  const allowed = ['browserNotifications', 'placeAlerts', 'batteryAlerts', 'speedAlerts', 'dataSaver'];
  let settings;
  await store.mutate(data => {
    const user = data.users.find(item => item.id === req.user.id);
    user.settings ||= defaultSettings();
    for (const key of allowed) if (typeof req.body[key] === 'boolean') user.settings[key] = req.body[key];
    settings = user.settings;
  });
  res.json({ settings });
});

app.get('/api/circles', auth, (req, res) => {
  res.json({ circles: store.data.circles.filter(circle => userCircleIds(req.user.id).includes(circle.id)) });
});

app.post('/api/circles', auth, async (req, res) => {
  const name = cleanText(req.body.name, 50);
  if (name.length < 2) return res.status(400).json({ error: 'Informe um nome válido.' });
  const createdAt = now();
  const circle = { id: uid('circle'), name, code: randomCode(), ownerId: req.user.id, createdAt };
  await store.mutate(data => {
    data.circles.push(circle);
    data.memberships.push({ id: uid('membership'), circleId: circle.id, userId: req.user.id, role: 'Proprietário', sharing: true, joinedAt: createdAt, lastMessageReadAt: createdAt, geofenceState: {}, alertState: {} });
    createAlert(data, circle.id, 'system', 'Círculo criado', `${req.user.name} criou este círculo.`, { readBy: [req.user.id] });
  });
  emitUser(req.user.id, 'circles:changed', { circleId: circle.id });
  res.status(201).json({ circle });
});

app.post('/api/circles/join', auth, async (req, res) => {
  const code = cleanText(req.body.code, 10).toUpperCase();
  const circle = store.data.circles.find(item => item.code === code);
  if (!circle) return res.status(404).json({ error: 'Código de convite não encontrado.' });
  if (membership(circle.id, req.user.id)) return res.status(409).json({ error: 'Já pertence a este círculo.' });
  const joinedAt = now();
  await store.mutate(data => {
    data.memberships.push({ id: uid('membership'), circleId: circle.id, userId: req.user.id, role: 'Membro', sharing: true, joinedAt, lastMessageReadAt: joinedAt, geofenceState: {}, alertState: {} });
    createAlert(data, circle.id, 'system', 'Novo membro', `${req.user.name} entrou no círculo.`, { readBy: [req.user.id], memberId: req.user.id });
  });
  joinUserSocketsToCircle(req.user.id, circle.id);
  emitCircle(circle.id);
  emitUser(req.user.id, 'circles:changed', { circleId: circle.id });
  res.status(201).json({ circle });
});

app.get('/api/circles/:circleId/snapshot', auth, requireMembership, (req, res) => {
  const snapshot = buildSnapshot(req.params.circleId, req.user.id, req.query.hours || 24);
  if (!snapshot) return res.status(404).json({ error: 'Círculo não encontrado.' });
  res.json(snapshot);
});

app.patch('/api/circles/:circleId/sharing', auth, requireMembership, async (req, res) => {
  const sharing = Boolean(req.body.sharing);
  await store.mutate(data => {
    const item = data.memberships.find(entry => entry.circleId === req.params.circleId && entry.userId === req.user.id);
    item.sharing = sharing;
    if (!sharing) {
      const location = data.locations.find(entry => entry.circleId === req.params.circleId && entry.userId === req.user.id);
      if (location) location.status = 'Partilha pausada';
    }
    createAlert(data, req.params.circleId, 'system', sharing ? 'Partilha retomada' : 'Partilha pausada', `${req.user.name} ${sharing ? 'retomou' : 'pausou'} a partilha de localização.`, { readBy: [req.user.id], memberId: req.user.id });
  });
  emitCircle(req.params.circleId);
  res.json({ sharing });
});

app.patch('/api/circles/:circleId/members/:userId', auth, requireMembership, requireManager, async (req, res) => {
  const target = membership(req.params.circleId, req.params.userId);
  if (!target) return res.status(404).json({ error: 'Membro não encontrado.' });
  if (req.circle.ownerId === target.userId) return res.status(400).json({ error: 'A função do proprietário não pode ser alterada.' });
  const role = ['Administrador', 'Membro'].includes(req.body.role) ? req.body.role : null;
  if (!role) return res.status(400).json({ error: 'Função inválida.' });
  await store.mutate(data => { data.memberships.find(item => item.id === target.id).role = role; });
  emitCircle(req.params.circleId);
  res.json({ ok: true });
});

app.delete('/api/circles/:circleId/members/:userId', auth, requireMembership, requireManager, async (req, res) => {
  const targetUserId = req.params.userId;
  if (targetUserId === req.circle.ownerId) return res.status(400).json({ error: 'O proprietário não pode ser removido.' });
  if (!membership(req.params.circleId, targetUserId)) return res.status(404).json({ error: 'Membro não encontrado.' });
  await removeMembershipData(req.params.circleId, targetUserId);
  emitCircle(req.params.circleId);
  emitUser(targetUserId, 'circles:changed', { removedFrom: req.params.circleId });
  leaveUserSocketsFromCircle(targetUserId, req.params.circleId);
  res.json({ ok: true });
});

app.post('/api/circles/:circleId/leave', auth, requireMembership, async (req, res) => {
  const circle = store.data.circles.find(item => item.id === req.params.circleId);
  if (circle.ownerId === req.user.id) return res.status(400).json({ error: 'O proprietário deve eliminar o círculo ou remover os membros primeiro.' });
  await removeMembershipData(req.params.circleId, req.user.id);
  emitCircle(req.params.circleId);
  emitUser(req.user.id, 'circles:changed', { removedFrom: req.params.circleId });
  leaveUserSocketsFromCircle(req.user.id, req.params.circleId);
  res.json({ ok: true });
});

app.delete('/api/circles/:circleId', auth, requireMembership, async (req, res) => {
  const circle = store.data.circles.find(item => item.id === req.params.circleId);
  if (!circle || circle.ownerId !== req.user.id) return res.status(403).json({ error: 'Apenas o proprietário pode eliminar o círculo.' });
  const affectedUsers = store.data.memberships.filter(item => item.circleId === circle.id).map(item => item.userId);
  await store.mutate(data => {
    data.circles = data.circles.filter(item => item.id !== circle.id);
    data.memberships = data.memberships.filter(item => item.circleId !== circle.id);
    data.locations = data.locations.filter(item => item.circleId !== circle.id);
    data.places = data.places.filter(item => item.circleId !== circle.id);
    data.alerts = data.alerts.filter(item => item.circleId !== circle.id);
    data.messages = data.messages.filter(item => item.circleId !== circle.id);
    data.history = data.history.filter(item => item.circleId !== circle.id);
    data.trips = data.trips.filter(item => item.circleId !== circle.id);
    data.sosEvents = data.sosEvents.filter(item => item.circleId !== circle.id);
  });
  for (const userId of affectedUsers) {
    emitUser(userId, 'circles:changed', { removedFrom: circle.id });
    leaveUserSocketsFromCircle(userId, circle.id);
  }
  res.json({ ok: true });
});

async function saveLocationUpdate(circleId, user, memberRecord, body = {}) {
  if (!memberRecord) {
    const error = new Error('Não pertence a este círculo.');
    error.status = 403;
    throw error;
  }
  if (memberRecord.sharing === false) {
    const error = new Error('A partilha de localização está pausada.');
    error.status = 409;
    throw error;
  }
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  const accuracy = Math.max(0, Number(body.accuracy || 0));
  const speed = Math.max(0, Number(body.speed || 0));
  const heading = body.heading == null ? null : Number(body.heading);
  const battery = body.battery == null ? null : Math.max(0, Math.min(100, Math.round(Number(body.battery))));
  const readingId = cleanText(body.readingId, 100) || null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    const error = new Error('Coordenadas inválidas.');
    error.status = 400;
    throw error;
  }

  const updatedAt = now();
  let createdAlerts = [];
  let emittedLocation;
  let tripResult = null;
  let duplicate = false;
  await store.mutate(data => {
    let location = data.locations.find(item => item.circleId === circleId && item.userId === user.id);
    if (readingId && location?.lastReadingId === readingId) {
      emittedLocation = locationPublic(location);
      duplicate = true;
      return;
    }
    const previous = location ? { ...location } : null;
    const nearest = nearestPlace(data, circleId, lat, lng);
    const status = nearest && nearest.distance <= nearest.place.radius ? nearest.place.name : (speed > 2 ? 'Em movimento' : 'Localização actual');
    if (!location) {
      location = { id: uid('location'), circleId, userId: user.id };
      data.locations.push(location);
    }
    Object.assign(location, { lat, lng, accuracy, speed, heading: Number.isFinite(heading) ? heading : null, battery: battery ?? location.battery ?? null, status, updatedAt, lastReadingId: readingId });
    emittedLocation = locationPublic(location);
    const savedUser = data.users.find(item => item.id === user.id);
    if (savedUser) savedUser.lastSeenAt = updatedAt;
    const member = data.memberships.find(item => item.circleId === circleId && item.userId === user.id);
    member.geofenceState ||= {};
    member.alertState ||= {};

    for (const place of data.places.filter(item => item.circleId === circleId && item.alerts !== false)) {
      const inside = distanceMeters(lat, lng, place.lat, place.lng) <= place.radius;
      const old = member.geofenceState[place.id];
      if (typeof old === 'boolean' && old !== inside && savedUser?.settings?.placeAlerts !== false) {
        createdAlerts.push(createAlert(data, circleId, 'place', `${user.name} ${inside ? 'chegou a' : 'saiu de'} ${place.name}`, `${inside ? 'Entrada' : 'Saída'} detectada na zona ${place.name}.`, { memberId: user.id }));
      }
      member.geofenceState[place.id] = inside;
    }

    if (battery !== null && battery <= 20 && savedUser?.settings?.batteryAlerts !== false) {
      const last = member.alertState.lowBatteryAt ? new Date(member.alertState.lowBatteryAt).getTime() : 0;
      if (Date.now() - last > 30 * 60_000) {
        createdAlerts.push(createAlert(data, circleId, 'battery', `Bateria baixa de ${user.name}`, `O dispositivo está com ${battery}% de bateria.`, { memberId: user.id }));
        member.alertState.lowBatteryAt = updatedAt;
      }
    }
    if (speed >= 100 && savedUser?.settings?.speedAlerts !== false) {
      const last = member.alertState.speedAt ? new Date(member.alertState.speedAt).getTime() : 0;
      if (Date.now() - last > 20 * 60_000) {
        createdAlerts.push(createAlert(data, circleId, 'speed', `Velocidade elevada de ${user.name}`, `Foi detectada uma velocidade aproximada de ${Math.round(speed)} km/h.`, { memberId: user.id }));
        member.alertState.speedAt = updatedAt;
      }
    }

    const historyPoint = { id: uid('history'), circleId, userId: user.id, lat, lng, accuracy, speed, heading: Number.isFinite(heading) ? heading : null, battery, createdAt: updatedAt };
    const previousHistory = [...data.history].reverse().find(item => item.circleId === circleId && item.userId === user.id);
    const shouldRecord = !previousHistory ||
      Date.now() - new Date(previousHistory.createdAt).getTime() >= LOCATION_HISTORY_MIN_MS ||
      distanceMeters(previousHistory.lat, previousHistory.lng, lat, lng) >= LOCATION_HISTORY_MIN_METERS;
    if (shouldRecord) {
      data.history.push(historyPoint);
      if (data.history.length > 300_000) data.history.splice(0, data.history.length - 300_000);
    }
    tripResult = processTripPoint(data, circleId, savedUser || user, member, pointFromLocation({ lat, lng, accuracy, speed, heading, createdAt: updatedAt }), previous);
  });

  if (!duplicate) {
    emitCircle(circleId, 'location:updated', { userId: user.id, location: emittedLocation, alerts: createdAlerts.length, tripEvent: tripResult?.event || null, trip: tripResult?.trip || null });
    if (tripResult?.event === 'started') emitCircle(circleId, 'trip:started', { userId: user.id, trip: tripResult.trip });
    if (tripResult?.event === 'updated') emitCircle(circleId, 'trip:updated', { userId: user.id, trip: tripResult.trip });
    if (tripResult?.event === 'ended') emitCircle(circleId, 'trip:ended', { userId: user.id, trip: tripResult.trip });
    for (const alert of createdAlerts) emitCircle(circleId, 'alert:new', { alert });
  }
  return { ok: true, duplicate, updatedAt: emittedLocation?.updatedAt || updatedAt, location: emittedLocation, alertsCreated: createdAlerts.length, tripEvent: tripResult?.event || null, trip: tripResult?.trip || null };
}

app.get('/api/circles/:circleId/locations', auth, requireMembership, (req, res) => {
  const locations = store.data.locations
    .filter(item => item.circleId === req.params.circleId && membership(req.params.circleId, item.userId))
    .map(locationPublic);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ locations, serverTime: now() });
});

app.post('/api/circles/:circleId/location', auth, requireMembership, async (req, res) => {
  try {
    const result = await saveLocationUpdate(req.params.circleId, req.user, req.membership, req.body);
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || 'Falha ao guardar localização.' });
  }
});

// Emite uma credencial por instalação para entrega nativa em segundo plano.
app.post('/api/mobile/tracking-token', auth, async (req, res) => {
  const deviceId = cleanText(req.body.deviceId, 120);
  const deviceName = cleanText(req.body.deviceName || 'Android', 120);
  if (!deviceId) return res.status(400).json({ error: 'Identificador do dispositivo necessário.' });
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashTrackingToken(rawToken);
  const createdAt = now();
  const expiresAt = new Date(Date.now() + 180 * 24 * 3600_000).toISOString();
  await store.mutate(data => {
    data.mobileDevices ||= [];
    for (const item of data.mobileDevices.filter(item => item.userId === req.user.id && item.deviceId === deviceId && !item.revokedAt)) item.revokedAt = createdAt;
    data.mobileDevices.push({ id: uid('device'), userId: req.user.id, deviceId, deviceName, tokenHash, createdAt, expiresAt, lastUsedAt: null, revokedAt: null });
    if (data.mobileDevices.length > 20_000) data.mobileDevices = data.mobileDevices.filter(item => !item.revokedAt || new Date(item.revokedAt).getTime() > Date.now() - 30 * 24 * 3600_000);
  });
  res.status(201).json({
    trackingToken: rawToken,
    nativeLocationPath: `/api/mobile/native-location/${rawToken}`,
    expiresAt
  });
});

app.delete('/api/mobile/tracking-token/:deviceId', auth, async (req, res) => {
  const deviceId = cleanText(req.params.deviceId, 120);
  await store.mutate(data => {
    for (const item of (data.mobileDevices || []).filter(item => item.userId === req.user.id && item.deviceId === deviceId && !item.revokedAt)) item.revokedAt = now();
  });
  res.json({ ok: true });
});

const nativeLocationLimiter = rateLimit({ windowMs: 60_000, limit: 180, standardHeaders: 'draft-8', legacyHeaders: false });
app.post('/api/mobile/native-location/:trackingToken', nativeLocationLimiter, async (req, res) => {
  if (!/^[a-f0-9]{64}$/i.test(String(req.params.trackingToken || ''))) return res.status(401).json({ error: 'Credencial nativa inválida.' });
  const tokenHash = hashTrackingToken(req.params.trackingToken);
  const device = (store.data.mobileDevices || []).find(item => item.tokenHash === tokenHash && !item.revokedAt && new Date(item.expiresAt).getTime() > Date.now());
  if (!device) return res.status(401).json({ error: 'Credencial nativa inválida ou expirada.' });
  const user = store.data.users.find(item => item.id === device.userId);
  if (!user) return res.status(401).json({ error: 'Conta não encontrada.' });
  const requestedTime = Number(req.body.time);
  const nativeTime = Number.isFinite(requestedTime) && requestedTime > 0 ? requestedTime : Date.now();
  const payload = {
    lat: Number(req.body.latitude ?? req.body.lat),
    lng: Number(req.body.longitude ?? req.body.lng),
    accuracy: Number(req.body.accuracy || 0),
    speed: Number.isFinite(Number(req.body.speed)) ? Math.max(0, Number(req.body.speed) * 3.6) : 0,
    heading: req.body.bearing ?? req.body.heading ?? null,
    readingId: `native-${device.deviceId}-${nativeTime}`,
    clientTimestamp: new Date(nativeTime).toISOString()
  };
  const memberships = store.data.memberships.filter(item => item.userId === user.id && item.sharing !== false);
  const results = [];
  for (const item of memberships) {
    try {
      results.push({ circleId: item.circleId, ...(await saveLocationUpdate(item.circleId, user, item, payload)) });
    } catch (error) {
      results.push({ circleId: item.circleId, ok: false, status: error.status || 500, error: error.message });
    }
  }
  device.lastUsedAt = now();
  store.save().catch(error => console.warn('Falha ao actualizar dispositivo nativo:', error.message));
  const ok = results.some(item => item.ok !== false);
  res.status(ok ? 200 : memberships.length ? 500 : 409).json({ ok, results, serverTime: now() });
});

// Endpoint único para APK/WebView: grava a mesma leitura em todos os círculos onde a partilha está activa.
app.post('/api/mobile/location', auth, async (req, res) => {
  const memberships = store.data.memberships.filter(item => item.userId === req.user.id && item.sharing !== false);
  if (!memberships.length) return res.status(409).json({ error: 'Não existem círculos com partilha activa.' });
  const results = [];
  for (const item of memberships) {
    try {
      results.push({ circleId: item.circleId, ...(await saveLocationUpdate(item.circleId, req.user, item, req.body)) });
    } catch (error) {
      results.push({ circleId: item.circleId, ok: false, status: error.status || 500, error: error.message });
    }
  }
  const ok = results.some(item => item.ok !== false);
  res.status(ok ? 200 : 500).json({ ok, results, serverTime: now() });
});

app.post('/api/circles/:circleId/heartbeat', auth, requireMembership, async (req, res) => {
  await store.mutate(data => {
    const user = data.users.find(item => item.id === req.user.id);
    user.lastSeenAt = now();
  });
  res.json({ ok: true });
});

app.post('/api/circles/:circleId/checkin', auth, requireMembership, async (req, res) => {
  let alert;
  await store.mutate(data => {
    alert = createAlert(data, req.params.circleId, 'checkin', `${req.user.name} está bem`, 'Check-in de segurança enviado ao círculo.', { memberId: req.user.id, readBy: [req.user.id] });
  });
  emitCircle(req.params.circleId, 'alert:new', { alert });
  res.status(201).json({ alert });
});

app.post('/api/circles/:circleId/sos', auth, requireMembership, async (req, res) => {
  const current = store.data.sosEvents.find(item => item.circleId === req.params.circleId && item.userId === req.user.id && !item.cancelledAt);
  if (current) return res.json({ sos: current });
  const location = store.data.locations.find(item => item.circleId === req.params.circleId && item.userId === req.user.id);
  const sos = { id: uid('sos'), circleId: req.params.circleId, userId: req.user.id, lat: location?.lat ?? null, lng: location?.lng ?? null, createdAt: now(), cancelledAt: null };
  let alert;
  await store.mutate(data => {
    data.sosEvents.push(sos);
    alert = createAlert(data, req.params.circleId, 'sos', `SOS de ${req.user.name}`, 'Foi activado um alerta de emergência. Verifique a localização e contacte o membro.', { memberId: req.user.id, readBy: [req.user.id] });
  });
  emitCircle(req.params.circleId, 'sos:activated', { sos, alert });
  res.status(201).json({ sos });
});

app.post('/api/circles/:circleId/sos/cancel', auth, requireMembership, async (req, res) => {
  let sos;
  await store.mutate(data => {
    sos = [...data.sosEvents].reverse().find(item => item.circleId === req.params.circleId && item.userId === req.user.id && !item.cancelledAt);
    if (sos) sos.cancelledAt = now();
    if (sos) createAlert(data, req.params.circleId, 'system', `SOS cancelado por ${req.user.name}`, 'O alerta de emergência foi cancelado.', { memberId: req.user.id, readBy: [req.user.id] });
  });
  if (!sos) return res.status(404).json({ error: 'Não existe SOS activo.' });
  emitCircle(req.params.circleId, 'sos:cancelled', { sosId: sos.id, userId: req.user.id });
  res.json({ ok: true });
});

app.post('/api/circles/:circleId/messages', auth, requireMembership, async (req, res) => {
  const text = cleanText(req.body.text, 500);
  if (!text) return res.status(400).json({ error: 'A mensagem está vazia.' });
  const message = { id: uid('message'), circleId: req.params.circleId, senderId: req.user.id, text, createdAt: now() };
  await store.mutate(data => {
    data.messages.push(message);
    if (data.messages.length > 50_000) data.messages.splice(0, data.messages.length - 50_000);
    const member = data.memberships.find(item => item.circleId === req.params.circleId && item.userId === req.user.id);
    member.lastMessageReadAt = message.createdAt;
  });
  emitCircle(req.params.circleId, 'message:new', { message });
  res.status(201).json({ message });
});

app.post('/api/circles/:circleId/messages/read', auth, requireMembership, async (req, res) => {
  await store.mutate(data => {
    data.memberships.find(item => item.id === req.membership.id).lastMessageReadAt = now();
  });
  res.json({ ok: true });
});

app.post('/api/circles/:circleId/alerts/read', auth, requireMembership, async (req, res) => {
  await store.mutate(data => {
    for (const alert of data.alerts.filter(item => item.circleId === req.params.circleId)) {
      alert.readBy ||= [];
      if (!alert.readBy.includes(req.user.id)) alert.readBy.push(req.user.id);
    }
  });
  emitUser(req.user.id, 'alerts:read', { circleId: req.params.circleId });
  res.json({ ok: true });
});

app.post('/api/circles/:circleId/places', auth, requireMembership, requireManager, async (req, res) => {
  const place = parsePlace(req.body, req.params.circleId);
  if (place.error) return res.status(400).json({ error: place.error });
  await store.mutate(data => data.places.push(place));
  emitCircle(req.params.circleId);
  res.status(201).json({ place });
});

app.patch('/api/circles/:circleId/places/:placeId', auth, requireMembership, requireManager, async (req, res) => {
  const existing = store.data.places.find(item => item.id === req.params.placeId && item.circleId === req.params.circleId);
  if (!existing) return res.status(404).json({ error: 'Lugar não encontrado.' });
  const parsed = parsePlace({ ...existing, ...req.body }, req.params.circleId, existing.id);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  await store.mutate(data => Object.assign(data.places.find(item => item.id === existing.id), parsed));
  emitCircle(req.params.circleId);
  res.json({ place: parsed });
});

app.delete('/api/circles/:circleId/places/:placeId', auth, requireMembership, requireManager, async (req, res) => {
  const exists = store.data.places.some(item => item.id === req.params.placeId && item.circleId === req.params.circleId);
  if (!exists) return res.status(404).json({ error: 'Lugar não encontrado.' });
  await store.mutate(data => { data.places = data.places.filter(item => item.id !== req.params.placeId); });
  emitCircle(req.params.circleId);
  res.json({ ok: true });
});

app.get('/api/circles/:circleId/trips', auth, requireMembership, (req, res) => {
  const userId = cleanText(req.query.userId, 80);
  const limit = Math.min(Math.max(Number(req.query.limit || 100), 1), 300);
  const trips = store.data.trips
    .filter(item => item.circleId === req.params.circleId && (!userId || item.userId === userId))
    .sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt))
    .slice(0, limit)
    .map(item => tripSummary(item, false));
  res.json({ trips });
});

app.get('/api/circles/:circleId/trips/:tripId', auth, requireMembership, async (req, res) => {
  const trip = store.data.trips.find(item => item.id === req.params.tripId && item.circleId === req.params.circleId);
  if (!trip) return res.status(404).json({ error: 'Viagem não encontrada.' });
  if (req.query.match === 'true' && trip.status === 'completed' && !trip.matchedGeometry) {
    try {
      const matched = await matchTripToRoads(trip);
      if (matched) await store.mutate(data => { const saved = data.trips.find(item => item.id === trip.id); if (saved) saved.matchedGeometry = matched; });
    } catch (error) {
      console.warn('Não foi possível ajustar a viagem às estradas:', error.message);
    }
  }
  res.json({ trip: tripSummary(store.data.trips.find(item => item.id === trip.id), true) });
});

app.post('/api/circles/:circleId/route', auth, requireMembership, async (req, res) => {
  const currentLocation = store.data.locations.find(item => item.circleId === req.params.circleId && item.userId === req.user.id);
  const from = req.body.from || currentLocation;
  let to = req.body.to || null;
  if (req.body.memberId) {
    if (!membership(req.params.circleId, req.body.memberId)) return res.status(404).json({ error: 'Membro não encontrado neste círculo.' });
    to = store.data.locations.find(item => item.circleId === req.params.circleId && item.userId === req.body.memberId);
  }
  const fromLat = Number(from?.lat), fromLng = Number(from?.lng), toLat = Number(to?.lat), toLng = Number(to?.lng);
  if (![fromLat, fromLng, toLat, toLng].every(Number.isFinite)) return res.status(400).json({ error: 'A origem e o destino precisam de localização válida.' });
  const coordinates = `${fromLng},${fromLat};${toLng},${toLat}`;
  const url = `${ROUTING_BASE_URL}/route/v1/driving/${coordinates}?alternatives=3&steps=true&geometries=geojson&overview=full`;
  try {
    const data = await fetchRoutingJson(url);
    if (data.code !== 'Ok' || !Array.isArray(data.routes)) throw new Error(data.message || 'Nenhuma rota encontrada');
    const routes = data.routes.slice(0, 3).map((route, index) => ({
      id: `route-${index + 1}`,
      distanceMeters: Math.round(route.distance || 0),
      durationSeconds: Math.round(route.duration || 0),
      geometry: (route.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng]),
      steps: (route.legs || []).flatMap(leg => (leg.steps || []).map(step => ({
        name: step.name || 'Via sem nome',
        distanceMeters: Math.round(step.distance || 0),
        durationSeconds: Math.round(step.duration || 0),
        type: step.maneuver?.type || '',
        modifier: step.maneuver?.modifier || ''
      })))
    }));
    res.json({ provider: 'OSRM/OpenStreetMap', routes, from: { lat: fromLat, lng: fromLng }, to: { lat: toLat, lng: toLng } });
  } catch (error) {
    console.warn('Falha no serviço de rotas:', error.message);
    res.status(502).json({ error: 'O serviço de rotas está temporariamente indisponível. Tente novamente.' });
  }
});

app.get('/api/account/export', auth, (req, res) => {
  const circleIds = userCircleIds(req.user.id);
  const exportData = {
    exportedAt: now(),
    user: publicUser(req.user),
    circles: store.data.circles.filter(item => circleIds.includes(item.id)),
    memberships: store.data.memberships.filter(item => circleIds.includes(item.circleId)),
    locations: store.data.locations.filter(item => circleIds.includes(item.circleId)),
    places: store.data.places.filter(item => circleIds.includes(item.circleId)),
    alerts: store.data.alerts.filter(item => circleIds.includes(item.circleId)),
    messages: store.data.messages.filter(item => circleIds.includes(item.circleId)),
    history: store.data.history.filter(item => item.userId === req.user.id),
    trips: store.data.trips.filter(item => circleIds.includes(item.circleId))
  };
  res.setHeader('Content-Disposition', `attachment; filename="circulo360-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(exportData);
});

app.delete('/api/account', auth, async (req, res) => {
  const password = String(req.body.password || '');
  if (!(await bcrypt.compare(password, req.user.passwordHash))) return res.status(401).json({ error: 'Senha incorrecta.' });
  const owned = store.data.circles.filter(item => item.ownerId === req.user.id);
  if (owned.some(circle => store.data.memberships.filter(member => member.circleId === circle.id).length > 1)) {
    return res.status(409).json({ error: 'Remova os outros membros dos círculos que possui antes de apagar a conta.' });
  }
  const userId = req.user.id;
  const circleIds = userCircleIds(userId);
  await store.mutate(data => {
    const ownedIds = data.circles.filter(item => item.ownerId === userId).map(item => item.id);
    data.circles = data.circles.filter(item => !ownedIds.includes(item.id));
    data.memberships = data.memberships.filter(item => item.userId !== userId && !ownedIds.includes(item.circleId));
    data.locations = data.locations.filter(item => item.userId !== userId && !ownedIds.includes(item.circleId));
    data.places = data.places.filter(item => !ownedIds.includes(item.circleId));
    data.alerts = data.alerts.filter(item => !ownedIds.includes(item.circleId));
    data.messages = data.messages.filter(item => item.senderId !== userId && !ownedIds.includes(item.circleId));
    data.history = data.history.filter(item => item.userId !== userId && !ownedIds.includes(item.circleId));
    data.trips = data.trips.filter(item => item.userId !== userId && !ownedIds.includes(item.circleId));
    data.sosEvents = data.sosEvents.filter(item => item.userId !== userId && !ownedIds.includes(item.circleId));
    data.mobileDevices = (data.mobileDevices || []).filter(item => item.userId !== userId);
    data.users = data.users.filter(item => item.id !== userId);
  });
  for (const circleId of circleIds) emitCircle(circleId);
  io.to(`user:${userId}`).emit('session:ended', { reason: 'account-deleted' });
  res.json({ ok: true });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

function setStaticHeaders(res, filePath) {
  const name = path.basename(filePath);
  const extension = path.extname(filePath).toLowerCase();
  if (name === 'sw.js' || extension === '.html') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  } else if (extension === '.css' || extension === '.js' || extension === '.json') {
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  } else {
    res.setHeader('Cache-Control', 'public, max-age=86400');
  }
  if (name === 'sw.js') res.setHeader('Service-Worker-Allowed', '/');
}

const staticOptions = {
  etag: true,
  lastModified: true,
  fallthrough: false,
  setHeaders: setStaticHeaders
};

// Assets com rotas absolutas: funcionam da mesma forma em localhost e pelo IP da rede.
app.use('/css', express.static(path.join(PUBLIC_DIR, 'css'), staticOptions));
app.use('/js', express.static(path.join(PUBLIC_DIR, 'js'), staticOptions));
app.use('/assets', express.static(path.join(PUBLIC_DIR, 'assets'), staticOptions));
function sendFirstExistingFile(res, candidates, contentType, fallbackUrl = '') {
  const filePath = candidates.find(candidate => fs.existsSync(candidate));
  if (!filePath) {
    if (fallbackUrl) return res.redirect(302, fallbackUrl);
    return res.status(503).type('text/plain').send('Asset da aplicação indisponível.');
  }
  setStaticHeaders(res, filePath);
  if (contentType) res.type(contentType);
  return res.sendFile(filePath);
}

app.get('/vendor/leaflet/leaflet.css', (_req, res) => sendFirstExistingFile(res, [
  path.join(PUBLIC_DIR, 'vendor', 'leaflet', 'leaflet.css'),
  path.join(LEAFLET_DIST_DIR, 'leaflet.css')
], 'text/css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'));

app.get('/vendor/leaflet/leaflet.js', (_req, res) => sendFirstExistingFile(res, [
  path.join(PUBLIC_DIR, 'vendor', 'leaflet', 'leaflet.js'),
  path.join(LEAFLET_DIST_DIR, 'leaflet.js')
], 'application/javascript', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'));

const LEAFLET_IMAGE_FILES = new Set(['marker-icon.png', 'marker-icon-2x.png', 'marker-shadow.png']);
app.get('/vendor/leaflet/images/:file', (req, res) => {
  const file = path.basename(String(req.params.file || ''));
  if (!LEAFLET_IMAGE_FILES.has(file)) return res.status(404).type('text/plain').send('Imagem não encontrada.');
  return sendFirstExistingFile(res, [
    path.join(PUBLIC_DIR, 'vendor', 'leaflet', 'images', file),
    path.join(LEAFLET_DIST_DIR, 'images', file)
  ], 'image/png', `https://unpkg.com/leaflet@1.9.4/dist/images/${encodeURIComponent(file)}`);
});

app.get('/vendor/socket.io/socket.io.min.js', (_req, res) => sendFirstExistingFile(res, [
  path.join(PUBLIC_DIR, 'vendor', 'socket.io', 'socket.io.min.js'),
  path.join(SOCKET_IO_CLIENT_DIST_DIR, 'socket.io.min.js'),
  path.join(SOCKET_IO_CLIENT_DIST_DIR, 'socket.io.js')
], 'application/javascript', '/socket.io/socket.io.js'));

app.get('/manifest.json', (_req, res) => {
  setStaticHeaders(res, path.join(PUBLIC_DIR, 'manifest.json'));
  res.type('application/manifest+json').sendFile(path.join(PUBLIC_DIR, 'manifest.json'));
});
app.get('/sw.js', (_req, res) => {
  setStaticHeaders(res, path.join(PUBLIC_DIR, 'sw.js'));
  res.type('application/javascript').sendFile(path.join(PUBLIC_DIR, 'sw.js'));
});
app.get('/reset-cache.html', (_req, res) => {
  setStaticHeaders(res, path.join(PUBLIC_DIR, 'reset-cache.html'));
  res.type('html').sendFile(path.join(PUBLIC_DIR, 'reset-cache.html'));
});
app.get(['/', '/index.html'], (_req, res) => {
  setStaticHeaders(res, path.join(PUBLIC_DIR, 'index.html'));
  res.type('html').sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// Nunca devolve index.html para um asset inexistente; isso evita CSS com MIME text/html.
app.get('*', (req, res) => {
  if (/\.[a-z0-9]{1,8}$/i.test(req.path)) {
    return res.status(404).type('text/plain').send('Ficheiro estático não encontrado.');
  }
  setStaticHeaders(res, path.join(PUBLIC_DIR, 'index.html'));
  return res.type('html').sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token || socket.handshake.headers.authorization?.replace(/^Bearer\s+/i, '');
    if (!token) return next(new Error('unauthorized'));
    const payload = decodeToken(token);
    const user = store.data.users.find(item => item.id === payload.sub);
    if (!user) return next(new Error('unauthorized'));
    socket.user = user;
    next();
  } catch (_) {
    next(new Error('unauthorized'));
  }
});

io.on('connection', async socket => {
  const userId = socket.user.id;
  socket.join(`user:${userId}`);
  for (const circleId of userCircleIds(userId)) socket.join(`circle:${circleId}`);
  if (!socketUsers.has(userId)) socketUsers.set(userId, new Set());
  socketUsers.get(userId).add(socket.id);
  await store.mutate(data => { const user = data.users.find(item => item.id === userId); if (user) user.lastSeenAt = now(); });
  for (const circleId of userCircleIds(userId)) emitCircle(circleId, 'presence:changed', { userId, online: true });

  socket.on('location:update', async (payload = {}, acknowledge = () => {}) => {
    const circleId = cleanText(payload.circleId, 100);
    const memberRecord = membership(circleId, userId);
    if (!circleId || !memberRecord) return acknowledge({ ok: false, status: 403, error: 'Não pertence a este círculo.' });
    try {
      const result = await saveLocationUpdate(circleId, socket.user, memberRecord, payload.location || payload);
      acknowledge({ ok: true, result });
    } catch (error) {
      acknowledge({ ok: false, status: error.status || 500, error: error.message || 'Falha ao sincronizar localização.' });
    }
  });

  socket.on('disconnect', async () => {
    const set = socketUsers.get(userId);
    if (set) {
      set.delete(socket.id);
      if (!set.size) socketUsers.delete(userId);
    }
    await store.mutate(data => { const user = data.users.find(item => item.id === userId); if (user) user.lastSeenAt = now(); });
    for (const circleId of userCircleIds(userId)) emitCircle(circleId, 'presence:changed', { userId, online: Boolean(socketUsers.get(userId)?.size) });
  });
});


function normalizeGeocodingResult(item) {
  const lat = Number(item?.lat);
  const lng = Number(item?.lon ?? item?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const address = item.address || {};
  const primary = cleanText(
    item.namedetails?.name || item.name || address.amenity || address.building || address.shop || address.tourism ||
    address.road || address.neighbourhood || address.suburb || address.city || address.town || address.village || item.display_name,
    120
  );
  const locality = cleanText(
    [address.road, address.neighbourhood || address.suburb, address.city || address.town || address.village, address.state, address.country]
      .filter(Boolean).join(', '),
    240
  );
  return {
    id: cleanText(`${item.place_id || ''}:${item.osm_type || ''}:${item.osm_id || ''}`, 120),
    name: primary || 'Local seleccionado',
    displayName: cleanText(item.display_name || locality || `${lat.toFixed(6)}, ${lng.toFixed(6)}`, 300),
    address: locality || cleanText(item.display_name, 240),
    lat,
    lng,
    category: cleanText(item.category || item.class || '', 50),
    type: cleanText(item.type || '', 50)
  };
}

function parsePlace(body, circleId, id = uid('place')) {
  const name = cleanText(body.name, 60);
  const address = cleanText(body.address, 120);
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  const radius = Math.round(Number(body.radius || 300));
  if (name.length < 2) return { error: 'Informe o nome do lugar.' };
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return { error: 'Coordenadas inválidas.' };
  if (radius < 50 || radius > 5000) return { error: 'O raio deve estar entre 50 e 5000 metros.' };
  return { id, circleId, name, address, lat, lng, radius, alerts: body.alerts !== false, icon: cleanText(body.icon || '⌂', 4), createdAt: body.createdAt || now() };
}
function nearestPlace(data, circleId, lat, lng) {
  let nearest = null;
  for (const place of data.places.filter(item => item.circleId === circleId)) {
    const distance = distanceMeters(lat, lng, place.lat, place.lng);
    if (!nearest || distance < nearest.distance) nearest = { place, distance };
  }
  return nearest;
}
async function removeMembershipData(circleId, userId) {
  await store.mutate(data => {
    data.memberships = data.memberships.filter(item => !(item.circleId === circleId && item.userId === userId));
    data.locations = data.locations.filter(item => !(item.circleId === circleId && item.userId === userId));
    data.history = data.history.filter(item => !(item.circleId === circleId && item.userId === userId));
    data.trips = data.trips.filter(item => !(item.circleId === circleId && item.userId === userId));
    for (const event of data.sosEvents.filter(item => item.circleId === circleId && item.userId === userId && !item.cancelledAt)) event.cancelledAt = now();
  });
}
function joinUserSocketsToCircle(userId, circleId) {
  const ids = socketUsers.get(userId);
  for (const socketId of ids || []) io.sockets.sockets.get(socketId)?.join(`circle:${circleId}`);
}
function leaveUserSocketsFromCircle(userId, circleId) {
  const ids = socketUsers.get(userId);
  for (const socketId of ids || []) io.sockets.sockets.get(socketId)?.leave(`circle:${circleId}`);
}

process.on('unhandledRejection', error => console.error('Unhandled rejection:', error));
process.on('uncaughtException', error => console.error('Uncaught exception:', error));

(async () => {
  await store.init();
  const listenPort = USE_HTTPS ? HTTPS_PORT : PORT;
  server.listen(listenPort, HOST, () => {
    const protocol = USE_HTTPS ? 'https' : 'http';
    console.log(`\nCírculo360 disponível em ${protocol}://localhost:${listenPort}`);
    for (const ip of localIps()) console.log(`Rede local: ${protocol}://${ip}:${listenPort}`);
    if (!USE_HTTPS) console.log('Nota: GPS no telemóvel normalmente exige HTTPS. Use npm run https ou publique atrás de HTTPS.');
    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.includes('troque-esta')) console.log('JWT_SECRET seguro gerado automaticamente em data/server-secret.txt.');
    console.log(`Base JSON: ${DB_PATH}`);
    console.log(`Ambiente: ${NODE_ENV} • CORS: ${[...CORS_ORIGINS].join(', ')}\n`);
  });
})();
