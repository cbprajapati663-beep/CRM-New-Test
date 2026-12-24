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
    // Home Loan integrated natively inside existing CRM (NO separate tab/page/modals)
    assert.ok(!html.includes('id="tabHomeLoan"'), `${rel}: must NOT have separate tabHomeLoan`);
    assert.ok(!html.includes('id="view-homeloan"'), `${rel}: must NOT have separate view-homeloan`);
    assert.ok(!html.includes('id="hlDocsModal"'), `${rel}: must NOT have separate hlDocsModal`);
    assert.ok(!html.includes('id="hlHistoryModal"'), `${rel}: must NOT have separate hlHistoryModal`);
    assert.ok(html.includes('id="homeLoanDashboardCard"'), `${rel}: homeLoanDashboardCard missing`);
    for (const hlStatId of ['hl-m-total', 'hl-m-login', 'hl-m-process', 'hl-m-sanctioned', 'hl-m-disbursed', 'hl-m-disb-amt', 'hl-m-rejected']) {
      assert.ok(html.includes(`id="${hlStatId}"`), `${rel}: ${hlStatId} missing`);
    }
    assert.ok(html.includes('id="financeProduct"'), `${rel}: financeProduct missing`);
    assert.ok(html.includes('id="homeLoanFieldsSection"'), `${rel}: homeLoanFieldsSection missing`);
    for (const hlFieldId of ['hlLoanPurpose', 'hlPropertyValue', 'hlPropertyLocation', 'hlPropertyType', 'hlPropertyStatus', 'hlEmploymentType', 'hlMonthlyIncome', 'hlExistingEmi', 'hlPreferredBank']) {
      assert.ok(html.includes(`id="${hlFieldId}"`), `${rel}: ${hlFieldId} missing`);
    }
    assert.ok(html.includes('id="payoutProductFilter"'), `${rel}: payoutProductFilter missing`);
    assert.ok(html.includes('id="hlPayoutBreakdownSection"'), `${rel}: hlPayoutBreakdownSection missing`);
    for (const hlPayId of ['hl-pay-disb', 'hl-pay-gross', 'hl-pay-dealer', 'hl-pay-emp', 'hl-pay-other', 'hl-pay-net', 'hl-pay-paid', 'hl-pay-pending']) {
      assert.ok(html.includes(`id="${hlPayId}"`), `${rel}: ${hlPayId} missing`);
    }
    assert.ok(html.includes('id="hlPayoutModalFields"'), `${rel}: hlPayoutModalFields missing`);
    assert.ok(html.includes('assets/js/home-loan.js'), `${rel}: home-loan.js missing`);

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
  for (const pub of ['/', '/admin/', '/assets/css/upgrades.css', '/assets/js/crm-upgrades.js', '/assets/js/next-level.js', '/assets/js/home-loan.js']) {
    const res = await fetch(`${base}${pub}`);
    assert.equal(res.status, 200, `${pub} must return 200`);
  }

  // HOME LOAN server module must stay blocked from static serving
  const hlBlocked = await fetch(`${base}/server/home-loan.js`);
  assert.equal(hlBlocked.status, 404, '/server/home-loan.js must return 404');

  // HOME LOAN endpoints behave safely in preview mode and enforce auth on tenant data
  const hlCfg = await fetch(`${base}/api/home-loan/config`);
  assert.equal(hlCfg.status, 200);
  const hlCfgJson = await hlCfg.json();
  assert.equal(hlCfgJson.ok, true);
  assert.equal(hlCfgJson.product, 'HOME LOAN');
  assert.ok(Array.isArray(hlCfgJson.products) && hlCfgJson.products.includes('HOME LOAN'));
  assert.equal(hlCfgJson.statuses.length, 12);
  assert.equal(hlCfgJson.documentCatalog.length, 15);
  assert.deepEqual(hlCfgJson.customerEligibleStatuses, ['Sanctioned', 'Disbursed']);

  const hlChecklist = await fetch(`${base}/api/home-loan/checklist?employmentType=Business&loanPurpose=Construction`);
  assert.equal(hlChecklist.status, 200);
  const hlChkJson = await hlChecklist.json();
  assert.equal(hlChkJson.documents.length, 15);
  assert.equal(hlChkJson.documents.find((d) => d.key === 'approved_building_plan')?.required, true);
  assert.equal(hlChkJson.documents.find((d) => d.key === 'business_proof')?.required, true);
  assert.equal(hlChkJson.documents.find((d) => d.key === 'salary_slips')?.required, false);

  const hlComm = await fetch(`${base}/api/home-loan/commission/calculate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bankNbfc: 'HDFC Bank',
      disbursedAmount: 5000000,
      commissionPct: 0.6,
      commissionPerDisbursement: 2500,
      dealerDsaShare: 5000,
      employeeShare: 3000,
      otherDeductions: 1000
    })
  });
  assert.equal(hlComm.status, 200);
  const hlCommJson = await hlComm.json();
  assert.equal(hlCommJson.commission.grossCommission, 32500);
  assert.equal(hlCommJson.commission.netHeritageCommission, 23500);

  for (const protectedHl of ['/api/home-loan/cases', '/api/home-loan/summary']) {
    const res = await fetch(`${base}${protectedHl}`);
    assert.equal(res.status, 401, `${protectedHl} must require authentication`);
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
  for (const hlRule of ['match /homeLoanCases/{caseId}', 'match /statusHistory/{entryId}', 'match /homeLoanCommissions/{commId}']) {
    assert.ok(rulesCode.includes(hlRule), `Missing Firestore rule for ${hlRule}`);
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

test('HOME LOAN core logic: products, 20-field lead, customer gate, 15 docs, commission math, KPIs, and RBAC', () => {
  const hl = require(path.join(ROOT, 'server/home-loan.js'));

  // Exact 5 finance products with HOME LOAN
  assert.deepEqual(hl.FINANCE_PRODUCTS, [
    'New Car Finance',
    'Used Car Finance',
    'Commercial Vehicle Finance',
    'Car Refinance',
    'HOME LOAN'
  ]);
  assert.equal(hl.inferFinanceProduct({ vehType: 'Used' }), 'Used Car Finance');
  assert.equal(hl.inferFinanceProduct({ vehType: 'Commercial' }), 'Commercial Vehicle Finance');
  assert.equal(hl.inferFinanceProduct({ vehType: 'Refinance' }), 'Car Refinance');
  assert.equal(hl.inferFinanceProduct({ vehType: 'New' }), 'New Car Finance');
  assert.equal(hl.inferFinanceProduct({ financeProduct: 'HOME LOAN' }), 'HOME LOAN');
  assert.equal(hl.inferFinanceProduct({ product: 'home loan' }), 'HOME LOAN');

  // Strict Customer Conversion Gate
  for (const blocked of ['New Lead', 'Documents Pending', 'Login Pending', 'Login Done', 'Under Process', 'Property Verification', 'Legal Verification', 'Technical Verification', 'Rejected', 'Cancelled']) {
    assert.equal(hl.isHomeLoanCustomerEligible(blocked), false, `${blocked} must NOT auto-convert to Customer`);
  }
  assert.equal(hl.isHomeLoanCustomerEligible('Sanctioned'), true);
  assert.equal(hl.isHomeLoanCustomerEligible('Disbursed'), true);

  // Validation rejects missing name or invalid mobile
  assert.throws(() => hl.normalizeHomeLoanLead({ applicantName: '', mobile: '9876543210' }));
  assert.throws(() => hl.normalizeHomeLoanLead({ applicantName: 'A', mobile: '12345' }));

  // Full 20-field Home Loan lead normalization & status history initialization
  const lead = hl.normalizeHomeLoanLead({
    applicantName: 'Suresh Mehta',
    mobile: '+91 98765 43210',
    alternateMobile: '9898989898',
    email: 'Suresh@Example.com',
    city: 'Surat',
    state: 'Gujarat',
    fullAddress: '12 Ring Road, Surat',
    employmentType: 'Salaried',
    monthlyIncome: 120000,
    existingEmi: 15000,
    requiredLoanAmount: 4500000,
    propertyValue: 6000000,
    propertyLocation: 'Vesu, Surat',
    propertyType: '3BHK Flat',
    propertyStatus: 'Under Construction',
    loanPurpose: 'Purchase',
    preferredBank: 'HDFC Bank',
    leadSource: 'WhatsApp',
    assignedEmployeeId: 'emp-1',
    assignedEmployeeName: 'Kiran Patel',
    followUpDate: '2026-12-23',
    remarks: 'Initial enquiry',
    applicationDate: '2026-12-10',
    status: 'New Lead'
  }, { tenantId: 'heritage auto finance', role: 'staff', staffId: 'emp-1' });

  assert.equal(lead.product, 'HOME LOAN');
  assert.equal(lead.mobile, '9876543210');
  assert.equal(lead.email, 'suresh@example.com');
  assert.equal(lead.isCustomer, false);
  assert.equal(lead.customerStatus, 'Lead Only');
  assert.equal(lead.documents.length, 15);
  assert.equal(lead.statusHistory.length, 1);
  assert.ok(lead.applicationNumber.startsWith('HL-202612-'));

  // Dynamic 15-document checklist depends on Employment Type and Loan Purpose
  const salPurchase = hl.getRequiredHomeLoanDocuments('Salaried', 'Purchase');
  assert.equal(salPurchase.find((d) => d.key === 'salary_slips').required, true);
  assert.equal(salPurchase.find((d) => d.key === 'form_16').required, true);
  assert.equal(salPurchase.find((d) => d.key === 'itr').required, false);
  assert.equal(salPurchase.find((d) => d.key === 'property_agreement').required, true);
  assert.equal(salPurchase.find((d) => d.key === 'approved_building_plan').required, false);

  const bizConst = hl.getRequiredHomeLoanDocuments('Business', 'Plot + Construction');
  assert.equal(bizConst.find((d) => d.key === 'itr').required, true);
  assert.equal(bizConst.find((d) => d.key === 'business_proof').required, true);
  assert.equal(bizConst.find((d) => d.key === 'salary_slips').required, false);
  assert.equal(bizConst.find((d) => d.key === 'approved_building_plan').required, true);

  const btDocs = hl.getRequiredHomeLoanDocuments('Self-employed', 'Balance Transfer');
  assert.equal(btDocs.find((d) => d.key === 'property_tax_receipt').required, true);
  assert.equal(btDocs.find((d) => d.key === 'sale_deed').required, true);

  // Immutable status transition history + customer eligibility transition
  const loggedIn = hl.applyHomeLoanStatusTransition(lead, 'Login Done', { role: 'staff', staffId: 'emp-1' }, 'Logged in at HDFC');
  assert.equal(loggedIn.isCustomer, false);
  assert.equal(loggedIn.statusHistory.length, 2);
  assert.equal(loggedIn.statusHistory[0].toStatus, 'New Lead');
  assert.equal(loggedIn.statusHistory[1].fromStatus, 'New Lead');
  assert.equal(loggedIn.statusHistory[1].toStatus, 'Login Done');

  const sanctioned = hl.applyHomeLoanStatusTransition({ ...loggedIn, loanAmountApproved: 4200000 }, 'Sanctioned', { role: 'tenant_owner', tenantId: 'heritage auto finance' }, 'Sanction letter received');
  assert.equal(sanctioned.isCustomer, true);
  assert.equal(sanctioned.customerStatus, 'Eligible / Customer');
  assert.equal(sanctioned.statusHistory.length, 3);

  const disbursed = hl.applyHomeLoanStatusTransition({
    ...sanctioned,
    disbursedAmount: 4200000,
    disbursementDate: '2026-12-22',
    commission: hl.calculateHomeLoanCommission({
      bankNbfc: 'HDFC Bank',
      disbursedAmount: 4200000,
      commissionPct: 0.5,
      commissionPerDisbursement: 5000,
      dealerDsaShare: 4000,
      employeeShare: 2000,
      otherDeductions: 500,
      payoutStatus: 'Approved'
    })
  }, 'Disbursed', { role: 'tenant_admin', tenantId: 'heritage auto finance' }, 'Amount released');
  assert.equal(disbursed.isCustomer, true);
  assert.equal(disbursed.commission.grossCommission, 26000);
  assert.equal(disbursed.commission.netHeritageCommission, 19500);

  // Zero-floor commission protection when deductions exceed gross
  const zeroFloor = hl.calculateHomeLoanCommission({
    disbursedAmount: 100000,
    commissionPct: 0.5,
    dealerDsaShare: 9999
  });
  assert.equal(zeroFloor.netHeritageCommission, 0);

  // Tenant isolation & RBAC checks
  assert.equal(hl.canManageHomeLoanCommissions({ role: 'superadmin' }), true);
  assert.equal(hl.canManageHomeLoanCommissions({ role: 'tenant_owner' }), true);
  assert.equal(hl.canManageHomeLoanCommissions({ role: 'tenant_admin' }), true);
  assert.equal(hl.canManageHomeLoanCommissions({ role: 'staff' }), false);

  assert.equal(hl.canAccessHomeLoanRecord({ role: 'superadmin', tenantId: 'other' }, disbursed), true);
  assert.equal(hl.canAccessHomeLoanRecord({ role: 'tenant_owner', tenantId: 'heritage auto finance' }, disbursed), true);
  assert.equal(hl.canAccessHomeLoanRecord({ role: 'tenant_owner', tenantId: 'other tenant' }, disbursed), false);
  assert.equal(hl.canAccessHomeLoanRecord({ role: 'staff', tenantId: 'heritage auto finance', staffId: 'emp-1' }, disbursed), true);
  assert.equal(hl.canAccessHomeLoanRecord({ role: 'staff', tenantId: 'heritage auto finance', staffId: 'emp-2' }, disbursed), false);

  // Dashboard KPIs (11), 5-product breakdown, month/year filters, reminders & employee perf
  const summary = hl.buildHomeLoanDashboardSummary(
    [
      lead,
      disbursed,
      hl.normalizeHomeLoanLead({ applicantName: 'Old Case', mobile: '9998887776', applicationDate: '2025-05-01', requiredLoanAmount: 2000000, status: 'Rejected' }, { tenantId: 'heritage auto finance' })
    ],
    [
      { vehType: 'New', loanAmount: 800000, status: 'Disbursed', disbursedAmount: 800000, disbursedDate: '2026-12-15' },
      { vehType: 'Used', loanAmount: 400000, status: 'Login Done', leadDate: '2026-12-11' }
    ],
    { month: '2026-12', today: '2026-12-23' }
  );
  assert.equal(summary.kpis.totalLeads, 2);
  assert.equal(summary.kpis.disbursedCases, 1);
  assert.equal(summary.kpis.rejectedCases, 0);
  assert.equal(summary.kpis.totalDisbursedAmount, 4200000);
  assert.equal(summary.kpis.grossCommission, 26000);
  assert.equal(summary.kpis.netCommission, 19500);
  assert.equal(summary.productBreakdown.length, 5);
  assert.equal(summary.productBreakdown.find((p) => p.product === 'New Car Finance').leads, 1);
  assert.equal(summary.productBreakdown.find((p) => p.product === 'Used Car Finance').leads, 1);
  assert.equal(summary.productBreakdown.find((p) => p.product === 'HOME LOAN').leads, 2);
  assert.equal(summary.reminders.dueToday.length, 1);
  assert.equal(summary.employeePerformance[0].employee, 'Kiran Patel');

  // WhatsApp automation message & URL builder
  const waMsg = hl.buildHomeLoanWhatsAppMessage(disbursed, 'disbursed', 'Heritage Auto Finance');
  assert.ok(waMsg.includes('HOME LOAN') && waMsg.includes('DISBURSE'));
  const waUrl = hl.buildHomeLoanWhatsAppUrl(disbursed.mobile, waMsg);
  assert.ok(waUrl.startsWith('https://wa.me/919876543210?text='));

  // Product-wise commission separation & independent Bank/NBFC rules inside Payout Desk
  const bankRules = [
    { bankNbfc: 'HDFC Bank', commissionPct: 0.5, commissionPerDisbursement: 5000, dealerDsaShare: 4000, employeeShare: 2000, otherDeductions: 500 },
    { bankNbfc: 'SBI', commissionPct: 0.4, commissionPerDisbursement: 0, dealerDsaShare: 1000, employeeShare: 1000, otherDeductions: 0 }
  ];
  const payoutSummary = hl.buildHomeLoanPayoutSummary([
    // Car Finance lead (1.5% default = 12000 gross, 2000 cut = 10000 net, Pending)
    { vehType: 'New', status: 'Disbursed', disbursedDate: '2026-12-10', approvedAmount: 800000, commRate: 1.5, dealerCut: 2000, payoutStatus: 'Pending' },
    // Used Car Finance lead (2.0% = 8000 gross, 1000 cut = 7000 net, Received)
    { vehType: 'Used', status: 'Disbursed', disbursedDate: '2026-12-12', approvedAmount: 400000, commRate: 2.0, dealerCut: 1000, payoutStatus: 'Received' },
    // Home Loan HDFC (rule: 0.5% of 40L + 5000 = 25000 gross, 4000+2000+500 = 6500 ded, 18500 net, Received)
    { financeProduct: 'Home Loan', vehType: 'Home Loan', status: 'Disbursed', disbursedDate: '2026-12-14', approvedAmount: 4000000, disbursedAmount: 4000000, bankNbfc: 'HDFC Bank', payoutStatus: 'Received' },
    // Home Loan SBI (rule: 0.4% of 20L = 8000 gross, 2000 ded = 6000 net, partial paid 2000 -> 4000 pending)
    { financeProduct: 'Home Loan', vehType: 'Home Loan', status: 'Disbursed', disbursedDate: '2026-12-15', approvedAmount: 2000000, disbursedAmount: 2000000, bankNbfc: 'SBI', hlPaidAmount: 2000, payoutStatus: 'Processing' },
    // Out-of-month Home Loan must be excluded
    { financeProduct: 'Home Loan', vehType: 'Home Loan', status: 'Disbursed', disbursedDate: '2025-11-01', approvedAmount: 5000000, bankNbfc: 'HDFC Bank', payoutStatus: 'Pending' }
  ], bankRules, { month: '2026-12' });

  // Car finance totals strictly exclude Home Loan!
  assert.equal(payoutSummary.carFinance.count, 2);
  assert.equal(payoutSummary.carFinance.grossCommission, 20000);
  assert.equal(payoutSummary.carFinance.dealerCuts, 3000);
  assert.equal(payoutSummary.carFinance.netEarning, 17000);
  assert.equal(payoutSummary.carFinance.receivedAmount, 7000);

  // Home Loan totals strictly use Bank/NBFC rules and exclude Car Finance!
  assert.equal(payoutSummary.homeLoan.count, 2);
  assert.equal(payoutSummary.homeLoan.totalDisbursements, 6000000);
  assert.equal(payoutSummary.homeLoan.grossCommission, 33000);
  assert.equal(payoutSummary.homeLoan.dealerDsaShare, 5000);
  assert.equal(payoutSummary.homeLoan.employeeShare, 3000);
  assert.equal(payoutSummary.homeLoan.otherDeductions, 500);
  assert.equal(payoutSummary.homeLoan.netHeritageCommission, 24500);
  assert.equal(payoutSummary.homeLoan.paidAmount, 20500);
  assert.equal(payoutSummary.homeLoan.pendingPayout, 4000);
});

test('Full-CRM audit regression fixes: payout parity, soft-delete filter, firestore rules tenant isolation, and UI filter sync', () => {
  const hl = require(path.join(ROOT, 'server/home-loan.js'));

  // 1. Stale zero hlGrossCommission must not wipe out percentage/flat Home Loan payout
  const staleZeroPayout = hl.calculateLeadHomeLoanPayout({
    financeProduct: 'Home Loan',
    disbursedAmount: 4000000,
    hlCommissionPct: 0.75,
    hlCommissionFlat: 5000,
    hlGrossCommission: 0,
    hlDealerDsaShare: 10000,
    hlEmployeeShare: 5000,
    hlOtherDeductions: 1000,
    payoutStatus: 'Pending'
  });
  assert.equal(staleZeroPayout.grossCommission, 35000);
  assert.equal(staleZeroPayout.netHeritageCommission, 19000);

  // 2. GET /api/home-loan/cases must exclude soft-deleted records by default
  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(serverSrc.includes("if (!includeDeleted && r.deleted === true) return false;"), 'GET /api/home-loan/cases must filter out soft-deleted records by default');

  // 3. Firestore rules must scope tenant_owner delete permissions strictly to matching tenant
  const rulesSrc = fs.readFileSync(path.join(ROOT, 'firebase/firestore.rules'), 'utf8');
  assert.ok(!rulesSrc.includes("allow delete: if isTenantAdmin(resource.data.tenantId) || role() == 'tenant_owner';"), 'Unscoped tenant_owner delete rule must not exist');
  assert.ok((rulesSrc.match(/role\(\) == 'tenant_owner' && matchesTenant\(resource\.data\.tenantId\)/g) || []).length >= 2, 'All Home Loan and Insurance delete rules must scope tenant_owner with matchesTenant');

  // 4. crm-upgrades.js must isolate Home Loan in exportPayoutsCSV and coordinate Disbursed Hold/RTO + Product filters
  const upgradesSrc = fs.readFileSync(path.join(ROOT, 'assets/js/crm-upgrades.js'), 'utf8');
  assert.ok(upgradesSrc.includes('hlApi.calculateHomeLoanPayout(l)'), 'exportPayoutsCSV must calculate Home Loan rows via calculateHomeLoanPayout');
  assert.ok(upgradesSrc.includes('tr.dataset.hafHideHold') && upgradesSrc.includes('tr.dataset.hafHideProd'), 'applyDisbursedFilter must coordinate with Home Loan product filter');
  assert.ok(upgradesSrc.includes("Property Verification") && upgradesSrc.includes("Legal Verification"), 'Analytics status funnel must include Home Loan stages');
  assert.ok(upgradesSrc.includes("isHl ? 'Home Loan' : 'Vehicle'"), 'Message templates must fallback {{vehicle}} to Home Loan for HL leads');

  // 5. home-loan.js must observe closure-scoped table re-renders and wrap clearPipelineFilters
  const hlClientSrc = fs.readFileSync(path.join(ROOT, 'assets/js/home-loan.js'), 'utf8');
  assert.ok(hlClientSrc.includes('MutationObserver'), 'home-loan.js must observe closure-scoped app.js tables');
  assert.ok(hlClientSrc.includes('window.clearPipelineFilters'), 'home-loan.js must reset product filter on clearPipelineFilters');
  assert.ok(hlClientSrc.includes('extractDocIdFromRow'), 'home-loan.js must match rows by docId instead of text regex');
  assert.ok(hlClientSrc.includes("'ep_hlPaidAmount'"), 'ep_hlPaidAmount must refresh modal payout preview');

  // 6. Disbursed Revert must use iframe-safe in-app modal (no window.prompt) and support Home Loan statuses
  assert.ok(hlClientSrc.includes('window.revertToLive = wrappedRevert'), 'home-loan.js must override prompt()-based window.revertToLive');
  assert.ok(hlClientSrc.includes("id: 'revertStatusModal'"), 'home-loan.js must render in-app revertStatusModal');
  assert.ok(hlClientSrc.includes("'Property Verification', 'Under Process'"), 'revert modal must allow Home Loan statuses');
  const hlCodeOnly = hlClientSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.ok(!/\bprompt\s*\(/.test(hlCodeOnly), 'home-loan.js must not call window.prompt()');
  assert.ok(!/\bconfirm\s*\(/.test(hlCodeOnly), 'home-loan.js must not call window.confirm()');
  assert.ok(hlClientSrc.includes('window.deleteLead = wrappedDel'), 'home-loan.js must override confirm()-based window.deleteLead');
  assert.ok(hlClientSrc.includes('window.reopenRejectedLead = wrappedReopen'), 'home-loan.js must override confirm()-based window.reopenRejectedLead');
  assert.ok(hlClientSrc.includes('window.forwardLeadToNextMonth = wrappedForward'), 'home-loan.js must override prompt/confirm-based window.forwardLeadToNextMonth');
  const upgradesCodeOnly = upgradesSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.ok(!/\bconfirm\s*\(/.test(upgradesCodeOnly), 'crm-upgrades.js must not call window.confirm()');
});

test('Insurance Management Module: HTML, products, classification, dedupe, policies, commissions, KPIs, 7 reports, RBAC, and Firestore rules', () => {
  const ins = require(path.join(ROOT, 'server/insurance.js'));

  // 1. HTML integrity across index.html and admin/index.html
  for (const rel of ['index.html', 'admin/index.html']) {
    const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(html.includes('id="tabInsurance"'), `${rel}: missing tabInsurance`);
    assert.ok(html.includes('id="view-insurance"'), `${rel}: missing view-insurance`);
    assert.ok(html.includes('id="insPayoutBreakdownSection"'), `${rel}: missing insPayoutBreakdownSection`);
    for (const id of ['ins-pay-premium', 'ins-pay-gross', 'ins-pay-dealer', 'ins-pay-emp', 'ins-pay-other', 'ins-pay-net', 'ins-pay-paid', 'ins-pay-pending']) {
      assert.ok(html.includes(`id="${id}"`), `${rel}: missing ${id}`);
    }
    assert.ok(html.includes('assets/js/insurance.js'), `${rel}: missing insurance.js script`);
    // Home Loan remains intact and NOT converted into a separate tab
    assert.ok(!html.includes('id="tabHomeLoan"'), `${rel}: Home Loan must stay integrated`);
    assert.ok(html.includes('id="hlPayoutBreakdownSection"'), `${rel}: Home Loan payout section preserved`);
  }

  // 2. All 10 default products and 10 lead statuses supported
  assert.equal(ins.DEFAULT_INSURANCE_PRODUCTS.length, 10);
  for (const p of ['Car Insurance', 'Two Wheeler Insurance', 'Commercial Vehicle Insurance', 'Health Insurance', 'Life Insurance', 'Term Insurance', 'Travel Insurance', 'Home Insurance', 'Personal Accident Insurance', 'Other Insurance']) {
    assert.ok(ins.DEFAULT_INSURANCE_PRODUCTS.includes(p), `Missing product: ${p}`);
  }
  assert.equal(ins.INSURANCE_LEAD_STATUSES.length, 10);

  // 3. Website enquiry classification keeps Finance separate from Insurance
  const carInsClass = ins.classifyWebsiteEnquiry({ formType: 'insurance', product: 'Car Insurance', remarks: 'Zero dep renewal' });
  assert.equal(carInsClass.isInsurance, true);
  assert.equal(carInsClass.insuranceType, 'Car Insurance');

  const healthClass = ins.classifyWebsiteEnquiry({ remarks: 'Need family mediclaim health cover quote' });
  assert.equal(healthClass.isInsurance, true);
  assert.equal(healthClass.insuranceType, 'Health Insurance');

  const financeClass = ins.classifyWebsiteEnquiry({ formType: 'finance', product: 'Home Loan', remarks: 'Need home loan for flat purchase' });
  assert.equal(financeClass.isInsurance, false);
  assert.equal(financeClass.route, 'finance');

  const autoLoanClass = ins.classifyWebsiteEnquiry({ remarks: 'Interested in used car finance loan' });
  assert.equal(autoLoanClass.isInsurance, false);
  assert.equal(autoLoanClass.route, 'finance');

  // 4. Duplicate insurance enquiry detection and merge history
  const firstLead = ins.normalizeInsuranceLead({
    customerName: 'Ramesh Patel',
    mobile: '9876543210',
    email: 'ramesh@example.com',
    insuranceType: 'Car Insurance',
    existingPolicyNumber: 'POL-2026-001',
    estimatedPremium: 12000,
    regNo: 'GJ01AB1234',
    remarks: 'First web enquiry'
  }, { tenantId: 'alpha-fin', isWebsite: true });
  firstLead.docId = 'alpha-fin_INSL-1';

  const secondLead = ins.normalizeInsuranceLead({
    customerName: 'Ramesh Patel',
    mobile: '+91 9876543210',
    insuranceType: 'Car Insurance',
    remarks: 'Second enquiry from website'
  }, { tenantId: 'alpha-fin', isWebsite: true });

  const dup = ins.findDuplicateInsuranceLead([firstLead], secondLead);
  assert.ok(dup && dup.match && dup.match.docId === 'alpha-fin_INSL-1');
  const merged = ins.mergeDuplicateEnquiry(dup.match, secondLead, dup.matchedOn);
  assert.equal(merged.enquiryCount, 2);
  assert.equal(merged.hasReEnquiry, true);
  assert.equal(merged.enquiryHistory.length, 1);

  // Cross-tenant lead must NOT match as duplicate
  const otherTenantLead = ins.normalizeInsuranceLead({
    customerName: 'Ramesh Patel',
    mobile: '9876543210',
    insuranceType: 'Car Insurance'
  }, { tenantId: 'beta-fin', isWebsite: true });
  assert.equal(ins.findDuplicateInsuranceLead([firstLead], otherTenantLead), null);

  // 5. Policy normalization, duplicate policy prevention & renewal status
  const rules = [
    { insuranceCompany: 'HDFC ERGO', insuranceProduct: 'Car Insurance', commissionPct: 15, flatCommission: 500, dealerAgentShare: 400, employeeShare: 300, otherDeductions: 100 }
  ];
  const pol1 = ins.normalizeInsurancePolicy({
    customerName: 'Ramesh Patel',
    mobile: '9876543210',
    insuranceCompany: 'HDFC ERGO',
    insuranceProduct: 'Car Insurance',
    policyNumber: 'HD-9901',
    policyStartDate: '2026-12-01',
    policyExpiryDate: '2026-12-30',
    premiumAmount: 20000,
    payoutStatus: 'Pending',
    assignedEmployeeName: 'Kiran'
  }, { tenantId: 'alpha-fin' }, rules);
  pol1.docId = 'alpha-fin_HD-9901';

  // Commission check: 15% of 20000 = 3000 + 500 flat = 3500 gross; deductions = 800; net = 2700
  assert.equal(pol1.commissionAmount, 3500);
  assert.equal(pol1.netHeritageCommission, 2700);
  assert.equal(pol1.pendingPayout, 2700);
  assert.equal(ins.computePolicyStatus(pol1, '2026-12-15'), 'Expiring Soon');
  assert.equal(ins.computePolicyStatus(pol1, '2027-01-05'), 'Expired');
  assert.ok(ins.findDuplicatePolicy([pol1], { tenantId: 'alpha-fin', insuranceCompany: 'HDFC ERGO', policyNumber: 'hd-9901' }));
  assert.equal(ins.findDuplicatePolicy([pol1], { tenantId: 'beta-fin', insuranceCompany: 'HDFC ERGO', policyNumber: 'hd-9901' }), null);

  // 6. Dashboard KPIs & isolated payout summary
  const kpis = ins.buildInsuranceDashboardSummary([merged], [pol1], rules, { month: '2026-12', today: '2026-12-23' });
  assert.equal(kpis.totalLeads, 1);
  assert.equal(kpis.newLeads, 1);
  assert.equal(kpis.policiesIssued, 1);
  assert.equal(kpis.totalPremiumAmount, 20000);
  assert.equal(kpis.totalInsuranceCommission, 3500);

  const pay = ins.buildInsurancePayoutSummary([pol1], rules, { month: '2026-12' });
  assert.equal(pay.totalPremium, 20000);
  assert.equal(pay.grossCommission, 3500);
  assert.equal(pay.dealerAgentShare, 400);
  assert.equal(pay.employeeShare, 300);
  assert.equal(pay.otherDeductions, 100);
  assert.equal(pay.netHeritageCommission, 2700);
  assert.equal(pay.paidAmount, 0);
  assert.equal(pay.pendingPayout, 2700);

  // 7. All 7 reports generate valid headers and rows
  for (const rType of ['leads', 'policies', 'company', 'product', 'employee', 'commission', 'renewals']) {
    const rep = ins.buildInsuranceReportRows(rType, [merged], [pol1], rules, { today: '2026-12-23' });
    assert.ok(rep.headers.length >= 5, `Report ${rType} missing headers`);
    assert.ok(rep.rows.length >= 1, `Report ${rType} expected rows`);
  }

  // 8. RBAC & tenant isolation
  const adminAlpha = { role: 'tenant_admin', tenantId: 'alpha-fin', tenantSlug: 'alpha-fin' };
  const adminBeta = { role: 'tenant_admin', tenantId: 'beta-fin', tenantSlug: 'beta-fin' };
  const staffAlpha = { role: 'staff', tenantId: 'alpha-fin', tenantSlug: 'alpha-fin', staffId: 's1' };
  const superAdmin = { role: 'superadmin', tenantId: '*' };

  assert.equal(ins.canAccessInsuranceRecord(adminAlpha, pol1), true);
  assert.equal(ins.canAccessInsuranceRecord(adminBeta, pol1), false);
  assert.equal(ins.canAccessInsuranceRecord(superAdmin, pol1), true);
  assert.equal(ins.canManageInsuranceCommissions(adminAlpha), true);
  assert.equal(ins.canManageInsuranceCommissions(staffAlpha), false);
  assert.equal(ins.canDeleteInsuranceRecord(staffAlpha), false);
  assert.equal(ins.canDeleteInsuranceRecord(adminAlpha), true);

  // 9. Firestore rules protect all Insurance collections with tenant isolation & catch-all
  const rulesSrc = fs.readFileSync(path.join(ROOT, 'firebase/firestore.rules'), 'utf8');
  for (const col of ['insuranceLeads', 'insurancePolicies', 'insuranceCommissionRules', 'insuranceProducts', 'insuranceWebhookQueue']) {
    assert.ok(rulesSrc.includes(`match /${col}/`), `Missing Firestore rule for ${col}`);
  }
  assert.ok(rulesSrc.includes('match /enquiryHistory/{entryId}'), 'Missing enquiryHistory audit rule');
  assert.ok(rulesSrc.includes('allow read, write: if false; // Server-only webhook retry & idempotency store'), 'Webhook queue must stay server-only');
  assert.equal((rulesSrc.match(/role\(\) == 'tenant_owner' && matchesTenant\(resource\.data\.tenantId\)/g) || []).length >= 6, true, 'All tenant_owner delete rules must check matchesTenant');

  // 10. Frontend safety: no browser alert/confirm/prompt inside insurance.js
  const insClientSrc = fs.readFileSync(path.join(ROOT, 'assets/js/insurance.js'), 'utf8');
  const insCodeOnly = insClientSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.ok(!/\bprompt\s*\(/.test(insCodeOnly), 'insurance.js must not call prompt()');
  assert.ok(!/\bconfirm\s*\(/.test(insCodeOnly), 'insurance.js must not call confirm()');
  assert.ok(!/\balert\s*\(/.test(insCodeOnly), 'insurance.js must not call alert()');
  assert.ok(!/innerHTML/.test(insCodeOnly), 'insurance.js must not use innerHTML');
  assert.ok(insCodeOnly.includes('/api/insurance/leads'), 'insurance.js must sync leads via server API');
  assert.ok(insCodeOnly.includes('/api/insurance/policies'), 'insurance.js must sync policies via server API');
  assert.ok(insCodeOnly.includes('/api/insurance/rules'), 'insurance.js must sync rules via server API');
  assert.ok(insCodeOnly.includes('hafApiFetch'), 'insurance.js must route API calls through hafApiFetch');

  // 11. Server routes exist without disturbing legacy WhatsApp or Home Loan routes
  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(serverSrc.includes("app.post('/api/webhooks/website-insurance-enquiry'"), 'Missing website insurance webhook route');
  assert.ok(serverSrc.includes("app.get('/api/insurance/leads'"), 'Missing insurance leads route');
  assert.ok(serverSrc.includes("app.get('/api/insurance/policies'"), 'Missing insurance policies route');
  assert.ok(serverSrc.includes("app.post('/api/webhooks/whatsapp'") || serverSrc.includes("'/api/webhooks/whatsapp',"), 'Legacy WhatsApp webhook preserved');
  assert.ok(serverSrc.includes("app.get('/api/home-loan/cases'"), 'Home Loan API preserved');
});

test('Facebook & Instagram Lead Ads: parsing, mapping, deduplication, redaction, rules, UI, and HTTP security', async () => {
  const { spawn } = require('node:child_process');
  const net = require('node:net');
  const meta = require('../server/meta-lead-ads');

  // 1. Default Graph API version & config hygiene
  assert.equal(meta.DEFAULT_META_LEAD_GRAPH_VERSION, 'v25.0');
  assert.equal(meta.normalizeLeadGraphVersion('invalid'), 'v25.0');
  assert.equal(meta.normalizeLeadGraphVersion('v25.0'), 'v25.0');

  // 2. Webhook event extraction for Facebook (page) & Instagram
  const fbExtracted = meta.extractLeadgenEvents({
    object: 'page',
    entry: [{
      id: '100200300400',
      changes: [{
        field: 'leadgen',
        value: {
          leadgen_id: '900100200',
          form_id: '555666777',
          page_id: '100200300400',
          ad_id: '111222',
          campaign_id: '333444',
          created_time: 1766560000
        }
      }, {
        field: 'feed',
        value: { verb: 'add' }
      }]
    }]
  });
  assert.equal(fbExtracted.validObject, true);
  assert.equal(fbExtracted.events.length, 1);
  assert.equal(fbExtracted.events[0].platform, 'facebook');
  assert.equal(fbExtracted.events[0].source, 'Facebook');
  assert.equal(fbExtracted.events[0].leadgenId, '900100200');
  assert.equal(fbExtracted.events[0].formId, '555666777');
  assert.equal(fbExtracted.events[0].pageId, '100200300400');
  assert.deepEqual(fbExtracted.ignoredFields, ['feed']);

  const igExtracted = meta.extractLeadgenEvents({
    object: 'instagram',
    entry: [{
      id: '888999000',
      changes: [{
        field: 'leadgen',
        value: {
          leadgen_id: '900100201',
          form_id: '555666778',
          page_id: '888999000',
          created_time: 1766560100
        }
      }]
    }]
  });
  assert.equal(igExtracted.validObject, true);
  assert.equal(igExtracted.events.length, 1);
  assert.equal(igExtracted.events[0].platform, 'instagram');
  assert.equal(igExtracted.events[0].source, 'Instagram');

  const igOnPageExtracted = meta.extractLeadgenEvents({
    object: 'page',
    entry: [{
      id: '100200300400',
      changes: [{
        field: 'leadgen',
        value: {
          leadgen_id: '900100202',
          form_id: '555666777',
          platform: 'ig',
          created_time: 1766560200
        }
      }]
    }]
  });
  assert.equal(igOnPageExtracted.events[0].platform, 'instagram');
  assert.equal(igOnPageExtracted.events[0].source, 'Instagram');

  const invalidObj = meta.extractLeadgenEvents({ object: 'whatsapp_business_account', entry: [] });
  assert.equal(invalidObj.validObject, false);
  assert.equal(invalidObj.events.length, 0);

  // 3. Lead field mapping into existing Heritage CRM `leads` schema
  const mappedFb = meta.mapMetaLeadToCrmLead({
    id: '900100200',
    form_id: '555666777',
    ad_id: '111222',
    ad_name: 'Used Car Loan Gujarat',
    campaign_id: '333444',
    campaign_name: 'Dec Auto Campaign',
    is_organic: false,
    field_data: [
      { name: 'full_name', values: ['Amit Sharma'] },
      { name: 'phone_number', values: ['+91 98765 43210'] },
      { name: 'email', values: ['amit@example.com'] },
      { name: 'city', values: ['Ahmedabad'] },
      { name: 'state', values: ['Gujarat'] },
      { name: 'vehicle_model', values: ['Hyundai Creta'] },
      { name: 'vehicle_type', values: ['Used Car Loan'] },
      { name: 'loan_amount', values: ['6.5 lakh'] },
      { name: 'remarks', values: ['Call after 5pm'] }
    ]
  }, fbExtracted.events[0], 'alpha-fin');

  assert.equal(mappedFb.tenantId, 'alpha-fin');
  assert.equal(mappedFb.name, 'Amit Sharma');
  assert.equal(mappedFb.mobile, '9876543210');
  assert.equal(mappedFb.email, 'amit@example.com');
  assert.equal(mappedFb.city, 'Ahmedabad');
  assert.equal(mappedFb.state, 'Gujarat');
  assert.equal(mappedFb.vehModel, 'Hyundai Creta');
  assert.equal(mappedFb.loanAmount, 650000);
  assert.equal(mappedFb.source, 'Facebook');
  assert.equal(mappedFb.leadSource, 'Facebook');
  assert.equal(mappedFb.metaLeadId, '900100200');
  assert.equal(mappedFb.metaFormId, '555666777');
  assert.equal(mappedFb.metaPageId, '100200300400');
  assert.equal(mappedFb.status, 'New');
  assert.equal(mappedFb.payoutStatus, 'Pending');

  // First/last name fallback + Instagram label
  const mappedIg = meta.mapMetaLeadToCrmLead({
    id: '900100201',
    form_id: '555666778',
    platform: 'ig',
    field_data: [
      { name: 'first_name', values: ['Neha'] },
      { name: 'last_name', values: ['Joshi'] },
      { name: 'mobile_number', values: ['09988776655'] },
      { name: 'city', values: ['Surat'] }
    ]
  }, igExtracted.events[0], 'alpha-fin');
  assert.equal(mappedIg.name, 'Neha Joshi');
  assert.equal(mappedIg.mobile, '9988776655');
  assert.equal(mappedIg.source, 'Instagram');
  assert.equal(mappedIg.leadSource, 'Instagram');

  assert.throws(() => meta.mapMetaLeadToCrmLead({}, {}, ''), /tenantId is required/);

  // 4. Duplicate detection (metaLeadId first, then last-10-digit mobile, ignoring deleted)
  const existing = [
    { docId: 'L1', name: 'Existing Amit', mobile: '+919876543210', metaLeadId: '900100200', deleted: false },
    { docId: 'L2', name: 'Deleted User', mobile: '9111222333', metaLeadId: '900999999', deleted: true }
  ];
  const dupByMeta = meta.findDuplicateCrmLead(existing, { metaLeadId: '900100200', mobile: '9000000001' });
  assert.equal(dupByMeta.duplicate, true);
  assert.equal(dupByMeta.matchedOn, 'metaLeadId');
  assert.equal(dupByMeta.existingLead.name, 'Existing Amit');

  const dupByMobile = meta.findDuplicateCrmLead(existing, { metaLeadId: '777777', mobile: '9876543210' });
  assert.equal(dupByMobile.duplicate, true);
  assert.equal(dupByMobile.matchedOn, 'mobile');

  const ignoreDeleted = meta.findDuplicateCrmLead(existing, { metaLeadId: '900999999', mobile: '9111222333' });
  assert.equal(ignoreDeleted.duplicate, false);

  // 5. Secret redaction
  const redacted = meta.safeErrorMessage(
    new Error('Failed GET ?access_token=SECRET123&fields=id with Bearer TOKEN_XYZ and EAAABCDEFGHIJKLMNOPQRSTUVWX123')
  );
  assert.ok(!redacted.includes('SECRET123'));
  assert.ok(!redacted.includes('TOKEN_XYZ'));
  assert.ok(!redacted.includes('EAAABCDEFGHIJKLMNOPQRSTUVWX123'));
  assert.ok(redacted.includes('[REDACTED]'));

  // 6. Firestore rules deny-all protection for Meta Lead Ads server collections
  const rulesSrc = fs.readFileSync(path.join(ROOT, 'firebase/firestore.rules'), 'utf8');
  for (const col of ['metaLeadAccounts', 'metaLeadIdempotency', 'metaLeadEvents']) {
    assert.ok(rulesSrc.includes(`match /${col}/`), `Missing Firestore rule for ${col}`);
  }
  assert.ok(rulesSrc.includes('allow read, write: if false;'), 'Server-only Meta collections must deny client access');

  // 7. UI safety & script presence in index.html and admin/index.html
  const clientSrc = fs.readFileSync(path.join(ROOT, 'assets/js/meta-lead-ads.js'), 'utf8');
  const clientCodeOnly = clientSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.ok(!/innerHTML|outerHTML|document\.write/.test(clientCodeOnly), 'meta-lead-ads.js must use safe DOM APIs only');
  assert.ok(!/\b(alert|confirm|prompt)\s*\(/.test(clientCodeOnly), 'meta-lead-ads.js must not call native browser dialogs');
  assert.ok(!/localStorage|sessionStorage/.test(clientCodeOnly), 'meta-lead-ads.js must not store tokens in browser storage');

  for (const htmlRel of ['index.html', 'admin/index.html']) {
    const html = fs.readFileSync(path.join(ROOT, htmlRel), 'utf8');
    assert.ok(html.includes('id="metaLeadAdsCard"'), `${htmlRel} missing #metaLeadAdsCard`);
    assert.ok(html.includes('assets/js/meta-lead-ads.js'), `${htmlRel} missing meta-lead-ads.js script`);
  }

  // 8. Offline HTTP integration test against spawned server.js (preview mode, no Firebase creds)
  const port = await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });

  const testSecret = 'unit_test_meta_app_secret_2026';
  const testVerifyToken = 'unit_test_verify_token_2026';
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      META_APP_SECRET: testSecret,
      META_LEAD_ADS_VERIFY_TOKEN: testVerifyToken,
      FIREBASE_SERVICE_ACCOUNT_JSON: '',
      FIREBASE_SERVICE_ACCOUNT: '',
      GOOGLE_APPLICATION_CREDENTIALS: ''
    },
    stdio: 'ignore'
  });

  const signBody = (raw) =>
    `sha256=${crypto.createHmac('sha256', testSecret).update(raw).digest('hex')}`;

  try {
    // Wait for /api/health
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${baseUrl}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch (_) {}
      await new Promise((res) => setTimeout(res, 100));
    }
    assert.ok(ready, 'Test server did not become ready');

    // Static protection: server helper must not be downloadable
    const leakRes = await fetch(`${baseUrl}/server/meta-lead-ads.js`);
    assert.equal(leakRes.status, 404);

    // Auth boundaries
    for (const [method, url] of [
      ['GET', '/api/meta-leads/status'],
      ['POST', '/api/meta-leads/connect'],
      ['POST', '/api/meta-leads/sync'],
      ['POST', '/api/meta-leads/disconnect'],
      ['POST', '/api/admin/tenants/set-password']
    ]) {
      const res = await fetch(`${baseUrl}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({}) : undefined
      });
      assert.equal(res.status, 401, `${method} ${url} must require auth`);
    }

    // Webhook GET verification challenge
    const okCh = await fetch(`${baseUrl}/api/webhooks/meta-leads?hub.mode=subscribe&hub.verify_token=${testVerifyToken}&hub.challenge=CHAL123`);
    assert.equal(okCh.status, 200);
    assert.equal(await okCh.text(), 'CHAL123');

    const badTok = await fetch(`${baseUrl}/api/webhooks/meta-leads?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=CHAL123`);
    assert.equal(badTok.status, 403);

    const badParams = await fetch(`${baseUrl}/api/webhooks/meta-leads?hub.mode=unsubscribe`);
    assert.equal(badParams.status, 400);

    // Webhook POST invalid signature rejected
    const sampleFbPayload = JSON.stringify({
      object: 'page',
      entry: [{
        id: '100200300400',
        changes: [{
          field: 'leadgen',
          value: { leadgen_id: '700001', form_id: '800001', page_id: '100200300400', created_time: 1766560000 }
        }]
      }]
    });
    const badSig = await fetch(`${baseUrl}/api/webhooks/meta-leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': 'sha256=deadbeef' },
      body: sampleFbPayload
    });
    assert.equal(badSig.status, 401);

    // Webhook POST unsupported object rejected
    const waPayload = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    const badObj = await fetch(`${baseUrl}/api/webhooks/meta-leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': signBody(waPayload) },
      body: waPayload
    });
    assert.equal(badObj.status, 404);

    // Webhook POST valid signed Facebook & Instagram leadgen events
    const okFb = await fetch(`${baseUrl}/api/webhooks/meta-leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': signBody(sampleFbPayload) },
      body: sampleFbPayload
    });
    assert.equal(okFb.status, 200);
    const fbJson = await okFb.json();
    assert.equal(fbJson.ok, true);
    assert.equal(fbJson.previewAccepted, 1);
    assert.equal(fbJson.errors, 0);

    // Replay same leadgen webhook -> deduped
    const dupFb = await fetch(`${baseUrl}/api/webhooks/meta-leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': signBody(sampleFbPayload) },
      body: sampleFbPayload
    });
    assert.equal(dupFb.status, 200);
    const dupJson = await dupFb.json();
    assert.equal(dupJson.duplicates, 1);

    const sampleIgPayload = JSON.stringify({
      object: 'instagram',
      entry: [{
        id: '999888777',
        changes: [{
          field: 'leadgen',
          value: { leadgen_id: '700002', form_id: '800002', page_id: '999888777', created_time: 1766560100 }
        }]
      }]
    });
    const okIg = await fetch(`${baseUrl}/api/webhooks/meta-leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': signBody(sampleIgPayload) },
      body: sampleIgPayload
    });
    assert.equal(okIg.status, 200);
    const igJson = await okIg.json();
    assert.equal(igJson.ok, true);
    assert.equal(igJson.previewAccepted, 1);
    assert.equal(igJson.errors, 0);
  } finally {
    child.kill('SIGTERM');
    await new Promise((res) => child.once('exit', res));
  }
});


