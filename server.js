const crypto = require('crypto');
const express = require('express');
const path = require('path');
const {
  ALLOWED_SYNC_TYPES,
  getMetaCoexistenceConfig,
  encryptToken,
  decryptToken,
  verifyMetaWebhookSignature,
  verifyMetaWebhookChallenge,
  buildEventIdempotencyKey,
  sanitizeDocId,
  normalizeCoexistenceWebhookPayload,
  exchangeMetaOAuthCode,
  triggerSmbAppSync,
  toFirestoreFields
} = require('./server/whatsapp-coexistence');
const {
  HOME_LOAN_PRODUCT,
  FINANCE_PRODUCTS,
  EMPLOYMENT_TYPES,
  PROPERTY_STATUSES,
  LOAN_PURPOSES,
  HOME_LOAN_STATUSES,
  PAYOUT_STATUSES,
  HOME_LOAN_DOCUMENT_CATALOG,
  getRequiredHomeLoanDocuments,
  calculateHomeLoanCommission,
  normalizeHomeLoanLead,
  applyHomeLoanStatusTransition,
  canAccessHomeLoanRecord,
  canManageHomeLoanCommissions,
  buildHomeLoanDashboardSummary,
  buildHomeLoanWhatsAppMessage,
  buildHomeLoanWhatsAppUrl
} = require('./server/home-loan');
const {
  DEFAULT_INSURANCE_PRODUCTS,
  INSURANCE_LEAD_STATUSES,
  INSURANCE_LEAD_SOURCES,
  POLICY_PAYMENT_STATUSES,
  POLICY_STATUSES,
  PAYOUT_STATUSES: INSURANCE_PAYOUT_STATUSES,
  INSURANCE_DYNAMIC_FIELD_SCHEMA,
  classifyWebsiteEnquiry,
  normalizeInsuranceLead,
  findDuplicateInsuranceLead,
  mergeDuplicateEnquiry,
  computePolicyStatus,
  calculateInsuranceCommission,
  normalizeInsurancePolicy,
  findDuplicatePolicy,
  buildInsuranceDashboardSummary,
  buildInsurancePayoutSummary,
  buildInsuranceReportRows,
  canAccessInsuranceRecord,
  canManageInsuranceCommissions,
  canDeleteInsuranceRecord,
  generateId: generateInsuranceId
} = require('./server/insurance');
const {
  getMetaLeadAdsConfig,
  verifyMetaLeadSignature,
  verifyMetaLeadChallenge,
  safeErrorMessage: metaLeadSafeError,
  digitsOnly: metaDigitsOnly,
  extractLeadgenEvents,
  mapMetaLeadToCrmLead,
  findDuplicateCrmLead,
  fetchMetaLeadDetails,
  fetchMetaPageInfo,
  fetchMetaPageLeadForms,
  fetchMetaFormLeads,
  buildLeadDocId: buildMetaLeadDocId
} = require('./server/meta-lead-ads');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const ROOT = __dirname;

app.disable('x-powered-by');
app.set('trust proxy', 1);

// Mount Meta WhatsApp webhook (legacy Cloud API + Business App Coexistence) BEFORE global express.json()
// so X-Hub-Signature-256 HMAC verification runs once against exact unmodified raw request bytes
// and large coexistence history sync chunks bypass the 64kb CRM JSON limit.
app.get('/api/webhooks/whatsapp', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const expectedToken = getWhatsAppWebhookVerifyToken();
  const check = verifyMetaWebhookChallenge(req.query, expectedToken);
  if (!check.ok) {
    return res.status(check.status).json({ error: check.error });
  }
  return res.status(200).type('text/plain').send(check.challenge);
});

app.post(
  '/api/webhooks/whatsapp',
  express.raw({ type: 'application/json', limit: '10mb' }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (isRateLimited(req, 'wa-meta-webhook', 240, 10 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many webhook requests.' });
    }
    const appSecret = getMetaAppSecret();
    if (!appSecret) {
      return res.status(503).json({ error: 'META_APP_SECRET is not configured on the CRM API.' });
    }

    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    req.rawBody = rawBody;
    const signatureHeader = req.headers['x-hub-signature-256'];
    if (!verifyMetaWebhookSignature(rawBody, signatureHeader, appSecret)) {
      return res.status(401).json({ error: 'Invalid Meta webhook signature.' });
    }

    let body;
    try {
      body = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'Malformed JSON webhook body.' });
    }
    req.body = body;

    if (!body || body.object !== 'whatsapp_business_account') {
      return res.status(404).json({ error: 'Unsupported webhook object.' });
    }

    const hasFirestore = Boolean(getFirebaseServiceAccount());
    let saved = 0;
    let duplicates = 0;
    try {
      // 1. Preserve legacy WhatsApp webhook persistence (messages & statuses -> whatsappWebhookEvents).
      if (hasFirestore) {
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
      }

      // 2. Run Coexistence processor (messages, smb_message_echoes, history, smb_app_state_sync, account_update).
      // Skip duplicate writes of status events to whatsappWebhookEvents because step 1 already persisted them.
      const coexistence = await processCoexistenceWebhook(body, {
        skipLegacyStatusEventWrite: hasFirestore
      });

      return res.status(200).json({ ok: true, saved, duplicates, ...coexistence });
    } catch (error) {
      console.error('WhatsApp webhook persistence error:', error?.message || error);
      return res.status(500).json({ error: 'WhatsApp webhook event could not be stored. Meta may retry delivery.' });
    }
  }
);

// Mount Meta Facebook & Instagram Lead Ads webhook BEFORE global express.json()
// so X-Hub-Signature-256 HMAC verification runs against exact unmodified raw bytes.
app.get('/api/webhooks/meta-leads', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = getMetaLeadAdsConfig();
  const check = verifyMetaLeadChallenge(req.query, cfg.verifyToken);
  if (!check.ok) {
    return res.status(check.status).json({ error: check.error });
  }
  return res.status(200).type('text/plain').send(check.challenge);
});

app.post(
  '/api/webhooks/meta-leads',
  express.raw({ type: 'application/json', limit: '2mb' }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (isRateLimited(req, 'meta-leads-webhook', 180, 10 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many Meta Lead Ads webhook requests.' });
    }
    const cfg = getMetaLeadAdsConfig();
    if (!cfg.appSecret) {
      return res.status(503).json({ error: 'META_APP_SECRET is not configured on the CRM API.' });
    }
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const signatureHeader = req.headers['x-hub-signature-256'];
    if (!verifyMetaLeadSignature(rawBody, signatureHeader, cfg.appSecret)) {
      return res.status(401).json({ error: 'Invalid Meta Lead Ads webhook signature.' });
    }
    let body;
    try {
      body = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'Malformed JSON webhook body.' });
    }
    const parsed = extractLeadgenEvents(body);
    if (!parsed.validObject) {
      return res.status(404).json({ error: 'Unsupported webhook object. Expected "page" or "instagram".' });
    }
    try {
      const result = await processMetaLeadWebhookEvents(parsed.events, cfg);
      return res.status(200).json({ ok: true, object: parsed.objectType, ignoredFields: parsed.ignoredFields, ...result });
    } catch (err) {
      console.error('Meta Lead Ads webhook error:', metaLeadSafeError(err));
      return res.status(500).json({ error: 'Meta lead webhook could not be processed. Meta may retry delivery.' });
    }
  }
);

app.use((err, req, res, next) => {
  if (req.path === '/api/webhooks/whatsapp' || req.path === '/api/webhooks/meta-leads') {
    if (err && err.type === 'entity.too.large') {
      const limitLabel = req.path === '/api/webhooks/meta-leads' ? '2 MB' : '10 MB';
      return res.status(413).json({ error: `Webhook payload exceeds ${limitLabel} limit.` });
    }
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Malformed webhook body.' });
    }
  }
  next(err);
});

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
  if (fieldPaths.length === 0) return {};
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

async function firestoreCreateDocIfAbsent(collectionId, documentId, obj) {
  const baseUrl = getFirestoreBaseUrl();
  const token = await getGoogleAccessToken();
  if (!baseUrl || !token) throw new Error('Firestore service account not configured.');
  const safeId = sanitizeDocId(documentId);
  const url = `${baseUrl}/${encodeURIComponent(collectionId)}?documentId=${encodeURIComponent(safeId)}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ fields: toFirestoreFields(obj) })
  });
  if (resp.status === 409) {
    return { created: false, conflict: true, docId: safeId };
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data?.error?.message || `Firestore create failed (${resp.status})`);
  }
  return { created: true, conflict: false, docId: safeId, data };
}

async function firestoreUpsertDoc(collectionId, documentId, obj) {
  const safeId = sanitizeDocId(documentId);
  return firestorePatchFields(
    `${encodeURIComponent(collectionId)}/${encodeURIComponent(safeId)}`,
    toFirestoreFields(obj)
  );
}

// --- WhatsApp Business App Coexistence Persistence & Webhook Processing ---
const waIdempotencyCache = new Set(); // Bounded fast-path dedupe cache (Firestore docId is durable source)
const WA_IDEMPOTENCY_CACHE_MAX = 2000;
const waPhoneTenantCache = new Map(); // phoneNumberId -> { tenantId, tenantSlug, expiresAt }

function rememberIdempotencyKey(key) {
  if (waIdempotencyCache.has(key)) return false;
  waIdempotencyCache.add(key);
  if (waIdempotencyCache.size > WA_IDEMPOTENCY_CACHE_MAX) {
    const first = waIdempotencyCache.values().next().value;
    waIdempotencyCache.delete(first);
  }
  return true;
}

async function claimIdempotencyKey(key, meta) {
  if (waIdempotencyCache.has(key)) return false;
  if (!getFirebaseServiceAccount()) {
    return rememberIdempotencyKey(key);
  }
  const res = await firestoreCreateDocIfAbsent('whatsappIdempotency', key, {
    key,
    sourceField: String(meta?.sourceField || ''),
    phoneNumberId: String(meta?.phoneNumberId || ''),
    createdAt: new Date().toISOString()
  });
  rememberIdempotencyKey(key);
  return res.created;
}

async function resolveTenantByPhoneNumberId(phoneNumberId, wabaId) {
  const cleanPhoneId = String(phoneNumberId || '').trim();
  const cleanWabaId = String(wabaId || '').trim();
  if (!getFirebaseServiceAccount()) return null;
  if (cleanPhoneId) {
    const cached = waPhoneTenantCache.get(cleanPhoneId);
    if (cached && cached.expiresAt > Date.now()) {
      return { tenantId: cached.tenantId, tenantSlug: cached.tenantSlug };
    }
    const rows = await firestoreRunSingleFieldQuery('whatsappAccounts', 'phoneNumberId', cleanPhoneId, 1);
    if (rows.length > 0 && rows[0].tenantId) {
      const mapping = {
        tenantId: String(rows[0].tenantId).trim().toLowerCase(),
        tenantSlug: String(rows[0].tenantSlug || toTenantSlugServer(rows[0].tenantId))
      };
      waPhoneTenantCache.set(cleanPhoneId, { ...mapping, expiresAt: Date.now() + 5 * 60 * 1000 });
      return mapping;
    }
  }
  if (cleanWabaId) {
    const rows = await firestoreRunSingleFieldQuery('whatsappAccounts', 'wabaId', cleanWabaId, 1);
    if (rows.length > 0 && rows[0].tenantId) {
      return {
        tenantId: String(rows[0].tenantId).trim().toLowerCase(),
        tenantSlug: String(rows[0].tenantSlug || toTenantSlugServer(rows[0].tenantId))
      };
    }
  }
  return null;
}

async function resolveTenantWhatsAppCredentials(tenantId) {
  if (!tenantId || tenantId === '*' || !getFirebaseServiceAccount()) return null;
  const cfg = getMetaCoexistenceConfig();
  if (!cfg.tokenEncryptionConfigured) return null;
  const slug = toTenantSlugServer(String(tenantId).trim().toLowerCase());
  const doc = await firestoreGetDoc(`whatsappAccounts/${encodeURIComponent(slug)}`);
  if (!doc || !doc.phoneNumberId || !doc.encryptedAccessToken || doc.status === 'disconnected') return null;
  try {
    const accessToken = decryptToken(doc.encryptedAccessToken, cfg.tokenEncryptionKey);
    return {
      phoneNumberId: String(doc.phoneNumberId),
      wabaId: String(doc.wabaId || ''),
      accessToken,
      version: cfg.graphVersion,
      source: 'coexistence'
    };
  } catch (err) {
    console.error('Failed to decrypt tenant WhatsApp token:', err && err.message ? err.message : err);
    return null;
  }
}

async function processCoexistenceWebhook(payload, options = {}) {
  const skipLegacyStatusEventWrite = Boolean(options.skipLegacyStatusEventWrite);
  const normalized = normalizeCoexistenceWebhookPayload(payload);
  const hasFirestore = Boolean(getFirebaseServiceAccount());
  let storedMessages = 0;
  let storedContacts = 0;
  let storedStatuses = 0;
  let duplicatesSkipped = 0;
  let unmappedEvents = 0;

  const tenantLookupCache = new Map();
  async function lookupTenant(phoneNumberId, wabaId) {
    const cacheKey = `${phoneNumberId}|${wabaId}`;
    if (tenantLookupCache.has(cacheKey)) return tenantLookupCache.get(cacheKey);
    const found = await resolveTenantByPhoneNumberId(phoneNumberId, wabaId);
    tenantLookupCache.set(cacheKey, found);
    return found;
  }

  for (const msg of normalized.messages) {
    const mapping = hasFirestore ? await lookupTenant(msg.phoneNumberId, msg.wabaId) : null;
    if (hasFirestore && !mapping) {
      // Do not consume idempotency key for unmapped phone numbers so retries succeed after linking.
      unmappedEvents++;
      continue;
    }
    const claimed = await claimIdempotencyKey(msg.idempotencyKey, msg);
    if (!claimed) {
      duplicatesSkipped++;
      continue;
    }
    if (hasFirestore && mapping) {
      await firestoreUpsertDoc('whatsappMessages', msg.idempotencyKey, {
        tenantId: mapping.tenantId,
        tenantSlug: mapping.tenantSlug,
        sourceField: msg.sourceField,
        phoneNumberId: msg.phoneNumberId,
        wabaId: msg.wabaId,
        messageId: msg.messageId,
        direction: msg.direction,
        waId: msg.waId,
        contactName: msg.contactName,
        type: msg.type,
        textPreview: msg.textPreview,
        timestampIso: msg.timestampIso,
        ingestedAt: new Date().toISOString()
      });
    }
    storedMessages++;
  }

  // Skip writing status events into whatsappWebhookEvents when legacy persistWhatsAppWebhookEvent()
  // already persisted them for this request (prevents duplicate event storage).
  if (!skipLegacyStatusEventWrite) {
    for (const st of normalized.statuses) {
      const mapping = hasFirestore ? await lookupTenant(st.phoneNumberId, st.wabaId) : null;
      if (hasFirestore && !mapping) {
        unmappedEvents++;
        continue;
      }
      const claimed = await claimIdempotencyKey(st.idempotencyKey, {
        sourceField: 'statuses',
        phoneNumberId: st.phoneNumberId
      });
      if (!claimed) {
        duplicatesSkipped++;
        continue;
      }
      if (hasFirestore && mapping) {
        await firestoreUpsertDoc('whatsappWebhookEvents', st.idempotencyKey, {
          tenantId: mapping.tenantId,
          tenantSlug: mapping.tenantSlug,
          eventKind: 'status',
          phoneNumberId: st.phoneNumberId,
          wabaId: st.wabaId,
          messageId: st.messageId,
          status: st.status,
          recipientId: st.recipientId,
          timestampIso: st.timestampIso,
          ingestedAt: new Date().toISOString()
        });
      }
      storedStatuses++;
    }
  }

  for (const contact of normalized.contacts) {
    const mapping = hasFirestore ? await lookupTenant(contact.phoneNumberId, contact.wabaId) : null;
    if (hasFirestore && !mapping) {
      unmappedEvents++;
      continue;
    }
    const claimed = await claimIdempotencyKey(contact.idempotencyKey, contact);
    if (!claimed) {
      duplicatesSkipped++;
      continue;
    }
    if (hasFirestore && mapping) {
      const contactDocId = sanitizeDocId(`${mapping.tenantSlug}_${contact.waId}`);
      await firestoreUpsertDoc('whatsappContacts', contactDocId, {
        tenantId: mapping.tenantId,
        tenantSlug: mapping.tenantSlug,
        phoneNumberId: contact.phoneNumberId,
        wabaId: contact.wabaId,
        waId: contact.waId,
        fullName: contact.fullName,
        action: contact.action,
        sourceField: contact.sourceField,
        updatedAt: contact.updatedAt
      });
    }
    storedContacts++;
  }

  for (const chunk of normalized.historyMeta) {
    const mapping = hasFirestore ? await lookupTenant(chunk.phoneNumberId, chunk.wabaId) : null;
    if (hasFirestore && !mapping) {
      unmappedEvents++;
      continue;
    }
    const claimed = await claimIdempotencyKey(chunk.idempotencyKey, {
      sourceField: 'history',
      phoneNumberId: chunk.phoneNumberId
    });
    if (!claimed) {
      duplicatesSkipped++;
      continue;
    }
    if (hasFirestore && mapping) {
      await firestorePatchFields(
        `whatsappAccounts/${encodeURIComponent(mapping.tenantSlug)}`,
        toFirestoreFields({
          lastHistorySyncAt: chunk.receivedAt,
          historySyncPhase: chunk.phase,
          historySyncChunkOrder: chunk.chunkOrder,
          historySyncProgress: chunk.progress
        })
      );
    }
  }

  for (const acct of normalized.accountUpdates) {
    const mapping = hasFirestore ? await lookupTenant(acct.phoneNumberId, acct.wabaId) : null;
    if (hasFirestore && !mapping) {
      unmappedEvents++;
      continue;
    }
    const claimed = await claimIdempotencyKey(acct.idempotencyKey, {
      sourceField: 'account_update',
      phoneNumberId: acct.phoneNumberId
    });
    if (!claimed) {
      duplicatesSkipped++;
      continue;
    }
    if (hasFirestore && mapping) {
      await firestoreUpsertDoc('whatsappWebhookEvents', acct.idempotencyKey, {
        tenantId: mapping.tenantId,
        tenantSlug: mapping.tenantSlug,
        eventKind: 'account_update',
        phoneNumberId: acct.phoneNumberId,
        wabaId: acct.wabaId,
        event: acct.event,
        ingestedAt: acct.receivedAt
      });
    }
  }

  return {
    storedMessages,
    storedContacts,
    storedStatuses,
    historyChunks: normalized.historyMeta.length,
    accountUpdates: normalized.accountUpdates.length,
    duplicatesSkipped,
    unmappedEvents,
    ignoredFields: normalized.ignoredFields
  };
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
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Webhook-Signature, X-Cron-Secret, X-Insurance-Webhook-Secret, X-Idempotency-Key');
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
  return String(process.env.META_WEBHOOK_VERIFY_TOKEN || process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '').trim();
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

async function sendMetaWhatsAppText(to, bodyText, tenantId) {
  let creds = null;
  if (tenantId && tenantId !== '*') {
    try {
      creds = await resolveTenantWhatsAppCredentials(tenantId);
    } catch {}
  }
  const fallbackCfg = getWhatsAppConfig();
  const token = creds ? creds.accessToken : fallbackCfg.token;
  const phoneNumberId = creds ? creds.phoneNumberId : fallbackCfg.phoneNumberId;
  const version = creds ? creds.version : fallbackCfg.version;
  if (!token || !phoneNumberId) {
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
  const url = `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(phoneNumberId)}/messages`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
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
  return {
    messageId: data?.messages?.[0]?.id || null,
    to: normalized,
    source: creds ? 'coexistence' : 'global-env'
  };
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
    return res.status(429).json({ error: 'Too many login attempts. Please wait and try again.', code: 'RATE_LIMITED' });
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
    // 1. Check tenant account first (sort newest updatedAt first so duplicate legacy docs never block login)
    const tenants = await firestoreRunSingleFieldQuery('tenants', 'tenantId', loginId, 5);
    if (tenants.length > 0) {
      tenants.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      const tenant = tenants.find((row) => verifyLegacyOrHashedPasswordServer(password, row)) || null;
      if (!tenant) {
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
  const metaCfg = getMetaCoexistenceConfig();
  res.json({
    geminiOcrConfigured: Boolean(String(process.env.GEMINI_API_KEY || '').trim()),
    whatsappCloudConfigured: getWhatsAppConfig().configured,
    metaCoexistenceConfigured: metaCfg.coexistenceConfigured,
    metaWebhookConfigured: metaCfg.webhookConfigured,
    metaOauthConfigured: metaCfg.oauthConfigured,
    metaTokenEncryptionConfigured: metaCfg.tokenEncryptionConfigured,
    webhookSecretConfigured: Boolean(getWebhookSecret()),
    insuranceWebhookSecretConfigured: Boolean(getInsuranceWebhookSecret()),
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

// --- WhatsApp Business App Coexistence APIs (Fail-Closed, Strictly Authenticated) ---
function requireTenantAdminOrSuper(req, res, next) {
  requireAnyAuthenticatedSession(req, res, () => {
    const role = req.authSession.role;
    if (role !== 'superadmin' && role !== 'tenant_admin') {
      return res.status(403).json({ error: 'Only Tenant Admin or IT Master Admin can manage WhatsApp Coexistence.' });
    }
    next();
  });
}

function resolveCoexistenceTenant(req) {
  const s = req.authSession;
  if (s.role === 'superadmin') {
    const requested = String(req.body?.tenantId || req.query?.tenantId || 'heritage auto finance').trim().toLowerCase();
    return {
      tenantId: requested || 'heritage auto finance',
      tenantSlug: toTenantSlugServer(requested || 'heritage auto finance')
    };
  }
  // Never trust client-supplied tenantId for non-superadmin sessions.
  return {
    tenantId: s.tenantId,
    tenantSlug: s.tenantSlug
  };
}

app.get('/api/whatsapp/coexistence/config', requireAnyAuthenticatedSession, (_req, res) => {
  const cfg = getMetaCoexistenceConfig();
  return res.json({
    ok: true,
    configured: cfg.coexistenceConfigured,
    oauthConfigured: cfg.oauthConfigured,
    webhookConfigured: cfg.webhookConfigured,
    tokenEncryptionConfigured: cfg.tokenEncryptionConfigured,
    appId: cfg.oauthConfigured ? cfg.appId : '',
    configId: cfg.oauthConfigured ? cfg.configId : '',
    graphVersion: cfg.graphVersion,
    featureType: 'whatsapp_business_app_onboarding',
    sessionInfoVersion: '3'
  });
});

app.get('/api/whatsapp/coexistence/status', requireAnyAuthenticatedSession, async (req, res) => {
  const target = resolveCoexistenceTenant(req);
  const cfg = getMetaCoexistenceConfig();
  if (!getFirebaseServiceAccount()) {
    return res.json({
      ok: true,
      configured: cfg.coexistenceConfigured,
      serverStorageReady: false,
      connected: false,
      tenantId: target.tenantId,
      tenantSlug: target.tenantSlug,
      message: 'FIREBASE_SERVICE_ACCOUNT_JSON is not configured on this environment.'
    });
  }
  try {
    const doc = await firestoreGetDoc(`whatsappAccounts/${encodeURIComponent(target.tenantSlug)}`);
    if (!doc) {
      return res.json({
        ok: true,
        configured: cfg.coexistenceConfigured,
        serverStorageReady: true,
        connected: false,
        tenantId: target.tenantId,
        tenantSlug: target.tenantSlug
      });
    }
    return res.json({
      ok: true,
      configured: cfg.coexistenceConfigured,
      serverStorageReady: true,
      connected: doc.status === 'connected' && Boolean(doc.phoneNumberId),
      status: String(doc.status || 'pending'),
      tenantId: target.tenantId,
      tenantSlug: target.tenantSlug,
      wabaId: String(doc.wabaId || ''),
      phoneNumberId: String(doc.phoneNumberId || ''),
      businessId: String(doc.businessId || ''),
      onboardingEvent: String(doc.onboardingEvent || ''),
      connectedAt: doc.connectedAt || null,
      lastHistorySyncAt: doc.lastHistorySyncAt || null,
      historySyncProgress: Number(doc.historySyncProgress || 0),
      lastSyncTriggeredAt: doc.lastSyncTriggeredAt || null
    });
  } catch (err) {
    console.error('Coexistence status error:', err && err.message ? err.message : err);
    return res.status(502).json({ error: 'Unable to read WhatsApp Coexistence status.' });
  }
});

app.post('/api/whatsapp/coexistence/session', requireTenantAdminOrSuper, async (req, res) => {
  if (isRateLimited(req, 'wa-coex-session', 30, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many onboarding session events.' });
  }
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'FIREBASE_SERVICE_ACCOUNT_JSON is required to store onboarding sessions.' });
  }
  const target = resolveCoexistenceTenant(req);
  const event = String(req.body?.event || '').trim().slice(0, 80);
  const wabaId = String(req.body?.wabaId || '').replace(/\D/g, '').slice(0, 40);
  const phoneNumberId = String(req.body?.phoneNumberId || '').replace(/\D/g, '').slice(0, 40);
  const businessId = String(req.body?.businessId || '').replace(/\D/g, '').slice(0, 40);
  const currentStep = String(req.body?.currentStep || '').trim().slice(0, 80);

  if (!event) {
    return res.status(400).json({ error: 'Onboarding event name is required.' });
  }
  try {
    const nowIso = new Date().toISOString();
    const sessionDocId = buildEventIdempotencyKey(`onboard:${target.tenantSlug}:${event}:${wabaId}:${phoneNumberId}:${nowIso}`).slice(0, 48);
    await firestoreUpsertDoc('whatsappOnboardingSessions', sessionDocId, {
      tenantId: target.tenantId,
      tenantSlug: target.tenantSlug,
      event,
      wabaId,
      phoneNumberId,
      businessId,
      currentStep,
      actorRole: req.authSession.role,
      recordedAt: nowIso
    });
    if (event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' && phoneNumberId && wabaId) {
      await firestoreUpsertDoc('whatsappAccounts', target.tenantSlug, {
        tenantId: target.tenantId,
        tenantSlug: target.tenantSlug,
        wabaId,
        phoneNumberId,
        businessId,
        onboardingEvent: event,
        status: 'pending_token',
        updatedAt: nowIso
      });
    }
    return res.json({ ok: true, sessionDocId, tenantSlug: target.tenantSlug });
  } catch (err) {
    console.error('Coexistence session log error:', err && err.message ? err.message : err);
    return res.status(502).json({ error: 'Failed to log onboarding session.' });
  }
});

app.post('/api/whatsapp/coexistence/exchange', requireTenantAdminOrSuper, async (req, res) => {
  if (isRateLimited(req, 'wa-coex-exchange', 10, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many token exchange attempts.' });
  }
  const cfg = getMetaCoexistenceConfig();
  if (!cfg.oauthConfigured || !cfg.tokenEncryptionConfigured) {
    return res.status(503).json({
      error: 'Meta Embedded Signup requires META_APP_ID, META_APP_SECRET, META_EMBEDDED_SIGNUP_CONFIG_ID, and META_TOKEN_ENCRYPTION_KEY on Render.'
    });
  }
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'FIREBASE_SERVICE_ACCOUNT_JSON is required to store coexistence credentials securely.' });
  }
  const code = String(req.body?.code || '').trim();
  const wabaId = String(req.body?.wabaId || '').replace(/\D/g, '').slice(0, 40);
  const phoneNumberId = String(req.body?.phoneNumberId || '').replace(/\D/g, '').slice(0, 40);
  const businessId = String(req.body?.businessId || '').replace(/\D/g, '').slice(0, 40);
  const redirectUri = String(req.body?.redirectUri || '').trim();

  if (!code || !wabaId || !phoneNumberId) {
    return res.status(400).json({ error: 'Authorization code, wabaId, and phoneNumberId are required.' });
  }
  const target = resolveCoexistenceTenant(req);
  try {
    // Prevent linking an already-claimed phoneNumberId to a different tenant.
    const existing = await firestoreRunSingleFieldQuery('whatsappAccounts', 'phoneNumberId', phoneNumberId, 2);
    const conflict = existing.find((row) => row.tenantSlug && row.tenantSlug !== target.tenantSlug);
    if (conflict) {
      return res.status(409).json({ error: 'This WhatsApp phone number is already linked to another CRM workspace.' });
    }
    const exchanged = await exchangeMetaOAuthCode({
      code,
      appId: cfg.appId,
      appSecret: cfg.appSecret,
      graphVersion: cfg.graphVersion,
      redirectUri: redirectUri || undefined
    });
    const encryptedAccessToken = encryptToken(exchanged.accessToken, cfg.tokenEncryptionKey);
    const nowIso = new Date().toISOString();
    await firestoreUpsertDoc('whatsappAccounts', target.tenantSlug, {
      tenantId: target.tenantId,
      tenantSlug: target.tenantSlug,
      wabaId,
      phoneNumberId,
      businessId,
      status: 'connected',
      onboardingEvent: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
      tokenType: exchanged.tokenType,
      tokenExpiresIn: exchanged.expiresIn,
      encryptedAccessToken,
      connectedAt: nowIso,
      updatedAt: nowIso
    });
    waPhoneTenantCache.set(phoneNumberId, {
      tenantId: target.tenantId,
      tenantSlug: target.tenantSlug,
      expiresAt: Date.now() + 5 * 60 * 1000
    });
    // NOTE: Never call /{phoneNumberId}/register on an active coexistence mobile number.
    return res.json({
      ok: true,
      connected: true,
      tenantId: target.tenantId,
      tenantSlug: target.tenantSlug,
      wabaId,
      phoneNumberId,
      connectedAt: nowIso
    });
  } catch (err) {
    console.error('Coexistence token exchange error:', err && err.message ? err.message : err);
    return res.status(err.status || 502).json({ error: err.message || 'OAuth token exchange failed.' });
  }
});

app.post('/api/whatsapp/coexistence/sync', requireTenantAdminOrSuper, async (req, res) => {
  if (isRateLimited(req, 'wa-coex-sync', 10, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many sync requests. Please wait before retrying.' });
  }
  const cfg = getMetaCoexistenceConfig();
  if (!cfg.tokenEncryptionConfigured || !getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'Server-side coexistence credentials storage is not configured.' });
  }
  const target = resolveCoexistenceTenant(req);
  const requestedTypes = Array.isArray(req.body?.syncTypes)
    ? req.body.syncTypes.map((t) => String(t).trim()).filter((t) => ALLOWED_SYNC_TYPES.has(t))
    : ['history', 'smb_app_state_sync'];
  if (!requestedTypes.length) {
    return res.status(400).json({ error: 'Provide syncTypes containing "history" and/or "smb_app_state_sync".' });
  }
  try {
    const creds = await resolveTenantWhatsAppCredentials(target.tenantId);
    if (!creds) {
      return res.status(404).json({ error: 'No connected WhatsApp Coexistence account found for this workspace.' });
    }
    const results = [];
    for (const syncType of requestedTypes) {
      const r = await triggerSmbAppSync({
        phoneNumberId: creds.phoneNumberId,
        accessToken: creds.accessToken,
        graphVersion: creds.version,
        syncType
      });
      results.push(r);
    }
    const nowIso = new Date().toISOString();
    await firestorePatchFields(
      `whatsappAccounts/${encodeURIComponent(target.tenantSlug)}`,
      toFirestoreFields({ lastSyncTriggeredAt: nowIso })
    );
    return res.json({ ok: true, results, triggeredAt: nowIso });
  } catch (err) {
    console.error('Coexistence sync trigger error:', err && err.message ? err.message : err);
    return res.status(err.status || 502).json({ error: err.message || 'Coexistence sync trigger failed.' });
  }
});

app.get('/api/whatsapp/coexistence/messages', requireAnyAuthenticatedSession, async (req, res) => {
  const target = resolveCoexistenceTenant(req);
  const limit = Math.max(1, Math.min(100, Number(req.query?.limit) || 40));
  const waIdFilter = String(req.query?.waId || '').replace(/\D/g, '').slice(0, 20);
  if (!getFirebaseServiceAccount()) {
    return res.json({ ok: true, serverStorageReady: false, messages: [] });
  }
  try {
    const fetchLimit = Math.max(limit, 100);
    const rows = await firestoreRunSingleFieldQuery('whatsappMessages', 'tenantSlug', target.tenantSlug, fetchLimit);
    const filtered = waIdFilter ? rows.filter((m) => String(m.waId || '') === waIdFilter) : rows;
    filtered.sort((a, b) => String(b.timestampIso || '').localeCompare(String(a.timestampIso || '')));
    const sanitized = filtered.slice(0, limit).map((m) => ({
      id: m.docId,
      direction: m.direction || 'inbound',
      sourceField: m.sourceField || 'messages',
      waId: m.waId || '',
      contactName: m.contactName || '',
      type: m.type || 'text',
      textPreview: m.textPreview || '',
      timestampIso: m.timestampIso || m.ingestedAt || ''
    }));
    return res.json({ ok: true, serverStorageReady: true, messages: sanitized });
  } catch (err) {
    console.error('Coexistence messages read error:', err && err.message ? err.message : err);
    return res.status(502).json({ error: 'Unable to fetch WhatsApp message timeline.' });
  }
});

app.get('/api/whatsapp/coexistence/contacts', requireAnyAuthenticatedSession, async (req, res) => {
  const target = resolveCoexistenceTenant(req);
  const limit = Math.max(1, Math.min(200, Number(req.query?.limit) || 50));
  if (!getFirebaseServiceAccount()) {
    return res.json({ ok: true, serverStorageReady: false, contacts: [] });
  }
  try {
    const rows = await firestoreRunSingleFieldQuery('whatsappContacts', 'tenantSlug', target.tenantSlug, limit);
    rows.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    const contacts = rows.map((c) => ({
      id: c.docId,
      waId: c.waId || '',
      fullName: c.fullName || '',
      action: c.action || 'upsert',
      sourceField: c.sourceField || 'smb_app_state_sync',
      updatedAt: c.updatedAt || ''
    }));
    return res.json({ ok: true, serverStorageReady: true, contacts });
  } catch (err) {
    console.error('Coexistence contacts read error:', err && err.message ? err.message : err);
    return res.status(502).json({ error: 'Unable to fetch synced WhatsApp contacts.' });
  }
});

// Safe CRM-side unlink only: marks status disconnected and removes stored encrypted token
// without altering, deregistering, or disconnecting the mobile WhatsApp Business App.
app.post('/api/whatsapp/coexistence/disconnect', requireTenantAdminOrSuper, async (req, res) => {
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'FIREBASE_SERVICE_ACCOUNT_JSON is required to disconnect stored credentials.' });
  }
  const target = resolveCoexistenceTenant(req);
  try {
    const existing = await firestoreGetDoc(`whatsappAccounts/${encodeURIComponent(target.tenantSlug)}`);
    if (!existing) {
      return res.json({ ok: true, disconnected: true, alreadyUnlinked: true });
    }
    const nowIso = new Date().toISOString();
    await firestorePatchFields(
      `whatsappAccounts/${encodeURIComponent(target.tenantSlug)}`,
      toFirestoreFields({ status: 'disconnected', disconnectedAt: nowIso, updatedAt: nowIso }),
      ['encryptedAccessToken']
    );
    if (existing.phoneNumberId) {
      waPhoneTenantCache.delete(String(existing.phoneNumberId));
    }
    return res.json({ ok: true, disconnected: true, tenantSlug: target.tenantSlug, disconnectedAt: nowIso });
  } catch (err) {
    console.error('Coexistence disconnect error:', err && err.message ? err.message : err);
    return res.status(502).json({ error: 'Failed to unlink WhatsApp Coexistence credentials.' });
  }
});

// --- Facebook & Instagram Lead Ads (isolated from WhatsApp Coexistence & email alerts) ---
const metaLeadIdempotencyCache = new Set();
const META_LEAD_CACHE_MAX = 2000;
const metaLeadPreviewEvents = []; // Bounded in-memory audit log for safe preview mode

function rememberMetaLeadKey(key) {
  if (metaLeadIdempotencyCache.has(key)) return false;
  metaLeadIdempotencyCache.add(key);
  if (metaLeadIdempotencyCache.size > META_LEAD_CACHE_MAX) {
    const first = metaLeadIdempotencyCache.values().next().value;
    metaLeadIdempotencyCache.delete(first);
  }
  return true;
}

async function claimMetaLeadIdempotency(key, meta) {
  if (metaLeadIdempotencyCache.has(key)) return false;
  if (!getFirebaseServiceAccount()) return rememberMetaLeadKey(key);
  const res = await firestoreCreateDocIfAbsent('metaLeadIdempotency', key, {
    key,
    metaLeadId: String(meta?.leadgenId || ''),
    pageId: String(meta?.pageId || ''),
    platform: String(meta?.platform || ''),
    createdAt: new Date().toISOString()
  });
  rememberMetaLeadKey(key);
  return res.created;
}

function recordPreviewMetaLeadEvent(ev) {
  metaLeadPreviewEvents.unshift(ev);
  if (metaLeadPreviewEvents.length > 50) metaLeadPreviewEvents.length = 50;
}

async function resolveMetaLeadAccountByPageId(pageId, fallbackTenantId) {
  const cleanPageId = metaDigitsOnly(pageId);
  if (getFirebaseServiceAccount() && cleanPageId) {
    const rows = await firestoreRunSingleFieldQuery('metaLeadAccounts', 'pageId', cleanPageId, 1);
    if (rows.length > 0 && rows[0].tenantId && rows[0].status !== 'disconnected') {
      return rows[0];
    }
  }
  const tenantId = String(fallbackTenantId || '').trim().toLowerCase();
  if (!tenantId) return null;
  const tenantSlug = toTenantSlugServer(tenantId);
  if (getFirebaseServiceAccount()) {
    const doc = await firestoreGetDoc(`metaLeadAccounts/${encodeURIComponent(tenantSlug)}`);
    if (doc && doc.status !== 'disconnected') return doc;
  }
  return { tenantId, tenantSlug, pageId: cleanPageId, status: 'env_fallback' };
}

function resolveMetaLeadPageToken(account, cfg) {
  if (account && account.encryptedPageAccessToken && cfg.tokenEncryptionConfigured) {
    try {
      return decryptToken(account.encryptedPageAccessToken, cfg.tokenEncryptionKey);
    } catch (err) {
      console.error('Failed to decrypt Meta Lead Ads page token:', metaLeadSafeError(err));
    }
  }
  return cfg.pageAccessToken || '';
}

async function persistMetaLeadEvent(eventRecord) {
  const docId = sanitizeDocId(`mle_${buildEventIdempotencyKey(`${eventRecord.tenantSlug}:${eventRecord.metaLeadId || ''}:${eventRecord.outcome}:${eventRecord.receivedAt}`).slice(0, 32)}`);
  if (!getFirebaseServiceAccount()) {
    recordPreviewMetaLeadEvent({ docId, ...eventRecord });
    return docId;
  }
  await firestoreUpsertDoc('metaLeadEvents', docId, eventRecord);
  return docId;
}

async function ingestSingleMetaLead({ graphLead, eventMeta, tenantId, tenantSlug, sourceKind }) {
  const mapped = mapMetaLeadToCrmLead(graphLead, eventMeta, tenantId);
  const nowIso = new Date().toISOString();
  const baseEvent = {
    tenantId,
    tenantSlug,
    metaLeadId: mapped.metaLeadId,
    metaFormId: mapped.metaFormId,
    metaPageId: mapped.metaPageId,
    platform: mapped.metaPlatform,
    source: mapped.source,
    sourceKind: sourceKind || 'webhook',
    customerName: mapped.name,
    mobile: mapped.mobile,
    receivedAt: nowIso
  };

  if (!getFirebaseServiceAccount()) {
    await persistMetaLeadEvent({
      ...baseEvent,
      outcome: 'preview_accepted',
      message: `Preview mode: mapped ${mapped.source} lead for ${mapped.name} (Firestore not configured).`
    });
    return { outcome: 'preview_accepted', lead: mapped };
  }

  // Strictly tenant-scoped duplicate check (metaLeadId first, then normalized mobile).
  const existingLeads = await firestoreRunSingleFieldQuery('leads', 'tenantId', tenantId, 500);
  const dup = findDuplicateCrmLead(existingLeads, mapped);
  if (dup.duplicate) {
    await persistMetaLeadEvent({
      ...baseEvent,
      outcome: 'duplicate_skipped',
      matchedOn: dup.matchedOn,
      existingLeadDocId: String(dup.existingLead?.docId || ''),
      message: `Skipped duplicate ${mapped.source} lead (matched existing lead on ${dup.matchedOn}). Existing customer info preserved.`
    });
    return { outcome: 'duplicate_skipped', matchedOn: dup.matchedOn };
  }

  const docId = buildMetaLeadDocId(tenantSlug, mapped.metaLeadId);
  await firestoreUpsertDoc('leads', docId, mapped);
  await persistMetaLeadEvent({
    ...baseEvent,
    outcome: 'created',
    leadDocId: docId,
    message: `Created CRM lead "${mapped.name}" from ${mapped.source} Lead Ads.`
  });
  return { outcome: 'created', leadDocId: docId, source: mapped.source };
}

async function processMetaLeadWebhookEvents(events, cfg) {
  let created = 0;
  let duplicates = 0;
  let errors = 0;
  let previewAccepted = 0;
  const nowIso = new Date().toISOString();

  for (const ev of events) {
    const claimed = await claimMetaLeadIdempotency(ev.idempotencyKey, ev);
    if (!claimed) {
      duplicates++;
      continue;
    }
    const account = await resolveMetaLeadAccountByPageId(ev.pageId, cfg.defaultTenantId);
    if (!account) {
      errors++;
      continue;
    }
    const tenantId = String(account.tenantId || cfg.defaultTenantId).trim().toLowerCase();
    const tenantSlug = String(account.tenantSlug || toTenantSlugServer(tenantId));
    const pageToken = resolveMetaLeadPageToken(account, cfg);

    if (!pageToken) {
      if (!getFirebaseServiceAccount()) {
        await persistMetaLeadEvent({
          tenantId,
          tenantSlug,
          metaLeadId: ev.leadgenId,
          metaFormId: ev.formId,
          metaPageId: ev.pageId,
          platform: ev.platform,
          source: ev.source,
          sourceKind: 'webhook',
          outcome: 'preview_accepted',
          receivedAt: nowIso,
          message: `Preview webhook accepted (${ev.source} leadgen_id=${ev.leadgenId}). Set Page Access Token to fetch lead fields.`
        });
        previewAccepted++;
        continue;
      }
      const errMsg = 'Meta Page Access Token is not configured to fetch lead details.';
      await persistMetaLeadEvent({
        tenantId,
        tenantSlug,
        metaLeadId: ev.leadgenId,
        metaFormId: ev.formId,
        metaPageId: ev.pageId,
        platform: ev.platform,
        source: ev.source,
        sourceKind: 'webhook',
        outcome: 'error',
        receivedAt: nowIso,
        message: errMsg
      });
      if (getFirebaseServiceAccount()) {
        await firestorePatchFields(
          `metaLeadAccounts/${encodeURIComponent(tenantSlug)}`,
          toFirestoreFields({ tenantId, tenantSlug, lastError: errMsg, lastErrorAt: nowIso, updatedAt: nowIso })
        ).catch(() => {});
      }
      errors++;
      continue;
    }

    try {
      const graphLead = await fetchMetaLeadDetails({
        leadgenId: ev.leadgenId,
        accessToken: pageToken,
        graphVersion: cfg.graphVersion
      });
      const res = await ingestSingleMetaLead({
        graphLead,
        eventMeta: ev,
        tenantId,
        tenantSlug,
        sourceKind: 'webhook'
      });
      if (res.outcome === 'created') created++;
      else if (res.outcome === 'duplicate_skipped') duplicates++;
      else if (res.outcome === 'preview_accepted') previewAccepted++;

      if (getFirebaseServiceAccount() && (res.outcome === 'created' || res.outcome === 'duplicate_skipped')) {
        const acctPatch = {
          tenantId,
          tenantSlug,
          lastSyncAt: nowIso,
          lastError: '',
          updatedAt: nowIso
        };
        if (res.outcome === 'created') {
          acctPatch.liveLeadReceived = true;
          acctPatch.lastWebhookLeadAt = nowIso;
        }
        await firestorePatchFields(
          `metaLeadAccounts/${encodeURIComponent(tenantSlug)}`,
          toFirestoreFields(acctPatch)
        ).catch(() => {});
      }
    } catch (err) {
      const safeErr = metaLeadSafeError(err);
      await persistMetaLeadEvent({
        tenantId,
        tenantSlug,
        metaLeadId: ev.leadgenId,
        metaFormId: ev.formId,
        metaPageId: ev.pageId,
        platform: ev.platform,
        source: ev.source,
        sourceKind: 'webhook',
        outcome: 'error',
        receivedAt: nowIso,
        message: safeErr
      });
      if (getFirebaseServiceAccount()) {
        await firestorePatchFields(
          `metaLeadAccounts/${encodeURIComponent(tenantSlug)}`,
          toFirestoreFields({ tenantId, tenantSlug, lastError: safeErr, lastErrorAt: nowIso, updatedAt: nowIso })
        ).catch(() => {});
      }
      errors++;
    }
  }
  return { created, duplicates, errors, previewAccepted };
}

app.get('/api/meta-leads/status', requireAnyAuthenticatedSession, async (req, res) => {
  const target = resolveCoexistenceTenant(req);
  const cfg = getMetaLeadAdsConfig();
  const basePayload = {
    ok: true,
    serverConfigured: cfg.configured,
    webhookConfigured: cfg.webhookConfigured,
    tokenEncryptionConfigured: cfg.tokenEncryptionConfigured,
    envTokenConfigured: cfg.envTokenConfigured,
    graphVersion: cfg.graphVersion,
    callbackPath: '/api/webhooks/meta-leads',
    tenantId: target.tenantId,
    tenantSlug: target.tenantSlug
  };
  if (!getFirebaseServiceAccount()) {
    return res.json({
      ...basePayload,
      serverStorageReady: false,
      connected: false,
      facebookConnected: Boolean(cfg.defaultPageId && cfg.envTokenConfigured),
      instagramConnected: Boolean(cfg.defaultInstagramAccountId && cfg.envTokenConfigured),
      status: cfg.configured ? 'env_ready' : 'not_configured',
      pageId: cfg.defaultPageId,
      pageName: '',
      instagramAccountId: cfg.defaultInstagramAccountId,
      instagramUsername: '',
      forms: [],
      lastSyncAt: null,
      lastError: '',
      lastErrorAt: null,
      liveLeadReceived: false,
      lastWebhookLeadAt: null,
      syncedCount: 0,
      duplicatesSkipped: 0,
      errorCount: 0
    });
  }
  try {
    const doc = await firestoreGetDoc(`metaLeadAccounts/${encodeURIComponent(target.tenantSlug)}`);
    const events = await firestoreRunSingleFieldQuery('metaLeadEvents', 'tenantSlug', target.tenantSlug, 200);
    let syncedCount = 0;
    let duplicatesSkipped = 0;
    let errorCount = 0;
    let liveLeadReceived = Boolean(doc?.liveLeadReceived);
    let lastWebhookLeadAt = doc?.lastWebhookLeadAt || null;
    for (const ev of events) {
      if (ev.outcome === 'created') {
        syncedCount++;
        if (ev.sourceKind === 'webhook') {
          liveLeadReceived = true;
          if (!lastWebhookLeadAt || String(ev.receivedAt || '') > String(lastWebhookLeadAt)) {
            lastWebhookLeadAt = ev.receivedAt;
          }
        }
      } else if (ev.outcome === 'duplicate_skipped') duplicatesSkipped++;
      else if (ev.outcome === 'error') errorCount++;
    }
    const pageId = String(doc?.pageId || cfg.defaultPageId || '');
    const hasToken = Boolean(doc?.encryptedPageAccessToken || cfg.envTokenConfigured);
    const connected = Boolean(doc && doc.status !== 'disconnected' && pageId && hasToken);
    return res.json({
      ...basePayload,
      serverStorageReady: true,
      connected,
      facebookConnected: Boolean(connected && pageId),
      instagramConnected: Boolean(connected && (doc?.instagramAccountId || cfg.defaultInstagramAccountId)),
      status: String(doc?.status || (connected ? 'connected' : 'not_configured')),
      pageId,
      pageName: String(doc?.pageName || ''),
      instagramAccountId: String(doc?.instagramAccountId || cfg.defaultInstagramAccountId || ''),
      instagramUsername: String(doc?.instagramUsername || ''),
      forms: Array.isArray(doc?.forms) ? doc.forms : [],
      lastSyncAt: doc?.lastSyncAt || null,
      lastError: String(doc?.lastError || ''),
      lastErrorAt: doc?.lastErrorAt || null,
      liveLeadReceived,
      lastWebhookLeadAt,
      syncedCount,
      duplicatesSkipped,
      errorCount
    });
  } catch (err) {
    console.error('Meta Lead Ads status error:', metaLeadSafeError(err));
    return res.status(502).json({ error: 'Unable to load Meta Lead Ads status.' });
  }
});

app.post('/api/meta-leads/connect', requireTenantAdminOrSuper, async (req, res) => {
  if (isRateLimited(req, 'meta-leads-connect', 15, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many Meta Lead Ads connection attempts.' });
  }
  const cfg = getMetaLeadAdsConfig();
  const target = resolveCoexistenceTenant(req);
  const pageId = metaDigitsOnly(req.body?.pageId || cfg.defaultPageId);
  const suppliedIgId = metaDigitsOnly(req.body?.instagramAccountId || cfg.defaultInstagramAccountId);
  const suppliedToken = String(req.body?.pageAccessToken || '').trim();

  if (!pageId) {
    return res.status(400).json({ error: 'Facebook Page ID (digits) is required.' });
  }
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'FIREBASE_SERVICE_ACCOUNT_JSON is required to save Meta Lead Ads settings.' });
  }
  if (suppliedToken && !cfg.tokenEncryptionConfigured) {
    return res.status(503).json({ error: 'META_TOKEN_ENCRYPTION_KEY (min 16 chars) is required before storing a Page Access Token.' });
  }

  try {
    const existing = await firestoreGetDoc(`metaLeadAccounts/${encodeURIComponent(target.tenantSlug)}`);
    let encryptedPageAccessToken = existing?.encryptedPageAccessToken || null;
    if (suppliedToken) {
      encryptedPageAccessToken = encryptToken(suppliedToken, cfg.tokenEncryptionKey);
    }
    const effectiveToken = suppliedToken || resolveMetaLeadPageToken(existing, cfg);
    let pageName = String(existing?.pageName || '');
    let instagramAccountId = suppliedIgId || String(existing?.instagramAccountId || '');
    let instagramUsername = String(existing?.instagramUsername || '');
    let forms = Array.isArray(existing?.forms) ? existing.forms : [];
    let verifiedWithGraph = false;
    let lastError = '';

    if (effectiveToken) {
      const pageInfo = await fetchMetaPageInfo({ pageId, accessToken: effectiveToken, graphVersion: cfg.graphVersion });
      pageName = pageInfo.pageName || pageName;
      instagramAccountId = pageInfo.instagramAccountId || instagramAccountId;
      instagramUsername = pageInfo.instagramUsername || instagramUsername;
      forms = await fetchMetaPageLeadForms({ pageId, accessToken: effectiveToken, graphVersion: cfg.graphVersion });
      verifiedWithGraph = true;
    }

    const nowIso = new Date().toISOString();
    const record = {
      tenantId: target.tenantId,
      tenantSlug: target.tenantSlug,
      pageId,
      pageName,
      instagramAccountId,
      instagramUsername,
      forms,
      status: effectiveToken ? 'connected' : 'pending_token',
      verifiedWithGraph,
      lastError,
      updatedAt: nowIso,
      connectedAt: existing?.connectedAt || nowIso
    };
    if (encryptedPageAccessToken) {
      record.encryptedPageAccessToken = encryptedPageAccessToken;
    }
    await firestoreUpsertDoc('metaLeadAccounts', target.tenantSlug, record);

    return res.json({
      ok: true,
      connected: Boolean(effectiveToken),
      verifiedWithGraph,
      pageId,
      pageName,
      instagramAccountId,
      instagramUsername,
      formCount: forms.length,
      forms,
      message: verifiedWithGraph
        ? `Connected "${pageName || pageId}" (${forms.length} form(s)). Awaiting real Meta test lead webhook to mark Live.`
        : 'Page ID saved. Configure META_LEAD_ADS_PAGE_ACCESS_TOKEN or provide a Page token to verify forms and sync leads.'
    });
  } catch (err) {
    const safeErr = metaLeadSafeError(err);
    console.error('Meta Lead Ads connect error:', safeErr);
    return res.status(err.status || 502).json({ error: safeErr });
  }
});

app.get('/api/meta-leads/forms', requireAnyAuthenticatedSession, async (req, res) => {
  const target = resolveCoexistenceTenant(req);
  const cfg = getMetaLeadAdsConfig();
  if (!getFirebaseServiceAccount()) {
    return res.json({ ok: true, serverStorageReady: false, forms: [] });
  }
  try {
    const doc = await firestoreGetDoc(`metaLeadAccounts/${encodeURIComponent(target.tenantSlug)}`);
    if (!doc || doc.status === 'disconnected') {
      return res.json({ ok: true, forms: [] });
    }
    let forms = Array.isArray(doc.forms) ? doc.forms : [];
    const wantRefresh = String(req.query?.refresh || '') === '1';
    if (wantRefresh) {
      const token = resolveMetaLeadPageToken(doc, cfg);
      if (!token || !doc.pageId) {
        return res.status(400).json({ error: 'Connect a Facebook Page with a valid Page Access Token first.' });
      }
      forms = await fetchMetaPageLeadForms({ pageId: doc.pageId, accessToken: token, graphVersion: cfg.graphVersion });
      await firestorePatchFields(
        `metaLeadAccounts/${encodeURIComponent(target.tenantSlug)}`,
        toFirestoreFields({ forms, updatedAt: new Date().toISOString() })
      );
    }
    return res.json({ ok: true, forms });
  } catch (err) {
    const safeErr = metaLeadSafeError(err);
    return res.status(502).json({ error: safeErr });
  }
});

app.post('/api/meta-leads/sync', requireTenantAdminOrSuper, async (req, res) => {
  if (isRateLimited(req, 'meta-leads-sync', 10, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many manual sync requests. Please wait before retrying.' });
  }
  const target = resolveCoexistenceTenant(req);
  const cfg = getMetaLeadAdsConfig();
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'FIREBASE_SERVICE_ACCOUNT_JSON is required for manual Meta Lead Ads sync.' });
  }
  const limitPerForm = Math.max(1, Math.min(100, Number(req.body?.limit) || 25));
  const nowIso = new Date().toISOString();
  try {
    const doc = await firestoreGetDoc(`metaLeadAccounts/${encodeURIComponent(target.tenantSlug)}`);
    if (!doc || doc.status === 'disconnected' || !doc.pageId) {
      return res.status(404).json({ error: 'No connected Facebook Page found for this workspace.' });
    }
    const token = resolveMetaLeadPageToken(doc, cfg);
    if (!token) {
      return res.status(503).json({ error: 'Meta Page Access Token is not configured on this server.' });
    }
    const forms = await fetchMetaPageLeadForms({ pageId: doc.pageId, accessToken: token, graphVersion: cfg.graphVersion });
    let fetched = 0;
    let created = 0;
    let duplicates = 0;
    let errors = 0;

    for (const form of forms) {
      try {
        const rows = await fetchMetaFormLeads({ formId: form.id, accessToken: token, graphVersion: cfg.graphVersion, limit: limitPerForm });
        for (const graphLead of rows) {
          fetched++;
          const resIngest = await ingestSingleMetaLead({
            graphLead,
            eventMeta: { pageId: doc.pageId, formId: form.id, leadgenId: graphLead?.id, platform: graphLead?.platform },
            tenantId: target.tenantId,
            tenantSlug: target.tenantSlug,
            sourceKind: 'manual_sync'
          });
          if (resIngest.outcome === 'created') created++;
          else if (resIngest.outcome === 'duplicate_skipped') duplicates++;
        }
      } catch (formErr) {
        errors++;
        await persistMetaLeadEvent({
          tenantId: target.tenantId,
          tenantSlug: target.tenantSlug,
          metaFormId: form.id,
          metaPageId: doc.pageId,
          platform: 'facebook',
          source: 'Facebook',
          sourceKind: 'manual_sync',
          outcome: 'error',
          receivedAt: nowIso,
          message: metaLeadSafeError(formErr)
        });
      }
    }

    await firestorePatchFields(
      `metaLeadAccounts/${encodeURIComponent(target.tenantSlug)}`,
      toFirestoreFields({
        forms,
        lastSyncAt: nowIso,
        lastError: errors > 0 ? `${errors} form(s) reported sync errors. Check event log.` : '',
        ...(errors > 0 ? { lastErrorAt: nowIso } : {}),
        updatedAt: nowIso
      })
    );

    return res.json({ ok: true, formsChecked: forms.length, fetched, created, duplicates, errors, syncedAt: nowIso });
  } catch (err) {
    const safeErr = metaLeadSafeError(err);
    await firestorePatchFields(
      `metaLeadAccounts/${encodeURIComponent(target.tenantSlug)}`,
      toFirestoreFields({ lastError: safeErr, lastErrorAt: nowIso, updatedAt: nowIso })
    ).catch(() => {});
    return res.status(502).json({ error: safeErr });
  }
});

app.get('/api/meta-leads/events', requireAnyAuthenticatedSession, async (req, res) => {
  const target = resolveCoexistenceTenant(req);
  const limit = Math.max(1, Math.min(100, Number(req.query?.limit) || 25));
  if (!getFirebaseServiceAccount()) {
    const filtered = metaLeadPreviewEvents.filter((e) => e.tenantSlug === target.tenantSlug).slice(0, limit);
    return res.json({ ok: true, serverStorageReady: false, events: filtered });
  }
  try {
    const rows = await firestoreRunSingleFieldQuery('metaLeadEvents', 'tenantSlug', target.tenantSlug, Math.max(limit, 100));
    rows.sort((a, b) => String(b.receivedAt || '').localeCompare(String(a.receivedAt || '')));
    return res.json({ ok: true, serverStorageReady: true, events: rows.slice(0, limit) });
  } catch (err) {
    console.error('Meta Lead Ads events read error:', metaLeadSafeError(err));
    return res.status(502).json({ error: 'Unable to load Meta Lead Ads events.' });
  }
});

app.post('/api/meta-leads/disconnect', requireTenantAdminOrSuper, async (req, res) => {
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'FIREBASE_SERVICE_ACCOUNT_JSON is required to disconnect stored credentials.' });
  }
  const target = resolveCoexistenceTenant(req);
  try {
    const existing = await firestoreGetDoc(`metaLeadAccounts/${encodeURIComponent(target.tenantSlug)}`);
    if (!existing) {
      return res.json({ ok: true, disconnected: true, alreadyDisconnected: true });
    }
    const nowIso = new Date().toISOString();
    await firestorePatchFields(
      `metaLeadAccounts/${encodeURIComponent(target.tenantSlug)}`,
      toFirestoreFields({ status: 'disconnected', disconnectedAt: nowIso, updatedAt: nowIso }),
      ['encryptedPageAccessToken']
    );
    return res.json({ ok: true, disconnected: true, tenantSlug: target.tenantSlug, disconnectedAt: nowIso });
  } catch (err) {
    console.error('Meta Lead Ads disconnect error:', metaLeadSafeError(err));
    return res.status(502).json({ error: 'Failed to disconnect Meta Lead Ads.' });
  }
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
  const activeTenantId = req.authSession?.tenantId || '';
  const hasTenantCreds = Boolean(activeTenantId && activeTenantId !== '*' && getFirebaseServiceAccount() && getMetaCoexistenceConfig().tokenEncryptionConfigured);
  if (!getWhatsAppConfig().configured && !hasTenantCreds) {
    return res.status(503).json({
      error: 'WhatsApp Business Cloud API secrets are not set yet. Use the direct WhatsApp link below or add WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID in Settings → Secrets.',
      fallbackUrl
    });
  }
  try {
    const sent = await sendMetaWhatsAppText(to, message, activeTenantId);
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
      await sendMetaWhatsAppText(recipientPhone, digestText, req.authSession?.tenantId || '');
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

// --- HOME LOAN Product APIs (Tenant-Isolated, Safe Preview Fallback, Zero Secrets) ---
app.get('/api/home-loan/config', (_req, res) => {
  res.json({
    ok: true,
    product: HOME_LOAN_PRODUCT,
    products: FINANCE_PRODUCTS,
    employmentTypes: EMPLOYMENT_TYPES,
    propertyStatuses: PROPERTY_STATUSES,
    loanPurposes: LOAN_PURPOSES,
    statuses: HOME_LOAN_STATUSES,
    payoutStatuses: PAYOUT_STATUSES,
    documentCatalog: HOME_LOAN_DOCUMENT_CATALOG,
    customerEligibleStatuses: ['Sanctioned', 'Disbursed']
  });
});

app.get('/api/home-loan/checklist', (req, res) => {
  const employmentType = String(req.query?.employmentType || 'Salaried').trim();
  const loanPurpose = String(req.query?.loanPurpose || 'Purchase').trim();
  res.json({
    ok: true,
    employmentType,
    loanPurpose,
    documents: getRequiredHomeLoanDocuments(employmentType, loanPurpose)
  });
});

app.post('/api/home-loan/commission/calculate', (req, res) => {
  const result = calculateHomeLoanCommission(req.body || {});
  res.json({ ok: true, commission: result });
});

app.get('/api/home-loan/cases', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  if (!getFirebaseServiceAccount()) {
    return res.json({ ok: true, serverStorageReady: false, cases: [] });
  }
  try {
    const targetTenantId = s.role === 'superadmin'
      ? String(req.query?.tenantId || '').trim().toLowerCase()
      : s.tenantId;
    const rows = targetTenantId
      ? await firestoreRunSingleFieldQuery('homeLoanCases', 'tenantSlug', toTenantSlugServer(targetTenantId), 250)
      : [];
    const statusFilter = String(req.query?.status || '').trim();
    const monthFilter = String(req.query?.month || '').trim();
    const yearFilter = String(req.query?.year || '').trim();
    const includeDeleted = String(req.query?.includeDeleted || '').toLowerCase() === 'true';
    const visible = rows.filter((r) => {
      if (!canAccessHomeLoanRecord(s, r)) return false;
      if (!includeDeleted && r.deleted === true) return false;
      if (statusFilter && statusFilter !== 'All' && r.status !== statusFilter) return false;
      const refDate = String(r.disbursementDate || r.applicationDate || r.reportingMonth || '');
      if (/^\d{4}-\d{2}$/.test(monthFilter) && !refDate.startsWith(monthFilter)) return false;
      if (/^\d{4}$/.test(yearFilter) && !refDate.startsWith(yearFilter)) return false;
      return true;
    });
    visible.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
    return res.json({ ok: true, serverStorageReady: true, cases: visible });
  } catch (err) {
    console.error('Home Loan cases list error:', err && err.message ? err.message : err);
    return res.status(502).json({ error: 'Unable to load HOME LOAN cases.' });
  }
});

app.post('/api/home-loan/cases', requireAnyAuthenticatedSession, async (req, res) => {
  if (isRateLimited(req, 'hl-create', 40, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many requests. Please wait.' });
  }
  const s = req.authSession;
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'Server storage requires FIREBASE_SERVICE_ACCOUNT_JSON on Render.', serverStorageReady: false });
  }
  try {
    const tenantId = s.role === 'superadmin'
      ? String(req.body?.tenantId || 'heritage auto finance').trim().toLowerCase()
      : s.tenantId;
    const record = normalizeHomeLoanLead(req.body || {}, {
      tenantId,
      role: s.role,
      staffId: s.staffId || ''
    });
    if (!canManageHomeLoanCommissions(s)) {
      // Staff cannot override payout settlement amounts during lead creation
      record.commission = calculateHomeLoanCommission({
        bankNbfc: record.bankNbfc,
        disbursedAmount: record.disbursedAmount || record.loanAmountApproved,
        commissionPct: 0,
        commissionPerDisbursement: 0,
        dealerDsaShare: 0,
        employeeShare: 0,
        otherDeductions: 0,
        payoutStatus: 'Pending'
      });
    }
    const caseId = sanitizeDocId(`${record.tenantSlug}_${record.applicationNumber}`);
    await firestoreUpsertDoc('homeLoanCases', caseId, record);
    const whatsappMessage = buildHomeLoanWhatsAppMessage(record, 'enquiry', s.agencyName || 'Heritage Auto Finance');
    return res.status(201).json({
      ok: true,
      caseId,
      record: { docId: caseId, ...record },
      whatsappUrl: buildHomeLoanWhatsAppUrl(record.mobile, whatsappMessage)
    });
  } catch (err) {
    return res.status(err.status || 502).json({ error: err.message || 'Unable to save HOME LOAN case.' });
  }
});

app.put('/api/home-loan/cases/:caseId', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'Server storage requires FIREBASE_SERVICE_ACCOUNT_JSON on Render.', serverStorageReady: false });
  }
  const caseId = sanitizeDocId(req.params.caseId);
  try {
    const existing = await firestoreGetDoc(`homeLoanCases/${encodeURIComponent(caseId)}`);
    if (!existing) return res.status(404).json({ error: 'HOME LOAN case not found.' });
    if (!canAccessHomeLoanRecord(s, existing)) {
      return res.status(403).json({ error: 'Access denied for this HOME LOAN case.' });
    }
    const body = req.body || {};
    const mergedBase = normalizeHomeLoanLead(
      { ...existing, ...body, applicationNumber: existing.applicationNumber, tenantId: existing.tenantId },
      { tenantId: existing.tenantId, role: s.role, staffId: s.staffId || '' }
    );
    mergedBase.createdAt = existing.createdAt || mergedBase.createdAt;
    mergedBase.statusHistory = Array.isArray(existing.statusHistory) ? existing.statusHistory : mergedBase.statusHistory;
    if (!canManageHomeLoanCommissions(s)) {
      mergedBase.commission = existing.commission || mergedBase.commission;
    }
    const finalRecord = body.status && body.status !== existing.status
      ? applyHomeLoanStatusTransition(
          { ...mergedBase, status: existing.status, customerConvertedAt: existing.customerConvertedAt },
          body.status,
          { role: s.role, staffId: s.staffId || s.tenantId },
          body.statusRemarks || body.remarks || '',
          {
            loginDate: body.loginDate,
            sanctionDate: body.sanctionDate,
            disbursementDate: body.disbursementDate
          }
        )
      : mergedBase;
    await firestoreUpsertDoc('homeLoanCases', caseId, finalRecord);
    if (canManageHomeLoanCommissions(s) && body.commission) {
      await firestoreUpsertDoc('homeLoanCommissions', caseId, {
        caseId,
        applicationNumber: finalRecord.applicationNumber,
        tenantId: finalRecord.tenantId,
        tenantSlug: finalRecord.tenantSlug,
        ...finalRecord.commission,
        updatedAt: finalRecord.updatedAt
      });
    }
    return res.json({ ok: true, caseId, record: { docId: caseId, ...finalRecord } });
  } catch (err) {
    return res.status(err.status || 502).json({ error: err.message || 'Unable to update HOME LOAN case.' });
  }
});

app.delete('/api/home-loan/cases/:caseId', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  if (!canManageHomeLoanCommissions(s)) {
    return res.status(403).json({ error: 'Only Super Admin, Tenant Owner, or Tenant Admin can delete HOME LOAN cases.' });
  }
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'Server storage requires FIREBASE_SERVICE_ACCOUNT_JSON on Render.', serverStorageReady: false });
  }
  const caseId = sanitizeDocId(req.params.caseId);
  try {
    const existing = await firestoreGetDoc(`homeLoanCases/${encodeURIComponent(caseId)}`);
    if (!existing) return res.status(404).json({ error: 'HOME LOAN case not found.' });
    if (!canAccessHomeLoanRecord(s, existing)) {
      return res.status(403).json({ error: 'Cross-tenant delete denied.' });
    }
    await firestorePatchFields(`homeLoanCases/${encodeURIComponent(caseId)}`, toFirestoreFields({
      status: 'Cancelled',
      deleted: true,
      updatedAt: new Date().toISOString()
    }));
    return res.json({ ok: true, caseId, cancelled: true });
  } catch (err) {
    return res.status(502).json({ error: err.message || 'Unable to cancel HOME LOAN case.' });
  }
});

app.get('/api/home-loan/summary', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  if (!getFirebaseServiceAccount()) {
    return res.json({
      ok: true,
      serverStorageReady: false,
      summary: buildHomeLoanDashboardSummary([], [], {
        month: req.query?.month,
        year: req.query?.year,
        product: req.query?.product
      })
    });
  }
  try {
    const targetTenantId = s.role === 'superadmin'
      ? String(req.query?.tenantId || '').trim().toLowerCase()
      : s.tenantId;
    const slug = targetTenantId ? toTenantSlugServer(targetTenantId) : '';
    const cases = slug ? await firestoreRunSingleFieldQuery('homeLoanCases', 'tenantSlug', slug, 500) : [];
    const accessible = cases.filter((c) => canAccessHomeLoanRecord(s, c) && !c.deleted);
    const legacyLeads = targetTenantId
      ? await firestoreRunSingleFieldQuery('leads', 'tenantId', targetTenantId, 500)
      : [];
    const summary = buildHomeLoanDashboardSummary(accessible, legacyLeads, {
      month: req.query?.month,
      year: req.query?.year,
      product: req.query?.product
    });
    return res.json({ ok: true, serverStorageReady: true, summary });
  } catch (err) {
    console.error('Home Loan summary error:', err && err.message ? err.message : err);
    return res.status(502).json({ error: 'Unable to compute HOME LOAN summary.' });
  }
});

// --- INSURANCE MANAGEMENT MODULE APIs (Separate from Finance & Home Loan, Tenant-Isolated) ---
const insuranceWebhookRetryQueue = []; // Bounded retry queue for failed website webhook writes
const insurancePreviewIdempotency = new Map(); // Bounded key -> { docId, deduplicated, ts }

function getInsuranceWebhookSecret() {
  return String(process.env.INSURANCE_WEBHOOK_SECRET || '').trim();
}

function getDefaultInsuranceTenantId() {
  return String(process.env.INSURANCE_DEFAULT_TENANT_ID || 'heritage auto finance').trim().toLowerCase() || 'heritage auto finance';
}

function verifyInsuranceWebhookAuth(req) {
  const secret = getInsuranceWebhookSecret();
  if (!secret) return { ok: true, mode: 'open-preview-no-secret' };
  const sigHeader = String(req.headers['x-webhook-signature'] || '').replace(/^sha256=/i, '').trim();
  if (sigHeader) {
    const expected = crypto.createHmac('sha256', secret).update(JSON.stringify(req.body || {})).digest('hex');
    if (timingSafeMatch(sigHeader, expected)) return { ok: true, mode: 'hmac-sha256' };
    return { ok: false, error: 'Invalid website insurance webhook HMAC-SHA256 signature.' };
  }
  const sharedHeader = String(req.headers['x-insurance-webhook-secret'] || '').trim();
  if (sharedHeader && timingSafeMatch(sharedHeader, secret)) {
    return { ok: true, mode: 'shared-secret' };
  }
  return { ok: false, error: 'Missing or invalid website insurance webhook authentication header.' };
}

function rememberInsuranceIdempotency(key, result) {
  if (!key) return;
  insurancePreviewIdempotency.set(key, { ...result, ts: Date.now() });
  if (insurancePreviewIdempotency.size > 1000) {
    const oldest = insurancePreviewIdempotency.keys().next().value;
    insurancePreviewIdempotency.delete(oldest);
  }
}

async function fetchTenantInsuranceCollection(collectionId, tenantId, limit = 500) {
  const slug = toTenantSlugServer(tenantId);
  if (!slug || !getFirebaseServiceAccount()) return [];
  return firestoreRunSingleFieldQuery(collectionId, 'tenantSlug', slug, limit);
}

app.get('/api/insurance/config', (_req, res) => {
  res.json({
    ok: true,
    module: 'insurance',
    products: DEFAULT_INSURANCE_PRODUCTS,
    statuses: INSURANCE_LEAD_STATUSES,
    sources: INSURANCE_LEAD_SOURCES,
    paymentStatuses: POLICY_PAYMENT_STATUSES,
    policyStatuses: POLICY_STATUSES,
    payoutStatuses: INSURANCE_PAYOUT_STATUSES,
    dynamicFieldSchema: INSURANCE_DYNAMIC_FIELD_SCHEMA,
    webhookEndpoint: '/api/webhooks/website-insurance-enquiry',
    webhookSecretConfigured: Boolean(getInsuranceWebhookSecret()),
    serverStorageReady: Boolean(getFirebaseServiceAccount())
  });
});

// Inbound Website Insurance Enquiry Webhook (does NOT affect finance forms/leads)
app.post('/api/webhooks/website-insurance-enquiry', async (req, res) => {
  if (isRateLimited(req, 'ins-web-enquiry', 60, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many insurance enquiry requests. Please retry shortly.' });
  }
  const authCheck = verifyInsuranceWebhookAuth(req);
  if (!authCheck.ok) {
    return res.status(401).json({ error: authCheck.error });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const classification = classifyWebsiteEnquiry(body);
  if (!classification.isInsurance) {
    return res.status(422).json({
      ok: false,
      route: classification.route || 'finance',
      reason: classification.reason,
      error: 'Enquiry does not appear to be an Insurance request. Submit finance enquiries to the existing finance lead workflow.'
    });
  }

  const tenantId = (authCheck.mode !== 'open-preview-no-secret' && body.tenantId)
    ? String(body.tenantId).trim().toLowerCase().slice(0, 120)
    : getDefaultInsuranceTenantId();
  const idempotencyKey = String(req.headers['x-idempotency-key'] || body.idempotencyKey || '').trim().slice(0, 120);
  if (idempotencyKey && insurancePreviewIdempotency.has(idempotencyKey)) {
    const cached = insurancePreviewIdempotency.get(idempotencyKey);
    return res.status(200).json({ ok: true, idempotentReplay: true, leadId: cached.docId, deduplicated: cached.deduplicated, action: cached.action, source: 'Website' });
  }

  let incomingLead;
  try {
    incomingLead = normalizeInsuranceLead(
      {
        ...body,
        insuranceType: classification.insuranceType || body.insuranceType || body.product,
        leadSource: 'Website',
        enquiryAt: body.enquiryAt || new Date().toISOString()
      },
      { tenantId, role: 'website', isWebsite: true }
    );
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message || 'Invalid insurance enquiry payload.' });
  }

  if (!getFirebaseServiceAccount()) {
    return res.status(202).json({
      ok: true,
      serverStorageReady: false,
      previewMode: true,
      leadId: sanitizeDocId(`${incomingLead.tenantSlug}_${generateInsuranceId('INSL')}`),
      deduplicated: false,
      action: 'preview_accepted',
      classification,
      lead: incomingLead,
      source: 'Website'
    });
  }

  try {
    const existingLeads = await fetchTenantInsuranceCollection('insuranceLeads', tenantId, 500);
    const dup = findDuplicateInsuranceLead(existingLeads, incomingLead);
    if (dup && dup.match && dup.match.docId) {
      const merged = mergeDuplicateEnquiry(dup.match, incomingLead, dup.matchedOn);
      await firestoreUpsertDoc('insuranceLeads', dup.match.docId, merged);
      rememberInsuranceIdempotency(idempotencyKey, { docId: dup.match.docId, deduplicated: true, action: 'merged' });
      return res.status(200).json({
        ok: true,
        leadId: dup.match.docId,
        deduplicated: true,
        matchedOn: dup.matchedOn,
        action: 'merged',
        enquiryCount: merged.enquiryCount,
        source: 'Website'
      });
    }

    const docId = sanitizeDocId(`${incomingLead.tenantSlug}_${generateInsuranceId('INSL')}`);
    await firestoreUpsertDoc('insuranceLeads', docId, incomingLead);
    rememberInsuranceIdempotency(idempotencyKey, { docId, deduplicated: false, action: 'created' });
    return res.status(201).json({
      ok: true,
      leadId: docId,
      deduplicated: false,
      action: 'created',
      source: 'Website',
      insuranceType: incomingLead.insuranceType
    });
  } catch (err) {
    console.error('Website insurance enquiry persistence failed:', err && err.message ? err.message : err);
    if (insuranceWebhookRetryQueue.length < 100) {
      insuranceWebhookRetryQueue.push({
        queueId: generateInsuranceId('INSQ'),
        tenantId,
        idempotencyKey,
        payload: incomingLead,
        attempts: 1,
        lastError: String(err && err.message ? err.message : err).slice(0, 200),
        queuedAt: new Date().toISOString()
      });
    }
    return res.status(503).json({
      ok: false,
      retryable: true,
      queued: true,
      error: 'Insurance enquiry could not be stored right now. Added to retry queue; client may retry safely.'
    });
  }
});

app.get('/api/insurance/webhook-queue', requireAnyAuthenticatedSession, (req, res) => {
  if (!canManageInsuranceCommissions(req.authSession)) {
    return res.status(403).json({ error: 'Only Admin/Owner can inspect the insurance webhook retry queue.' });
  }
  const s = req.authSession;
  const scoped = s.role === 'superadmin'
    ? insuranceWebhookRetryQueue
    : insuranceWebhookRetryQueue.filter((q) => q.tenantId === s.tenantId);
  return res.json({
    ok: true,
    queuedCount: scoped.length,
    items: scoped.map((q) => ({ queueId: q.queueId, attempts: q.attempts, lastError: q.lastError, queuedAt: q.queuedAt, insuranceType: q.payload?.insuranceType || '' }))
  });
});

app.post('/api/insurance/webhook-queue/retry', requireAnyAuthenticatedSession, async (req, res) => {
  if (!canManageInsuranceCommissions(req.authSession)) {
    return res.status(403).json({ error: 'Only Admin/Owner can retry queued insurance enquiries.' });
  }
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'FIREBASE_SERVICE_ACCOUNT_JSON is required to flush queued enquiries.' });
  }
  const s = req.authSession;
  let processed = 0;
  let failed = 0;
  for (let i = insuranceWebhookRetryQueue.length - 1; i >= 0; i--) {
    const item = insuranceWebhookRetryQueue[i];
    if (s.role !== 'superadmin' && item.tenantId !== s.tenantId) continue;
    try {
      const existing = await fetchTenantInsuranceCollection('insuranceLeads', item.tenantId, 500);
      const dup = findDuplicateInsuranceLead(existing, item.payload);
      if (dup && dup.match && dup.match.docId) {
        const merged = mergeDuplicateEnquiry(dup.match, item.payload, dup.matchedOn);
        await firestoreUpsertDoc('insuranceLeads', dup.match.docId, merged);
      } else {
        const docId = sanitizeDocId(`${item.payload.tenantSlug}_${generateInsuranceId('INSL')}`);
        await firestoreUpsertDoc('insuranceLeads', docId, item.payload);
      }
      insuranceWebhookRetryQueue.splice(i, 1);
      processed++;
    } catch (err) {
      item.attempts++;
      item.lastError = String(err && err.message ? err.message : err).slice(0, 200);
      failed++;
    }
  }
  return res.json({ ok: true, processed, failed, remaining: insuranceWebhookRetryQueue.length });
});

app.get('/api/insurance/leads', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  if (!getFirebaseServiceAccount()) {
    return res.json({ ok: true, serverStorageReady: false, leads: [] });
  }
  try {
    const targetTenantId = s.role === 'superadmin'
      ? String(req.query?.tenantId || '').trim().toLowerCase()
      : s.tenantId;
    const rows = targetTenantId ? await fetchTenantInsuranceCollection('insuranceLeads', targetTenantId, 500) : [];
    const includeDeleted = String(req.query?.includeDeleted || '').toLowerCase() === 'true';
    const visible = rows.filter((r) => canAccessInsuranceRecord(s, r) && (includeDeleted || r.deleted !== true));
    visible.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
    return res.json({ ok: true, serverStorageReady: true, leads: visible });
  } catch (err) {
    console.error('Insurance leads list error:', err && err.message ? err.message : err);
    return res.status(502).json({ error: 'Unable to load insurance leads.' });
  }
});

app.post('/api/insurance/leads', requireAnyAuthenticatedSession, async (req, res) => {
  if (isRateLimited(req, 'ins-lead-create', 60, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many requests. Please wait.' });
  }
  const s = req.authSession;
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'Server storage requires FIREBASE_SERVICE_ACCOUNT_JSON on Render.', serverStorageReady: false });
  }
  try {
    const tenantId = s.role === 'superadmin'
      ? String(req.body?.tenantId || getDefaultInsuranceTenantId()).trim().toLowerCase()
      : s.tenantId;
    const record = normalizeInsuranceLead(req.body || {}, { tenantId, role: s.role, staffId: s.staffId || '' });
    const allowDuplicate = Boolean(req.body?.allowDuplicate);
    if (!allowDuplicate) {
      const existing = await fetchTenantInsuranceCollection('insuranceLeads', tenantId, 500);
      const dup = findDuplicateInsuranceLead(existing, record);
      if (dup && dup.match && dup.match.docId) {
        const merged = mergeDuplicateEnquiry(dup.match, record, dup.matchedOn);
        await firestoreUpsertDoc('insuranceLeads', dup.match.docId, merged);
        return res.status(200).json({ ok: true, leadId: dup.match.docId, deduplicated: true, matchedOn: dup.matchedOn, record: { docId: dup.match.docId, ...merged } });
      }
    }
    const leadId = sanitizeDocId(`${record.tenantSlug}_${generateInsuranceId('INSL')}`);
    await firestoreUpsertDoc('insuranceLeads', leadId, record);
    return res.status(201).json({ ok: true, leadId, deduplicated: false, record: { docId: leadId, ...record } });
  } catch (err) {
    return res.status(err.status || 502).json({ error: err.message || 'Unable to save insurance lead.' });
  }
});

app.put('/api/insurance/leads/:leadId', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'Server storage requires FIREBASE_SERVICE_ACCOUNT_JSON on Render.', serverStorageReady: false });
  }
  const leadId = sanitizeDocId(req.params.leadId);
  try {
    const existing = await firestoreGetDoc(`insuranceLeads/${encodeURIComponent(leadId)}`);
    if (!existing) return res.status(404).json({ error: 'Insurance lead not found.' });
    if (!canAccessInsuranceRecord(s, existing)) return res.status(403).json({ error: 'Access denied for this insurance lead.' });
    const merged = normalizeInsuranceLead({ ...existing, ...(req.body || {}), tenantId: existing.tenantId }, { tenantId: existing.tenantId, role: s.role, staffId: s.staffId || '' });
    merged.createdAt = existing.createdAt || merged.createdAt;
    merged.enquiryHistory = Array.isArray(existing.enquiryHistory) ? existing.enquiryHistory : [];
    const statusHistory = Array.isArray(existing.statusHistory) ? existing.statusHistory.slice(-49) : [];
    if (req.body?.status && req.body.status !== existing.status) {
      statusHistory.push({
        fromStatus: existing.status,
        toStatus: merged.status,
        changedAt: new Date().toISOString(),
        actorRole: s.role,
        actorId: s.staffId || s.tenantId,
        remarks: String(req.body?.statusRemarks || '').slice(0, 240)
      });
    }
    merged.statusHistory = statusHistory;
    await firestoreUpsertDoc('insuranceLeads', leadId, merged);
    return res.json({ ok: true, leadId, record: { docId: leadId, ...merged } });
  } catch (err) {
    return res.status(err.status || 502).json({ error: err.message || 'Unable to update insurance lead.' });
  }
});

app.delete('/api/insurance/leads/:leadId', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  if (!canDeleteInsuranceRecord(s)) {
    return res.status(403).json({ error: 'Only Super Admin, Tenant Owner, or Tenant Admin can delete insurance leads.' });
  }
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'Server storage requires FIREBASE_SERVICE_ACCOUNT_JSON on Render.', serverStorageReady: false });
  }
  const leadId = sanitizeDocId(req.params.leadId);
  try {
    const existing = await firestoreGetDoc(`insuranceLeads/${encodeURIComponent(leadId)}`);
    if (!existing) return res.status(404).json({ error: 'Insurance lead not found.' });
    if (!canAccessInsuranceRecord(s, existing)) return res.status(403).json({ error: 'Cross-tenant delete denied.' });
    await firestorePatchFields(`insuranceLeads/${encodeURIComponent(leadId)}`, toFirestoreFields({ deleted: true, updatedAt: new Date().toISOString() }));
    return res.json({ ok: true, leadId, deleted: true });
  } catch (err) {
    return res.status(502).json({ error: err.message || 'Unable to delete insurance lead.' });
  }
});

app.get('/api/insurance/policies', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  if (!getFirebaseServiceAccount()) {
    return res.json({ ok: true, serverStorageReady: false, policies: [] });
  }
  try {
    const targetTenantId = s.role === 'superadmin' ? String(req.query?.tenantId || '').trim().toLowerCase() : s.tenantId;
    const rows = targetTenantId ? await fetchTenantInsuranceCollection('insurancePolicies', targetTenantId, 500) : [];
    const visible = rows
      .filter((r) => canAccessInsuranceRecord(s, r) && r.deleted !== true)
      .map((r) => ({ ...r, policyStatus: computePolicyStatus(r) }));
    visible.sort((a, b) => String(a.policyExpiryDate || '9999').localeCompare(String(b.policyExpiryDate || '9999')));
    return res.json({ ok: true, serverStorageReady: true, policies: visible });
  } catch (err) {
    return res.status(502).json({ error: 'Unable to load insurance policies.' });
  }
});

app.post('/api/insurance/policies', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'Server storage requires FIREBASE_SERVICE_ACCOUNT_JSON on Render.', serverStorageReady: false });
  }
  try {
    const tenantId = s.role === 'superadmin' ? String(req.body?.tenantId || getDefaultInsuranceTenantId()).trim().toLowerCase() : s.tenantId;
    const [existingPolicies, rules] = await Promise.all([
      fetchTenantInsuranceCollection('insurancePolicies', tenantId, 500),
      fetchTenantInsuranceCollection('insuranceCommissionRules', tenantId, 200)
    ]);
    const record = normalizeInsurancePolicy(req.body || {}, { tenantId, role: s.role, staffId: s.staffId || '' }, rules);
    if (!canManageInsuranceCommissions(s)) {
      record.paidAmount = 0;
      record.payoutStatus = 'Pending';
      record.pendingPayout = record.netHeritageCommission;
    }
    const dup = findDuplicatePolicy(existingPolicies, record);
    if (dup) {
      return res.status(409).json({ error: `Duplicate policy detected: ${record.policyNumber} (${record.insuranceCompany}) already exists.`, existingPolicyId: dup.docId });
    }
    const policyId = sanitizeDocId(`${record.tenantSlug}_${record.policyNumber}`);
    await firestoreUpsertDoc('insurancePolicies', policyId, record);
    return res.status(201).json({ ok: true, policyId, record: { docId: policyId, ...record } });
  } catch (err) {
    return res.status(err.status || 502).json({ error: err.message || 'Unable to save insurance policy.' });
  }
});

app.put('/api/insurance/policies/:policyId', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'Server storage requires FIREBASE_SERVICE_ACCOUNT_JSON on Render.', serverStorageReady: false });
  }
  const policyId = sanitizeDocId(req.params.policyId);
  try {
    const existing = await firestoreGetDoc(`insurancePolicies/${encodeURIComponent(policyId)}`);
    if (!existing) return res.status(404).json({ error: 'Insurance policy not found.' });
    if (!canAccessInsuranceRecord(s, existing)) return res.status(403).json({ error: 'Access denied for this policy.' });
    const [existingPolicies, rules] = await Promise.all([
      fetchTenantInsuranceCollection('insurancePolicies', existing.tenantId, 500),
      fetchTenantInsuranceCollection('insuranceCommissionRules', existing.tenantId, 200)
    ]);
    const body = req.body || {};
    const merged = normalizeInsurancePolicy({ ...existing, ...body, tenantId: existing.tenantId }, { tenantId: existing.tenantId, role: s.role, staffId: s.staffId || '' }, rules);
    merged.createdAt = existing.createdAt || merged.createdAt;
    if (!canManageInsuranceCommissions(s)) {
      merged.commissionPct = existing.commissionPct;
      merged.commissionAmount = existing.commissionAmount;
      merged.dealerAgentShare = existing.dealerAgentShare;
      merged.employeeShare = existing.employeeShare;
      merged.otherDeductions = existing.otherDeductions;
      merged.netHeritageCommission = existing.netHeritageCommission;
      merged.paidAmount = existing.paidAmount;
      merged.pendingPayout = existing.pendingPayout;
      merged.payoutStatus = existing.payoutStatus;
    }
    const dup = findDuplicatePolicy(existingPolicies, merged, policyId);
    if (dup) {
      return res.status(409).json({ error: `Duplicate policy detected: ${merged.policyNumber} (${merged.insuranceCompany}) already exists.` });
    }
    await firestoreUpsertDoc('insurancePolicies', policyId, merged);
    return res.json({ ok: true, policyId, record: { docId: policyId, ...merged } });
  } catch (err) {
    return res.status(err.status || 502).json({ error: err.message || 'Unable to update insurance policy.' });
  }
});

app.delete('/api/insurance/policies/:policyId', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  if (!canDeleteInsuranceRecord(s)) {
    return res.status(403).json({ error: 'Only Super Admin, Tenant Owner, or Tenant Admin can delete insurance policies.' });
  }
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'Server storage requires FIREBASE_SERVICE_ACCOUNT_JSON on Render.', serverStorageReady: false });
  }
  const policyId = sanitizeDocId(req.params.policyId);
  try {
    const existing = await firestoreGetDoc(`insurancePolicies/${encodeURIComponent(policyId)}`);
    if (!existing) return res.status(404).json({ error: 'Insurance policy not found.' });
    if (!canAccessInsuranceRecord(s, existing)) return res.status(403).json({ error: 'Cross-tenant delete denied.' });
    await firestorePatchFields(`insurancePolicies/${encodeURIComponent(policyId)}`, toFirestoreFields({ deleted: true, policyStatus: 'Cancelled', updatedAt: new Date().toISOString() }));
    return res.json({ ok: true, policyId, deleted: true });
  } catch (err) {
    return res.status(502).json({ error: err.message || 'Unable to delete insurance policy.' });
  }
});

app.get('/api/insurance/rules', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  if (!getFirebaseServiceAccount()) return res.json({ ok: true, serverStorageReady: false, rules: [] });
  try {
    const targetTenantId = s.role === 'superadmin' ? String(req.query?.tenantId || '').trim().toLowerCase() : s.tenantId;
    const rows = targetTenantId ? await fetchTenantInsuranceCollection('insuranceCommissionRules', targetTenantId, 200) : [];
    return res.json({ ok: true, serverStorageReady: true, rules: rows });
  } catch (err) {
    return res.status(502).json({ error: 'Unable to load insurance commission rules.' });
  }
});

app.post('/api/insurance/rules', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  if (!canManageInsuranceCommissions(s)) {
    return res.status(403).json({ error: 'Only Admin/Owner can configure insurance commission rules.' });
  }
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'Server storage requires FIREBASE_SERVICE_ACCOUNT_JSON on Render.', serverStorageReady: false });
  }
  const tenantId = s.role === 'superadmin' ? String(req.body?.tenantId || getDefaultInsuranceTenantId()).trim().toLowerCase() : s.tenantId;
  const tenantSlug = toTenantSlugServer(tenantId);
  const insuranceCompany = String(req.body?.insuranceCompany || '').trim().slice(0, 120);
  const insuranceProduct = String(req.body?.insuranceProduct || 'All').trim().slice(0, 80);
  if (!insuranceCompany) return res.status(400).json({ error: 'Insurance Company is required.' });
  const rule = {
    module: 'insurance',
    tenantId,
    tenantSlug,
    insuranceCompany,
    insuranceProduct,
    commissionPct: Math.max(0, Math.min(100, Number(req.body?.commissionPct) || 0)),
    flatCommission: Math.max(0, Math.round(Number(req.body?.flatCommission) || 0)),
    dealerAgentShare: Math.max(0, Math.round(Number(req.body?.dealerAgentShare) || 0)),
    employeeShare: Math.max(0, Math.round(Number(req.body?.employeeShare) || 0)),
    otherDeductions: Math.max(0, Math.round(Number(req.body?.otherDeductions) || 0)),
    updatedAt: new Date().toISOString()
  };
  try {
    const ruleId = sanitizeDocId(`${tenantSlug}_${insuranceCompany}_${insuranceProduct}`.toLowerCase());
    await firestoreUpsertDoc('insuranceCommissionRules', ruleId, rule);
    return res.status(201).json({ ok: true, ruleId, rule: { docId: ruleId, ...rule } });
  } catch (err) {
    return res.status(502).json({ error: err.message || 'Unable to save insurance commission rule.' });
  }
});

app.get('/api/insurance/summary', requireAnyAuthenticatedSession, async (req, res) => {
  const s = req.authSession;
  const filters = {
    fromDate: req.query?.fromDate,
    toDate: req.query?.toDate,
    month: req.query?.month,
    year: req.query?.year,
    employee: req.query?.employee,
    product: req.query?.product,
    status: req.query?.status
  };
  if (!getFirebaseServiceAccount()) {
    return res.json({
      ok: true,
      serverStorageReady: false,
      kpis: buildInsuranceDashboardSummary([], [], [], filters),
      payout: buildInsurancePayoutSummary([], [], filters),
      report: req.query?.reportType ? buildInsuranceReportRows(String(req.query.reportType), [], [], [], filters) : null
    });
  }
  try {
    const targetTenantId = s.role === 'superadmin' ? String(req.query?.tenantId || '').trim().toLowerCase() : s.tenantId;
    const [leads, policies, rules] = targetTenantId
      ? await Promise.all([
          fetchTenantInsuranceCollection('insuranceLeads', targetTenantId, 500),
          fetchTenantInsuranceCollection('insurancePolicies', targetTenantId, 500),
          fetchTenantInsuranceCollection('insuranceCommissionRules', targetTenantId, 200)
        ])
      : [[], [], []];
    const visLeads = leads.filter((l) => canAccessInsuranceRecord(s, l) && l.deleted !== true);
    const visPolicies = policies.filter((p) => canAccessInsuranceRecord(s, p) && p.deleted !== true);
    return res.json({
      ok: true,
      serverStorageReady: true,
      kpis: buildInsuranceDashboardSummary(visLeads, visPolicies, rules, filters),
      payout: buildInsurancePayoutSummary(visPolicies, rules, filters),
      report: req.query?.reportType ? buildInsuranceReportRows(String(req.query.reportType), visLeads, visPolicies, rules, filters) : null
    });
  } catch (err) {
    return res.status(502).json({ error: 'Unable to compute insurance summary.' });
  }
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

app.post('/api/admin/tenants/set-password', requireAdminSession, async (req, res) => {
  if (isRateLimited(req, 'admin-tenant-pw', 20, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many password reset requests. Please wait.' });
  }
  if (!getFirebaseServiceAccount()) {
    return res.status(503).json({ error: 'FIREBASE_SERVICE_ACCOUNT_JSON is required for server-side password updates.' });
  }
  const tenantId = String(req.body?.tenantId || '').trim().toLowerCase();
  const newPassword = String(req.body?.password || '').trim();
  if (!tenantId) {
    return res.status(400).json({ error: 'Tenant ID is required.' });
  }
  if (!isStrongPassword(newPassword)) {
    return res.status(400).json({ error: 'Password must be at least 8 characters and include both a letter and a number.' });
  }
  try {
    const hashed = makePbkdf2HashServer(newPassword);
    const nowIso = new Date().toISOString();
    const matches = await firestoreRunSingleFieldQuery('tenants', 'tenantId', tenantId, 10);
    const docIds = new Set(matches.map((m) => m.docId).filter(Boolean));
    if (docIds.size === 0) {
      docIds.add(tenantId);
    }
    const updatedDocs = [];
    for (const docId of docIds) {
      await firestorePatchFields(
        `tenants/${encodeURIComponent(docId)}`,
        {
          tenantId: { stringValue: tenantId },
          passwordHash: { stringValue: hashed.hash },
          salt: { stringValue: hashed.salt },
          updatedAt: { timestampValue: nowIso }
        },
        ['password']
      );
      updatedDocs.push(docId);
    }
    return res.json({ ok: true, tenantId, updatedCount: updatedDocs.length });
  } catch (err) {
    console.error('Admin tenant password update error:', err && err.message ? err.message : err);
    return res.status(502).json({ error: 'Failed to update tenant password on server.' });
  }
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
  const sa = getFirebaseServiceAccount();
  const envProj = String(process.env.FIREBASE_PROJECT_ID || '').trim();
  if (sa && envProj && sa.project_id && sa.project_id !== envProj) {
    console.warn(`FIREBASE_PROJECT_ID (${envProj}) differs from service account project_id (${sa.project_id}). Verify staging vs production config.`);
  }
  if (!getEnvAdminPassword()) {
    console.warn('ADMIN_MASTER_PASSWORD not set — first-run IT Admin setup will be shown at /admin/.');
  }
});
