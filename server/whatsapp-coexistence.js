'use strict';

const crypto = require('crypto');

const ALLOWED_SYNC_TYPES = new Set(['history', 'smb_app_state_sync']);
const ALLOWED_WEBHOOK_FIELDS = new Set([
  'messages',
  'history',
  'smb_app_state_sync',
  'smb_message_echoes',
  'account_update'
]);

function normalizeGraphVersion(raw) {
  const clean = String(raw || 'v21.0').trim();
  return /^v\d+\.\d+$/.test(clean) ? clean : 'v21.0';
}

function getMetaCoexistenceConfig() {
  const appId = String(process.env.META_APP_ID || '').trim();
  const appSecret = String(process.env.META_APP_SECRET || '').trim();
  const configId = String(process.env.META_EMBEDDED_SIGNUP_CONFIG_ID || '').trim();
  const verifyToken = String(
    process.env.META_WEBHOOK_VERIFY_TOKEN || process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || ''
  ).trim();
  const tokenEncryptionKey = String(process.env.META_TOKEN_ENCRYPTION_KEY || '').trim();
  const graphVersion = normalizeGraphVersion(
    process.env.META_GRAPH_API_VERSION || process.env.WHATSAPP_GRAPH_API_VERSION || 'v21.0'
  );
  const webhookConfigured = Boolean(verifyToken && appSecret);
  const oauthConfigured = Boolean(appId && appSecret && configId);
  const tokenEncryptionConfigured = Boolean(tokenEncryptionKey.length >= 16);
  return {
    appId,
    appSecret,
    configId,
    verifyToken,
    tokenEncryptionKey,
    graphVersion,
    webhookConfigured,
    oauthConfigured,
    tokenEncryptionConfigured,
    coexistenceConfigured: Boolean(webhookConfigured && oauthConfigured && tokenEncryptionConfigured)
  };
}

function timingSafeHexEqual(aHex, bHex) {
  if (typeof aHex !== 'string' || typeof bHex !== 'string') return false;
  const aClean = aHex.trim().toLowerCase();
  const bClean = bHex.trim().toLowerCase();
  if (!aClean || aClean.length !== bClean.length) return false;
  if (!/^[0-9a-f]+$/.test(aClean) || !/^[0-9a-f]+$/.test(bClean)) return false;
  return crypto.timingSafeEqual(Buffer.from(aClean, 'hex'), Buffer.from(bClean, 'hex'));
}

function timingSafeStringEqual(aStr, bStr) {
  const a = crypto.createHash('sha256').update(String(aStr || ''), 'utf8').digest();
  const b = crypto.createHash('sha256').update(String(bStr || ''), 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function deriveEncryptionKey(rawKey) {
  const keyStr = String(rawKey || '').trim();
  if (!keyStr || keyStr.length < 16) {
    throw new Error('META_TOKEN_ENCRYPTION_KEY is missing or too short (minimum 16 characters).');
  }
  if (/^[0-9a-fA-F]{64}$/.test(keyStr)) {
    return Buffer.from(keyStr, 'hex');
  }
  try {
    const maybeBase64 = Buffer.from(keyStr, 'base64');
    if (maybeBase64.length === 32 && maybeBase64.toString('base64').replace(/=+$/, '') === keyStr.replace(/=+$/, '')) {
      return maybeBase64;
    }
  } catch {}
  return crypto.createHash('sha256').update(keyStr, 'utf8').digest();
}

function encryptToken(plaintext, rawKey) {
  if (typeof plaintext !== 'string' || !plaintext) {
    throw new Error('Cannot encrypt empty token.');
  }
  const key = deriveEncryptionKey(rawKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    alg: 'aes-256-gcm',
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64')
  };
}

function decryptToken(payload, rawKey) {
  if (!payload || typeof payload !== 'object' || payload.alg !== 'aes-256-gcm') {
    throw new Error('Invalid encrypted token envelope.');
  }
  const key = deriveEncryptionKey(rawKey);
  const iv = Buffer.from(String(payload.iv || ''), 'base64');
  const tag = Buffer.from(String(payload.tag || ''), 'base64');
  const data = Buffer.from(String(payload.data || ''), 'base64');
  if (iv.length !== 12 || tag.length !== 16 || data.length === 0) {
    throw new Error('Corrupted encrypted token payload.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

function verifyMetaWebhookSignature(rawBody, signatureHeader, appSecret) {
  if (!appSecret || typeof appSecret !== 'string') return false;
  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) return false;
  const header = String(signatureHeader || '').trim();
  const match = /^sha256=([0-9a-fA-F]{64})$/.exec(header);
  if (!match) return false;
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return timingSafeHexEqual(match[1], expected);
}

function verifyMetaWebhookChallenge(query, verifyToken) {
  if (!verifyToken) return { ok: false, status: 503, error: 'META_WEBHOOK_VERIFY_TOKEN is not configured.' };
  const mode = String(query?.['hub.mode'] || '').trim();
  const token = String(query?.['hub.verify_token'] || '').trim();
  const challenge = String(query?.['hub.challenge'] || '').trim();
  if (mode !== 'subscribe' || !token || !challenge) {
    return { ok: false, status: 400, error: 'Invalid webhook verification parameters.' };
  }
  if (!timingSafeStringEqual(token, verifyToken)) {
    return { ok: false, status: 403, error: 'Webhook verification token mismatch.' };
  }
  return { ok: true, status: 200, challenge: challenge.slice(0, 512) };
}

function isTrustedMetaOrigin(origin) {
  const raw = String(origin || '').trim();
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'facebook.com' || host.endsWith('.facebook.com');
  } catch {
    return false;
  }
}

function buildEventIdempotencyKey(rawSeed) {
  return crypto.createHash('sha256').update(String(rawSeed || ''), 'utf8').digest('hex');
}

function sanitizeDocId(raw) {
  const cleaned = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (cleaned && cleaned.length <= 120) return cleaned;
  return buildEventIdempotencyKey(raw).slice(0, 48);
}

function unixSecToIso(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return new Date().toISOString();
  const ms = num > 1e12 ? num : num * 1000;
  return new Date(ms).toISOString();
}

function extractMessagePreview(msg) {
  if (!msg || typeof msg !== 'object') return '';
  const type = String(msg.type || 'unknown').toLowerCase();
  if (type === 'text' && msg.text?.body) return String(msg.text.body).slice(0, 500);
  if (type === 'button' && msg.button?.text) return String(msg.button.text).slice(0, 300);
  if (type === 'interactive') {
    const reply = msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title || '';
    if (reply) return String(reply).slice(0, 300);
  }
  if (msg[type]?.caption) return String(msg[type].caption).slice(0, 300);
  if (type === 'reaction' && msg.reaction?.emoji) return `Reaction: ${String(msg.reaction.emoji).slice(0, 16)}`;
  if (type === 'location' && msg.location?.name) return `Location: ${String(msg.location.name).slice(0, 200)}`;
  return `[${type}]`;
}

function normalizeMessageRecord({ msg, field, phoneNumberId, wabaId, contactName, direction }) {
  const messageId = String(msg?.id || '').trim();
  const peer = direction === 'outbound'
    ? String(msg?.to || msg?.recipient_id || '').trim()
    : String(msg?.from || '').trim();
  const timestampIso = unixSecToIso(msg?.timestamp);
  const type = String(msg?.type || 'unknown').slice(0, 40);
  const textPreview = extractMessagePreview(msg);
  const idempotencyKey = buildEventIdempotencyKey(
    messageId
      ? `${field}:${phoneNumberId}:${messageId}`
      : `${field}:${phoneNumberId}:${direction}:${peer}:${msg?.timestamp || ''}:${textPreview.slice(0, 80)}`
  );
  return {
    idempotencyKey,
    sourceField: field,
    phoneNumberId: String(phoneNumberId || ''),
    wabaId: String(wabaId || ''),
    messageId: messageId || '',
    direction,
    waId: peer.replace(/\D/g, '').slice(0, 20),
    contactName: String(contactName || '').slice(0, 120),
    type,
    textPreview,
    timestampIso
  };
}

function normalizeCoexistenceWebhookPayload(payload) {
  const messages = [];
  const statuses = [];
  const contacts = [];
  const historyMeta = [];
  const accountUpdates = [];
  const ignoredFields = [];

  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.entry)) {
    return { messages, statuses, contacts, historyMeta, accountUpdates, ignoredFields };
  }

  for (const entry of payload.entry) {
    const wabaId = String(entry?.id || '').trim();
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const field = String(change?.field || '').trim();
      const value = change?.value || {};
      if (!ALLOWED_WEBHOOK_FIELDS.has(field)) {
        if (field) ignoredFields.push(field);
        continue;
      }
      const phoneNumberId = String(value?.metadata?.phone_number_id || '').trim();

      if (field === 'messages') {
        const contactNames = new Map();
        for (const c of Array.isArray(value.contacts) ? value.contacts : []) {
          const waId = String(c?.wa_id || '').replace(/\D/g, '');
          const name = String(c?.profile?.name || '').trim();
          if (waId) {
            if (name) contactNames.set(waId, name);
            contacts.push({
              idempotencyKey: buildEventIdempotencyKey(`contact:${phoneNumberId}:${waId}:${name}`),
              sourceField: field,
              phoneNumberId,
              wabaId,
              waId: waId.slice(0, 20),
              fullName: name.slice(0, 120),
              action: 'upsert',
              updatedAt: new Date().toISOString()
            });
          }
        }
        for (const msg of Array.isArray(value.messages) ? value.messages : []) {
          const fromDigits = String(msg?.from || '').replace(/\D/g, '');
          messages.push(
            normalizeMessageRecord({
              msg,
              field,
              phoneNumberId,
              wabaId,
              contactName: contactNames.get(fromDigits) || '',
              direction: 'inbound'
            })
          );
        }
        for (const st of Array.isArray(value.statuses) ? value.statuses : []) {
          const statusId = String(st?.id || '').trim();
          const statusName = String(st?.status || '').trim().slice(0, 40);
          if (!statusId || !statusName) continue;
          statuses.push({
            idempotencyKey: buildEventIdempotencyKey(`status:${phoneNumberId}:${statusId}:${statusName}:${st?.timestamp || ''}`),
            phoneNumberId,
            wabaId,
            messageId: statusId,
            status: statusName,
            recipientId: String(st?.recipient_id || '').replace(/\D/g, '').slice(0, 20),
            timestampIso: unixSecToIso(st?.timestamp)
          });
        }
      } else if (field === 'smb_message_echoes') {
        const echoes = Array.isArray(value.message_echoes)
          ? value.message_echoes
          : (Array.isArray(value.messages) ? value.messages : []);
        for (const msg of echoes) {
          messages.push(
            normalizeMessageRecord({
              msg,
              field,
              phoneNumberId,
              wabaId,
              contactName: '',
              direction: 'outbound'
            })
          );
        }
      } else if (field === 'history') {
        const chunks = Array.isArray(value.history) ? value.history : [];
        for (const chunk of chunks) {
          const meta = chunk?.metadata || {};
          const phase = Number(meta.phase ?? 0);
          const chunkOrder = Number(meta.chunk_order ?? 0);
          const progress = Math.max(0, Math.min(100, Number(meta.progress ?? 0)));
          const threads = Array.isArray(chunk?.threads) ? chunk.threads : [];
          let chunkMsgCount = 0;
          for (const thread of threads) {
            const peerId = String(thread?.id || '').replace(/\D/g, '');
            const tMsgs = Array.isArray(thread?.messages) ? thread.messages : [];
            for (const msg of tMsgs) {
              const fromDigits = String(msg?.from || '').replace(/\D/g, '');
              const isOutbound = Boolean(
                msg?.history_context?.from_me === true ||
                (peerId && fromDigits && fromDigits !== peerId)
              );
              const normalized = normalizeMessageRecord({
                msg: isOutbound ? { ...msg, to: msg?.to || peerId } : msg,
                field,
                phoneNumberId,
                wabaId,
                contactName: '',
                direction: isOutbound ? 'outbound' : 'inbound'
              });
              messages.push(normalized);
              chunkMsgCount++;
            }
          }
          historyMeta.push({
            idempotencyKey: buildEventIdempotencyKey(`history:${phoneNumberId}:${phase}:${chunkOrder}:${progress}:${chunkMsgCount}`),
            phoneNumberId,
            wabaId,
            phase: Number.isFinite(phase) ? phase : 0,
            chunkOrder: Number.isFinite(chunkOrder) ? chunkOrder : 0,
            progress: Number.isFinite(progress) ? progress : 0,
            messageCount: chunkMsgCount,
            receivedAt: new Date().toISOString()
          });
        }
      } else if (field === 'smb_app_state_sync') {
        const syncEvents = Array.isArray(value.state_sync) ? value.state_sync : [];
        for (const ev of syncEvents) {
          const waId = String(ev?.contact?.phone_number || ev?.contact?.wa_id || '').replace(/\D/g, '');
          const fullName = String(ev?.contact?.full_name || ev?.contact?.first_name || '').trim();
          const action = String(ev?.action || 'add').toLowerCase().slice(0, 20);
          if (!waId) continue;
          contacts.push({
            idempotencyKey: buildEventIdempotencyKey(`statesync:${phoneNumberId}:${waId}:${action}:${fullName}:${ev?.metadata?.timestamp || ''}`),
            sourceField: field,
            phoneNumberId,
            wabaId,
            waId: waId.slice(0, 20),
            fullName: fullName.slice(0, 120),
            action,
            updatedAt: unixSecToIso(ev?.metadata?.timestamp)
          });
        }
      } else if (field === 'account_update') {
        const eventType = String(value?.event || 'UNKNOWN').slice(0, 80);
        accountUpdates.push({
          idempotencyKey: buildEventIdempotencyKey(`acct:${wabaId}:${phoneNumberId}:${eventType}:${JSON.stringify(value?.ban_info || value?.restriction_info || {})}`),
          wabaId,
          phoneNumberId,
          event: eventType,
          receivedAt: new Date().toISOString()
        });
      }
    }
  }

  return { messages, statuses, contacts, historyMeta, accountUpdates, ignoredFields };
}

async function exchangeMetaOAuthCode({ code, appId, appSecret, graphVersion, redirectUri }) {
  if (!code || !appId || !appSecret) {
    const err = new Error('Missing Meta OAuth exchange parameters.');
    err.status = 400;
    throw err;
  }
  const version = normalizeGraphVersion(graphVersion);
  const url = new URL(`https://graph.facebook.com/${encodeURIComponent(version)}/oauth/access_token`);
  url.searchParams.set('client_id', String(appId));
  url.searchParams.set('client_secret', String(appSecret));
  url.searchParams.set('code', String(code));
  if (redirectUri) {
    url.searchParams.set('redirect_uri', String(redirectUri));
  }
  const resp = await fetch(url.toString(), { method: 'GET' });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.access_token) {
    const err = new Error(data?.error?.message || `Meta OAuth code exchange failed (${resp.status}).`);
    err.status = 502;
    throw err;
  }
  return {
    accessToken: String(data.access_token),
    tokenType: String(data.token_type || 'bearer'),
    expiresIn: Number.isFinite(Number(data.expires_in)) ? Number(data.expires_in) : null
  };
}

async function triggerSmbAppSync({ phoneNumberId, accessToken, graphVersion, syncType }) {
  if (!ALLOWED_SYNC_TYPES.has(syncType)) {
    const err = new Error('syncType must be "history" or "smb_app_state_sync".');
    err.status = 400;
    throw err;
  }
  if (!phoneNumberId || !accessToken) {
    const err = new Error('Phone number ID and access token are required to trigger sync.');
    err.status = 400;
    throw err;
  }
  const version = normalizeGraphVersion(graphVersion);
  const url = `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(String(phoneNumberId))}/smb_app_data`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      sync_type: syncType
    })
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data?.error?.message || `Meta smb_app_data sync failed (${resp.status}).`);
    err.status = 502;
    throw err;
  }
  return {
    ok: true,
    syncType,
    requestId: String(data?.request_id || '')
  };
}

function toFirestoreValue(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { nullValue: null };
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (typeof value === 'string') return { stringValue: value };
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(toFirestoreValue) } };
  }
  if (typeof value === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

function toFirestoreFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined) continue;
    fields[k] = toFirestoreValue(v);
  }
  return fields;
}

module.exports = {
  ALLOWED_SYNC_TYPES,
  ALLOWED_WEBHOOK_FIELDS,
  normalizeGraphVersion,
  getMetaCoexistenceConfig,
  deriveEncryptionKey,
  encryptToken,
  decryptToken,
  verifyMetaWebhookSignature,
  verifyMetaWebhookChallenge,
  isTrustedMetaOrigin,
  buildEventIdempotencyKey,
  sanitizeDocId,
  normalizeCoexistenceWebhookPayload,
  exchangeMetaOAuthCode,
  triggerSmbAppSync,
  toFirestoreValue,
  toFirestoreFields
};
