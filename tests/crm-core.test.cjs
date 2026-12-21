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

  // Runtime config served; render.yaml blocked
  const rcRes = await fetch(`${base}/assets/js/runtime-config.js`);
  assert.equal(rcRes.status, 200);
  const renderYamlRes = await fetch(`${base}/render.yaml`);
  assert.equal(renderYamlRes.status, 404);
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
});
