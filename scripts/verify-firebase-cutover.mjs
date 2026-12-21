/**
 * Verifies Heritage CRM Firebase security cutover files before deploying rules.
 * Usage: node scripts/verify-firebase-cutover.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const checks = [
  ['firebase/firebase.json', ['firestore.rules', 'storage.rules', '../functions']],
  ['firebase/firestore.rules', ['tenantSlug', 'allow read, write: if false;', 'lenderWebhookEvents', 'verifications']],
  ['firebase/storage.rules', ['tenantSlug', 'customer-documents/{tenantSlug}/{leadId}/{fileName}', '15 * 1024 * 1024', 'allow read, write: if false;']],
  ['functions/index.js', ['dailyFollowupReminder', 'sendWhatsAppMessage', 'setTenantUserClaims', 'lenderWebhookReceiver', 'onLeadDocumentUploaded']],
  ['docs/FIREBASE_SECURITY_MIGRATION_GUIDE.md', ['heritage-crm-staging', 'heritage-crm-f179a']]
];

let failed = false;
for (const [relPath, tokens] of checks) {
  const abs = path.resolve(relPath);
  if (!fs.existsSync(abs)) {
    console.error(`❌ Missing required cutover file: ${relPath}`);
    failed = true;
    continue;
  }
  const content = fs.readFileSync(abs, 'utf8');
  for (const token of tokens) {
    if (!content.includes(token)) {
      console.error(`❌ ${relPath} missing expected token: ${token}`);
      failed = true;
    }
  }
  console.log(`✅ Verified ${relPath}`);
}

if (failed) process.exit(1);
console.log('🎉 All Firebase cutover artifacts verified.');
