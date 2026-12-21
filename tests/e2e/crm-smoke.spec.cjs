// @ts-check
const { test, expect } = require('@playwright/test');

test.describe('Heritage FinTech Core — Smoke E2E', () => {
  test('Client portal renders login screen cleanly with zero page errors', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await expect(page).toHaveTitle(/Heritage FinTech Core/i);
    await expect(page.locator('#authOverlay')).toBeVisible();
    await expect(page.locator('#loginPassword')).toBeVisible();
    await expect(page.locator('#btnOpenDocuments')).toBeAttached();
    await expect(page.locator('#tabAnalytics')).toBeAttached();
    await expect(page.locator('#tabAutomation')).toBeAttached();
    await expect(page.locator('#backupRestoreModal')).toBeAttached();
    await expect(page.locator('#messageTemplatesModal')).toBeAttached();

    expect(errors).toEqual([]);
  });

  test('Admin route exposes IT Admin Master login & first-run setup safely', async ({ page }) => {
    await page.goto('/admin/');
    await expect(page.locator('#btnAuthAdmin')).toBeVisible();
    await expect(page.locator('#btnAuthClient')).toBeHidden();
    await expect(page.locator('#loginPassword')).toBeVisible();
  });

  test('Backend health, integration status, and CIBIL pre-screen API respond cleanly', async ({ request }) => {
    const health = await request.get('/api/health');
    expect(health.status()).toBe(200);
    expect((await health.json()).ok).toBe(true);

    const status = await request.get('/api/integrations/status');
    expect(status.status()).toBe(200);
    const sJson = await status.json();
    expect(typeof sJson.geminiOcrConfigured).toBe('boolean');
    expect(typeof sJson.whatsappCloudConfigured).toBe('boolean');

    const cibil = await request.post('/api/cibil/eligibility-check', {
      data: {
        creditScore: 765,
        monthlyIncome: 80000,
        existingEmi: 5000,
        requestedLoan: 500000,
        vehicleValue: 700000,
        tenureMonths: 60,
        annualRate: 10,
        docsCompleted: 6
      }
    });
    expect(cibil.status()).toBe(200);
    const cJson = await cibil.json();
    expect(cJson.tier).toBe('Prime');
    expect(cJson.source).toBe('internal-prescreen');
  });

  test('Private server and rules files remain blocked from HTTP access', async ({ request }) => {
    for (const urlPath of ['/server.js', '/package.json', '/.env.example', '/firebase/storage.rules', '/functions/index.js']) {
      const res = await request.get(urlPath);
      expect(res.status()).toBe(404);
    }
  });
});
