# Heritage Auto Finance CRM — GitHub Pages + Render Backend Integration Audit

**Repository:** `cbprajapati663-beep/CRM-New-Test`  
**Frontend:** GitHub Pages (`https://crm.heritageautofinance.in` / `https://cbprajapati663-beep.github.io`)  
**Backend API (Render):** `https://heritage-crm-new-test-api.onrender.com`  
**Firebase Production:** `heritage-crm-f179a` (Spark / Free Plan — NO Blaze billing)  
**Firebase Staging:** `heritage-crm-staging` (Spark / Free Plan)

---

## 1. Complete Integration Audit

### A. Legacy Function Reference Check
| Symbol / Dependency | Found in Repository? | Notes |
|---|---|---|
| `authenticateLegacyCrmUser` | **Removed from `functions/index.js`** | Re-introduced in an external snapshot of `functions/index.js`; removed during conflict resolution. Zero frontend references exist. |
| `authenticateItMaster` | **Removed from `functions/index.js`** | Re-introduced in an external snapshot of `functions/index.js`; removed during conflict resolution. Handled by Render `POST /api/admin/login` (scrypt + timing-safe compare). |
| `httpsCallable` / `firebase.functions()` | **Not found (0 matches)** | `firebase-functions-compat.js` re-added in an external snapshot of `index.html` was removed so `index.html` matches `admin/index.html`. |
| `functions/index.js` | **Present (reference only, Blaze-only)** | Defines 5 Cloud Functions v2 exports (no auth callables). **Must NOT be deployed on Spark plan.** Replaced by Render Node.js backend endpoints (`/api/*`). |

### B. Live Render Backend Probe (Before Redeploying Updated Code)
| Endpoint | Result on Live Render | Observation |
|---|---|---|
| `GET /api/health` | `200 OK` (`{"ok":true,"uptime":204}`) | Render service is live and running the older `server.js` build. |
| `GET /api/integrations/status` | `200 OK` | All optional integration flags currently `false`; `adminConfigured: false`. |
| `GET /api/admin/status` | `200 OK` (`configured:false, envManaged:false`) | `ADMIN_MASTER_PASSWORD` not yet set on Render. |
| `GET /api/auth/status` | `404 API endpoint not found.` | Confirms updated Spark-compatible `server.js` has **not** yet been deployed to Render. |
| `GET /api/health` with `Origin: https://crm.heritageautofinance.in` | `403 Cross-origin request rejected.` | **Root blocker:** deployed Render build still rejects cross-origin requests. **Fixed locally in `server.js` — requires GitHub push + Render redeploy.** |

### C. Frontend → Backend API Mapping
| Frontend Caller | Route | Backend Handler | Auth Requirement | Status |
|---|---|---|---|---|
| `assets/js/app.js` | `GET /api/admin/status` | `server.js` | Public (booleans only) | Connected via `hafApiFetch` |
| `assets/js/app.js` | `POST /api/admin/setup` | `server.js` | First-run only (locked once configured) | Connected via `hafApiFetch` |
| `assets/js/app.js` | `POST /api/admin/login` | `server.js` | Password (`scrypt` / env secret) | Connected via `hafApiFetch` |
| `assets/js/app.js` | `POST /api/admin/change-password` | `server.js` | Admin Bearer token | Connected via `hafApiFetch` |
| `assets/js/app.js` | `POST /api/admin/reset` | `server.js` | Requires `ADMIN_RESET_PHONE` env secret | Connected via `hafApiFetch` |
| `assets/js/app.js` | `POST /api/admin/logout` | `server.js` | Bearer token (optional) | Connected via `hafApiUrl` |
| `assets/js/app.js`, `assets/js/login-page.js` | `POST /api/auth/login` | `server.js` | PBKDF2-SHA256 (120k) or legacy plaintext via Firestore REST | New Spark-compatible route |
| `assets/js/app.js` | `GET /api/auth/status` | `server.js` | Public (booleans only) | New Spark-compatible route |
| `assets/js/app.js` | `GET /api/auth/session` | `server.js` | Any valid Bearer token | New Spark-compatible route |
| `assets/js/app.js` | `POST /api/auth/change-password` | `server.js` | Authenticated tenant/staff Bearer token | New Spark-compatible route |
| `assets/js/app.js` | `POST /api/auth/logout` | `server.js` | Bearer token (optional) | New Spark-compatible route |
| `assets/js/app.js` (API helper) | `POST /api/auth/verify-tenant-access` | `server.js` | Any valid Bearer token | New Spark-compatible route |
| `assets/js/next-level.js` | `GET /api/integrations/status` | `server.js` | Public (booleans only) | Connected via `hafApiFetch` |
| `assets/js/next-level.js` | `POST /api/ocr/verify-document` | `server.js` | Session token (when SA configured) + rate limit | Needs `GEMINI_API_KEY` |
| `assets/js/next-level.js` | `POST /api/whatsapp/send` | `server.js` | Session token (when SA configured) + rate limit | Needs Meta WhatsApp secrets (returns `wa.me` fallback) |
| `assets/js/next-level.js` | `POST /api/automation/daily-digest` | `server.js` | Admin / Tenant Admin Bearer token OR `X-Cron-Secret` | Working (`preview` client-side; server dispatch with auth) |
| `assets/js/next-level.js` | `GET /api/webhooks/events` | `server.js` | Admin (all) or Tenant Admin (own `tenantId` only) | Working (in-memory ring buffer) |
| External Lender | `POST /api/webhooks/lender-status` | `server.js` | Timing-safe HMAC-SHA256 `X-Webhook-Signature` | Needs `LENDER_WEBHOOK_SECRET` |
| `assets/js/next-level.js` | `POST /api/cibil/eligibility-check` | `server.js` | Rate-limited / public calculator | **Working** (`source: internal-prescreen`) |

---

## 2. Broken / Incomplete Dependencies Identified
1. **Cross-Origin Block (`403`) on Render:** Live `server.js` rejected `Origin: https://crm.heritageautofinance.in` and did not handle `OPTIONS` preflight requests. **Fixed in `server.js`.**
2. **Relative `/api/*` paths on GitHub Pages:** Requests hit `https://crm.heritageautofinance.in/api/...` (`404`) instead of Render. **Fixed via `assets/js/runtime-config.js`.**
3. **Missing Spark-Compatible Tenant/Staff Server Auth:** Only IT Admin used Render backend; tenant/staff logins had no server route and no Firebase Custom Token minting (causing `storage/unauthorized` on Firebase Storage uploads). **Implemented in `server.js` using zero-dependency Node `crypto` + Firestore REST API.**
4. **Firestore Rule Document ID Lockout Risk:** `firebase/firestore.rules` previously matched `tenants/{tenantId}` strictly on document ID instead of allowing `resource.data.tenantId` too. **Fixed in `firebase/firestore.rules`.**
5. **Webhook Tenant Isolation Leak Risk:** `GET /api/webhooks/events` must never expose untagged events to non-superadmin tenants. **Fixed (`ev.tenantId && ev.tenantId.toLowerCase() === s.tenantId`).**
6. **Blaze-Only Cloud Functions (`functions/index.js`):** Not usable on Spark plan; left un-deployed intentionally.
7. **Admin route check regex:** `/^\/admin\/?$/` missed `/admin/index.html`. **Updated to `/^\/admin(\/index\.html)?\/?$/`.**

---

## 3. Exact Files Created / Updated
- **Created:**
  - `assets/js/runtime-config.js` (environment-safe API base URL routing + in-memory Bearer token helper)
  - `render.yaml` (free-tier Render Blueprint reference)
  - `docs/RENDER_INTEGRATION_AUDIT.md` (this report)
- **Updated:**
  - `server.js` (allowlisted CORS + `OPTIONS` preflight, zero-dependency Spark-compatible Firebase REST/Custom Token auth, `/api/auth/*`, tenant isolation on webhook events & daily digest, protected OCR/WhatsApp routes)
  - `assets/js/app.js` (routed `/api/*` calls via `hafApiFetch`/`hafApiUrl`, integrated `POST /api/auth/login` + `signInWithCustomToken` + safe legacy fallback, server-side password change, logout cleanup, `401` handler)
  - `assets/js/next-level.js` (routed all 6 `/api/*` calls via `hafApiFetch`, added Render Backend & Spark Auth status cards)
  - `assets/js/login-page.js` (integrated `POST /api/auth/login` + `signInWithCustomToken` + legacy fallback)
  - `index.html` & `admin/index.html` (loaded `runtime-config.js`, bumped `?v=` cache-busting strings, fixed `/admin/index.html` route check; kept strictly in sync)
  - `pages/login.html` (loaded `firebase-auth-compat.js` + `runtime-config.js`)
  - `firebase/firestore.rules` (safe `tenantDocId` OR `resource.data.tenantId` matching)
  - `.env.example` (documented `ALLOWED_ORIGINS`, `FIREBASE_SERVICE_ACCOUNT_JSON`, `FIREBASE_PROJECT_ID`)
  - `package.json` (added `assets/js/runtime-config.js` to `build`/`lint` scripts)
  - `tests/crm-core.test.cjs` (added CORS, preflight, `/api/auth/*`, and `runtime-config.js` tests)

---

## 4. Spark-Compatible Architecture (Zero Blaze / Zero Cloud Functions)
- **GitHub Pages** serves static HTML/CSS/JS (unchanged custom domain `crm.heritageautofinance.in`).
- **`assets/js/runtime-config.js`** routes `/api/*` automatically to `https://heritage-crm-new-test-api.onrender.com` on GitHub Pages and to same-origin on localhost / preview hosts.
- **Render Web Service (Free Node tier)** runs `server.js`:
  - Uses Node built-in `crypto` (RS256 JWT) to call Google OAuth2 + Firestore REST API and mint **Firebase Custom Auth Tokens** (`{ role, tenantId, tenantSlug }`) **without** `firebase-admin`, **without** Cloud Functions, and **without** Blaze billing.
  - Verifies **both** existing PBKDF2-SHA256 (120,000 iterations) hashes **and** legacy plaintext passwords server-side with timing-safe comparison — **zero production data modification required**.
  - Issues in-memory revocable Bearer session tokens (30 min max, 5 min idle timeout).
  - Never returns `password`, `passwordHash`, or `salt` to the browser.
  - Keeps Firebase Auth custom token sign-in ready so `firebase/storage.rules` and `firebase/firestore.rules` work seamlessly on Spark plan.
- **Graceful Transition:** Until `FIREBASE_SERVICE_ACCOUNT_JSON` is added on Render, `POST /api/auth/login` returns `503 SERVER_AUTH_NOT_CONFIGURED` and the frontend safely preserves legacy Firestore login (zero lockout). Any `401`/`403`/`429` rejection **never** falls back.

---

## 5. Test Results (Actually Executed)
| Test | Result | Evidence |
|---|---|---|
| Syntax / Build / Lint (`npm run build`, `npm run lint`) | **PASS** | All 8 JS files passed `node --check`. |
| Firebase cutover reference check (`verify-firebase-cutover.mjs`) | **PASS** | All 5 files verified. |
| `index.html` vs `admin/index.html` sync diff | **PASS** | Only `<base href="/">` and `styles.css?v=` differ. |
| Automated unit + live security tests (`tests/crm-core.test.cjs`) | **PASS (7/7)** | Encrypted backup, WhatsApp norm, Amortization, HTML integrity (no duplicate IDs), Rules check, Live headers/CORS/preflight/`401`/`403`/`404`/`503`, `runtime-config.js` routing. |
| PBKDF2-SHA256 parity (Node `crypto` vs browser WebCrypto) | **PASS** | Identical 256-bit hex output for 120,000 iterations. |
| Ephemeral server auth lifecycle (`PORT=3099` with test secrets) | **PASS** | Admin login wrong (`401`), ok (`200`), `/api/auth/session` (`200`), `/api/auth/verify-tenant-access` (`200`), webhook bad sig (`401`), valid HMAC sig (`200`), digest cron (`200`), allowed CORS (`200` + header), evil CORS (`403`), logout (`200`), post-logout session (`401`). |
| Secret-literal scan on modified/created files | **PASS** | No hardcoded private keys or API secrets found. |
| Live Render CORS check (current deployed build) | **FAIL (Expected before redeploy)** | Live Render still runs the older `server.js` build returning `403` for `Origin: https://crm.heritageautofinance.in`. Will turn **PASS** once updated code is pushed & deployed to Render. |
| Live Tenant/Staff login via Firestore REST (`FIREBASE_SERVICE_ACCOUNT_JSON`) | **NOT TESTED (Blocked by missing secret)** | Requires setting `FIREBASE_SERVICE_ACCOUNT_JSON` on Render (staging first). |
| Live Lead CRUD, Customer Records & Document Upload against `heritage-crm-staging` | **NOT TESTED (External Firebase)** | Requires authenticated test user + deployed rules on `heritage-crm-staging`. |
| Live Gemini OCR / Meta WhatsApp Cloud / Lender Webhook | **NOT TESTED (External credentials unset)** | Endpoints correctly return `503` until secrets are set on Render. |

---

## 6. Deployment Instructions

### Step 1: Sync & Push to GitHub
> Note: This AI Studio container has no `.git` repository, so changes could not be committed automatically here. Push/sync these updated files to `cbprajapati663-beep/CRM-New-Test` via AI Studio GitHub sync or git CLI.

### Step 2: Configure Render Environment Variables (`heritage-crm-new-test-api`)
Go to **Render Dashboard → Service → Environment** and set:
- `ALLOWED_ORIGINS` = `https://crm.heritageautofinance.in,https://cbprajapati663-beep.github.io`
- `FIREBASE_PROJECT_ID` = `heritage-crm-staging` *(test on staging first; switch to `heritage-crm-f179a` after verification)*
- `ADMIN_MASTER_PASSWORD` = `<strong unique password>`
- `ADMIN_RESET_PHONE` = `<optional 10-digit admin reset number>`
- `FIREBASE_SERVICE_ACCOUNT_JSON` = `<single-line JSON from Firebase Console → Project Settings → Service accounts → Generate new private key>` *(Spark/free plan compatible! Never commit this JSON to GitHub.)*
- Optional secrets:
  - `GEMINI_API_KEY`
  - `WHATSAPP_ACCESS_TOKEN`
  - `WHATSAPP_PHONE_NUMBER_ID`
  - `LENDER_WEBHOOK_SECRET`
  - `AUTOMATION_CRON_SECRET`
  - `CIBIL_API_KEY`

Then **Manual Deploy / Redeploy** on Render.

### Step 3: Verify Render + GitHub Pages Connection
```bash
curl -i -H "Origin: https://crm.heritageautofinance.in" https://heritage-crm-new-test-api.onrender.com/api/health
```
Confirm HTTP `200` and `access-control-allow-origin: https://crm.heritageautofinance.in`.

### Step 4: Daily 9 AM IST Digest (Free / Spark Compatible)
Do **not** deploy Firebase Cloud Functions. Instead use either:
- Render free cron / GitHub Actions scheduled workflow (`cron: '30 3 * * *'` UTC = 9:00 AM IST) calling `POST https://heritage-crm-new-test-api.onrender.com/api/automation/daily-digest` with header `X-Cron-Secret: <AUTOMATION_CRON_SECRET>`.

---

## 7. Integrations & Credentials Matrix
| Integration | Works Without Secret? | Required Credential | Free vs Paid |
|---|---|---|---|
| CIBIL Pre-Screen Scorecard | **Yes** (`internal-prescreen`) | Optional `CIBIL_API_KEY` (partner bureau) | Free scorecard; live bureau is paid partner |
| Admin Master Auth | **Yes** (first-run UI claim) | `ADMIN_MASTER_PASSWORD` (recommended) | Free |
| Tenant & Staff Server Auth + Storage Custom Token | Legacy fallback works | `FIREBASE_SERVICE_ACCOUNT_JSON` | **Free (Spark plan)** |
| Daily Digest Preview & Manual Run | **Yes** | `AUTOMATION_CRON_SECRET` for scheduled cron | **Free** |
| Document OCR Verification | Returns honest `503` | `GEMINI_API_KEY` | External API quota / billing |
| WhatsApp Business Cloud API | Returns `503` + free `wa.me` link | `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | Meta Business Cloud (free tier / per-conversation rates) |
| Signed Lender Status Webhooks | Returns honest `503` | `LENDER_WEBHOOK_SECRET` | **Free** |

---

## 8. Safe Staging → Production Rollout Plan
1. **Backup First:** Download an AES-256 encrypted backup (`.hafenc.json`) from CRM + optional Firestore console export.
2. **Deploy Updated Code to Render & GitHub Pages:** Verify CORS header + `/api/health` + `/api/auth/status` return `200`.
3. **Test on Staging (`heritage-crm-staging`):**
   - Set `FIREBASE_PROJECT_ID=heritage-crm-staging` and staging service account JSON on Render.
   - Verify Tenant login, Staff login, password change, lead CRUD, document upload (confirm `firebase.auth().currentUser` is signed in via Custom Token — no `storage/unauthorized`).
   - Deploy `firebase/firestore.rules` and `firebase/storage.rules` to **`heritage-crm-staging` only**.
   - Test cross-tenant denial (Tenant A cannot access Tenant B).
4. **Production Cutover (`heritage-crm-f179a`):**
   - Switch Render `FIREBASE_PROJECT_ID=heritage-crm-f179a` and production service account JSON.
   - Smoke-test IT Admin, Tenant Admin, Staff login, Lead create/edit, and Document upload **before** deploying tightened rules.
   - Once `serverAuthReady: true` is confirmed with real logins, deploy `firebase/firestore.rules` and `firebase/storage.rules` to `heritage-crm-f179a` (instant rollback available in Firebase Console → Rules → History).
5. **Post-Cutover Cleanup (Optional):** After all users confirm login works via Render + Custom Token, legacy plaintext `password` fields can be removed using normal password rotation.
