# Heritage FinTech Core — Firebase Security Migration Guide

> **Important:** Is repo mein `/firebase/firestore.rules` aur `/firebase/storage.rules` **reference rules** hain. Ye automatically aapke live Firebase project (`heritage-crm-f179a`) par deploy nahi kiye gaye hain. Niche diye gaye steps staging (`heritage-crm-staging`) par pehle verify karke hi production par deploy karein.

## Step 1: Full Backup Lo
1. CRM mein login karke **🛡️ Backup Data** button dabao.
2. **AES-256 Encrypted Backup (`.hafenc.json`)** download karo aur ek safe passphrase set karo.
3. Optional: Firebase Console se Firestore scheduled export bhi le lo.

## Step 2: Firebase Authentication Enable Karo
1. Firebase Console → **Authentication → Sign-in method → Email/Password** enable karo.
2. Har tenant admin, staff user, aur IT superadmin ke liye Firebase Auth user create karo (ya Admin SDK script se migrate karo).
3. Har user ko **Custom Claims** assign karo (sirf server-side Admin SDK / Cloud Function se):
   - IT Superadmin: `{ "role": "superadmin" }`
   - Tenant Admin: `{ "role": "tenant_admin", "tenantId": "<tenant_doc_id>" }`
   - Staff User: `{ "role": "staff", "tenantId": "<tenant_doc_id>" }`

## Step 3: Client Login ko Firebase Auth se Link Karo
- `login-page.js` aur `app.js` mein `signInWithEmailAndPassword()` call add karo jab claims migrate ho jayein.
- Custom claims assign hone ke baad `passwordHash` / `salt` fields Firestore `tenants` aur `staffAccounts` se hata sakte ho.
- `payoutSecurity` doc IDs ko tenant ID encoding se match karo (`user_<tenantId>` — agar `tenantId` mein special chars hon to alphanumeric slug use karo).

## Step 4: Staging par Rules Test Karo
```bash
cd firebase
firebase use heritage-crm-staging
firebase deploy --only firestore:rules,storage:rules
```
Test checklist:
- Signed-out user: koi bhi `leads`, `tenants`, `staffAccounts`, `payoutSecurity`, ya `customer-documents/*` read/write na kar sake.
- Tenant A user: Tenant B ka data read/write na kar sake.
- Tenant Admin: apni `plan`, `status`, `expiryDate`, `features` change na kar sake.
- Storage upload: 15 MB se badi file ya unsupported MIME type (`.exe`, `.html`, `.js`) reject honi chahiye.
- Activity log: edit/delete deny hona chahiye (sirf append allowed).

## Step 5: Production Rollout
1. Staging 100% green hone ke baad:
```bash
cd firebase
firebase use heritage-crm-f179a
firebase deploy --only firestore:rules,storage:rules
```
2. Rollout ke turant baad login, lead create/edit, follow-up, disbursed hub, dealer statement, payout desk, aur document upload smoke-test karo.
3. Agar koi permission issue aaye to Firebase Console → **Rules → History** se instant rollback kar sakte ho.
