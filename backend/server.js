const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const db = require('./config/db'); // ensure DB tables initialized & seeded - triggered schema sync
const { getJwtSecret } = require('./middleware/auth');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const dns = require('dns');
dns.setDefaultResultOrder('ipv4first'); // Force IPv4 globally for Render to fix SMTP IPv6 ENETUNREACH error

app.set('trust proxy', 1); // Trust Render reverse proxy for rate limiter

// Shared CORS origin validator for both Express and Socket.IO
const envOrigins = (process.env.CLIENT_ORIGIN || '')
  .split(',')
  .map(o => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const allowedOrigins = Array.from(new Set([
  'https://jamindan-flax.vercel.app',
  'https://jamindann.netlify.app',
  'capacitor://localhost',
  'ionic://localhost',
  'https://localhost',
  ...envOrigins,
  ...(process.env.NODE_ENV !== 'production' ? ['http://localhost:5173', 'http://localhost:5174'] : [])
]));

const isOriginAllowed = (origin) => {
  if (!origin) return true;
  const normalized = origin.replace(/\/+$/, '');
  if (allowedOrigins.includes(normalized)) return true;
  if (process.env.NODE_ENV !== 'production') {
    try {
      const originUrl = new URL(normalized);
      if (
        ['http:', 'https:'].includes(originUrl.protocol) &&
        (originUrl.hostname === 'localhost' || originUrl.hostname === '127.0.0.1')
      ) {
        return true;
      }
    } catch (e) {
      return false;
    }
  }
  return false;
};

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: function (origin, callback) {
      if (isOriginAllowed(origin)) return callback(null, true);
      return callback(new Error('CORS Policy violation: unauthorized origin'), false);
    },
    methods: ['GET', 'POST', 'PUT'],
    credentials: true
  }
});

// Expose io to routes
app.set('io', io);

const PORT = process.env.PORT || 5000;

app.use(cors({
  origin: function (origin, callback) {
    if (isOriginAllowed(origin)) return callback(null, true);
    return callback(new Error('CORS Policy violation: unauthorized origin'), false);
  },
  credentials: true
}));

// Harden Express headers & payload limits
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  next();
});

// Body parsing middleware (capped at 5MB to prevent DoS while supporting profile avatars)
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

// Rate Limiting Security
const rateLimit = require('express-rate-limit');

// 1. Global API Rate Limiter (Max 3000 requests per 15 minutes per IP)
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, 
  max: 3000, 
  message: { message: 'Too many requests from this IP, please try again after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Apply Global Limiter to all API routes
app.use('/api', globalLimiter);

// Serve uploaded files statically
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Import Routes
const authRoutes = require('./routes/authRoutes');
const incidentRoutes = require('./routes/incidentRoutes');
const userRoutes = require('./routes/userRoutes');
const newsRoutes = require('./routes/newsRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');
const householdRoutes = require('./routes/householdRoutes');
const emergencyRoutes = require('./routes/emergencyRoutes');
const pushRoutes = require('./routes/pushRoutes');
const settingsRoutes = require('./routes/settingsRoutes');
const vehicleRoutes = require('./routes/vehicleRoutes');
const analyticsRoutes = require('./routes/analyticsRoutes');

// Mount Routes
app.use('/api/auth', authRoutes);
app.use('/api/incidents', incidentRoutes);
app.use('/api/users', userRoutes);
app.use('/api/news', newsRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/household', householdRoutes);
app.use('/api/emergency', emergencyRoutes);
app.use('/api/push', pushRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/vehicles', vehicleRoutes);
app.use('/api/analytics', analyticsRoutes);

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'Jamindan Emergency Response API is running' });
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Unhandled Error:', err);
  if (err && (err.name === 'MulterError' || err.code === 'LIMIT_FILE_SIZE' || /only (image|video)/i.test(err.message || ''))) {
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'Uploaded file is too large.'
      : (err.message || 'Invalid file upload');
    return res.status(400).json({ message });
  }
  const status = err.status || (err.message && err.message.startsWith('CORS Policy') ? 403 : 500);
  res.status(status).json({
    message: err.message || 'Internal Server Error'
  });
});

// Helper: verify JWT and confirm user is active & verified in TiDB
const verifySocketUserFromToken = async (token) => {
  if (!token || typeof token !== 'string') return null;
  try {
    const decoded = jwt.verify(token, getJwtSecret());
    if (!decoded || !decoded.id) return null;
    const [rows] = await db.execute(
      'SELECT id, username, role, agency_type, is_active, is_verified FROM users WHERE id = ?',
      [decoded.id]
    );
    const user = rows[0];
    if (!user || !user.is_active) return null;
    if (user.role === 'Resident' && !user.is_verified) return null;
    return {
      id: user.id,
      username: user.username,
      role: user.role,
      agency_type: user.agency_type
    };
  } catch (err) {
    return null;
  }
};

const verifyActiveSocketUser = async (userId) => {
  if (!userId) return null;
  try {
    const [rows] = await db.execute(
      'SELECT id, username, role, agency_type, is_active, is_verified FROM users WHERE id = ?',
      [userId]
    );
    const user = rows[0];
    if (!user || !user.is_active) return null;
    if (user.role === 'Resident' && !user.is_verified) return null;
    return {
      id: user.id,
      username: user.username,
      role: user.role,
      agency_type: user.agency_type
    };
  } catch (err) {
    return null;
  }
};

const evictSocketFromPrivateRooms = (socket) => {
  if (!socket) return;
  for (const room of Array.from(socket.rooms || [])) {
    if (room.startsWith('role:') || room.startsWith('user:') || room.startsWith('incident-')) {
      socket.leave(room);
    }
  }
  socket.user = null;
};

// Optional JWT verification on Socket.IO handshake (allows public NDRRMC alert listeners while isolating authenticated rooms)
io.use(async (socket, next) => {
  const rawAuthHeader = socket.handshake?.headers?.authorization;
  const headerToken = typeof rawAuthHeader === 'string' && rawAuthHeader.startsWith('Bearer ')
    ? rawAuthHeader.slice(7)
    : null;
  const token = socket.handshake?.auth?.token || headerToken;
  if (token) {
    socket.user = await verifySocketUserFromToken(token);
  } else {
    socket.user = null;
  }
  next();
});

// WebRTC Signaling & Room-Scoped Real-Time Events
io.on('connection', (socket) => {
  console.log('New Socket.IO Connection:', socket.id);

  // Join authenticated sockets into role-scoped and user-scoped rooms only
  if (socket.user) {
    socket.join(`role:${socket.user.role}`);
    socket.join(`user:${socket.user.id}`);
  }

  socket.on('broadcaster-ready', async (payload) => {
    try {
      if (!socket.user) return;
      const activeUser = await verifyActiveSocketUser(socket.user.id);
      if (!activeUser) {
        evictSocketFromPrivateRooms(socket);
        return;
      }
      socket.user = activeUser;

      const incidentIdRaw = typeof payload === 'object' && payload !== null ? payload.incidentId : payload;
      const parsedId = incidentIdRaw !== undefined && incidentIdRaw !== null ? parseInt(incidentIdRaw, 10) : null;

      let targetIncidentIds = [];
      if (Number.isInteger(parsedId) && parsedId > 0) {
        if (socket.rooms.has(`incident-${parsedId}`)) {
          targetIncidentIds = [parsedId];
        }
      } else {
        targetIncidentIds = Array.from(socket.rooms)
          .filter(r => r.startsWith('incident-'))
          .map(r => parseInt(r.slice('incident-'.length), 10))
          .filter(n => Number.isInteger(n) && n > 0);
      }

      const isPrivileged = activeUser.role === 'Admin' || activeUser.role === 'Responder';
      for (const incId of targetIncidentIds) {
        const [rows] = await db.execute('SELECT reporter_id FROM incidents WHERE id = ?', [incId]);
        if (!rows || rows.length === 0) continue;
        const isOwner = Number(rows[0].reporter_id) === Number(activeUser.id);
        if (!isOwner && !isPrivileged) {
          socket.emit('room-error', { incidentId: incId, message: 'Unauthorized to broadcast on this incident.' });
          continue;
        }
        socket.to(`incident-${incId}`).emit('broadcaster-ready', {
          incidentId: incId,
          broadcasterId: socket.id
        });
      }
    } catch (err) {
      console.error('broadcaster-ready error:', err);
    }
  });

  // Broadcaster (Resident) or Admin/Responder joins the room for a specific incident
  socket.on('join-incident-room', async (payload, callback) => {
    const reply = (res) => {
      if (typeof callback === 'function') callback(res);
    };
    try {
      const incidentIdRaw = typeof payload === 'object' && payload !== null ? payload.incidentId : payload;
      const parsedId = parseInt(incidentIdRaw, 10);
      if (!Number.isInteger(parsedId) || parsedId <= 0) {
        reply({ ok: false, error: 'Invalid incident ID.' });
        return;
      }

      let activeUser = null;
      if (payload && typeof payload === 'object' && payload.token) {
        activeUser = await verifySocketUserFromToken(payload.token);
      } else if (socket.user && socket.user.id) {
        activeUser = await verifyActiveSocketUser(socket.user.id);
      }

      if (!activeUser) {
        evictSocketFromPrivateRooms(socket);
        const msg = 'Authentication required to join incident stream.';
        socket.emit('room-error', { incidentId: parsedId, message: msg });
        reply({ ok: false, error: msg });
        return;
      }

      // If identity or role changed on an existing socket (e.g. token swap), evict stale private rooms first
      if (socket.user && (Number(socket.user.id) !== Number(activeUser.id) || socket.user.role !== activeUser.role)) {
        evictSocketFromPrivateRooms(socket);
      }
      socket.user = activeUser;
      socket.join(`role:${activeUser.role}`);
      socket.join(`user:${activeUser.id}`);

      const [rows] = await db.execute('SELECT id, reporter_id FROM incidents WHERE id = ?', [parsedId]);
      if (!rows || rows.length === 0) {
        const msg = 'Incident not found.';
        socket.emit('room-error', { incidentId: parsedId, message: msg });
        reply({ ok: false, error: msg });
        return;
      }

      const isPrivileged = activeUser.role === 'Admin' || activeUser.role === 'Responder';
      const isOwner = Number(rows[0].reporter_id) === Number(activeUser.id);
      if (!isPrivileged && !isOwner) {
        const msg = 'Unauthorized to join this incident room.';
        socket.emit('room-error', { incidentId: parsedId, message: msg });
        reply({ ok: false, error: msg });
        return;
      }

      const roomName = `incident-${parsedId}`;
      socket.join(roomName);
      console.log(`Socket ${socket.id} joined incident room: ${parsedId}`);
      socket.emit('room-joined', { incidentId: parsedId, room: roomName });
      reply({ ok: true, incidentId: parsedId, room: roomName });
      // Notify others in the room that someone joined (useful for WebRTC renegotiation)
      socket.to(roomName).emit('viewer-joined', socket.id);
    } catch (err) {
      console.error('join-incident-room error:', err);
      reply({ ok: false, error: 'Failed to join incident room.' });
    }
  });

  // Leave a specific incident room cleanly on unmount/navigation
  socket.on('leave-incident-room', (payload, callback) => {
    const incidentIdRaw = typeof payload === 'object' && payload !== null ? payload.incidentId : payload;
    const parsedId = parseInt(incidentIdRaw, 10);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      if (typeof callback === 'function') callback({ ok: false });
      return;
    }
    const roomName = `incident-${parsedId}`;
    socket.leave(roomName);
    if (typeof callback === 'function') callback({ ok: true, incidentId: parsedId });
  });

  // Relay WebRTC Offer from Broadcaster to Viewer
  socket.on('webrtc-offer', (data) => {
    if (!socket.user || !data) return;
    const parsedId = parseInt(data.incidentId, 10);
    if (!Number.isInteger(parsedId) || parsedId <= 0) return;
    const roomName = `incident-${parsedId}`;
    if (!socket.rooms.has(roomName)) return;
    socket.to(roomName).emit('webrtc-offer', { ...data, incidentId: parsedId, senderId: socket.id });
  });

  // Relay WebRTC Answer from Viewer to Broadcaster
  socket.on('webrtc-answer', (data) => {
    if (!socket.user || !data) return;
    const parsedId = parseInt(data.incidentId, 10);
    if (!Number.isInteger(parsedId) || parsedId <= 0) return;
    const roomName = `incident-${parsedId}`;
    if (!socket.rooms.has(roomName)) return;
    socket.to(roomName).emit('webrtc-answer', { ...data, incidentId: parsedId, senderId: socket.id });
  });

  // Relay ICE Candidates
  socket.on('ice-candidate', (data) => {
    if (!socket.user || !data) return;
    const parsedId = parseInt(data.incidentId, 10);
    if (!Number.isInteger(parsedId) || parsedId <= 0) return;
    const roomName = `incident-${parsedId}`;
    if (!socket.rooms.has(roomName)) return;
    socket.to(roomName).emit('ice-candidate', { ...data, incidentId: parsedId, senderId: socket.id });
  });


  socket.on('disconnect', () => {
    console.log('Socket Disconnected:', socket.id);
  });
});

// Start Server
server.listen(PORT, () => {
  console.log(`====================================================`);
  console.log(`Jamindan Emergency Response API server running on port ${PORT}`);
  console.log(`MySQL database connected successfully`);
  console.log(`Socket.IO Signaling Server running`);
  console.log(`Allowed CORS Origins: ${allowedOrigins.join(', ')}`);
  console.log(`====================================================`);
});
