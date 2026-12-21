'use strict';

/**
 * Heritage FinTech Core — Firebase Cloud Functions (v2)
 *
 * Configure secrets before deploying:
 *   firebase functions:secrets:set WHATSAPP_ACCESS_TOKEN
 *   firebase functions:secrets:set WHATSAPP_PHONE_NUMBER_ID
 *   firebase functions:secrets:set LENDER_WEBHOOK_SECRET
 */

const crypto = require('crypto');
const admin = require('firebase-admin');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { onObjectFinalized } = require('firebase-functions/v2/storage');
const { defineSecret } = require('firebase-functions/params');

admin.initializeApp();
const db = admin.firestore();

const WHATSAPP_ACCESS_TOKEN = defineSecret('WHATSAPP_ACCESS_TOKEN');
const WHATSAPP_PHONE_NUMBER_ID = defineSecret('WHATSAPP_PHONE_NUMBER_ID');
const LENDER_WEBHOOK_SECRET = defineSecret('LENDER_WEBHOOK_SECRET');
const ADMIN_MASTER_PASSWORD = defineSecret('ADMIN_MASTER_PASSWORD');

function toTenantSlug(value) {
  return String(value || 'unknown').trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);
}

function getTodayIST() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const byType = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

function normalizeIndianPhone(mobile) {
  const digits = String(mobile || '').replace(/\D/g, '');
  if (digits.length === 10) return '91' + digits;
  if (digits.length === 12 && digits.startsWith('91')) return digits;
  return '';
}

async function dispatchWhatsAppText({ token, phoneNumberId, to, body }) {
  const normalized = normalizeIndianPhone(to);
  if (!normalized) throw new Error('Invalid Indian mobile number.');
  const version = process.env.WHATSAPP_GRAPH_API_VERSION || 'v21.0';
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(phoneNumberId)}/messages`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: normalized,
      type: 'text',
      text: { body: String(body || '').slice(0, 4096) }
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || `WhatsApp Cloud API failed (${response.status})`);
  }
  return data;
}


function safeHexEqual(a, b) {
  const left = Buffer.from(String(a || ''), 'hex');
  const right = Buffer.from(String(b || ''), 'hex');
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function verifyLegacyPassword(password, record) {
  if (!record || typeof password !== 'string' || !password) return false;
  if (record.passwordHash && record.salt) {
    const actual = await new Promise((resolve, reject) => {
      crypto.pbkdf2(password, Buffer.from(String(record.salt), 'hex'), 120000, 32, 'sha256',
        (err, key) => err ? reject(err) : resolve(key.toString('hex')));
    });
    return safeHexEqual(actual, record.passwordHash);
  }
  // Legacy plaintext tenant passwords remain supported only during migration.
  if (typeof record.password === 'string' && record.password.length) {
    const a = Buffer.from(record.password);
    const b = Buffer.from(password);
    return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
  }
  return false;
}

// Legacy Tenant ID / Staff Login ID bridge. Returns a Firebase custom token;
// it never returns password hashes or stored credentials to the browser.
exports.authenticateLegacyCrmUser = onCall({ region: 'asia-south1' }, async (request) => {
  const loginId = String(request.data?.loginId || '').trim().toLowerCase();
  const password = request.data?.password;
  if (!loginId || typeof password !== 'string' || !password) {
    throw new HttpsError('invalid-argument', 'Login ID and password are required.');
  }
  if (loginId.length > 160 || password.length > 256) {
    throw new HttpsError('invalid-argument', 'Invalid credentials.');
  }

  const tenantSnap = await db.collection('tenants').where('tenantId', '==', loginId).limit(1).get();
  if (!tenantSnap.empty) {
    const tenantDoc = tenantSnap.docs[0];
    const tenant = tenantDoc.data() || {};
    if (!await verifyLegacyPassword(password, tenant)) {
      throw new HttpsError('unauthenticated', 'Invalid credentials.');
    }
    if (String(tenant.status || '').toLowerCase() === 'suspended') {
      throw new HttpsError('permission-denied', 'Tenant account is suspended.');
    }
    const tenantId = String(tenant.tenantId || tenantDoc.id);
    const tenantSlug = toTenantSlug(tenant.loginId || tenant.tenantId || tenantDoc.id);
    const uid = String(tenant.authUid || ('tenant_' + tenantDoc.id)).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 128);
    const user = await admin.auth().getUser(uid).catch(async (err) => {
      if (err.code !== 'auth/user-not-found') throw err;
      return admin.auth().createUser({ uid, displayName: String(tenant.agencyName || tenantId).slice(0, 100) });
    });
    await admin.auth().setCustomUserClaims(user.uid, { role: 'tenant_admin', tenantId, tenantSlug });
    const token = await admin.auth().createCustomToken(user.uid, { role: 'tenant_admin', tenantId, tenantSlug });
    return { token, role: 'tenant_admin', tenantId, tenantSlug };
  }

  const staffSnap = await db.collection('staffAccounts').where('loginId', '==', loginId).limit(2).get();
  if (staffSnap.empty || staffSnap.size !== 1) throw new HttpsError('unauthenticated', 'Invalid credentials.');
  const staffDoc = staffSnap.docs[0];
  const staff = staffDoc.data() || {};
  if (staff.status === 'Inactive' || staff.deleted === true || !await verifyLegacyPassword(password, staff)) {
    throw new HttpsError('unauthenticated', 'Invalid credentials.');
  }
  const tenantId = String(staff.tenantId || '').trim();
  if (!tenantId) throw new HttpsError('permission-denied', 'Staff tenant is not configured.');
  const tenantSnap2 = await db.collection('tenants').where('tenantId', '==', tenantId).limit(1).get();
  if (tenantSnap2.empty || String(tenantSnap2.docs[0].data()?.status || '').toLowerCase() === 'suspended') {
    throw new HttpsError('permission-denied', 'Tenant account is unavailable.');
  }
  const tenant = tenantSnap2.docs[0].data() || {};
  const tenantSlug = toTenantSlug(tenant.tenantId || tenantId);
  const uid = String(staff.authUid || ('staff_' + staffDoc.id)).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 128);
  const user = await admin.auth().getUser(uid).catch(async (err) => {
    if (err.code !== 'auth/user-not-found') throw err;
    return admin.auth().createUser({ uid, displayName: String(staff.name || staff.loginId || uid).slice(0, 100) });
  });
  await admin.auth().setCustomUserClaims(user.uid, { role: 'staff', tenantId, tenantSlug });
  const token = await admin.auth().createCustomToken(user.uid, { role: 'staff', tenantId, tenantSlug });
  return { token, role: 'staff', tenantId, tenantSlug };
});

// IT Master password check stays server-side. Configure ADMIN_MASTER_PASSWORD
// with Firebase Secret Manager before enabling this endpoint in the UI.
exports.authenticateItMaster = onCall({ region: 'asia-south1', secrets: [ADMIN_MASTER_PASSWORD] }, async (request) => {
  const supplied = request.data?.password;
  const expected = ADMIN_MASTER_PASSWORD.value();
  if (typeof supplied !== 'string' || !expected || supplied.length > 256) {
    throw new HttpsError('unauthenticated', 'Invalid admin credentials.');
  }
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new HttpsError('unauthenticated', 'Invalid admin credentials.');
  }
  const uid = 'heritage_it_master_admin';
  const user = await admin.auth().getUser(uid).catch(async (err) => {
    if (err.code !== 'auth/user-not-found') throw err;
    return admin.auth().createUser({ uid, displayName: 'Heritage IT Master Admin' });
  });
  await admin.auth().setCustomUserClaims(user.uid, { role: 'superadmin', tenantId: 'admin', tenantSlug: 'admin' });
  const token = await admin.auth().createCustomToken(user.uid, { role: 'superadmin', tenantId: 'admin', tenantSlug: 'admin' });
  return { token, role: 'superadmin', tenantId: 'admin', tenantSlug: 'admin' };
});

// 1. Automated 9:00 AM IST Daily Follow-up Reminder Job
exports.dailyFollowupReminder = onSchedule(
  {
    schedule: '0 9 * * *',
    timeZone: 'Asia/Kolkata',
    region: 'asia-south1',
    secrets: [WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID]
  },
  async () => {
    const today = getTodayIST();
    const closedStatuses = new Set(['Disbursed', 'Rejected', 'Not Interested', 'Cancelled']);
    const snapshot = await db.collection('leads').get();
    const byTenant = new Map();

    snapshot.forEach((doc) => {
      const lead = doc.data() || {};
      const status = String(lead.status || '');
      if (closedStatuses.has(status)) return;
      const followDate = String(lead.followDate || lead.followUpDate || '').slice(0, 10);
      if (!followDate || followDate > today) return;
      const tenantId = String(lead.tenantId || '').trim();
      if (!tenantId) return;
      if (!byTenant.has(tenantId)) byTenant.set(tenantId, { overdue: [], today: [] });
      if (followDate < today) byTenant.get(tenantId).overdue.push({ id: doc.id, ...lead });
      else byTenant.get(tenantId).today.push({ id: doc.id, ...lead });
    });

    const waToken = WHATSAPP_ACCESS_TOKEN.value();
    const waPhoneId = WHATSAPP_PHONE_NUMBER_ID.value();

    for (const [tenantId, buckets] of byTenant.entries()) {
      const summary = {
        date: today,
        tenantId,
        overdueCount: buckets.overdue.length,
        dueTodayCount: buckets.today.length,
        whatsappSent: false,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      };

      const tenantDoc = await db.collection('tenants').doc(tenantId).get();
      const contactPhone = tenantDoc.exists ? tenantDoc.data()?.contactPhone : '';
      if (waToken && waPhoneId && contactPhone) {
        const msg = [
          `🔔 Heritage CRM Daily Digest (${today})`,
          `Overdue Follow-ups: ${buckets.overdue.length}`,
          `Due Today: ${buckets.today.length}`,
          buckets.today.slice(0, 5).map((l) => `• ${l.name || 'Customer'} (${l.vehModel || 'Vehicle'})`).join('\n'),
          'CRM open karke follow-ups update karein.'
        ].filter(Boolean).join('\n');
        try {
          await dispatchWhatsAppText({ token: waToken, phoneNumberId: waPhoneId, to: contactPhone, body: msg });
          summary.whatsappSent = true;
        } catch (err) {
          summary.whatsappError = String(err.message || err);
        }
      }

      await db.collection('tenants').doc(tenantId).collection('reminders').doc(today).set(summary, { merge: true });
    }
  }
);

// 2. Server-Side WhatsApp Business Cloud API Sender
exports.sendWhatsAppMessage = onCall(
  { region: 'asia-south1', secrets: [WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID] },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign-in required.');
    const role = String(request.auth.token.role || '');
    if (!['superadmin', 'tenant_admin', 'staff'].includes(role)) {
      throw new HttpsError('permission-denied', 'Insufficient role permissions.');
    }
    const { to, message, leadId } = request.data || {};
    if (!to || !message) throw new HttpsError('invalid-argument', 'Phone number and message are required.');

    let leadRef = null;
    if (leadId !== undefined && leadId !== null && String(leadId).trim()) {
      if (typeof leadId !== 'string') {
        throw new HttpsError('invalid-argument', 'leadId must be a string.');
      }
      leadRef = db.collection('leads').doc(leadId);
      const leadSnap = await leadRef.get();
      if (!leadSnap.exists) {
        throw new HttpsError('not-found', 'Lead not found.');
      }
      const leadTenantId = String(leadSnap.data()?.tenantId || '');
      const callerTenantId = String(request.auth.token.tenantId || '');
      const callerTenantSlug = String(request.auth.token.tenantSlug || '');
      if (role !== 'superadmin' && leadTenantId !== callerTenantId && leadTenantId !== callerTenantSlug) {
        throw new HttpsError('permission-denied', 'Cannot send a message for a lead outside your tenant.');
      }
    }

    const token = WHATSAPP_ACCESS_TOKEN.value();
    const phoneNumberId = WHATSAPP_PHONE_NUMBER_ID.value();
    if (!token || !phoneNumberId) {
      throw new HttpsError('failed-precondition', 'WhatsApp Business Cloud API secrets are not configured.');
    }

    const result = await dispatchWhatsAppText({ token, phoneNumberId, to, body: message });
    if (leadRef) {
      await leadRef.collection('activity').add({
        type: 'whatsapp_cloud_sent',
        by: request.auth.uid,
        messageId: result?.messages?.[0]?.id || '',
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }
    return { ok: true, messageId: result?.messages?.[0]?.id || null };
  }
);

// 3. Server-Side Role, Custom Claims & Password Management
exports.setTenantUserClaims = onCall({ region: 'asia-south1' }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign-in required.');
  const callerRole = String(request.auth.token.role || '');
  const callerTenant = String(request.auth.token.tenantId || '');
  if (!['superadmin', 'tenant_admin'].includes(callerRole)) {
    throw new HttpsError('permission-denied', 'Only superadmin or tenant_admin can manage user roles.');
  }

  const { email, password, role, tenantId, displayName, disabled } = request.data || {};
  const allowedRoles = callerRole === 'superadmin' ? ['superadmin', 'tenant_admin', 'staff'] : ['staff'];
  if (!email || !tenantId || !allowedRoles.includes(role)) {
    throw new HttpsError('invalid-argument', 'Valid email, tenantId, and permitted role are required.');
  }
  if (callerRole === 'tenant_admin' && tenantId !== callerTenant) {
    throw new HttpsError('permission-denied', 'Cannot manage users in another tenant.');
  }

  let userRecord;
  try {
    userRecord = await admin.auth().getUserByEmail(String(email).trim());
    const updateData = {};
    if (password && String(password).length >= 8) updateData.password = String(password);
    if (displayName) updateData.displayName = String(displayName);
    if (typeof disabled === 'boolean') updateData.disabled = disabled;
    if (Object.keys(updateData).length) {
      userRecord = await admin.auth().updateUser(userRecord.uid, updateData);
    }
  } catch (err) {
    if (err && err.code === 'auth/user-not-found') {
      if (!password || String(password).length < 8) {
        throw new HttpsError('invalid-argument', 'Password (min 8 chars) is required for new users.');
      }
      userRecord = await admin.auth().createUser({
        email: String(email).trim(),
        password: String(password),
        displayName: displayName ? String(displayName) : undefined
      });
    } else {
      throw new HttpsError('internal', String(err.message || err));
    }
  }

  const claims = {
    role,
    tenantId: String(tenantId),
    tenantSlug: toTenantSlug(tenantId)
  };
  await admin.auth().setCustomUserClaims(userRecord.uid, claims);
  return { ok: true, uid: userRecord.uid, claims };
});

// 4. Signed Lender / NBFC Status Webhook Receiver
exports.lenderWebhookReceiver = onRequest(
  { region: 'asia-south1', secrets: [LENDER_WEBHOOK_SECRET] },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }
    const secret = LENDER_WEBHOOK_SECRET.value();
    if (!secret) {
      res.status(503).json({ error: 'Webhook secret not configured.' });
      return;
    }
    const sigHeader = String(req.headers['x-webhook-signature'] || '');
    const rawBody = req.rawBody ? req.rawBody : Buffer.from(JSON.stringify(req.body || {}));
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const a = Buffer.from(sigHeader.replace(/^sha256=/i, '').padEnd(64, '0'));
    const b = Buffer.from(expected.padEnd(64, '0'));
    if (sigHeader.length < 16 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(401).json({ error: 'Invalid webhook signature.' });
      return;
    }

    const { leadId, tenantId, lenderName, status, approvedAmount, disbursedAmount, remarks } = req.body || {};
    if (!leadId || !status) {
      res.status(400).json({ error: 'leadId and status are required.' });
      return;
    }
    const allowedStatuses = new Set(['Login Done', 'Sanctioned', 'Disbursed', 'Rejected', 'Query Raised']);
    if (!allowedStatuses.has(String(status))) {
      res.status(400).json({ error: 'Unsupported lender status.' });
      return;
    }

    const leadRef = db.collection('leads').doc(String(leadId));
    const leadSnap = await leadRef.get();
    if (!leadSnap.exists) {
      res.status(404).json({ error: 'Lead not found.' });
      return;
    }
    const actualTenantId = String(leadSnap.data()?.tenantId || '');
    if (!tenantId || String(tenantId) !== actualTenantId) {
      res.status(403).json({ error: 'Webhook tenant does not match the lead tenant.' });
      return;
    }

    const eventRef = await db.collection('lenderWebhookEvents').add({
      leadId: String(leadId),
      tenantId: actualTenantId,
      lenderName: String(lenderName || ''),
      status: String(status),
      approvedAmount: Number(approvedAmount) || 0,
      disbursedAmount: Number(disbursedAmount) || 0,
      remarks: String(remarks || ''),
      receivedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    if (leadSnap.exists) {
      const updates = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
      if (status !== 'Query Raised') updates.status = String(status);
      if (Number(approvedAmount) > 0) updates.approvedAmount = Number(approvedAmount);
      if (Number(disbursedAmount) > 0) updates.disbursedAmount = Number(disbursedAmount);
      await leadRef.update(updates);
      await leadRef.collection('activity').add({
        type: 'lender_webhook',
        lenderName: String(lenderName || ''),
        status: String(status),
        remarks: String(remarks || ''),
        webhookEventId: eventRef.id,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }

    res.json({ ok: true, eventId: eventRef.id });
  }
);

// 5. Storage Upload Audit Trigger
exports.onLeadDocumentUploaded = onObjectFinalized(
  { region: 'asia-south1' },
  async (event) => {
    const object = event.data || {};
    const filePath = String(object.name || '');
    const match = /^customer-documents\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(filePath);
    if (!match) return;
    const [, tenantSlug, leadId, fileName] = match;
    await db.collection('leads').doc(leadId).collection('activity').add({
      type: 'document_uploaded',
      tenantSlug,
      fileName,
      contentType: object.contentType || '',
      size: Number(object.size) || 0,
      verificationStatus: 'Pending OCR',
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
  }
);
