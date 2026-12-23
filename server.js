const crypto = require('crypto');
const express = require('express');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const ROOT = __dirname;

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({
  limit: '64kb',
  verify: (req, _res, buffer) => {
    // Preserve the exact request bytes for Meta's X-Hub-Signature-256 verification.
    req.rawBody = Buffer.from(buffer);
  }
}));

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

// --- Allowlisted CORS & Origin guard (supports GitHub Pages -> Render API) ---
const DEFAULT_ALLOWED_ORIGINS = [
  'https://crm.heritageautofinance.in',
  'https://cbprajapati663-beep.github.io'
];

function getAllowedOriginsSet() {
  const configured = String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const set = new Set();
  for (const raw of [...DEFAULT_ALLOWED_ORIGINS, ...configured]) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        set.add(parsed.origin);
      }
    } catch {}
  }
  return set;
}

function isOriginAllowed(req, originHeader) {
  if (!originHeader) return { allowed: true, origin: '' };
  let parsed;
  try {
    parsed = new URL(originHeader);
  } catch {
    return { allowed: false, origin: '' };
  }
  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (expectedHost && parsed.host === expectedHost) {
    return { allowed: true, origin: parsed.origin };
  }
  const allowlist = getAllowedOriginsSet();
  if (allowlist.has(parsed.origin)) {
    return { allowed: true, origin: parsed.origin };
  }
  return { allowed: false, origin: '' };
}

// --- Zero-Dependency Firebase Spark-Compatible Service Account Bridge ---
// Uses Node.js built-in crypto (RS256 JWT) for Google OAuth2 access tokens,
// Firestore REST queries, and Firebase Auth Custom Tokens (NO Cloud Functions, NO Blaze plan required).
const STAFF_PBKDF2_ITERATIONS = 120000;
const USER_SESSION_TTL_MS = 30 * 60 * 1000;
const USER_IDLE_TTL_MS = 5 * 60 * 1000;
const userSessions = new Map(); // token -> { role, tenantId, tenantSlug, staffId, staffAccountDocId, agencyName, createdAt, lastSeen }
let cachedServiceAccount = undefined;
let cachedGoogleAccessToken = { token: '', expiresAt: 0 };

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function toTenantSlugServer(val) {
  return String(val || 'unknown').trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);
}

function getFirebaseServiceAccount() {
  if (cachedServiceAccount !== undefined) return cachedServiceAccount;
  const raw = String(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) {
    cachedServiceAccount = null;
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed.client_email || !parsed.private_key || !parsed.project_id) {
      cachedServiceAccount = null;
      return null;
    }
    parsed.private_key = String(parsed.private_key).replace(/\\n/g, '\n');
    cachedServiceAccount = parsed;
    return parsed;
  } catch (err) {
    console.error('Invalid FIREBASE_SERVICE_ACCOUNT_JSON:', err.message);
    cachedServiceAccount = null;
    return null;
  }
}

function signServiceAccountJwt(sa, payload) {
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const sigB64 = base64UrlEncode(signer.sign(sa.private_key));
  return `${signingInput}.${sigB64}`;
}

async function getGoogleAccessToken() {
  const sa = getFirebaseServiceAccount();
  if (!sa) return null;
  if (cachedGoogleAccessToken.token && Date.now() < cachedGoogleAccessToken.expiresAt - 60000) {
    return cachedGoogleAccessToken.token;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const assertion = signServiceAccountJwt(sa, {
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600
  });
  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    })
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Failed to obtain Google OAuth2 access token.');
  }
  cachedGoogleAccessToken = {
    token: data.access_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000
  };
  return cachedGoogleAccessToken.token;
}

function mintFirebaseCustomToken(uid, claims) {
  const sa = getFirebaseServiceAccount();
  if (!sa) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  return signServiceAccountJwt(sa, {
    iss: sa.client_email,
    sub: sa.client_email,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: nowSec,
    exp: nowSec + 3600,
    uid: String(uid).slice(0, 128),
    claims: claims || {}
  });
}

function firestoreValueToJs(v) {
  if (!v || typeof v !== 'object') return undefined;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('timestampValue' in v) return v.timestampValue;
  if ('stringValue' in v) return v.stringValue;
  if ('referenceValue' in v) return v.referenceValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(firestoreValueToJs);
  if ('mapValue' in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) {
      out[k] = firestoreValueToJs(val);
    }
    return out;
  }
  return undefined;
}

function firestoreDocToObject(doc) {
  const fullName = String(doc?.name || '');
  const docId = fullName.split('/').pop() || '';
  const data = { docId };
  for (const [k, v] of Object.entries(doc?.fields || {})) {
    data[k] = firestoreValueToJs(v);
  }
  return data;
}

function getFirestoreBaseUrl() {
  const sa = getFirebaseServiceAccount();
  const projectId = (sa && sa.project_id) || String(process.env.FIREBASE_PROJECT_ID || '').trim();
  if (!projectId) return null;
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents`;
}

async function firestoreRunSingleFieldQuery(collectionId, fieldPath, value, limit = 1) {
  const baseUrl = getFirestoreBaseUrl();
  const token = await getGoogleAccessToken();
  if (!baseUrl || !token) return [];
  const resp = await fetch(`${baseUrl}:runQuery`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op: 'EQUAL',
            value: { stringValue: String(value) }
          }
        },
        limit
      }
    })
  });
  const rows = await resp.json().catch(() => []);
  if (!resp.ok) {
    throw new Error(rows?.error?.message || `Firestore query failed (${resp.status})`);
  }
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r && r.document)
    .map((r) => firestoreDocToObject(r.document));
}

async function firestoreGetDoc(relativePath) {
  const baseUrl = getFirestoreBaseUrl();
  const token = await getGoogleAccessToken();
  if (!baseUrl || !token) return null;
  const resp = await fetch(`${baseUrl}/${relativePath}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (resp.status === 404) return null;
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data?.error?.message || `Firestore read failed (${resp.status})`);
  return firestoreDocToObject(data);
}

async function firestorePatchFields(relativePath, fieldsMap, deleteFieldPaths = []) {
  const baseUrl = getFirestoreBaseUrl();
  const token = await getGoogleAccessToken();
  if (!baseUrl || !token) throw new Error('Firestore service account not configured.');
  const fieldPaths = [...Object.keys(fieldsMap || {}), ...deleteFieldPaths];
  const qs = fieldPaths.map((p) => `updateMask.fieldPaths=${encodeURIComponent(p)}`).join('&');
  const resp = await fetch(`${baseUrl}/${relativePath}?${qs}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ fields: fieldsMap || {} })
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data?.error?.message || `Firestore update failed (${resp.status})`);
  return data;
}

function makePbkdf2HashServer(password, saltHex) {
  const salt = saltHex ? Buffer.from(String(saltHex), 'hex') : crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(String(password), salt, STAFF_PBKDF2_ITERATIONS, 32, 'sha256');
  return { hash: hash.toString('hex'), salt: salt.toString('hex') };
}

function verifyLegacyOrHashedPasswordServer(password, account) {
  if (!account || typeof password !== 'string' || !password) return false;
  if (account.passwordHash && account.salt) {
    try {
      const computed = makePbkdf2HashServer(password, account.salt);
      const a = Buffer.from(computed.hash, 'hex');
      const b = Buffer.from(String(account.passwordHash), 'hex');
      if (a.length === 0 || a.length !== b.length) return false;
      return crypto.timingSafeEqual(a, b);
    } catch {
      return false;
    }
  }
  if (typeof account.password === 'string' && account.password.length > 0) {
    return timingSafeMatch(password, account.password);
  }
  return false;
}

function pruneUserSessions() {
  const now = Date.now();
  for (const [token, s] of userSessions.entries()) {
    if (now - s.createdAt > USER_SESSION_TTL_MS || now - s.lastSeen > USER_IDLE_TTL_MS) {
      userSessions.delete(token);
    }
  }
}

function createUserSession(payload) {
  pruneUserSessions();
  const token = 'haf_' + crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const session = {
    role: payload.role,
    tenantId: String(payload.tenantId || '').trim().toLowerCase(),
    tenantSlug: toTenantSlugServer(payload.tenantId || 'unknown'),
    staffId: payload.staffId ? String(payload.staffId) : '',
    staffAccountDocId: payload.staffAccountDocId ? String(payload.staffAccountDocId) : '',
    agencyName: String(payload.agencyName || ''),
    createdAt: now,
    lastSeen: now
  };
  userSessions.set(token, session);
  return { token, expiresAt: new Date(now + USER_SESSION_TTL_MS).toISOString(), session };
}

function resolveAnySession(req) {
  pruneExpiredSessions();
  pruneUserSessions();
  const token = extractBearerToken(req);
  if (!token) return null;
  if (adminSessions.has(token)) {
    const s = adminSessions.get(token);
    s.lastSeen = Date.now();
    return { kind: 'admin', role: 'superadmin', tenantId: '*', tenantSlug: '*', token };
  }
  if (userSessions.has(token)) {
    const s = userSessions.get(token);
    s.lastSeen = Date.now();
    return { kind: 'user', ...s, token };
  }
  return null;
}

function requireAnyAuthenticatedSession(req, res, next) {
  const resolved = resolveAnySession(req);
  if (!resolved) {
    return res.status(401).json({ error: 'Authentication required or session expired.' });
  }
  req.authSession = resolved;
  next();
}

function requireProtectedOrFallback(req, res, next) {
  const resolved = resolveAnySession(req);
  if (resolved) {
    req.authSession = resolved;
    return next();
  }
  if (getFirebaseServiceAccount()) {
    return res.status(401).json({ error: 'Valid session token required.' });
  }
  next();
}

function getLicenseDaysRemainingServer(tenant) {
  const raw = tenant && (tenant.expiryDate || tenant.licenseExpiry);
  if (!raw) return null;
  const expiry = new Date(String(raw).length <= 10 ? `${raw}T23:59:59+05:30` : raw);
  if (Number.isNaN(expiry.getTime())) return null;
  return Math.floor((expiry.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
}

function stripSensitiveFields(obj) {
  const clean = { ...(obj || {}) };
  delete clean.password;
  delete clean.passwordHash;
  delete clean.salt;
  return clean;
}

// Restrict cross-origin API calls strictly to same-origin or allowlisted GitHub Pages origins.
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Origin');
  const origin = req.headers.origin;
  if (origin) {
    const check = isOriginAllowed(req, origin);
    if (!check.allowed) {
      return res.status(403).json({ error: 'Cross-origin request rejected.' });
    }
    res.setHeader('Access-Control-Allow-Origin', check.origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Webhook-Signature, X-Cron-Secret');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'heritage-crm-api',
    sparkCompatible: true,
    uptime: Math.floor(process.uptime())
  });
});

// --- Next-Level Automation, OCR & Lender Integration APIs ---
const MAX_OCR_BYTES = 10 * 1024 * 1024;
const ALLOWED_OCR_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
const lenderWebhookEvents = []; // Ring buffer of latest 50 verified webhook events (in-memory)
const reminderRuns = []; // Ring buffer of latest 20 daily digest runs (in-memory)

function normalizeIndianPhoneServer(mobile) {
  const digits = String(mobile || '').replace(/\D/g, '');
  if (digits.length === 10) return '91' + digits;
  if (digits.length === 12 && digits.startsWith('91')) return digits;
  return '';
}

function getWhatsAppConfig() {
  const token = String(process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
  const phoneNumberId = String(process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const version = String(process.env.WHATSAPP_GRAPH_API_VERSION || 'v21.0').trim() || 'v21.0';
  return { token, phoneNumberId, version, configured: Boolean(token && phoneNumberId) };
}

function getWebhookSecret() {
  return String(process.env.LENDER_WEBHOOK_SECRET || '').trim();
}

function getMetaAppSecret() {
  return String(process.env.META_APP_SECRET || '').trim();
}

function getWhatsAppWebhookVerifyToken() {
  return String(process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '').trim();
}

async function persistWhatsAppWebhookEvent(event) {
  const baseUrl = getFirestoreBaseUrl();
  const accessToken = await getGoogleAccessToken();
  if (!baseUrl || !accessToken) {
    throw new Error('Firebase service account is not configured for WhatsApp webhook persistence.');
  }

  const documentId = crypto.createHash('sha256')
    .update([event.eventType, event.phoneNumberId, event.messageId, event.status, event.timestamp].join(':'))
    .digest('hex')
    .slice(0, 40);
  const fields = {
    eventType: { stringValue: String(event.eventType || '') },
    phoneNumberId: { stringValue: String(event.phoneNumberId || '') },
    messageId: { stringValue: String(event.messageId || '') },
    from: { stringValue: String(event.from || '') },
    status: { stringValue: String(event.status || '') },
    messageType: { stringValue: String(event.messageType || '') },
    text: { stringValue: String(event.text || '').slice(0, 4000) },
    eventTimestamp: { stringValue: String(event.timestamp || '') },
    receivedAt: { timestampValue: new Date().toISOString() },
    payloadJson: { stringValue: JSON.stringify(event.payload || {}).slice(0, 60000) }
  };

  const url = `${baseUrl}/whatsappWebhookEvents?documentId=${encodeURIComponent(documentId)}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ fields })
  });
  if (response.status === 409) return { duplicate: true, documentId };
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || `Firestore webhook write failed (${response.status}).`);
  }
  return { duplicate: false, documentId };
}

function getCronSecret() {
  return String(process.env.AUTOMATION_CRON_SECRET || '').trim();
}

function timingSafeMatch(aStr, bStr) {
  const a = crypto.createHash('sha256').update(String(aStr || '')).digest();
  const b = crypto.createHash('sha256').update(String(bStr || '')).digest();
  return crypto.timingSafeEqual(a, b);
}

let cachedGenAiClient = null;
async function getGeminiClient() {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  if (cachedGenAiClient) return cachedGenAiClient;
  const { GoogleGenAI } = await import('@google/genai');
  cachedGenAiClient = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
  });
  return cachedGenAiClient;
}

async function sendMetaWhatsAppText(to, bodyText) {
  const cfg = getWhatsAppConfig();
  if (!cfg.configured) {
    const err = new Error('WhatsApp Business Cloud API credentials are not configured.');
    err.status = 503;
    throw err;
  }
  const normalized = normalizeIndianPhoneServer(to);
  if (!normalized) {
    const err = new Error('Please provide a valid 10-digit Indian mobile number.');
    err.status = 400;
    throw err;
  }
  const url = `https://graph.facebook.com/${encodeURIComponent(cfg.version)}/${encodeURIComponent(cfg.phoneNumberId)}/messages`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: normalized,
      type: 'text',
      text: { body: String(bodyText || '').slice(0, 4096) }
    })
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data?.error?.message || `WhatsApp Cloud API returned ${resp.status}`);
    err.status = 502;
    throw err;
  }
  return { messageId: data?.messages?.[0]?.id || null, to: normalized };
}

function requireAdminOrCron(req, res, next) {
  const resolved = resolveAnySession(req);
  if (resolved && (resolved.role === 'superadmin' || resolved.role === 'tenant_admin')) {
    req.authSession = resolved;
    return next();
  }
  const cronSecret = getCronSecret();
  const headerSecret = String(req.headers['x-cron-secret'] || '').trim();
  if (cronSecret && headerSecret && timingSafeMatch(headerSecret, cronSecret)) {
    req.authSession = { kind: 'cron', role: 'cron', tenantId: '*' };
    return next();
  }
  return res.status(401).json({ error: 'Admin session or valid cron secret required.' });
}

// --- Spark-Compatible Tenant & Staff Auth Endpoints (Zero Blaze / Zero Cloud Functions) ---
app.get('/api/auth/status', (req, res) => {
  const serverAuthReady = Boolean(getFirebaseServiceAccount());
  const session = resolveAnySession(req);
  res.json({
    ok: true,
    serverAuthReady,
    mode: serverAuthReady ? 'render-firebase-rest' : 'legacy-client-fallback',
    sparkCompatible: true,
    adminConfigured: Boolean(getEnvAdminPassword() || claimedAdminRecord),
    allowedOriginsCount: getAllowedOriginsSet().size,
    sessionValid: Boolean(session),
    role: session ? session.role : null,
    tenantId: session && session.tenantId !== '*' ? session.tenantId : null,
    tenantSlug: session && session.tenantSlug !== '*' ? session.tenantSlug : null
  });
});

app.get('/api/auth/session', requireAnyAuthenticatedSession, (req, res) => {
  const s = req.authSession;
  res.json({
    ok: true,
    role: s.role,
    tenantId: s.tenantId === '*' ? 'admin' : s.tenantId,
    tenantSlug: s.tenantSlug === '*' ? 'admin' : s.tenantSlug,
    staffId: s.staffId || null,
    agencyName: s.agencyName || (s.role === 'superadmin' ? 'IT Master Company' : '')
  });
});

app.post('/api/auth/login', async (req, res) => {
  if (isRateLimited(req, 'user-login', 20, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many login attempts. Please wait and try again.' });
  }
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({
      error: 'Server-side tenant/staff authentication requires FIREBASE_SERVICE_ACCOUNT_JSON on Render.',
      code: 'SERVER_AUTH_NOT_CONFIGURED'
    });
  }
  const loginId = String(req.body?.loginId || req.body?.tenantId || '').trim().toLowerCase();
  const password = String(req.body?.password || '').trim();
  if (!loginId || !password) {
    return res.status(400).json({ error: 'Login ID and password are required.' });
  }
  try {
    // 1. Check tenant account first (exact legacy compatibility)
    const tenants = await firestoreRunSingleFieldQuery('tenants', 'tenantId', loginId, 1);
    if (tenants.length > 0) {
      const tenant = tenants[0];
      if (!verifyLegacyOrHashedPasswordServer(password, tenant)) {
        return res.status(401).json({ error: 'Invalid Login ID or password.', code: 'INVALID_CREDENTIALS' });
      }
      const daysLeft = getLicenseDaysRemainingServer(tenant);
      if (tenant.status === 'Suspended' || (daysLeft !== null && daysLeft < 0)) {
        return res.status(403).json({ error: 'This workspace is suspended. Please contact administrator.', code: 'TENANT_SUSPENDED' });
      }
      const safeTenant = stripSensitiveFields(tenant);
      safeTenant.role = 'tenant_admin';
      const { token, expiresAt, session } = createUserSession({
        role: 'tenant_admin',
        tenantId: tenant.tenantId || loginId,
        agencyName: tenant.agencyName || ''
      });
      const firebaseCustomToken = mintFirebaseCustomToken(`tenant_${session.tenantSlug}`, {
        role: 'tenant_admin',
        tenantId: session.tenantId,
        tenantSlug: session.tenantSlug
      });
      return res.json({ ok: true, token, expiresAt, user: safeTenant, firebaseCustomToken });
    }

    // 2. Check staff account (tenant-scoped)
    const staffRows = await firestoreRunSingleFieldQuery('staffAccounts', 'loginId', loginId, 1);
    if (staffRows.length === 0) {
      return res.status(401).json({ error: 'Invalid Login ID or password.', code: 'INVALID_CREDENTIALS' });
    }
    const staffAccount = staffRows[0];
    if (staffAccount.status === 'Inactive' || staffAccount.deleted === true) {
      return res.status(403).json({ error: 'This staff account is inactive or deleted.', code: 'ACCOUNT_DISABLED' });
    }
    if (!verifyLegacyOrHashedPasswordServer(password, staffAccount)) {
      return res.status(401).json({ error: 'Invalid Login ID or password.', code: 'INVALID_CREDENTIALS' });
    }
    const staffTenantId = String(staffAccount.tenantId || '').trim().toLowerCase();
    if (!staffTenantId) {
      return res.status(403).json({ error: 'Staff workspace was not found.', code: 'TENANT_NOT_FOUND' });
    }
    const tenantRows = await firestoreRunSingleFieldQuery('tenants', 'tenantId', staffTenantId, 1);
    if (tenantRows.length === 0) {
      return res.status(403).json({ error: 'Staff workspace was not found.', code: 'TENANT_NOT_FOUND' });
    }
    const tenant = tenantRows[0];
    if (tenant.status === 'Suspended') {
      return res.status(403).json({ error: 'This workspace is suspended. Please contact administrator.', code: 'TENANT_SUSPENDED' });
    }

    let staffProfile = {};
    const profileId = String(staffAccount.staffId || staffAccount.docId || '').trim();
    if (profileId && tenant.docId) {
      try {
        const fetchedProfile = await firestoreGetDoc(`tenants/${encodeURIComponent(tenant.docId)}/staff/${encodeURIComponent(profileId)}`);
        if (fetchedProfile) staffProfile = fetchedProfile;
      } catch {}
    }

    const matchedStaff = stripSensitiveFields({
      ...staffAccount,
      ...staffProfile,
      tenantId: tenant.tenantId || staffTenantId,
      agencyName: tenant.agencyName,
      headOffice: tenant.headOffice,
      contactPhone: tenant.contactPhone,
      subscriptionPlan: tenant.subscriptionPlan || 'Starter',
      rolePermissions: tenant.rolePermissions || {},
      role: 'staff',
      staffRole: staffAccount.role || staffAccount.staffRole || staffAccount.designation || staffProfile.role || staffProfile.staffRole || 'Viewer',
      staffId: staffAccount.staffId || staffProfile.staffId || staffAccount.docId,
      staffAccountDocId: staffAccount.docId,
      branchId: staffAccount.branchId || staffProfile.branchId || '',
      branchName: staffAccount.branchName || staffProfile.branchName || '',
      staffLoginId: staffAccount.loginId
    });

    const { token, expiresAt, session } = createUserSession({
      role: 'staff',
      tenantId: matchedStaff.tenantId,
      staffId: matchedStaff.staffId,
      staffAccountDocId: matchedStaff.staffAccountDocId,
      agencyName: tenant.agencyName || ''
    });
    const firebaseCustomToken = mintFirebaseCustomToken(`staff_${session.tenantSlug}_${toTenantSlugServer(matchedStaff.staffId || staffAccount.docId)}`, {
      role: 'staff',
      tenantId: session.tenantId,
      tenantSlug: session.tenantSlug
    });
    return res.json({ ok: true, token, expiresAt, user: matchedStaff, firebaseCustomToken });
  } catch (err) {
    console.error('Server auth login error:', err && err.message ? err.message : err);
    return res.status(502).json({ error: 'Authentication backend unavailable. Please retry.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  const token = extractBearerToken(req);
  if (token) {
    userSessions.delete(token);
    adminSessions.delete(token);
  }
  res.json({ ok: true });
});

app.post('/api/auth/change-password', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  if (s.role === 'superadmin') {
    return res.status(400).json({ error: 'Use /api/admin/change-password for IT Master Admin.' });
  }
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'Server-side password change requires FIREBASE_SERVICE_ACCOUNT_JSON.' });
  }
  const oldPassword = String(req.body?.oldPassword || '').trim();
  const newPassword = String(req.body?.newPassword || '').trim();
  if (!isStrongPassword(newPassword) || newPassword === oldPassword) {
    return res.status(400).json({
      error: 'New password must be at least 8 characters, include a letter and a number, and differ from current password.'
    });
  }
  try {
    const hashed = makePbkdf2HashServer(newPassword);
    if (s.role === 'staff') {
      let account = s.staffAccountDocId ? await firestoreGetDoc(`staffAccounts/${encodeURIComponent(s.staffAccountDocId)}`) : null;
      if (!account && s.staffId) {
        const linked = await firestoreRunSingleFieldQuery('staffAccounts', 'staffId', s.staffId, 1);
        account = linked[0] || null;
      }
      if (!account) return res.status(404).json({ error: 'Staff account not found.' });
      if (String(account.tenantId || '').trim().toLowerCase() !== s.tenantId) {
        return res.status(403).json({ error: 'Tenant boundary violation.' });
      }
      if (!verifyLegacyOrHashedPasswordServer(oldPassword, account)) {
        return res.status(401).json({ error: 'Current password incorrect.' });
      }
      await firestorePatchFields(
        `staffAccounts/${encodeURIComponent(account.docId)}`,
        {
          passwordHash: { stringValue: hashed.hash },
          salt: { stringValue: hashed.salt },
          updatedAt: { timestampValue: new Date().toISOString() }
        },
        ['password']
      );
    } else {
      const tenants = await firestoreRunSingleFieldQuery('tenants', 'tenantId', s.tenantId, 1);
      if (!tenants.length) return res.status(404).json({ error: 'Tenant account not found.' });
      const tenant = tenants[0];
      if (!verifyLegacyOrHashedPasswordServer(oldPassword, tenant)) {
        return res.status(401).json({ error: 'Current password incorrect.' });
      }
      await firestorePatchFields(
        `tenants/${encodeURIComponent(tenant.docId)}`,
        {
          passwordHash: { stringValue: hashed.hash },
          salt: { stringValue: hashed.salt },
          updatedAt: { timestampValue: new Date().toISOString() }
        },
        ['password']
      );
    }
    userSessions.delete(s.token);
    const rotated = createUserSession(s);
    return res.json({ ok: true, token: rotated.token, expiresAt: rotated.expiresAt });
  } catch (err) {
    console.error('Server password change error:', err && err.message ? err.message : err);
    return res.status(502).json({ error: 'Password update failed.' });
  }
});

app.post('/api/auth/verify-tenant-access', requireAnyAuthenticatedSession, (req, res) => {
  const s = req.authSession;
  const targetTenant = String(req.body?.tenantId || '').trim().toLowerCase();
  if (!targetTenant) return res.status(400).json({ error: 'target tenantId is required.' });
  const allowed = s.role === 'superadmin' || s.tenantId === targetTenant || s.tenantSlug === toTenantSlugServer(targetTenant);
  if (!allowed) {
    return res.status(403).json({ ok: false, allowed: false, error: 'Cross-tenant access denied.' });
  }
  return res.json({ ok: true, allowed: true, role: s.role, tenantId: s.tenantId });
});

app.get('/api/integrations/status', (_req, res) => {
  res.json({
    geminiOcrConfigured: Boolean(String(process.env.GEMINI_API_KEY || '').trim()),
    whatsappCloudConfigured: getWhatsAppConfig().configured,
    webhookSecretConfigured: Boolean(getWebhookSecret()),
    cronSecretConfigured: Boolean(getCronSecret()),
    cibilLiveApiConfigured: Boolean(String(process.env.CIBIL_API_KEY || '').trim()),
    adminConfigured: Boolean(getEnvAdminPassword() || claimedAdminRecord),
    serverAuthReady: Boolean(getFirebaseServiceAccount()),
    firebaseCustomTokenEnabled: Boolean(getFirebaseServiceAccount()),
    corsMode: 'allowlist',
    recentWebhookCount: lenderWebhookEvents.length,
    recentReminderRuns: reminderRuns.length
  });
});

// Server-side OCR document verification using @google/genai Interactions API
app.post('/api/ocr/verify-document', express.json({ limit: '16mb' }), requireProtectedOrFallback, async (req, res) => {
  if (isRateLimited(req, 'ocr-verify', 20, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many OCR requests. Please wait a few minutes.' });
  }
  const ai = await getGeminiClient();
  if (!ai) {
    return res.status(503).json({
      error: 'Document OCR service is not configured yet. Add GEMINI_API_KEY in Settings → Secrets to enable automated verification.'
    });
  }

  const mimeType = String(req.body?.mimeType || '').trim().toLowerCase();
  const base64Data = String(req.body?.base64Data || '').replace(/^data:[^;]+;base64,/, '').trim();
  const expectedCategory = String(req.body?.expectedCategory || '').trim().slice(0, 80);
  const expectedName = String(req.body?.expectedName || '').trim().slice(0, 120);
  const expectedVehicle = String(req.body?.expectedVehicle || '').trim().slice(0, 40);

  if (!ALLOWED_OCR_MIMES.has(mimeType)) {
    return res.status(400).json({ error: 'Supported OCR formats: JPG, PNG, WEBP, PDF.' });
  }
  if (!base64Data || !/^[A-Za-z0-9+/=\r\n]+$/.test(base64Data)) {
    return res.status(400).json({ error: 'Invalid base64 document payload.' });
  }
  const approxBytes = Math.floor((base64Data.length * 3) / 4);
  if (approxBytes > MAX_OCR_BYTES) {
    return res.status(413).json({ error: 'Document must be 10 MB or smaller for OCR verification.' });
  }

  const prompt = [
    'Analyze this Indian auto-finance customer document carefully.',
    expectedCategory ? `Expected checklist category: ${expectedCategory}` : '',
    expectedName ? `Expected customer name: ${expectedName}` : '',
    expectedVehicle ? `Expected vehicle registration number: ${expectedVehicle}` : '',
    'Mask any sensitive ID numbers (e.g., show only last 4 digits like XXXX-XXXX-1234).',
    'Evaluate image clarity/legibility (0-100), check if holder name matches expected customer name, and list any red flags or blur/crop issues.'
  ].filter(Boolean).join('\n');

  const contentBlock = mimeType === 'application/pdf'
    ? { type: 'document', mime_type: mimeType, data: base64Data }
    : { type: 'image', mime_type: mimeType, data: base64Data };

  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      system_instruction: 'You are an Indian auto-finance KYC document verification specialist. Respond strictly in the requested JSON schema. Never expose full Aadhaar/PAN/bank account numbers — always mask all but the last 4 characters.',
      input: [contentBlock, { type: 'text', text: prompt }],
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            documentType: { type: 'string' },
            holderName: { type: 'string' },
            maskedIdNumber: { type: 'string' },
            vehicleRegNo: { type: 'string' },
            issueOrExpiryDate: { type: 'string' },
            legibilityScore: { type: 'integer' },
            categoryMatches: { type: 'boolean' },
            nameMatchesCustomer: { type: 'boolean' },
            verificationStatus: { type: 'string', enum: ['Verified', 'Needs Review', 'Rejected'] },
            issues: { type: 'array', items: { type: 'string' } },
            summary: { type: 'string' }
          },
          required: ['documentType', 'legibilityScore', 'verificationStatus', 'issues', 'summary']
        }
      }
    });
    const raw = String(interaction.output_text || '{}').trim();
    const parsed = JSON.parse(raw);
    return res.json({ ok: true, result: parsed, checkedAt: new Date().toISOString() });
  } catch (err) {
    console.error('OCR verification error:', err && err.message ? err.message : err);
    const status = err && Number(err.status) === 403 ? 403 : 502;
    return res.status(status).json({ error: 'OCR verification failed. Check GEMINI_API_KEY and document clarity.' });
  }
});

// Meta WhatsApp Cloud API webhook verification and event receiver.
app.get('/api/webhooks/whatsapp', (req, res) => {
  const mode = String(req.query['hub.mode'] || '');
  const token = String(req.query['hub.verify_token'] || '');
  const challenge = String(req.query['hub.challenge'] || '');
  const expectedToken = getWhatsAppWebhookVerifyToken();

  if (mode === 'subscribe' && expectedToken && token && timingSafeMatch(token, expectedToken)) {
    return res.status(200).type('text/plain').send(challenge);
  }
  return res.sendStatus(403);
});

app.post('/api/webhooks/whatsapp', async (req, res) => {
  const appSecret = getMetaAppSecret();
  if (!appSecret) {
    return res.status(503).json({ error: 'META_APP_SECRET is not configured on the CRM API.' });
  }

  const signatureHeader = String(req.headers['x-hub-signature-256'] || '');
  const suppliedSignature = signatureHeader.replace(/^sha256=/i, '').trim();
  const rawBody = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from('');
  const expectedSignature = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  if (!suppliedSignature || !timingSafeMatch(suppliedSignature, expectedSignature)) {
    return res.status(401).json({ error: 'Invalid Meta webhook signature.' });
  }

  const body = req.body || {};
  if (body.object !== 'whatsapp_business_account') {
    return res.status(404).json({ error: 'Unsupported webhook object.' });
  }

  let saved = 0;
  let duplicates = 0;
  try {
    for (const entry of (Array.isArray(body.entry) ? body.entry : [])) {
      for (const change of (Array.isArray(entry?.changes) ? entry.changes : [])) {
        const value = change?.value || {};
        const phoneNumberId = String(value?.metadata?.phone_number_id || '');
        for (const message of (Array.isArray(value.messages) ? value.messages : [])) {
          const event = {
            eventType: 'message',
            phoneNumberId,
            messageId: String(message?.id || ''),
            from: String(message?.from || ''),
            status: '',
            messageType: String(message?.type || ''),
            text: String(message?.text?.body || message?.button?.text || message?.interactive?.button_reply?.title || ''),
            timestamp: String(message?.timestamp || ''),
            payload: message
          };
          const result = await persistWhatsAppWebhookEvent(event);
          if (result.duplicate) duplicates++; else saved++;
        }
        for (const status of (Array.isArray(value.statuses) ? value.statuses : [])) {
          const event = {
            eventType: 'status',
            phoneNumberId,
            messageId: String(status?.id || ''),
            from: String(status?.recipient_id || ''),
            status: String(status?.status || ''),
            messageType: '',
            text: '',
            timestamp: String(status?.timestamp || ''),
            payload: status
          };
          const result = await persistWhatsAppWebhookEvent(event);
          if (result.duplicate) duplicates++; else saved++;
        }
      }
    }
    return res.status(200).json({ ok: true, saved, duplicates });
  } catch (error) {
    console.error('WhatsApp webhook persistence error:', error?.message || error);
    return res.status(500).json({ error: 'WhatsApp webhook event could not be stored. Meta may retry delivery.' });
  }
});

// Server-side WhatsApp Business Cloud API sender
app.post('/api/whatsapp/send', requireProtectedOrFallback, async (req, res) => {
  if (isRateLimited(req, 'wa-send', 30, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Rate limit reached for WhatsApp messages. Please wait.' });
  }
  const to = String(req.body?.to || '').trim();
  const message = String(req.body?.message || '').trim();
  const normalized = normalizeIndianPhoneServer(to);
  if (!normalized || !message) {
    return res.status(400).json({ error: 'Valid 10-digit Indian mobile number and message are required.' });
  }
  const fallbackUrl = `https://wa.me/${normalized}?text=${encodeURIComponent(message)}`;
  if (!getWhatsAppConfig().configured) {
    return res.status(503).json({
      error: 'WhatsApp Business Cloud API secrets are not set yet. Use the direct WhatsApp link below or add WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID in Settings → Secrets.',
      fallbackUrl
    });
  }
  try {
    const sent = await sendMetaWhatsAppText(to, message);
    return res.json({ ok: true, ...sent });
  } catch (err) {
    return res.status(err.status || 502).json({ error: err.message, fallbackUrl });
  }
});

// Automated 9 AM IST digest preview/trigger endpoint
app.post('/api/automation/daily-digest', requireAdminOrCron, async (req, res) => {
  const leads = Array.isArray(req.body?.leads) ? req.body.leads.slice(0, 500) : [];
  const recipientPhone = String(req.body?.recipientPhone || '').trim();
  const sendWhatsApp = Boolean(req.body?.sendWhatsApp);
  const now = new Date();
  const istParts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const byType = Object.fromEntries(istParts.map((p) => [p.type, p.value]));
  const todayIST = `${byType.year}-${byType.month}-${byType.day}`;
  const closed = new Set(['Disbursed', 'Rejected', 'Not Interested', 'Cancelled']);

  let overdue = 0;
  let dueToday = 0;
  const dueNames = [];
  for (const l of leads) {
    if (!l || typeof l !== 'object') continue;
    if (closed.has(String(l.status || ''))) continue;
    const fd = String(l.followDate || l.followUpDate || '').slice(0, 10);
    if (!fd || fd > todayIST) continue;
    if (fd < todayIST) overdue++;
    else dueToday++;
    if (dueNames.length < 5) dueNames.push(String(l.name || 'Customer').slice(0, 60));
  }

  const digestText = [
    `🔔 Heritage CRM 9 AM Digest (${todayIST})`,
    `Overdue Follow-ups: ${overdue}`,
    `Due Today: ${dueToday}`,
    dueNames.length ? 'Top Leads: ' + dueNames.join(', ') : 'No pending follow-ups for today.'
  ].join('\n');

  let whatsappStatus = 'skipped';
  if (sendWhatsApp && recipientPhone) {
    try {
      await sendMetaWhatsAppText(recipientPhone, digestText);
      whatsappStatus = 'sent';
    } catch (err) {
      whatsappStatus = 'failed: ' + err.message;
    }
  }

  const run = { date: todayIST, overdue, dueToday, whatsappStatus, executedAt: now.toISOString() };
  reminderRuns.unshift(run);
  if (reminderRuns.length > 20) reminderRuns.length = 20;
  res.json({ ok: true, ...run, digestText });
});

// HMAC-SHA256 verified Lender / NBFC Status Webhook
app.post('/api/webhooks/lender-status', (req, res) => {
  if (isRateLimited(req, 'lender-webhook', 60, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many webhook requests.' });
  }
  const secret = getWebhookSecret();
  if (!secret) {
    return res.status(503).json({
      error: 'Lender webhook receiver requires LENDER_WEBHOOK_SECRET in server Secrets.'
    });
  }
  const sigHeader = String(req.headers['x-webhook-signature'] || '').replace(/^sha256=/i, '').trim();
  const payloadStr = JSON.stringify(req.body || {});
  const expected = crypto.createHmac('sha256', secret).update(payloadStr).digest('hex');
  if (!sigHeader || !timingSafeMatch(sigHeader, expected)) {
    return res.status(401).json({ error: 'Invalid webhook HMAC-SHA256 signature.' });
  }

  const allowedStatuses = new Set(['Login Done', 'Sanctioned', 'Disbursed', 'Rejected', 'Query Raised']);
  const status = String(req.body?.status || '').trim();
  const leadId = String(req.body?.leadId || '').trim().slice(0, 120);
  if (!leadId || !allowedStatuses.has(status)) {
    return res.status(400).json({ error: 'Valid leadId and supported status are required.' });
  }
  const event = {
    id: crypto.randomBytes(8).toString('hex'),
    leadId,
    tenantId: String(req.body?.tenantId || '').trim().toLowerCase().slice(0, 120),
    lenderName: String(req.body?.lenderName || '').trim().slice(0, 100),
    status,
    approvedAmount: Math.max(0, Number(req.body?.approvedAmount) || 0),
    disbursedAmount: Math.max(0, Number(req.body?.disbursedAmount) || 0),
    remarks: String(req.body?.remarks || '').trim().slice(0, 300),
    receivedAt: new Date().toISOString()
  };
  lenderWebhookEvents.unshift(event);
  if (lenderWebhookEvents.length > 50) lenderWebhookEvents.length = 50;
  res.json({ ok: true, event });
});

app.get('/api/webhooks/events', requireAnyAuthenticatedSession, (req, res) => {
  const s = req.authSession;
  if (s.role === 'superadmin') {
    return res.json({ ok: true, events: lenderWebhookEvents, reminderRuns });
  }
  if (s.role !== 'tenant_admin') {
    return res.status(403).json({ error: 'Only IT Admin or Tenant Admin can view webhook events.' });
  }
  const scopedEvents = lenderWebhookEvents.filter((ev) => ev.tenantId && String(ev.tenantId).toLowerCase() === s.tenantId);
  return res.json({ ok: true, events: scopedEvents, reminderRuns: [] });
});

// Internal deterministic CIBIL / Auto-Finance Eligibility Pre-Screen
app.post('/api/cibil/eligibility-check', (req, res) => {
  const creditScore = Number(req.body?.creditScore);
  const monthlyIncome = Number(req.body?.monthlyIncome);
  const existingEmi = Number(req.body?.existingEmi || 0);
  const requestedLoan = Number(req.body?.requestedLoan);
  const vehicleValue = Number(req.body?.vehicleValue || 0);
  const tenureMonths = Number(req.body?.tenureMonths || 60);
  const annualRate = Number(req.body?.annualRate || 10.5);
  const docsCompleted = Math.max(0, Math.min(11, Number(req.body?.docsCompleted || 0)));

  if (!Number.isFinite(creditScore) || creditScore < 300 || creditScore > 900) {
    return res.status(400).json({ error: 'Credit score must be between 300 and 900.' });
  }
  if (!Number.isFinite(monthlyIncome) || monthlyIncome <= 0 || !Number.isFinite(requestedLoan) || requestedLoan <= 0) {
    return res.status(400).json({ error: 'Valid monthly income and requested loan amount are required.' });
  }
  if (!Number.isInteger(tenureMonths) || tenureMonths < 6 || tenureMonths > 120) {
    return res.status(400).json({ error: 'Tenure must be between 6 and 120 months.' });
  }

  const r = Math.max(0, annualRate) / 1200;
  const estEmi = r === 0
    ? requestedLoan / tenureMonths
    : (requestedLoan * r * Math.pow(1 + r, tenureMonths)) / (Math.pow(1 + r, tenureMonths) - 1);
  const foirPct = ((existingEmi + estEmi) / monthlyIncome) * 100;
  const ltvPct = vehicleValue > 0 ? (requestedLoan / vehicleValue) * 100 : null;

  let tier = 'Prime';
  let indicativeRateBand = '9.0% – 10.5%';
  let approvalLikelihood = 88;
  const notes = [];

  if (creditScore < 650) {
    tier = 'High Risk';
    indicativeRateBand = '15.0% – 19.0%';
    approvalLikelihood -= 45;
    notes.push('Credit score below 650 — NBFC / co-applicant recommended.');
  } else if (creditScore < 720) {
    tier = 'Manual Review';
    indicativeRateBand = '11.5% – 14.5%';
    approvalLikelihood -= 18;
    notes.push('Moderate credit score — bank statement strength will be checked.');
  } else if (creditScore < 760) {
    tier = 'Standard';
    indicativeRateBand = '10.0% – 11.75%';
    approvalLikelihood -= 6;
  } else {
    notes.push('Strong bureau score — eligible for preferred bank rates.');
  }

  if (foirPct > 55) {
    approvalLikelihood -= 30;
    if (tier === 'Prime' || tier === 'Standard') tier = 'Manual Review';
    notes.push(`High FOIR (${foirPct.toFixed(1)}%) — consider higher tenure or down payment.`);
  } else if (foirPct > 45) {
    approvalLikelihood -= 12;
    notes.push(`FOIR (${foirPct.toFixed(1)}%) is borderline above 45%.`);
  }

  if (ltvPct !== null && ltvPct > 90) {
    approvalLikelihood -= 15;
    notes.push(`High LTV (${ltvPct.toFixed(1)}%) — lender may require extra margin money.`);
  }

  if (docsCompleted < 4) {
    approvalLikelihood -= 10;
    notes.push(`Only ${docsCompleted} KYC/income documents marked ready.`);
  }

  approvalLikelihood = Math.max(5, Math.min(95, approvalLikelihood));
  res.json({
    ok: true,
    source: 'internal-prescreen',
    liveBureauConfigured: Boolean(String(process.env.CIBIL_API_KEY || '').trim()),
    tier,
    indicativeRateBand,
    approvalLikelihood,
    estimatedEmi: Math.round(estEmi),
    foirPct: Number(foirPct.toFixed(1)),
    ltvPct: ltvPct !== null ? Number(ltvPct.toFixed(1)) : null,
    notes
  });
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
