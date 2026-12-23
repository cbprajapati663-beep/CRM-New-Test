# WhatsApp Business App Coexistence — Staging Integration Patch Manifest

This package contains **only** the staging-first WhatsApp Business App Coexistence changes (Meta Embedded Signup v4, `whatsapp_business_app_onboarding`, raw-body `X-Hub-Signature-256` webhook, Spark-compatible Firestore REST persistence, idempotency, synced contacts/messages/echoes, and safe CRM-side unlink).

> **Staging-Preservation Guarantee:** This patch **excludes** all environment-specific files. Keep your existing `staging` branch versions of:
> - `assets/js/runtime-config.js`
> - `assets/js/app.js`
> - `assets/js/login-page.js`
> - `render.yaml`
> - `assets/js/staging/firebase-config.js`
> - `firebase/storage.rules`

No commit, push, publish, or deployment was performed when generating this manifest.

---

## 1. Archive Contents (`docs/whatsapp-coexistence-staging-bundle.tar.gz`)

**Direct drop-in new files** (safe to copy directly onto `staging`):
- `server/whatsapp-coexistence.js`
- `assets/js/whatsapp-coexistence.js`

**Merge-reference files** (under `merge-reference/` inside the archive — **diff and merge selectively** onto `staging`, do NOT blindly overwrite if `staging` has extra commits):
- `merge-reference/server.js`
- `merge-reference/assets/js/next-level.js`
- `merge-reference/index.html`
- `merge-reference/admin/index.html`
- `merge-reference/assets/css/upgrades.css`
- `merge-reference/.env.example`
- `merge-reference/package.json`
- `merge-reference/.github/workflows/crm-static-check.yml`
- `merge-reference/tests/crm-core.test.cjs`

**Merge-only Firestore rules snippet** (NOT a full replacement file):
- `docs/whatsapp-coexistence-firestore-rules.snippet` — paste these 6 `allow read, write: if false;` match blocks right before `match /{document=**}` inside `staging`'s existing `firebase/firestore.rules`.

---

## 2. File-by-File Change Summary

| Relative Path | Action on `staging` | Summary of Coexistence Changes |
| --- | --- | --- |
| `server/whatsapp-coexistence.js` | **Add (New)** | Meta Coexistence helper (blocked from public static serving): `verifyMetaWebhookSignature` (raw-body HMAC-SHA256 + `timingSafeEqual`), `verifyMetaWebhookChallenge`, AES-256-GCM `encryptToken`/`decryptToken`, `isTrustedMetaOrigin`, `exchangeMetaOAuthCode`, `triggerSmbAppSync` (`history`, `smb_app_state_sync` — never calls `/register`), payload normalizers (`messages`, `smb_message_echoes`, `history`, `smb_app_state_sync`, `account_update`), SHA-256 idempotency key builder, and Firestore REST encoder. |
| `assets/js/whatsapp-coexistence.js` | **Add (New)** | Meta Embedded Signup v4 frontend launcher (`featureType: 'whatsapp_business_app_onboarding'`, `sessionInfoVersion: '3'`). Lazy-loads Meta JS SDK, strictly checks `event.origin` on `postMessage`, buffers short-lived OAuth `code` in memory to avoid `FB.login`/`postMessage` race conditions, adds `refreshWhatsAppCoexistenceContacts()` and two-click iframe-safe `unlinkWhatsAppCoexistence()`, renders message/echo timeline via safe DOM APIs only. |
| `server.js` | **Merge** | Mounts `GET` (`Cache-Control: no-store`) & `POST /api/webhooks/whatsapp` with `express.raw({ type: 'application/json', limit: '10mb' })` **before** global `express.json({ limit: '64kb' })`, plus `400`/`413` body-parser error handling. Adds Firestore REST `firestoreCreateDocIfAbsent` (`?documentId=`) and `firestoreUpsertDoc`. Checks `tenantId` lookup **before** claiming idempotency keys. Adds fail-closed routes: `GET /api/whatsapp/coexistence/config`, `GET /status`, `POST /session`, `POST /exchange`, `POST /sync`, `GET /messages` (optional `?waId=`), `GET /contacts`, `POST /disconnect` (CRM-side token unlink only). Prefers per-tenant coexistence credentials on `/api/whatsapp/send` while preserving global env and `wa.me` fallbacks. Adds boolean-only coexistence flags to `/api/integrations/status` and startup mismatch warning for `FIREBASE_PROJECT_ID` vs service account `project_id`. |
| `assets/js/next-level.js` | **Merge** | Adds boolean-only `WA Coexistence` card to Automation Hub status grid and invokes `refreshStatus()`, `refreshMessages()`, and `refreshContacts()` inside `renderAutomationHub()`. **Preserve `staging`'s own storage bucket fallback line if modified on `staging`.** |
| `index.html` | **Merge** | Adds `#waCoexCard` (connect, sync, refresh, unlink, status, messages timeline, contacts list) inside `#view-automation`; adds `<script src="assets/js/whatsapp-coexistence.js?v=20261222-1">`; bumps `upgrades.css?v=20261222-1` and `next-level.js?v=20261222-1`. **Preserve any `staging`-only `<script>` or `<meta name="haf-api-base-url">` tags.** |
| `admin/index.html` | **Merge** | Exact mirror of the `#waCoexCard`, `<script>`, and cache-bust changes in `index.html`. **Preserve any `staging`-only tags.** |
| `assets/css/upgrades.css` | **Merge (append)** | Appends `.haf-wa-timeline`, `.haf-wa-msg-row` (`.inbound`/`.outbound`), `.haf-wa-msg-meta`, `.haf-wa-msg-body`. |
| `firebase/firestore.rules` | **Merge snippet only** | Insert the 6 `allow read, write: if false;` match blocks from `docs/whatsapp-coexistence-firestore-rules.snippet` right before `match /{document=**}`. Do not overwrite existing staging rules. |
| `.env.example` | **Merge (append)** | Appends blank env var names only: `META_APP_ID`, `META_APP_SECRET`, `META_EMBEDDED_SIGNUP_CONFIG_ID`, `META_WEBHOOK_VERIFY_TOKEN`, `META_TOKEN_ENCRYPTION_KEY`, `META_GRAPH_API_VERSION`. |
| `package.json` | **Merge** | Adds `node --check server/whatsapp-coexistence.js` and `node --check assets/js/whatsapp-coexistence.js` to `build` and `lint` scripts. |
| `.github/workflows/crm-static-check.yml` | **Merge** | Adds `node --check server/whatsapp-coexistence.js` and `node --check assets/js/whatsapp-coexistence.js` to the syntax step. |
| `tests/crm-core.test.cjs` | **Merge** | Adds HTML sync checks (`#waCoexCard`, `#waCoexTimeline`, `#waCoexContacts`), Firestore rules assertions, `/server/whatsapp-coexistence.js` `404` check, `401` auth checks on all coexistence endpoints, unit tests for crypto/signature/origin/normalization/encoder, and an offline ephemeral-key HTTP test covering `GET` challenge, raw-body `X-Hub-Signature-256`, malformed JSON `400`, replay idempotency dedupe, and secret non-leakage. |

---

## 3. Dependencies
- **Zero new npm packages added** (`package.json` dependencies stay unchanged: `express` + `@google/genai`).
- Uses only Node.js built-in `crypto` (RS256 JWT, HMAC-SHA256, AES-256-GCM, `timingSafeEqual`).
- **Firebase Spark (free) plan compatible:** No `firebase-admin`, no Cloud Functions, no Blaze billing.

---

## 4. Compatibility Status with Existing `staging` Branch
- **Verified in code:** All new Coexistence code (`server/whatsapp-coexistence.js`, `assets/js/whatsapp-coexistence.js`, and the new routes/UI) contains **zero hardcoded** references to `heritage-crm-f179a`, `heritage-crm-new-test-api.onrender.com`, or `firebase-admin`. It reads target Firebase project dynamically from `FIREBASE_SERVICE_ACCOUNT_JSON` / `FIREBASE_PROJECT_ID` on Render Staging.
- **Not directly readable from this container:** Because there is no `.git` repository or GitHub API connection inside this container, exact line-by-line context compatibility with your live GitHub `staging` branch **must** be verified via `git diff` after merging the `merge-reference/` hunks onto `staging` (specifically preserving any staging-only `<script>`/`<meta>` tags in `index.html`, `admin/index.html`, and any staging bucket fallback in `assets/js/next-level.js`).

---

## 5. Tests to Rerun After Merging onto `staging`
1. `npm run lint` *(verifies `node --check` on all 10 JS files including the 2 new coexistence modules)*
2. `npm run build`
3. `npm test` *(expects 9/9 passing locally without requiring real secrets; note: if `tests/crm-core.test.cjs` checks `runtime-config.js` assertions for prod URLs on `main`, adjust that single test assertion to match `staging`'s Render URL `https://heritage-crm-staging-api.onrender.com`)*
4. `npm run verify:firebase`
5. Static inline handler & duplicate-ID check matching `.github/workflows/crm-static-check.yml`
6. After committing **only to `staging`**: manually run `.github/workflows/firebase-staging-deploy.yml` to deploy the merged `firebase/firestore.rules` to `heritage-crm-staging`.
7. On **Render Staging** (`heritage-crm-staging-api.onrender.com`): configure `META_APP_ID`, `META_APP_SECRET`, `META_EMBEDDED_SIGNUP_CONFIG_ID`, `META_WEBHOOK_VERIFY_TOKEN`, `META_TOKEN_ENCRYPTION_KEY`, and `META_GRAPH_API_VERSION`, then verify Meta webhook callback and live onboarding.
