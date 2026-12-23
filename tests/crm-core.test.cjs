'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');

function loadUpgradesHarness() {
  const storage = new Map();
  const mockDocument = {
    readyState: 'loading',
    addEventListener: () => {},
    getElementById: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, classList: { toggle: () => {} }, setAttribute: () => {}, appendChild: () => {}, click: () => {}, remove: () => {} }),
    createElementNS: () => ({ setAttribute: () => {}, appendChild: () => {} }),
    body: { appendChild: () => {} }
  };
  const mockWindow = {
    crypto: crypto.webcrypto,
    document: mockDocument,
    setTimeout: () => 0
  };
  const sandbox = {
    window: mockWindow,
    document: mockDocument,
    localStorage: {
      getItem: (k) => storage.get(k) || null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    TextEncoder,
    TextDecoder,
    Blob,
    URL,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    console
  };
  const code = fs.readFileSync(path.join(ROOT, 'assets/js/crm-upgrades.js'), 'utf8');
  vm.runInNewContext(code, sandbox, { filename: 'assets/js/crm-upgrades.js' });
  return mockWindow.hafUpgrades;
}

test('AES-GCM encrypted backup round-trip and wrong-passphrase rejection', async () => {
  const upgrades = loadUpgradesHarness();
  const sample = {
    product: 'Heritage FinTech Core',
    backupVersion: 2,
    scope: 'demo-tenant',
    leads: [{ docId: 'abc', name: 'Rajesh Patel', mobile: '9876543210', loanAmount: 500000 }]
  };
  const encrypted = await upgrades.crypto.encryptBackupPayload(sample, 'StrongPass#2026');
  assert.equal(encrypted.format, 'haf-encrypted-backup-v1');
  assert.equal(encrypted.cipher, 'AES-GCM-256');
  assert.ok(encrypted.salt && encrypted.iv && encrypted.data);
  assert.ok(!JSON.stringify(encrypted).includes('Rajesh Patel'));

  const decrypted = await upgrades.crypto.decryptBackupPayload(encrypted, 'StrongPass#2026');
  assert.equal(decrypted.leads.length, 1);
  assert.equal(decrypted.leads[0].name, 'Rajesh Patel');

  await assert.rejects(() => upgrades.crypto.decryptBackupPayload(encrypted, 'WrongPassword99'));
});

test('WhatsApp URL normalization handles 10-digit, 12-digit, and invalid numbers', () => {
  const upgrades = loadUpgradesHarness();
  const norm = upgrades.helpers.normalizeWhatsAppUrl;
  assert.equal(norm('9876543210'), 'https://wa.me/919876543210');
  assert.equal(norm('+91 98765-43210', 'Hi test'), 'https://wa.me/919876543210?text=Hi%20test');
  assert.equal(norm('919876543210'), 'https://wa.me/919876543210');
  assert.equal(norm('12345'), '');
  assert.equal(norm(''), '');
});

test('Amortization schedule handles 0% interest and normal auto-loan rates accurately', () => {
  const upgrades = loadUpgradesHarness();
  const zero = upgrades.helpers.buildAmortizationYearly(120000, 0, 24);
  assert.equal(Math.round(zero.emi), 5000);
  assert.equal(zero.years.length, 2);
  assert.equal(Math.round(zero.years[1].balance), 0);

  const normal = upgrades.helpers.buildAmortizationYearly(500000, 10.5, 60);
  assert.ok(normal.emi > 10700 && normal.emi < 10800);
  assert.equal(normal.years.length, 5);
  assert.ok(normal.years[4].balance < 1);
});

test('HTML integrity across index.html and admin/index.html', () => {
  for (const rel of ['index.html', 'admin/index.html']) {
    const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    // Documents button enabled, dealer print bug fixed, password masked
    assert.ok(html.includes('id="btnOpenDocuments"'), `${rel}: Documents button missing`);
    assert.ok(html.includes("printSelectedDocument('printableDealerArea')"), `${rel}: Dealer print target wrong`);
    assert.ok(/<input[^>]*type="password"[^>]*id="t_password"|<input[^>]*id="t_password"[^>]*type="password"/.test(html), `${rel}: t_password should be masked`);
    // Upgrade assets and sections wired
    assert.ok(html.includes('assets/css/upgrades.css'), `${rel}: upgrades.css missing`);
    assert.ok(html.includes('assets/js/crm-upgrades.js'), `${rel}: crm-upgrades.js missing`);
    assert.ok(html.includes('id="tabAnalytics"'), `${rel}: tabAnalytics missing`);
    assert.ok(html.includes('id="view-analytics"'), `${rel}: view-analytics missing`);
    assert.ok(html.includes('id="tabAutomation"'), `${rel}: tabAutomation missing`);
    assert.ok(html.includes('id="view-automation"'), `${rel}: view-automation missing`);
    assert.ok(html.includes('id="waCoexCard"'), `${rel}: waCoexCard missing`);
    assert.ok(html.includes('id="waCoexTimeline"'), `${rel}: waCoexTimeline missing`);
    assert.ok(html.includes('id="waCoexContacts"'), `${rel}: waCoexContacts missing`);
    assert.ok(html.includes('assets/js/whatsapp-coexistence.js'), `${rel}: whatsapp-coexistence.js missing`);
    assert.ok(html.includes('assets/js/next-level.js'), `${rel}: next-level.js missing`);
    assert.ok(html.includes('id="backupRestoreModal"'), `${rel}: backupRestoreModal missing`);
    assert.ok(html.includes('id="messageTemplatesModal"'), `${rel}: messageTemplatesModal missing`);

    // Ensure no duplicate id attributes
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    const seen = new Set();
    const dupes = new Set();
    for (const id of ids) {
      if (seen.has(id)) dupes.add(id);
      seen.add(id);
    }
    assert.deepEqual([...dupes], [], `${rel}: duplicate IDs found: ${[...dupes].join(', ')}`);
  }
});

test('Firebase security reference files & Cloud Functions support tenantSlug', () => {
  const fsRules = fs.readFileSync(path.join(ROOT, 'firebase/firestore.rules'), 'utf8');
  const stRules = fs.readFileSync(path.join(ROOT, 'firebase/storage.rules'), 'utf8');
  const fnCode = fs.readFileSync(path.join(ROOT, 'functions/index.js'), 'utf8');
  assert.ok(fsRules.includes('allow read, write: if false;'));
  assert.ok(fsRules.includes('match /leads/{leadId}'));
  assert.ok(fsRules.includes('tenantSlug'));
  assert.ok(stRules.includes('allow read, write: if false;'));
  assert.ok(stRules.includes('customer-documents/{tenantSlug}/{leadId}/{fileName}'));
  assert.ok(stRules.includes('15 * 1024 * 1024'));
  assert.ok(fnCode.includes('dailyFollowupReminder'));
  assert.ok(fnCode.includes('sendWhatsAppMessage'));
  assert.ok(fnCode.includes('setTenantUserClaims'));
  assert.ok(fnCode.includes('lenderWebhookReceiver'));
});

test('Live server security headers, health endpoint, and access boundaries', async () => {
  const base = 'http://127.0.0.1:3000';
  const health = await fetch(`${base}/api/health`);
  assert.equal(health.status, 200);
  const hJson = await health.json();
  assert.equal(hJson.ok, true);
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(health.headers.get('x-powered-by'), null);

  // Private files stay blocked
  for (const blocked of ['/server.js', '/package.json', '/.env.example', '/firebase/firestore.rules', '/functions/index.js']) {
    const res = await fetch(`${base}${blocked}`);
    assert.equal(res.status, 404, `${blocked} must return 404`);
  }

  // New public upgrade assets are served cleanly
  for (const pub of ['/', '/admin/', '/assets/css/upgrades.css', '/assets/js/crm-upgrades.js', '/assets/js/next-level.js']) {
    const res = await fetch(`${base}${pub}`);
    assert.equal(res.status, 200, `${pub} must return 200`);
  }

  // Integrations status exposes booleans only
  const intStatus = await fetch(`${base}/api/integrations/status`);
  assert.equal(intStatus.status, 200);
  const iJson = await intStatus.json();
  assert.equal(typeof iJson.geminiOcrConfigured, 'boolean');
  assert.equal(typeof iJson.whatsappCloudConfigured, 'boolean');
  assert.equal(typeof iJson.webhookSecretConfigured, 'boolean');

  // CIBIL Pre-Screen returns deterministic internal evaluation
  const cibil = await fetch(`${base}/api/cibil/eligibility-check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      creditScore: 775,
      monthlyIncome: 75000,
      existingEmi: 5000,
      requestedLoan: 500000,
      vehicleValue: 680000,
      tenureMonths: 60,
      annualRate: 10,
      docsCompleted: 6
    })
  });
  assert.equal(cibil.status, 200);
  const cJson = await cibil.json();
  assert.equal(cJson.tier, 'Prime');
  assert.equal(cJson.source, 'internal-prescreen');

  // Protected / unconfigured automation endpoints fail closed
  const unauthEvents = await fetch(`${base}/api/webhooks/events`);
  assert.equal(unauthEvents.status, 401);

  const unauthDigest = await fetch(`${base}/api/automation/daily-digest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ leads: [] })
  });
  assert.equal(unauthDigest.status, 401);

  const unauthChange = await fetch(`${base}/api/admin/change-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ oldPassword: 'a', newPassword: 'Password1' })
  });
  assert.equal(unauthChange.status, 401);

  const crossOrigin = await fetch(`${base}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ password: 'test' })
  });
  assert.equal(crossOrigin.status, 403);

  // Allowlisted GitHub Pages CORS & OPTIONS preflight work cleanly
  const preflight = await fetch(`${base}/api/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://crm.heritageautofinance.in',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type, Authorization'
    }
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://crm.heritageautofinance.in');

  const allowedCorsGet = await fetch(`${base}/api/health`, {
    headers: { Origin: 'https://cbprajapati663-beep.github.io' }
  });
  assert.equal(allowedCorsGet.status, 200);
  assert.equal(allowedCorsGet.headers.get('access-control-allow-origin'), 'https://cbprajapati663-beep.github.io');

  // Spark-compatible auth endpoints fail closed safely
  const authStatus = await fetch(`${base}/api/auth/status`);
  assert.equal(authStatus.status, 200);
  const asJson = await authStatus.json();
  assert.equal(asJson.sparkCompatible, true);
  assert.equal(typeof asJson.serverAuthReady, 'boolean');

  const unauthSession = await fetch(`${base}/api/auth/session`);
  assert.equal(unauthSession.status, 401);

  const unauthVerify = await fetch(`${base}/api/auth/verify-tenant-access`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tenantId: 'heritage auto finance' })
  });
  assert.equal(unauthVerify.status, 401);

  const unauthUserPass = await fetch(`${base}/api/auth/change-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ oldPassword: 'a', newPassword: 'Password1' })
  });
  assert.equal(unauthUserPass.status, 401);

  const authLoginUnconfigured = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ loginId: 'heritage auto finance', password: 'test' })
  });
  assert.ok([401, 503].includes(authLoginUnconfigured.status));

  const authLogout = await fetch(`${base}/api/auth/logout`, { method: 'POST' });
  assert.equal(authLogout.status, 200);

  // Runtime config & coexistence frontend served; backend/config files blocked
  const rcRes = await fetch(`${base}/assets/js/runtime-config.js`);
  assert.equal(rcRes.status, 200);
  const waJsRes = await fetch(`${base}/assets/js/whatsapp-coexistence.js`);
  assert.equal(waJsRes.status, 200);
  for (const blockedExtra of ['/render.yaml', '/server/whatsapp-coexistence.js']) {
    const bRes = await fetch(`${base}${blockedExtra}`);
    assert.equal(bRes.status, 404, `${blockedExtra} must return 404`);
  }

  // Coexistence status flags are booleans only
  assert.equal(typeof iJson.metaCoexistenceConfigured, 'boolean');
  assert.equal(typeof iJson.metaWebhookConfigured, 'boolean');
  assert.equal(typeof iJson.metaOauthConfigured, 'boolean');
  assert.equal(typeof iJson.metaTokenEncryptionConfigured, 'boolean');

  // Meta webhook & coexistence routes fail closed when unconfigured / unauthenticated
  const waGet = await fetch(`${base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=test&hub.challenge=123`);
  assert.ok([403, 503].includes(waGet.status));
  const waPost = await fetch(`${base}/api/webhooks/whatsapp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ object: 'whatsapp_business_account', entry: [] })
  });
  assert.ok([401, 503].includes(waPost.status));

  for (const [method, endpoint] of [
    ['GET', '/api/whatsapp/coexistence/config'],
    ['GET', '/api/whatsapp/coexistence/status'],
    ['POST', '/api/whatsapp/coexistence/session'],
    ['POST', '/api/whatsapp/coexistence/exchange'],
    ['POST', '/api/whatsapp/coexistence/sync'],
    ['GET', '/api/whatsapp/coexistence/messages'],
    ['GET', '/api/whatsapp/coexistence/contacts'],
    ['POST', '/api/whatsapp/coexistence/disconnect']
  ]) {
    const res = await fetch(`${base}${endpoint}`, {
      method,
      headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
      body: method === 'POST' ? '{}' : undefined
    });
    assert.equal(res.status, 401, `${method} ${endpoint} must require authentication`);
  }
});

test('runtime-config.js routes GitHub Pages to Render API and keeps local same-origin', () => {
  const code = fs.readFileSync(path.join(ROOT, 'assets/js/runtime-config.js'), 'utf8');
  const runForHost = (hostname) => {
    const win = { location: { hostname } };
    const doc = { querySelector: () => null };
    vm.runInNewContext(code, { window: win, location: win.location, document: doc, URL, fetch: () => {} });
    return win;
  };
  const prodWin = runForHost('crm.heritageautofinance.in');
  assert.equal(prodWin.hafApiUrl('/api/health'), 'https://heritage-crm-new-test-api.onrender.com/api/health');

  const ghWin = runForHost('cbprajapati663-beep.github.io');
  assert.equal(ghWin.hafApiUrl('/api/auth/login'), 'https://heritage-crm-new-test-api.onrender.com/api/auth/login');

  const localWin = runForHost('127.0.0.1');
  assert.equal(localWin.hafApiUrl('/api/health'), '/api/health');

  const rulesCode = fs.readFileSync(path.join(ROOT, 'firebase/firestore.rules'), 'utf8');
  assert.ok(rulesCode.includes('isTenantMember(resource.data.tenantId)'));
  for (const col of [
    'whatsappAccounts',
    'whatsappOnboardingSessions',
    'whatsappWebhookEvents',
    'whatsappIdempotency',
    'whatsappMessages',
    'whatsappContacts'
  ]) {
    assert.ok(rulesCode.includes(`match /${col}/`), `Missing Firestore rule for ${col}`);
  }
});

test('WhatsApp Coexistence crypto, raw-body signature, origin check, and normalization', () => {
  const coex = require(path.join(ROOT, 'server/whatsapp-coexistence.js'));

  // Ephemeral runtime-only keys for unit tests (never stored or reused)
  const testSecret = crypto.randomBytes(24).toString('hex');
  const testEncKey = crypto.randomBytes(32).toString('hex');
  const otherEncKey = crypto.randomBytes(32).toString('hex');
  const sampleToken = 'ephemeral_' + crypto.randomBytes(12).toString('hex');

  // AES-256-GCM encryption round-trip & tamper rejection
  const encA = coex.encryptToken(sampleToken, testEncKey);
  const encB = coex.encryptToken(sampleToken, testEncKey);
  assert.notEqual(encA.iv, encB.iv, 'IV must be unique per encryption');
  assert.equal(coex.decryptToken(encA, testEncKey), sampleToken);
  assert.throws(() => coex.decryptToken(encA, otherEncKey));
  assert.throws(() => coex.decryptToken({ ...encA, data: Buffer.from('tampered').toString('base64') }, testEncKey));

  // Raw-body X-Hub-Signature-256 validation (whitespace-sensitive!)
  const rawPayload = Buffer.from('{  "object": "whatsapp_business_account", "entry": [] }', 'utf8');
  const validSig = 'sha256=' + crypto.createHmac('sha256', testSecret).update(rawPayload).digest('hex');
  assert.equal(coex.verifyMetaWebhookSignature(rawPayload, validSig, testSecret), true);
  const reserialized = Buffer.from(JSON.stringify(JSON.parse(rawPayload.toString('utf8'))), 'utf8');
  assert.equal(coex.verifyMetaWebhookSignature(reserialized, validSig, testSecret), false);
  assert.equal(coex.verifyMetaWebhookSignature(rawPayload, 'sha256=' + '0'.repeat(64), testSecret), false);
  assert.equal(coex.verifyMetaWebhookSignature(rawPayload, 'invalid', testSecret), false);

  // GET webhook challenge verification
  const verifyToken = crypto.randomBytes(12).toString('hex');
  assert.equal(coex.verifyMetaWebhookChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': 'abc99' }, '').status, 503);
  assert.equal(coex.verifyMetaWebhookChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': 'abc99' }, verifyToken).status, 403);
  const okChallenge = coex.verifyMetaWebhookChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': 'abc99' }, verifyToken);
  assert.equal(okChallenge.ok, true);
  assert.equal(okChallenge.challenge, 'abc99');

  // Strict Meta origin verification
  assert.equal(coex.isTrustedMetaOrigin('https://www.facebook.com'), true);
  assert.equal(coex.isTrustedMetaOrigin('https://business.facebook.com'), true);
  assert.equal(coex.isTrustedMetaOrigin('https://facebook.com'), true);
  assert.equal(coex.isTrustedMetaOrigin('http://www.facebook.com'), false);
  assert.equal(coex.isTrustedMetaOrigin('https://evilfacebook.com'), false);
  assert.equal(coex.isTrustedMetaOrigin('https://facebook.com.evil.example'), false);

  // Webhook payload normalization (messages, echoes, history, contacts, account_update)
  const normalized = coex.normalizeCoexistenceWebhookPayload({
    object: 'whatsapp_business_account',
    entry: [{
      id: '100020003000',
      changes: [
        {
          field: 'messages',
          value: {
            metadata: { phone_number_id: '555001122' },
            contacts: [{ wa_id: '919876543210', profile: { name: 'Amit Shah' } }],
            messages: [{ id: 'wamid.in1', from: '919876543210', timestamp: '1700000001', type: 'text', text: { body: 'Loan status?' } }],
            statuses: [{ id: 'wamid.out1', status: 'delivered', recipient_id: '919876543210', timestamp: '1700000002' }]
          }
        },
        {
          field: 'smb_message_echoes',
          value: {
            metadata: { phone_number_id: '555001122' },
            message_echoes: [{ id: 'wamid.echo1', to: '919876543210', timestamp: '1700000003', type: 'text', text: { body: 'File sanctioned!' } }]
          }
        },
        {
          field: 'history',
          value: {
            metadata: { phone_number_id: '555001122' },
            history: [{
              metadata: { phase: 0, chunk_order: 1, progress: 50 },
              threads: [{
                id: '919876543210',
                messages: [{ id: 'wamid.hist1', from: '919876543210', timestamp: '1699990000', type: 'text', text: { body: 'Old msg' } }]
              }]
            }]
          }
        },
        {
          field: 'smb_app_state_sync',
          value: {
            metadata: { phone_number_id: '555001122' },
            state_sync: [{ action: 'add', contact: { phone_number: '919998887776', full_name: 'Dealer Partner' }, metadata: { timestamp: '1700000005' } }]
          }
        },
        {
          field: 'account_update',
          value: { event: 'PARTNER_ADDED' }
        }
      ]
    }]
  });

  assert.equal(normalized.messages.length, 3);
  assert.equal(normalized.messages[0].direction, 'inbound');
  assert.equal(normalized.messages[0].contactName, 'Amit Shah');
  assert.equal(normalized.messages[1].direction, 'outbound');
  assert.equal(normalized.messages[1].sourceField, 'smb_message_echoes');
  assert.equal(normalized.messages[2].sourceField, 'history');
  assert.equal(normalized.statuses.length, 1);
  assert.equal(normalized.contacts.length, 2);
  assert.equal(normalized.historyMeta.length, 1);
  assert.equal(normalized.historyMeta[0].progress, 50);
  assert.equal(normalized.accountUpdates.length, 1);

  // Idempotency key determinism
  const normalizedAgain = coex.normalizeCoexistenceWebhookPayload({
    object: 'whatsapp_business_account',
    entry: [{
      id: '100020003000',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '555001122' },
          messages: [{ id: 'wamid.in1', from: '919876543210', timestamp: '1700000001', type: 'text', text: { body: 'Loan status?' } }]
        }
      }]
    }]
  });
  assert.equal(normalizedAgain.messages[0].idempotencyKey, normalized.messages[0].idempotencyKey);

  // Firestore serializer handles nested values
  const fields = coex.toFirestoreFields({ ok: true, count: 42, ratio: 1.5, note: 'hi', empty: null, nested: { a: 'b' }, list: [1, 'x'] });
  assert.deepEqual(fields.ok, { booleanValue: true });
  assert.deepEqual(fields.count, { integerValue: '42' });
  assert.deepEqual(fields.ratio, { doubleValue: 1.5 });
  assert.deepEqual(fields.empty, { nullValue: null });
  assert.deepEqual(fields.nested, { mapValue: { fields: { a: { stringValue: 'b' } } } });
});

test('Offline coexistence HTTP flow: webhook challenge, raw-body signature, replay dedupe, and config non-leakage', async () => {
  const { spawn } = require('node:child_process');
  const port = 3400 + Math.floor(Math.random() * 400);
  const ephAppSecret = crypto.randomBytes(24).toString('hex');
  const ephVerifyToken = crypto.randomBytes(16).toString('hex');
  const ephEncKey = crypto.randomBytes(32).toString('hex');
  const ephAdminPass = 'TempTest9' + crypto.randomBytes(4).toString('hex');

  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      ADMIN_MASTER_PASSWORD: ephAdminPass,
      META_APP_ID: '123456789012345',
      META_APP_SECRET: ephAppSecret,
      META_EMBEDDED_SIGNUP_CONFIG_ID: '987654321098765',
      META_WEBHOOK_VERIFY_TOKEN: ephVerifyToken,
      META_TOKEN_ENCRYPTION_KEY: ephEncKey,
      META_GRAPH_API_VERSION: 'v21.0'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${base}/api/health`);
        if (r.ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(ready, true, 'Ephemeral test server failed to start');

    // 1. GET webhook challenge
    const badCh = await fetch(`${base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=xyz`);
    assert.equal(badCh.status, 403);
    const okCh = await fetch(`${base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${ephVerifyToken}&hub.challenge=challenge_ok`);
    assert.equal(okCh.status, 200);
    assert.equal(okCh.headers.get('cache-control'), 'no-store');
    assert.equal(await okCh.text(), 'challenge_ok');

    // 2. POST webhook raw-body signature verification
    const rawBody = Buffer.from(
      '{\n  "object": "whatsapp_business_account",\n  "entry": [{"id":"100","changes":[{"field":"messages","value":{"metadata":{"phone_number_id":"555"},"messages":[{"id":"wamid.t1","from":"919876543210","timestamp":"1700000001","type":"text","text":{"body":"Hello"}}]}},{"field":"smb_message_echoes","value":{"metadata":{"phone_number_id":"555"},"message_echoes":[{"id":"wamid.e1","to":"919876543210","timestamp":"1700000002","type":"text","text":{"body":"Reply"}}]}},{"field":"smb_app_state_sync","value":{"metadata":{"phone_number_id":"555"},"state_sync":[{"action":"add","contact":{"phone_number":"919998887776","full_name":"Test Contact"},"metadata":{"timestamp":"1700000003"}}]}}]}]\n}',
      'utf8'
    );
    const goodSig = 'sha256=' + crypto.createHmac('sha256', ephAppSecret).update(rawBody).digest('hex');

    const badSigRes = await fetch(`${base}/api/webhooks/whatsapp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=' + 'f'.repeat(64) },
      body: rawBody
    });
    assert.equal(badSigRes.status, 401);

    const malformedRaw = Buffer.from('{not valid json', 'utf8');
    const malformedSig = 'sha256=' + crypto.createHmac('sha256', ephAppSecret).update(malformedRaw).digest('hex');
    const badJsonRes = await fetch(`${base}/api/webhooks/whatsapp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': malformedSig },
      body: malformedRaw
    });
    assert.equal(badJsonRes.status, 400);

    const firstPost = await fetch(`${base}/api/webhooks/whatsapp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Hub-Signature-256': goodSig },
      body: rawBody
    });
    assert.equal(firstPost.status, 200);
    const firstJson = await firstPost.json();
    assert.equal(firstJson.ok, true);
    assert.equal(typeof firstJson.saved, 'number');
    assert.equal(typeof firstJson.duplicates, 'number');
    assert.equal(firstJson.storedMessages, 2);
    assert.equal(firstJson.storedContacts, 1);

    // 2b. Unsupported webhook object returns 404 after signature check
    const otherRaw = Buffer.from('{"object":"page","entry":[]}', 'utf8');
    const otherSig = 'sha256=' + crypto.createHmac('sha256', ephAppSecret).update(otherRaw).digest('hex');
    const otherObjRes = await fetch(`${base}/api/webhooks/whatsapp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': otherSig },
      body: otherRaw
    });
    assert.equal(otherObjRes.status, 404);

    // 3. Replay delivery must be skipped by idempotency
    const replayPost = await fetch(`${base}/api/webhooks/whatsapp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': goodSig },
      body: rawBody
    });
    assert.equal(replayPost.status, 200);
    const replayJson = await replayPost.json();
    assert.equal(replayJson.storedMessages, 0);
    assert.equal(replayJson.storedContacts, 0);
    assert.ok(replayJson.duplicatesSkipped >= 3);

    // 4. Authenticated /config never leaks secrets; /contacts & /disconnect behave cleanly without SA JSON
    const loginRes = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: ephAdminPass })
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();
    assert.ok(token);

    const cfgRes = await fetch(`${base}/api/whatsapp/coexistence/config`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(cfgRes.status, 200);
    const cfgText = await cfgRes.text();
    assert.ok(!cfgText.includes(ephAppSecret), 'META_APP_SECRET leaked!');
    assert.ok(!cfgText.includes(ephVerifyToken), 'META_WEBHOOK_VERIFY_TOKEN leaked!');
    assert.ok(!cfgText.includes(ephEncKey), 'META_TOKEN_ENCRYPTION_KEY leaked!');
    const cfgJson = JSON.parse(cfgText);
    assert.equal(cfgJson.configured, true);
    assert.equal(cfgJson.featureType, 'whatsapp_business_app_onboarding');

    const contactsRes = await fetch(`${base}/api/whatsapp/coexistence/contacts`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(contactsRes.status, 200);
    const contactsJson = await contactsRes.json();
    assert.equal(contactsJson.serverStorageReady, false);

    const disconnectRes = await fetch(`${base}/api/whatsapp/coexistence/disconnect`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(disconnectRes.status, 503);
  } finally {
    child.kill('SIGTERM');
  }
});

test('Merged server.js invariants: no duplicate routes/helpers, raw-body order, and legacy verify-token fallback', async () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

  const countMatches = (re) => (serverSrc.match(re) || []).length;
  assert.equal(countMatches(/app\.get\(\s*'\/api\/webhooks\/whatsapp'/g), 1, 'Expected exactly one GET /api/webhooks/whatsapp route');
  assert.equal(countMatches(/app\.post\(\s*'\/api\/webhooks\/whatsapp'/g), 1, 'Expected exactly one POST /api/webhooks/whatsapp route');
  assert.equal(countMatches(/async function persistWhatsAppWebhookEvent\s*\(/g), 1, 'Expected exactly one persistWhatsAppWebhookEvent() definition');
  assert.equal(countMatches(/function getMetaAppSecret\s*\(/g), 1, 'Expected exactly one getMetaAppSecret() definition');
  assert.equal(countMatches(/function getWhatsAppWebhookVerifyToken\s*\(/g), 1, 'Expected exactly one getWhatsAppWebhookVerifyToken() definition');
  assert.equal(countMatches(/verifyMetaWebhookSignature\s*\(/g), 1, 'Expected signature verification to run once in POST handler');
  assert.ok(serverSrc.includes('skipLegacyStatusEventWrite: hasFirestore'), 'POST handler must prevent duplicate status writes into whatsappWebhookEvents');

  const rawIdx = serverSrc.indexOf("express.raw({ type: 'application/json', limit: '10mb' })");
  const jsonIdx = serverSrc.indexOf("app.use(express.json({ limit: '64kb' }))");
  assert.ok(rawIdx > -1 && jsonIdx > -1 && rawIdx < jsonIdx, 'express.raw() must be mounted before global express.json()');

  // Verify legacy WHATSAPP_WEBHOOK_VERIFY_TOKEN works when META_WEBHOOK_VERIFY_TOKEN is unset
  const { spawn } = require('node:child_process');
  const port = 3800 + Math.floor(Math.random() * 200);
  const legacyToken = crypto.randomBytes(12).toString('hex');
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      WHATSAPP_WEBHOOK_VERIFY_TOKEN: legacyToken
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${base}/api/health`);
        if (r.ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(ready, true, 'Legacy verify-token test server failed to start');

    const okLegacy = await fetch(`${base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${legacyToken}&hub.challenge=legacy_ok`);
    assert.equal(okLegacy.status, 200);
    assert.equal(await okLegacy.text(), 'legacy_ok');
  } finally {
    child.kill('SIGTERM');
  }
});


