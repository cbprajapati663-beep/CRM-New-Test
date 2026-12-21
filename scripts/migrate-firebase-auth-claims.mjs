/**
 * Heritage FinTech Core — One-time Firebase Auth Custom Claims Migration Script
 *
 * Usage (requires GOOGLE_APPLICATION_CREDENTIALS pointing to a service account JSON):
 *   node scripts/migrate-firebase-auth-claims.mjs --dry-run
 *   node scripts/migrate-firebase-auth-claims.mjs --apply --project heritage-crm-staging
 *
 * Safety: accounts without a real email are reported and skipped. No synthetic
 * login identities are created. Run --dry-run first and review the report.
 */

import admin from 'firebase-admin';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const projectIdx = args.indexOf('--project');
const projectId = projectIdx !== -1 ? args[projectIdx + 1] : undefined;

function toSlug(value) {
  return String(value || 'unknown').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 80);
}

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  console.log('Dry run only: GOOGLE_APPLICATION_CREDENTIALS is not set.');
  console.log('Export your Firebase service account JSON path first, then re-run with --apply.');
  process.exit(0);
}

admin.initializeApp(projectId ? { projectId } : undefined);
const db = admin.firestore();
const auth = admin.auth();

async function run() {
  const tenantSnap = await db.collection('tenants').get();
  console.log(`Found ${tenantSnap.size} tenant document(s). Mode: ${apply ? 'APPLY' : 'DRY-RUN'}`);

  for (const doc of tenantSnap.docs) {
    const t = doc.data() || {};
    const tenantId = doc.id;
    const tenantSlug = toSlug(t.loginId || t.tenantId || tenantId);
    const email = String(t.email || '').trim().toLowerCase();
    const claims = { role: 'tenant_admin', tenantId, tenantSlug };

    console.log(`- Tenant ${tenantId} -> realEmailPresent=${Boolean(email)} claims=${JSON.stringify(claims)}`);
    if (!email) {
      console.warn(`  SKIP: tenant ${tenantId} has no real email; manual account mapping required.`);
      continue;
    }
    if (!apply) continue;

    let user;
    try {
      user = await auth.getUserByEmail(email);
    } catch (err) {
      if (err.code !== 'auth/user-not-found') throw err;
      user = await auth.createUser({ email, displayName: t.agencyName || tenantId });
    }
    await auth.setCustomUserClaims(user.uid, claims);
    await doc.ref.update({ authUid: user.uid, tenantSlug });
  }

  const staffSnap = await db.collection('staffAccounts').get();
  console.log(`Found ${staffSnap.size} staffAccount document(s).`);
  for (const doc of staffSnap.docs) {
    const s = doc.data() || {};
    const tenantId = String(s.tenantId || '').trim();
    if (!tenantId) continue;
    const tenantSlug = toSlug(tenantId);
    const email = String(s.email || '').trim().toLowerCase();
    const claims = { role: 'staff', tenantId, tenantSlug };
    console.log(`- Staff ${doc.id} -> realEmailPresent=${Boolean(email)} claims=${JSON.stringify(claims)}`);
    if (!email) {
      console.warn(`  SKIP: staff account ${doc.id} has no real email; manual account mapping required.`);
      continue;
    }
    if (!apply) continue;

    let user;
    try {
      user = await auth.getUserByEmail(email);
    } catch (err) {
      if (err.code !== 'auth/user-not-found') throw err;
      user = await auth.createUser({ email, displayName: s.name || s.loginId || doc.id });
    }
    await auth.setCustomUserClaims(user.uid, claims);
    await doc.ref.update({ authUid: user.uid, tenantSlug });
  }

  console.log(apply ? '✅ Migration applied successfully.' : 'Dry-run complete. Re-run with --apply to write claims.');
}

run().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
