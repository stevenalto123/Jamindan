const jwt = require('jsonwebtoken');
const db = require('../config/db');

const isInvalidProductionSecret = (secret) => !secret || secret === 'fallback_secret';

if (process.env.NODE_ENV === 'production' && isInvalidProductionSecret((process.env.JWT_SECRET || '').trim())) {
  throw new Error('[FATAL SECURITY ERROR] JWT_SECRET environment variable must be set to a strong secret in production.');
}

let warnedMissingSecret = false;
const getJwtSecret = () => {
  const secret = (process.env.JWT_SECRET || '').trim();
  if (process.env.NODE_ENV === 'production' && isInvalidProductionSecret(secret)) {
    throw new Error('[FATAL SECURITY ERROR] JWT_SECRET environment variable must be set to a strong secret in production.');
  }
  if (secret) return secret;
  if (!warnedMissingSecret) {
    warnedMissingSecret = true;
    console.warn('[DEV WARNING] JWT_SECRET env var is not set; using local development secret.');
  }
  return 'dev_only_local_jwt_secret';
};

// Bounded 20-second TTL cache for user auth status (explicitly evicted on deactivation/role/verify/delete)
const AUTH_CACHE_TTL_MS = 20 * 1000;
const AUTH_CACHE_MAX_SIZE = 2000;
const authUserCache = new Map();

const invalidateAuthCache = (userId) => {
  if (userId === undefined || userId === null) {
    authUserCache.clear();
    return;
  }
  authUserCache.delete(Number(userId));
  authUserCache.delete(String(userId));
};

const getActiveUserById = async (userId) => {
  const key = Number(userId);
  if (!Number.isFinite(key)) return null;

  const now = Date.now();
  const cached = authUserCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.user;
  }

  const [rows] = await db.execute(
    'SELECT id, username, role, agency_type, is_active, is_verified FROM users WHERE id = ?',
    [key]
  );
  const user = rows[0] || null;

  if (authUserCache.size >= AUTH_CACHE_MAX_SIZE) {
    const oldestKey = authUserCache.keys().next().value;
    if (oldestKey !== undefined) authUserCache.delete(oldestKey);
  }
  authUserCache.set(key, { user, expiresAt: now + AUTH_CACHE_TTL_MS });
  return user;
};

const authRequired = async (req, res, next) => {
  const authHeader = req.headers['authorization'];
  if (!authHeader) {
    return res.status(401).json({ message: 'Authorization header missing' });
  }

  const token = authHeader.split(' ')[1];
  if (!token) {
    return res.status(401).json({ message: 'Token missing' });
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret());
    
    // Verify user still exists, is active, and (if Resident) is verified (cached 20s, evicted immediately on status/role change)
    const user = await getActiveUserById(decoded.id);

    if (!user) {
      return res.status(401).json({ message: 'User no longer exists' });
    }
    if (!user.is_active) {
      return res.status(403).json({ message: 'Account is deactivated. Please contact administrator.' });
    }
    if (user.role === 'Resident' && !user.is_verified) {
      return res.status(403).json({ message: 'Account pending verification.' });
    }

    req.user = {
      id: user.id,
      username: user.username,
      role: user.role,
      agency_type: user.agency_type
    };
    next();
  } catch (error) {
    console.error('JWT Verification Error:', error);
    return res.status(401).json({ message: 'Invalid or expired token' });
  }
};

const requireRole = (allowedRoles) => {
  const roles = (Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles]).map(r => String(r).toLowerCase());
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Unauthorized' });
    }
    const userRole = String(req.user.role || '').toLowerCase();
    if (!roles.includes(userRole)) {
      return res.status(403).json({ message: 'Access denied: insufficient permissions' });
    }
    next();
  };
};

module.exports = {
  authRequired,
  requireRole,
  getJwtSecret,
  getActiveUserById,
  invalidateAuthCache
};
