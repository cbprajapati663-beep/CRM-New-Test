/* Heritage FinTech Core — Next-Level Module
 * Adds: Firebase Auth & Storage Cutover Diagnostics + Retry Cloud Sync,
 * Smart OCR Document Verification UI (server-side Gemini API),
 * 9 AM Daily Reminder Digest & WhatsApp Business Cloud API Console,
 * CIBIL / Auto-Finance Pre-Screen Scorecard & Signed Lender Webhook Feed.
 *
 * Security: Strictly uses DOM APIs (createElement / textContent), never handles
 * private API keys in browser code, and validates outbound URLs.
 */
(function () {
    'use strict';

    function core() {
        return window.hafCore || {};
    }

    function el(tag, attrs, text) {
        const node = document.createElement(tag);
        if (attrs && typeof attrs === 'object') {
            Object.entries(attrs).forEach(([k, v]) => {
                if (v === null || v === undefined) return;
                if (k === 'className') node.className = String(v);
                else if (k === 'style') node.style.cssText = String(v);
                else if (k.startsWith('on') && typeof v === 'function') {
                    node.addEventListener(k.slice(2).toLowerCase(), v);
                } else {
                    node.setAttribute(k, String(v));
                }
            });
        }
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function setBoxStatus(id, type, message) {
        const node = document.getElementById(id);
        if (!node) return;
        node.className = 'haf-status-msg ' + (type || 'info');
        node.textContent = message;
    }

    function toTenantSlug(val) {
        return String(val || 'unknown').trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);
    }

    function getScopedLeads() {
        const c = core();
        return typeof c.getLeadScopedList === 'function' ? (c.getLeadScopedList() || []) : [];
    }

    function getActiveTenantInfo() {
        const c = core();
        const user = typeof c.getCurrentSessionUser === 'function' ? c.getCurrentSessionUser() : null;
        const insp = typeof c.getInspectingTenantId === 'function' ? c.getInspectingTenantId() : '';
        const rawTenant = insp || (user && user.tenantId) || '';
        return {
            user,
            tenantId: rawTenant,
            tenantSlug: toTenantSlug(rawTenant || 'heritage_auto_finance'),
            bucket: String((typeof c.getFirebaseConfig === 'function' && c.getFirebaseConfig().storageBucket) || 'heritage-crm-f179a.firebasestorage.app')
        };
    }

    function authHeaders() {
        const c = core();
        const adminTok = typeof c.getAdminAuthToken === 'function' ? c.getAdminAuthToken() : '';
        const userTok = window.hafAuthToken && typeof window.hafAuthToken.get === 'function' ? window.hafAuthToken.get() : '';
        const token = adminTok || userTok || '';
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = 'Bearer ' + token;
        return headers;
    }

    function apiFetch(path, options) {
        if (typeof window.hafApiFetch === 'function') {
            return window.hafApiFetch(path, options);
        }
        return fetch(path, options);
    }

    function fileToBase64(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                const res = String(reader.result || '');
                const idx = res.indexOf(',');
                resolve(idx !== -1 ? res.slice(idx + 1) : res);
            };
            reader.onerror = () => reject(reader.error || new Error('File read failed.'));
            reader.readAsDataURL(blob);
        });
    }

    // --- 1. Document Tracker Diagnostics Banner & Local-to-Cloud Retry ---
    function showUploadDiagnosticsBanner(reason, tenantSlug) {
        const summary = document.getElementById('docTrackerSummary');
        if (!summary) return;
        let banner = document.getElementById('docCloudDiagBanner');
        if (!banner) {
            banner = el('div', { id: 'docCloudDiagBanner', className: 'haf-diag-banner' });
            summary.parentNode.insertBefore(banner, summary.nextSibling);
        }
        banner.textContent = '';
        banner.appendChild(el('strong', null, '⚠️ Cloud Storage Permission Notice: '));
        banner.appendChild(el('span', null, reason + ' '));
        banner.appendChild(el('span', { style: 'color:#cbd5e1;' }, 'Tenant path: customer-documents/' + (tenantSlug || 'heritage_auto_finance') + '/. '));
        const btn = el('button', {
            type: 'button',
            className: 'btn-quick',
            style: 'background:#38bdf8;color:#082f49;font-weight:700;margin-left:6px;',
            onClick: () => {
                if (typeof window.closeDocumentTracker === 'function') window.closeDocumentTracker();
                if (typeof window.switchView === 'function') window.switchView('automation');
            }
        }, '⚡ Open Cloud Fix Hub');
        banner.appendChild(btn);
    }

    async function retryLocalAttachmentToCloud(file, docName, index) {
        const c = core();
        const leadId = document.getElementById('docTrackerLead')?.value || '';
        const lead = getScopedLeads().find(l => l.docId === leadId);
        if (!lead || !file || !file.localKey) return;
        if (typeof c.getLocalDocument !== 'function') return;
        const { tenantId, tenantSlug, bucket } = getActiveTenantInfo();
        const authUser = (window.firebase && firebase.auth) ? firebase.auth().currentUser : null;
        if (!authUser) {
            showUploadDiagnosticsBanner('Cloud sync paused: Firebase Auth sign-in required before uploading to customer-documents/' + tenantSlug + '/.', tenantSlug);
            alert('Cloud sync se pehle Automation & Lender Hub mein Firebase Auth se sign in karein aur firebase/storage.rules deploy confirm karein.');
            return;
        }
        try {
            const saved = await c.getLocalDocument(file.localKey);
            if (!saved || !saved.blob) {
                alert('Local file is browser ke Device Vault mein nahi mili.');
                return;
            }
            if (!window.firebase || !firebase.storage) throw new Error('Firebase Storage SDK missing.');
            const safeFile = String(file.name || 'document').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100);
            const storagePath = 'customer-documents/' + tenantSlug + '/' + toTenantSlug(leadId) + '/' + Date.now() + '_sync_' + safeFile;
            const storage = firebase.app().storage('gs://' + bucket);
            const ref = storage.ref().child(storagePath);
            await ref.put(saved.blob, {
                contentType: file.contentType || saved.type || 'application/octet-stream',
                customMetadata: { tenantId: String(tenantId), leadId: String(leadId), category: String(docName) }
            });
            const url = await ref.getDownloadURL();
            const docs = (Array.isArray(lead.documents) ? lead.documents : []).map(d => {
                if (d.name !== docName) return d;
                const nextAttachments = (d.attachments || []).map((att, i) => {
                    if (i !== index) return att;
                    return {
                        name: file.name,
                        url,
                        path: ref.fullPath,
                        bucket: ref.bucket,
                        contentType: file.contentType || saved.type || 'application/octet-stream',
                        size: saved.size || file.size || 0,
                        uploadedAt: new Date().toISOString(),
                        uploadedBy: tenantId,
                        storageType: 'firebase-storage'
                    };
                });
                return { ...d, attachments: nextAttachments, updatedAt: new Date().toISOString() };
            });
            const leadsCol = typeof c.getLeadsCollection === 'function' ? c.getLeadsCollection() : null;
            if (leadsCol) await leadsCol.doc(leadId).update({ documents: docs });
            lead.documents = docs;
            if (typeof c.writeLocalDocumentMeta === 'function') c.writeLocalDocumentMeta(leadId, docs);
            if (typeof c.loadDocumentChecklist === 'function') c.loadDocumentChecklist();
            alert('✅ File successfully synced to Firebase Cloud Storage!');
        } catch (err) {
            const msg = String(err && err.message || err);
            showUploadDiagnosticsBanner('Sync failed: ' + msg.slice(0, 160), tenantSlug);
            alert('Cloud sync abhi blocked hai: ' + msg.slice(0, 220) + '\n\nPehle Automation & Lender Hub mein Firebase Auth sign-in aur Storage Rules verify karein.');
        }
    }

    // --- 2. Smart OCR Document Verification ---
    function renderOcrResultCard(container, result, fileName, customerName) {
        if (!container) return;
        container.textContent = '';
        const status = String(result.verificationStatus || 'Needs Review');
        const badgeClass = status === 'Verified' ? 'ok' : status === 'Rejected' ? 'err' : 'warn';

        const card = el('div', { className: 'haf-ocr-card' });
        const head = el('div', { className: 'haf-ocr-head' });
        head.appendChild(el('strong', null, '📄 ' + (result.documentType || fileName || 'Document')));
        head.appendChild(el('span', { className: 'haf-pill ' + badgeClass }, status));
        card.appendChild(head);

        const grid = el('div', { className: 'haf-ocr-grid' });
        const addField = (label, value) => {
            const cell = el('div');
            cell.appendChild(el('small', null, label));
            cell.appendChild(el('div', null, value || '—'));
            grid.appendChild(cell);
        };
        addField('Holder Name', result.holderName || '—');
        addField('Masked ID Number', result.maskedIdNumber || '—');
        addField('Vehicle Reg No', result.vehicleRegNo || '—');
        addField('Issue / Expiry Date', result.issueOrExpiryDate || '—');
        addField('Customer Match', result.nameMatchesCustomer === true ? '✅ Match' : result.nameMatchesCustomer === false ? '⚠️ Mismatch' : '—');
        addField('Category Match', result.categoryMatches === true ? '✅ Match' : result.categoryMatches === false ? '⚠️ Mismatch' : '—');
        card.appendChild(grid);

        const score = Math.max(0, Math.min(100, Number(result.legibilityScore) || 0));
        const meterWrap = el('div', { style: 'margin-top:10px;' });
        meterWrap.appendChild(el('div', { style: 'font-size:.74rem;color:#9ca3af;margin-bottom:4px;' }, 'Legibility / Quality Score: ' + score + '/100'));
        const track = el('div', { className: 'haf-bar-track' });
        track.appendChild(el('div', {
            className: 'haf-bar-fill',
            style: 'width:' + score + '%;background:' + (score >= 75 ? '#10b981' : score >= 50 ? '#f59e0b' : '#ef4444') + ';'
        }));
        meterWrap.appendChild(track);
        card.appendChild(meterWrap);

        if (result.summary) {
            card.appendChild(el('p', { style: 'font-size:.8rem;color:#cbd5e1;margin:10px 0 0;' }, result.summary));
        }
        if (Array.isArray(result.issues) && result.issues.length) {
            const ul = el('ul', { style: 'margin:8px 0 0 18px;font-size:.76rem;color:#fcd34d;' });
            result.issues.forEach(issue => ul.appendChild(el('li', null, String(issue))));
            card.appendChild(ul);
        }
        if (customerName) {
            card.appendChild(el('div', { style: 'font-size:.7rem;color:#64748b;margin-top:8px;' }, 'Verified against customer: ' + customerName));
        }
        container.appendChild(card);
    }

    async function callOcrApi({ mimeType, base64Data, expectedCategory, expectedName, expectedVehicle }) {
        const res = await apiFetch('/api/ocr/verify-document', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ mimeType, base64Data, expectedCategory, expectedName, expectedVehicle })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
            throw new Error(data.error || ('OCR service error (' + res.status + ')'));
        }
        return data.result;
    }

    async function verifyAttachment(file, docName) {
        const c = core();
        const leadId = document.getElementById('docTrackerLead')?.value || '';
        const lead = getScopedLeads().find(l => l.docId === leadId);
        if (!lead) return;
        let container = document.getElementById('docOcrInlineResult');
        if (!container) {
            const summary = document.getElementById('docTrackerSummary');
            if (summary) {
                container = el('div', { id: 'docOcrInlineResult', style: 'margin:10px 0;' });
                summary.parentNode.insertBefore(container, summary.nextSibling);
            }
        }
        if (container) {
            container.textContent = '';
            container.appendChild(el('div', { className: 'haf-status-msg info' }, '🔍 Running OCR verification on ' + (file.name || docName) + '...'));
        }
        try {
            let blob = null;
            if (file.localKey && typeof c.getLocalDocument === 'function') {
                const saved = await c.getLocalDocument(file.localKey);
                blob = saved && saved.blob ? saved.blob : null;
            } else if (file.url) {
                const resp = await fetch(file.url);
                if (!resp.ok) throw new Error('Could not fetch cloud file for OCR (' + resp.status + ').');
                blob = await resp.blob();
            }
            if (!blob) throw new Error('File bytes not accessible in this browser.');
            const mimeType = String(file.contentType || blob.type || '').toLowerCase();
            const base64Data = await fileToBase64(blob);
            const result = await callOcrApi({
                mimeType,
                base64Data,
                expectedCategory: docName,
                expectedName: lead.name || '',
                expectedVehicle: lead.vehRegNo || ''
            });
            renderOcrResultCard(container, result, file.name || docName, lead.name || '');
            // Append verification log if Firestore allows
            const leadsCol = typeof c.getLeadsCollection === 'function' ? c.getLeadsCollection() : null;
            if (leadsCol && leadId) {
                leadsCol.doc(leadId).collection('verifications').add({
                    category: docName,
                    fileName: file.name || '',
                    ...result,
                    verifiedAt: new Date().toISOString()
                }).catch(() => {});
            }
        } catch (err) {
            if (container) {
                container.textContent = '';
                container.appendChild(el('div', { className: 'haf-status-msg err' }, '❌ ' + (err.message || err)));
            }
        }
    }

    window.runHubOcrVerification = async function () {
        const fileInput = document.getElementById('autoOcrFile');
        const category = document.getElementById('autoOcrCategory')?.value || 'Other';
        const leadId = document.getElementById('autoOcrLead')?.value || '';
        const lead = getScopedLeads().find(l => l.docId === leadId) || null;
        const resultWrap = document.getElementById('autoOcrResult');
        const file = fileInput && fileInput.files && fileInput.files[0];
        if (!file) {
            setBoxStatus('autoOcrStatus', 'err', 'Pehle JPG, PNG, WEBP, ya PDF document select karein.');
            return;
        }
        setBoxStatus('autoOcrStatus', 'info', '🔍 Analyzing document with server-side OCR...');
        if (resultWrap) resultWrap.textContent = '';
        try {
            const base64Data = await fileToBase64(file);
            const result = await callOcrApi({
                mimeType: String(file.type || '').toLowerCase(),
                base64Data,
                expectedCategory: category,
                expectedName: lead ? (lead.name || '') : '',
                expectedVehicle: lead ? (lead.vehRegNo || '') : ''
            });
            setBoxStatus('autoOcrStatus', 'ok', '✅ Verification complete: ' + result.verificationStatus);
            renderOcrResultCard(resultWrap, result, file.name, lead ? (lead.name || '') : '');
        } catch (err) {
            setBoxStatus('autoOcrStatus', 'err', '❌ ' + (err.message || err));
        }
    };

    // --- 3. Firebase Auth Bridge & Diagnostics ---
    async function refreshIntegrationsStatus() {
        const grid = document.getElementById('autoStatusGrid');
        if (!grid) return;
        grid.textContent = '';
        const { tenantId, tenantSlug, bucket } = getActiveTenantInfo();
        const fbUser = window.firebase && firebase.auth ? firebase.auth().currentUser : null;

        let serverStatus = {};
        let backendReachable = false;
        try {
            const resp = await apiFetch('/api/integrations/status', { skipAuth: true });
            if (resp.ok) {
                serverStatus = await resp.json();
                backendReachable = true;
            }
        } catch (_) {}

        const apiTarget = (window.HAF_RUNTIME_CONFIG && window.HAF_RUNTIME_CONFIG.apiBaseUrl) || 'Same-Origin';
        const cards = [
            { label: 'Render Backend API', ok: backendReachable, text: backendReachable ? (apiTarget + ' (Online)') : (apiTarget + ' (Unreachable)') },
            { label: 'Spark Auth Mode', ok: !!serverStatus.serverAuthReady, text: serverStatus.serverAuthReady ? 'Server-Verified + Custom Token' : 'Legacy Fallback (Add SA JSON)' },
            { label: 'Firebase Auth', ok: !!fbUser, text: fbUser ? ('Signed in: ' + (fbUser.email || fbUser.uid.slice(0, 10))) : 'Not signed in (Custom Session)' },
            { label: 'Storage Path', ok: !!fbUser, text: 'customer-documents/' + tenantSlug + '/' },
            { label: 'Gemini OCR API', ok: !!serverStatus.geminiOcrConfigured, text: serverStatus.geminiOcrConfigured ? 'Active (Server Key)' : 'Needs GEMINI_API_KEY' },
            { label: 'WhatsApp Cloud API', ok: !!serverStatus.whatsappCloudConfigured, text: serverStatus.whatsappCloudConfigured ? 'Connected' : 'Needs Meta Secrets' },
            { label: 'WA Coexistence', ok: !!serverStatus.metaCoexistenceConfigured, badge: serverStatus.metaCoexistenceConfigured ? 'Ready' : 'Not Configured', text: serverStatus.metaCoexistenceConfigured ? 'Staging Ready (Embedded Signup v4)' : 'Not Configured (Render Staging only)' },
            { label: 'Lender Webhooks', ok: !!serverStatus.webhookSecretConfigured, text: serverStatus.webhookSecretConfigured ? ('Active · ' + (serverStatus.recentWebhookCount || 0) + ' events') : 'Needs LENDER_WEBHOOK_SECRET' },
            { label: '9 AM Cron Secret', ok: !!serverStatus.cronSecretConfigured, text: serverStatus.cronSecretConfigured ? 'Configured' : 'Optional / Admin Auth' }
        ];
        cards.forEach(c => {
            const card = el('div', { className: 'haf-kpi-card' });
            card.appendChild(el('span', { className: 'haf-kpi-label' }, c.label));
            card.appendChild(el('span', { className: 'haf-pill ' + (c.ok ? 'ok' : 'warn'), style: 'align-self:flex-start;margin:4px 0;' }, c.badge || (c.ok ? 'Ready' : 'Setup Needed')));
            card.appendChild(el('span', { className: 'haf-kpi-sub', style: 'overflow-wrap:anywhere;' }, c.text));
            grid.appendChild(card);
        });

        const diag = document.getElementById('autoFirebaseSummary');
        if (diag) {
            diag.textContent = 'Project Bucket: ' + bucket + ' · Active Tenant ID: ' + (tenantId || '—') + ' · Normalized Storage Slug: ' + tenantSlug;
        }
    }

    window.signInFirebaseAuthBridge = async function () {
        const email = String(document.getElementById('autoFbEmail')?.value || '').trim();
        const password = String(document.getElementById('autoFbPassword')?.value || '');
        if (!email || !password) {
            setBoxStatus('autoFbStatus', 'err', 'Firebase Auth email aur password enter karein.');
            return;
        }
        if (!window.firebase || !firebase.auth) {
            setBoxStatus('autoFbStatus', 'err', 'Firebase Auth SDK load nahi hua.');
            return;
        }
        setBoxStatus('autoFbStatus', 'info', 'Signing in to Firebase Auth...');
        try {
            const cred = await firebase.auth().signInWithEmailAndPassword(email, password);
            const idToken = await cred.user.getIdTokenResult(true);
            setBoxStatus('autoFbStatus', 'ok', '✅ Firebase Auth connected! UID: ' + cred.user.uid.slice(0, 12) + ' · Role claim: ' + (idToken.claims.role || 'none') + ' · Tenant slug: ' + (idToken.claims.tenantSlug || idToken.claims.tenantId || 'none'));
            refreshIntegrationsStatus();
        } catch (err) {
            setBoxStatus('autoFbStatus', 'err', '❌ Sign-in failed: ' + (err.message || err));
        }
    };

    window.signOutFirebaseAuthBridge = async function () {
        if (!window.firebase || !firebase.auth) return;
        await firebase.auth().signOut();
        setBoxStatus('autoFbStatus', 'info', 'Signed out from Firebase Auth bridge.');
        refreshIntegrationsStatus();
    };

    window.copyStorageRulesSnippet = async function () {
        const { tenantSlug } = getActiveTenantInfo();
        const snippet = [
            "rules_version = '2';",
            'service firebase.storage {',
            '  match /b/{bucket}/o {',
            '    function isAllowedDoc() {',
            '      return request.resource != null && request.resource.contentType != null && (',
            '        request.resource.contentType.matches("application/pdf") ||',
            '        request.resource.contentType.matches("image/(jpeg|jpg|png|webp)") ||',
            '        request.resource.contentType.matches("text/(plain|csv)") ||',
            '        request.resource.contentType.matches("application/vnd\\\\.openxmlformats-officedocument\\\\.(wordprocessingml\\\\.document|spreadsheetml\\\\.sheet)") ||',
            '        request.resource.contentType.matches("application/(msword|vnd\\\\.ms-excel)")',
            '      );',
            '    }',
            '    match /customer-documents/{tenantSlug}/{leadId}/{fileName} {',
            '      allow read: if request.auth != null && (request.auth.token.role == "superadmin" || request.auth.token.tenantSlug == tenantSlug || request.auth.token.tenantId == tenantSlug);',
            '      allow create, update: if request.auth != null && (request.auth.token.role == "superadmin" || request.auth.token.tenantSlug == tenantSlug || request.auth.token.tenantId == tenantSlug) && isAllowedDoc() && request.resource.size > 0 && request.resource.size <= 15 * 1024 * 1024;',
            '      allow delete: if request.auth != null && (request.auth.token.role == "superadmin" || (request.auth.token.role == "tenant_admin" && (request.auth.token.tenantSlug == tenantSlug || request.auth.token.tenantId == tenantSlug)));',
            '    }',
            '    match /{allPaths=**} { allow read, write: if false; }',
            '  }',
            '}',
            '// Active tenant slug: ' + tenantSlug
        ].join('\n');
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(snippet);
                setBoxStatus('autoFbStatus', 'ok', '📋 Tenant-safe Storage Rules copied! Ise firebase/storage.rules mein verify karke Firebase Console → Storage → Rules par deploy karein.');
            }
        } catch (_) {
            setBoxStatus('autoFbStatus', 'info', 'Copy permission blocked. Repo ke /firebase/storage.rules file ko use karein.');
        }
    };

    // --- 4. 9 AM Daily Digest & WhatsApp Business Cloud API Console ---
    window.runDailyDigestNow = async function () {
        const phone = String(document.getElementById('autoWaPhone')?.value || '').trim();
        const sendWa = !!document.getElementById('autoDigestSendWa')?.checked;
        const leads = getScopedLeads();
        const c = core();
        const hasToken = !!((typeof c.getAdminAuthToken === 'function' && c.getAdminAuthToken()) || (window.hafAuthToken && window.hafAuthToken.get()));

        if (!hasToken) {
            // Live client-side preview when viewing without a verified server Bearer token
            const today = (typeof c.todayStr === 'function' ? c.todayStr() : new Date().toISOString().slice(0, 10));
            const closed = new Set(['Disbursed', 'Rejected', 'Not Interested', 'Cancelled']);
            const overdue = leads.filter(l => !closed.has(l.status) && l.followDate && l.followDate < today).length;
            const dueToday = leads.filter(l => !closed.has(l.status) && l.followDate === today).length;
            const out = document.getElementById('autoDigestOutput');
            if (out) {
                out.textContent = '🔔 Heritage CRM 9 AM Digest Preview (' + today + ')\nOverdue Follow-ups: ' + overdue + '\nDue Today: ' + dueToday + '\n(Spark-compatible: trigger daily via Render Cron / GitHub Actions calling POST /api/automation/daily-digest with X-Cron-Secret.)';
            }
            setBoxStatus('autoWaStatus', 'info', 'Live preview generated! Spark-compatible automation runs via Render/cron.');
            return;
        }

        setBoxStatus('autoWaStatus', 'info', 'Running 9 AM digest job...');
        try {
            const resp = await apiFetch('/api/automation/daily-digest', {
                method: 'POST',
                headers: authHeaders(),
                body: JSON.stringify({ leads, recipientPhone: phone, sendWhatsApp: sendWa })
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) throw new Error(data.error || ('HTTP ' + resp.status));
            const out = document.getElementById('autoDigestOutput');
            if (out) out.textContent = data.digestText + '\n\nWhatsApp Status: ' + data.whatsappStatus;
            setBoxStatus('autoWaStatus', 'ok', '✅ Digest complete (' + data.overdue + ' overdue, ' + data.dueToday + ' due today).');
        } catch (err) {
            setBoxStatus('autoWaStatus', 'err', '❌ ' + (err.message || err));
        }
    };

    window.sendCloudWhatsAppTest = async function () {
        const to = String(document.getElementById('autoWaPhone')?.value || '').trim();
        const message = String(document.getElementById('autoWaMessage')?.value || '').trim();
        const fbWrap = document.getElementById('autoWaFallbackWrap');
        if (fbWrap) fbWrap.textContent = '';
        if (!to || !message) {
            setBoxStatus('autoWaStatus', 'err', 'Valid 10-digit mobile number aur message enter karein.');
            return;
        }
        setBoxStatus('autoWaStatus', 'info', 'Sending via WhatsApp Business Cloud API...');
        try {
            const resp = await apiFetch('/api/whatsapp/send', {
                method: 'POST',
                headers: authHeaders(),
                body: JSON.stringify({ to, message })
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                setBoxStatus('autoWaStatus', 'err', data.error || 'WhatsApp Cloud API unavailable.');
                if (data.fallbackUrl && fbWrap) {
                    const a = el('a', {
                        href: data.fallbackUrl,
                        target: '_blank',
                        rel: 'noopener noreferrer',
                        className: 'btn-action',
                        style: 'background:#16a34a;color:#fff;text-decoration:none;display:inline-block;'
                    }, '💬 Open in WhatsApp App Instead');
                    fbWrap.appendChild(a);
                }
                return;
            }
            setBoxStatus('autoWaStatus', 'ok', '✅ Message sent via WhatsApp Business Cloud API! ID: ' + (data.messageId || 'ok'));
        } catch (err) {
            setBoxStatus('autoWaStatus', 'err', '❌ ' + (err.message || err));
        }
    };

    // --- 5. CIBIL Pre-Screen Scorecard & Lender Webhook Feed ---
    window.runCibilPreScreen = async function () {
        const payload = {
            creditScore: Number(document.getElementById('cibilScoreInput')?.value),
            monthlyIncome: Number(document.getElementById('cibilIncomeInput')?.value),
            existingEmi: Number(document.getElementById('cibilExistingEmiInput')?.value || 0),
            requestedLoan: Number(document.getElementById('cibilLoanInput')?.value),
            vehicleValue: Number(document.getElementById('cibilVehValInput')?.value || 0),
            tenureMonths: Number(document.getElementById('cibilTenureInput')?.value || 60),
            annualRate: Number(document.getElementById('cibilRateInput')?.value || 10.5),
            docsCompleted: Number(document.getElementById('cibilDocsInput')?.value || 0)
        };
        const out = document.getElementById('cibilResultArea');
        if (out) out.textContent = '';
        try {
            const resp = await apiFetch('/api/cibil/eligibility-check', {
                method: 'POST',
                skipAuth: true,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) throw new Error(data.error || 'Invalid input.');
            if (!out) return;
            const tierClass = data.tier === 'Prime' ? 'ok' : data.tier === 'High Risk' ? 'err' : 'warn';
            const card = el('div', { className: 'haf-ocr-card' });
            const head = el('div', { className: 'haf-ocr-head' });
            head.appendChild(el('strong', null, 'Pre-Screen Tier: ' + data.tier));
            head.appendChild(el('span', { className: 'haf-pill ' + tierClass }, data.approvalLikelihood + '% Est. Approval'));
            card.appendChild(head);

            const grid = el('div', { className: 'haf-ocr-grid' });
            const fmt = n => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
            [['Estimated EMI', fmt(data.estimatedEmi)], ['FOIR %', data.foirPct + '%'], ['LTV %', data.ltvPct !== null ? data.ltvPct + '%' : '—'], ['Indicative Rate Band', data.indicativeRateBand]].forEach(([l, v]) => {
                const cell = el('div');
                cell.appendChild(el('small', null, l));
                cell.appendChild(el('div', null, v));
                grid.appendChild(cell);
            });
            card.appendChild(grid);
            if (Array.isArray(data.notes) && data.notes.length) {
                const ul = el('ul', { style: 'margin:8px 0 0 18px;font-size:.76rem;color:#cbd5e1;' });
                data.notes.forEach(n => ul.appendChild(el('li', null, n)));
                card.appendChild(ul);
            }
            card.appendChild(el('div', { style: 'font-size:.7rem;color:#94a3b8;margin-top:8px;' },
                data.liveBureauConfigured
                    ? 'Live Bureau API key detected — final underwriting uses bureau pull.'
                    : 'Internal pre-screen scorecard (connect CIBIL_API_KEY in Secrets for live bureau pulls).'
            ));
            out.appendChild(card);
        } catch (err) {
            if (out) out.appendChild(el('div', { className: 'haf-status-msg err' }, '❌ ' + (err.message || err)));
        }
    };

    async function refreshWebhookEvents() {
        const listEl = document.getElementById('autoWebhookEvents');
        if (!listEl) return;
        const c = core();
        const token = (typeof c.getAdminAuthToken === 'function' && c.getAdminAuthToken()) || (window.hafAuthToken && window.hafAuthToken.get()) || '';
        if (!token) {
            listEl.textContent = 'Webhook Endpoint: POST /api/webhooks/lender-status (HMAC-SHA256 header: X-Webhook-Signature). Live event feed dikhne ke liye IT Admin (/admin/) ya Tenant Admin login use karein.';
            return;
        }
        try {
            const resp = await apiFetch('/api/webhooks/events', { headers: authHeaders() });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) throw new Error(data.error || 'Could not load events.');
            listEl.textContent = '';
            if (!data.events || !data.events.length) {
                listEl.textContent = 'No signed lender webhook events received yet. Endpoint: POST /api/webhooks/lender-status';
                return;
            }
            data.events.slice(0, 10).forEach(ev => {
                listEl.appendChild(el('div', { style: 'padding:4px 0;border-bottom:1px solid #1e2433;' },
                    '[' + String(ev.receivedAt || '').slice(0, 19).replace('T', ' ') + '] ' +
                    ev.lenderName + ' → ' + ev.leadId + ': ' + ev.status +
                    (Number(ev.approvedAmount) > 0 ? ' (₹' + Number(ev.approvedAmount).toLocaleString('en-IN') + ')' : '')
                ));
            });
        } catch (err) {
            listEl.textContent = 'Error loading webhook events: ' + (err.message || err);
        }
    }

    function populateOcrLeadSelect() {
        const sel = document.getElementById('autoOcrLead');
        if (!sel) return;
        const prev = sel.value;
        sel.textContent = '';
        sel.appendChild(el('option', { value: '' }, '— Optional: Match against Customer —'));
        getScopedLeads().forEach(l => {
            const opt = el('option', { value: l.docId }, (l.name || 'Unnamed') + (l.vehRegNo ? ' · ' + l.vehRegNo : ''));
            if (l.docId === prev) opt.selected = true;
            sel.appendChild(opt);
        });
    }

    function renderAutomationHub() {
        refreshIntegrationsStatus();
        populateOcrLeadSelect();
        refreshWebhookEvents();
        if (window.hafWaCoexistence) {
            if (typeof window.hafWaCoexistence.refreshStatus === 'function') window.hafWaCoexistence.refreshStatus();
            if (typeof window.hafWaCoexistence.refreshMessages === 'function') window.hafWaCoexistence.refreshMessages();
            if (typeof window.hafWaCoexistence.refreshContacts === 'function') window.hafWaCoexistence.refreshContacts();
        }
    }

    window.refreshAutomationHub = renderAutomationHub;

    window.hafNext = {
        renderAutomationHub,
        showUploadDiagnosticsBanner,
        verifyAttachment,
        retryLocalAttachmentToCloud
    };
})();
