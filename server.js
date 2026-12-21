const crypto = require('crypto');
const express = require('express');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const ROOT = __dirname;

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '64kb' }));

// Safe baseline security headers without blocking AI Studio iframe preview.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  next();
});

// --- Server-side IT Admin authentication ---
// Reads ADMIN_MASTER_PASSWORD from process.env (always overrides any claimed hash).
// When unset in preview, allows a one-time first-run claim flow that hashes the
// chosen password with scrypt and locks itself immediately once configured.
const ADMIN_SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes max; client idle timeout is 90s
const ADMIN_IDLE_TTL_MS = 5 * 60 * 1000;
const adminSessions = new Map(); // token -> { createdAt, lastSeen }
let claimedAdminRecord = null; // { salt, hash } (in-memory only)

// Lightweight sliding-window rate limiter for auth endpoints.
const rateBuckets = new Map();
function isRateLimited(req, bucketName, maxAttempts = 10, windowMs = 10 * 60 * 1000) {
  const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
  const key = `${bucketName}:${ip}`;
  const now = Date.now();
  const entries = (rateBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
  if (entries.length >= maxAttempts) {
    rateBuckets.set(key, entries);
    return true;
  }
  entries.push(now);
  rateBuckets.set(key, entries);
  return false;
}

function isStrongPassword(password) {
  return (
    typeof password === 'string' &&
    password.length >= 8 &&
    password.length <= 200 &&
    /[A-Za-z]/.test(password) &&
    /[0-9]/.test(password)
  );
}

function hashPasswordScrypt(password, saltHex) {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

function verifyPasswordScrypt(password, record) {
  if (!record || typeof record.salt !== 'string' || typeof record.hash !== 'string') return false;
  if (typeof password !== 'string' || !password) return false;
  const computed = crypto.scryptSync(password, Buffer.from(record.salt, 'hex'), 64);
  const expected = Buffer.from(record.hash, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

function verifyEnvPassword(password, envSecret) {
  if (typeof password !== 'string' || typeof envSecret !== 'string' || !envSecret) return false;
  const a = crypto.createHash('sha256').update(password).digest();
  const b = crypto.createHash('sha256').update(envSecret).digest();
  return crypto.timingSafeEqual(a, b);
}

function getEnvAdminPassword() {
  const val = String(process.env.ADMIN_MASTER_PASSWORD || '').trim();
  return val.length > 0 ? val : null;
}

function getEnvResetPhone() {
  const val = String(process.env.ADMIN_RESET_PHONE || '').replace(/\D/g, '');
  return val.length >= 10 ? val : null;
}

function verifyCurrentAdminPassword(candidate) {
  const envPass = getEnvAdminPassword();
  if (envPass) return verifyEnvPassword(candidate, envPass);
  return verifyPasswordScrypt(candidate, claimedAdminRecord);
}

function pruneExpiredSessions() {
  const now = Date.now();
  for (const [token, session] of adminSessions.entries()) {
    if (now - session.createdAt > ADMIN_SESSION_TTL_MS || now - session.lastSeen > ADMIN_IDLE_TTL_MS) {
      adminSessions.delete(token);
    }
  }
}

function extractBearerToken(req) {
  const header = String(req.headers.authorization || '');
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token || null;
}

function requireAdminSession(req, res, next) {
  pruneExpiredSessions();
  const token = extractBearerToken(req);
  if (!token || !adminSessions.has(token)) {
    return res.status(401).json({ error: 'Admin session expired or unauthorized.' });
  }
  const session = adminSessions.get(token);
  session.lastSeen = Date.now();
  req.adminToken = token;
  next();
}

function createAdminSession() {
  pruneExpiredSessions();
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  adminSessions.set(token, { createdAt: now, lastSeen: now });
  return token;
}

// Restrict cross-origin API calls to same-origin when Origin header is present.
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  const origin = req.headers.origin;
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      if (expectedHost && originHost !== expectedHost) {
        return res.status(403).json({ error: 'Cross-origin request rejected.' });
      }
    } catch {
      return res.status(403).json({ error: 'Invalid Origin header.' });
    }
  }
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, uptime: Math.floor(process.uptime()) });
});

app.get('/api/admin/status', (req, res) => {
  pruneExpiredSessions();
  const envManaged = Boolean(getEnvAdminPassword());
  const configured = envManaged || Boolean(claimedAdminRecord);
  const resetEnabled = Boolean(getEnvResetPhone());
  const token = extractBearerToken(req);
  const sessionValid = Boolean(token && adminSessions.has(token));
  if (sessionValid) {
    adminSessions.get(token).lastSeen = Date.now();
  }
  res.json({ configured, envManaged, resetEnabled, sessionValid });
});

app.post('/api/admin/setup', (req, res) => {
  if (isRateLimited(req, 'admin-setup', 8, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many attempts. Please wait and try again.' });
  }
  if (getEnvAdminPassword() || claimedAdminRecord) {
    return res.status(409).json({ error: 'Admin password is already configured.' });
  }
  const password = String(req.body?.password || '');
  if (!isStrongPassword(password)) {
    return res.status(400).json({
      error: 'Password must be at least 8 characters and include both a letter and a number.'
    });
  }
  claimedAdminRecord = hashPasswordScrypt(password);
  const token = createAdminSession();
  res.status(201).json({ ok: true, token });
});

app.post('/api/admin/login', (req, res) => {
  if (isRateLimited(req, 'admin-login', 12, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many login attempts. Please try again later.' });
  }
  if (!getEnvAdminPassword() && !claimedAdminRecord) {
    return res.status(409).json({ error: 'Admin password not configured yet. Complete first-run setup.' });
  }
  const password = String(req.body?.password || '');
  if (!verifyCurrentAdminPassword(password)) {
    return res.status(401).json({ error: 'Invalid admin password.' });
  }
  const token = createAdminSession();
  res.json({ ok: true, token });
});

app.post('/api/admin/change-password', requireAdminSession, (req, res) => {
  if (getEnvAdminPassword()) {
    return res.status(403).json({
      error: 'Admin password is managed via ADMIN_MASTER_PASSWORD secret. Update it in Settings → Secrets.'
    });
  }
  const oldPassword = String(req.body?.oldPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  if (!verifyCurrentAdminPassword(oldPassword)) {
    return res.status(401).json({ error: 'Current password incorrect.' });
  }
  if (!isStrongPassword(newPassword) || newPassword === oldPassword) {
    return res.status(400).json({
      error: 'New password must be at least 8 characters, include a letter and a number, and differ from the current password.'
    });
  }
  claimedAdminRecord = hashPasswordScrypt(newPassword);
  adminSessions.clear();
  const token = createAdminSession();
  res.json({ ok: true, token });
});

app.post('/api/admin/reset', (req, res) => {
  if (isRateLimited(req, 'admin-reset', 6, 15 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many reset attempts. Please try again later.' });
  }
  if (getEnvAdminPassword()) {
    return res.status(403).json({
      error: 'Admin password is managed via ADMIN_MASTER_PASSWORD secret. Update it in Settings → Secrets.'
    });
  }
  const expectedPhone = getEnvResetPhone();
  if (!expectedPhone) {
    return res.status(403).json({
      error: 'Password reset requires ADMIN_RESET_PHONE to be configured in server Secrets.'
    });
  }
  const submittedPhone = String(req.body?.phone || '').replace(/\D/g, '');
  const newPassword = String(req.body?.newPassword || '');
  if (!isStrongPassword(newPassword)) {
    return res.status(400).json({
      error: 'New password must be at least 8 characters and include both a letter and a number.'
    });
  }
  const normalizedSubmitted = submittedPhone.slice(-10);
  const normalizedExpected = expectedPhone.slice(-10);
  const a = Buffer.from(normalizedSubmitted.padEnd(10, '0'));
  const b = Buffer.from(normalizedExpected.padEnd(10, '0'));
  if (normalizedSubmitted.length !== 10 || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: 'Verification failed. Please check the registered phone number.' });
  }
  claimedAdminRecord = hashPasswordScrypt(newPassword);
  adminSessions.clear();
  res.json({ ok: true });
});

app.post('/api/admin/logout', (req, res) => {
  const token = extractBearerToken(req);
  if (token) adminSessions.delete(token);
  res.json({ ok: true });
});

// --- Public static routes (private files/dotfiles remain blocked) ---
app.use('/assets', express.static(path.join(ROOT, 'assets'), { dotfiles: 'ignore' }));
app.use('/pages', express.static(path.join(ROOT, 'pages'), { dotfiles: 'ignore' }));

app.get('/manifest.json', (_req, res) => {
  res.sendFile(path.join(ROOT, 'manifest.json'));
});

app.get('/sw.js', (_req, res) => {
  res.setHeader('Service-Worker-Allowed', '/');
  res.sendFile(path.join(ROOT, 'sw.js'));
});

app.get(['/admin', '/admin/', '/admin/index.html'], (_req, res) => {
  res.sendFile(path.join(ROOT, 'admin', 'index.html'));
});

app.get(['/', '/index.html'], (_req, res) => {
  res.sendFile(path.join(ROOT, 'index.html'));
});

app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API endpoint not found.' });
  }
  res.status(404).send('Not found');
});

app.use((err, _req, res, _next) => {
  console.error('Server error:', err && err.message ? err.message : err);
  res.status(500).json({ error: 'Internal server error.' });
});

app.listen(PORT, HOST, () => {
  console.log(`Heritage Auto Finance CRM running at http://${HOST}:${PORT}`);
  if (!getEnvAdminPassword()) {
    console.warn('ADMIN_MASTER_PASSWORD not set — first-run IT Admin setup will be shown at /admin/.');
  }
});
