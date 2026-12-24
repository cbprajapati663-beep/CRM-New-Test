
    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    }


    // Escape document IDs before placing them inside quoted inline JavaScript arguments.
    function safeClassToken(value) {
        return String(value ?? '').replace(/[^A-Za-z0-9_-]/g, '');
    }

    function escapeJsString(value) {
        return String(value ?? '').replace(/[\\'\r\n\u2028\u2029]/g, char => ({'\\':'\\\\', "'":"\\'", '\r':'\\r', '\n':'\\n', '\u2028':'\\u2028', '\u2029':'\\u2029'}[char]));
    }

    const firebaseConfig = {
        apiKey: "AIzaSyACLaRm5yH301JVqlvl8KYglANOc3uh6w",
        authDomain: "heritage-crm-f179a.firebaseapp.com",
        projectId: "heritage-crm-f179a",
        storageBucket: "heritage-crm-f179a.firebasestorage.app",
        messagingSenderId: "434634669830",
        appId: "1:434634669830:web:afa939caa85df772066887"
    };

    firebase.initializeApp(firebaseConfig);
    const db = firebase.firestore();
    const leadsCollection = db.collection('leads');
    const tenantsCollection = db.collection('tenants');
    const staffAccountsCollection = db.collection('staffAccounts');
    let tenantsCache = [];
    let tenantsReady = false;

    let leads = [];
    let pModalApprovedBase = 0;
    let isPayoutDeskUnlocked = false;
    let inspectingTenantId = null;
    let activeReportingTenantId = null;
    let currentAuthMode = 'client';
    const nowLocal = new Date();
    const todayStr = [nowLocal.getFullYear(), String(nowLocal.getMonth()+1).padStart(2,'0'), String(nowLocal.getDate()).padStart(2,'0')].join('-');
    document.getElementById('current-date').textContent = new Date().toLocaleDateString('en-IN', { weekday: 'long', year: 'numeric', month: 'short', day: 'numeric' });

    // Operational date fields must not allow back-dated entries.
    // Historical reporting filters (type=month and report from/to) intentionally remain selectable.
    function preventPastOperationalDates() {
        ['followDate', 'followupEditDate', 't_expiryDate'].forEach(function(id) {
            const input = document.getElementById(id);
            if (!input) return;
            input.min = todayStr;
            input.addEventListener('change', function() {
                if (input.value && input.value < todayStr) {
                    input.value = '';
                    alert('Past date select nahi kar sakte. Aaj ya future date select karein.');
                }
            });
        });
        ['disbursedDate', 'm_disbursedDate'].forEach(function(id) {
            const input = document.getElementById(id);
            if (!input) return;
            input.addEventListener('change', function() {
                if (input.value && input.value < todayStr) {
                    input.value = '';
                    alert('Back-date disbursement entry allowed nahi hai. Aaj ya future date select karein.');
                }
            });
        });
    }
    preventPastOperationalDates();

    // Server-verified IT Admin session state kept strictly in memory (never in localStorage).
    let adminAuthToken = null;
    let adminSessionUser = null;
    let adminAuthStatus = { configured: true, envManaged: false, resetEnabled: false, loaded: false };

    function timingSafeEqualHex(a, b) {
        const sa = String(a || '');
        const sb = String(b || '');
        if (!sa || sa.length !== sb.length) return false;
        let diff = 0;
        for (let i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
        return diff === 0;
    }

    async function verifyTenantPassword(password, tenant) {
        if (!tenant || !password) return false;
        if (tenant.passwordHash && tenant.salt) {
            const computed = await makeStaffPasswordHash(password, tenant.salt);
            return timingSafeEqualHex(computed.hash, tenant.passwordHash);
        }
        if (typeof tenant.password === 'string' && tenant.password.length > 0) {
            return timingSafeEqualHex(tenant.password, password);
        }
        return false;
    }

    function updateAdminSetupUI() {
        const isAdmin = currentAuthMode === 'admin';
        const confirmGroup = document.getElementById('authConfirmPasswordGroup');
        const confirmInput = document.getElementById('loginConfirmPassword');
        const banner = document.getElementById('adminSetupBanner');
        const passLabel = document.getElementById('authLabelPassword');
        const submitBtn = document.getElementById('authSubmitBtn');
        const headerSub = document.getElementById('authHeaderSub');
        const hint = document.getElementById('forgotPasswordHint');
        const resetLink = document.getElementById('forgotPasswordLink');

        const needsSetup = isAdmin && adminAuthStatus.loaded && !adminAuthStatus.configured;
        if (confirmGroup) confirmGroup.style.display = needsSetup ? 'block' : 'none';
        if (confirmInput) {
            confirmInput.required = needsSetup;
            if (!needsSetup) confirmInput.value = '';
        }
        if (banner) {
            if (needsSetup) {
                banner.textContent = 'First-run setup: Set your IT Admin Master Password (min 8 chars, include a letter and a number). Tip: you can also set ADMIN_MASTER_PASSWORD in Settings → Secrets.';
                banner.style.display = 'block';
            } else {
                banner.style.display = 'none';
                banner.textContent = '';
            }
        }
        if (isAdmin) {
            if (passLabel) passLabel.textContent = needsSetup ? 'Create Master Password' : 'Password';
            if (headerSub) headerSub.textContent = needsSetup ? 'One-time setup to claim your IT Master Console' : 'Sign in to SaaS Master Console';
            if (submitBtn) submitBtn.textContent = needsSetup ? 'Create Master Password & Unlock' : 'Unlock IT Master Console';
            const canReset = adminAuthStatus.resetEnabled && !adminAuthStatus.envManaged;
            if (resetLink) {
                resetLink.setAttribute('aria-disabled', canReset ? 'false' : 'true');
                resetLink.style.opacity = canReset ? '1' : '0.55';
                resetLink.style.cursor = canReset ? 'pointer' : 'not-allowed';
            }
            if (hint) {
                hint.textContent = adminAuthStatus.envManaged
                    ? 'Admin password is managed by ADMIN_MASTER_PASSWORD in server Secrets.'
                    : (canReset
                        ? 'IT Admin: verify your configured reset phone number to reset password.'
                        : 'Set ADMIN_RESET_PHONE in server Secrets to enable phone-based admin reset.');
            }
        } else {
            if (passLabel) passLabel.textContent = 'Password';
            if (hint) hint.textContent = 'Client / Staff: contact your administrator or support team to reset your password.';
        }
    }

    async function refreshAdminAuthStatus() {
        try {
            const headers = adminAuthToken ? { Authorization: 'Bearer ' + adminAuthToken } : {};
            const fetchFn = window.hafApiFetch || fetch;
            const res = await fetchFn('/api/admin/status', { headers, skipAuth: true });
            if (!res.ok) throw new Error('status check failed');
            const data = await res.json();
            adminAuthStatus = {
                configured: Boolean(data.configured),
                envManaged: Boolean(data.envManaged),
                resetEnabled: Boolean(data.resetEnabled),
                loaded: true
            };
        } catch (error) {
            console.warn('Admin auth status unavailable:', error);
            adminAuthStatus.loaded = false;
        }
        updateAdminSetupUI();
    }

    if (window.hafAuthToken && typeof window.hafAuthToken.onUnauthorized === 'function') {
        window.hafAuthToken.onUnauthorized(function () {
            if (adminAuthToken || window.hafAuthToken.get()) {
                adminAuthToken = null;
                window.hafAuthToken.clear();
                console.warn('Server session expired (401). Please sign in again.');
            }
        });
    }

    window.setAuthTab = function(mode) {
        currentAuthMode = mode;
        document.getElementById('loginError').style.display = 'none';
        document.getElementById('loginPassword').value = '';
        const confirmInput = document.getElementById('loginConfirmPassword');
        if (confirmInput) confirmInput.value = '';

        // Keep Forgot Password visible on both login tabs, but only allow
        // the IT Admin tab to open the reset form when server reset is enabled.
        const resetLink = document.getElementById('forgotPasswordLink');
        if (resetLink) {
            const isAdmin = mode === 'admin';
            resetLink.setAttribute('aria-disabled', isAdmin ? 'false' : 'true');
            resetLink.setAttribute('aria-label', isAdmin
                ? 'Forgot Password / Reset Admin Password'
                : 'Forgot Password. Contact your administrator or support team.');
            resetLink.style.opacity = isAdmin ? '1' : '0.55';
            resetLink.style.cursor = isAdmin ? 'pointer' : 'not-allowed';
        }

        if (mode === 'admin') {
            document.getElementById('btnAuthAdmin').classList.add('active');
            document.getElementById('btnAuthClient').classList.remove('active');
            document.getElementById('authHeaderTitle').textContent = "👑 IT Admin Master Access";
            document.getElementById('authHeaderSub').textContent = "Sign in to SaaS Master Console";
            document.getElementById('authFieldUserIdGroup').style.display = 'none';
            document.getElementById('loginUserId').value = 'admin';
            document.getElementById('authSubmitBtn').textContent = "Unlock IT Master Console";
            updateAdminSetupUI();
            refreshAdminAuthStatus();
        } else {
            document.getElementById('btnAuthClient').classList.add('active');
            document.getElementById('btnAuthAdmin').classList.remove('active');
            document.getElementById('authHeaderTitle').textContent = "🏢 Client Tenant Portal";
            document.getElementById('authHeaderSub').textContent = "Sign in to your auto finance workspace";
            document.getElementById('authFieldUserIdGroup').style.display = 'block';
            document.getElementById('loginUserId').value = 'heritage auto finance';
            document.getElementById('authSubmitBtn').textContent = "Launch Portal";
            updateAdminSetupUI();
        }
    };

    function getStoredTenants() {
        return Array.isArray(tenantsCache) ? tenantsCache : [];
    }

    // License expiry helpers: preserve tenant records; only gate access/status.
    function getLicenseDaysRemaining(tenant) {
        const raw = String(tenant && tenant.expiryDate || '').slice(0, 10);
        const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!match) return null;
        const expiry = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        expiry.setHours(0, 0, 0, 0);
        return Math.round((expiry.getTime() - today.getTime()) / 86400000);
    }

    async function syncExpiredTenantStatuses(tenantList) {
        const expired = (Array.isArray(tenantList) ? tenantList : []).filter(t =>
            t && t.expiryDate && getLicenseDaysRemaining(t) !== null &&
            getLicenseDaysRemaining(t) < 0 && t.status !== 'Suspended'
        );
        for (const tenant of expired) {
            try {
                const ref = tenantsCollection.doc(tenant.docId || tenant.tenantId);
                await ref.update({
                    status: 'Suspended',
                    suspensionReason: 'License expired',
                    suspendedAt: firebase.firestore.FieldValue.serverTimestamp(),
                    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                });
                tenant.status = 'Suspended';
                tenant.suspensionReason = 'License expired';
            } catch (error) {
                console.error('Automatic license suspension failed:', tenant.tenantId, error);
            }
        }
    }

    function renderClientLicenseNotice(user) {
        const header = document.querySelector('header');
        if (!header) return;
        let notice = document.getElementById('clientLicenseExpiryNotice');
        if (!notice) {
            notice = document.createElement('div');
            notice.id = 'clientLicenseExpiryNotice';
            notice.style.cssText = 'display:none;margin:10px 14px;padding:12px 16px;border:1px solid #ef4444;border-radius:10px;background:#7f1d1d;color:#fff;font-weight:800;line-height:1.5;';
            header.insertAdjacentElement('afterend', notice);
        }
        const days = getLicenseDaysRemaining(user);
        if (user && user.role !== 'superadmin' && days !== null && days >= 0 && days <= 7) {
            notice.style.display = 'block';
            notice.textContent = days === 0
                ? 'LICENSE EXPIRY NOTICE: Your license expires today. Expiry date: ' + user.expiryDate + '. Please contact your administrator to renew your license.'
                : 'LICENSE EXPIRY NOTICE: Your license will expire in ' + days + ' day' + (days === 1 ? '' : 's') + '. Expiry date: ' + user.expiryDate + '. Please contact your administrator to renew your license.';
        } else {
            notice.style.display = 'none';
            notice.textContent = '';
        }
    }

    function renderAdminLicenseExpiryAlerts() {
        const deck = document.getElementById('adminUserMasterDeck');
        if (!deck) return;
        let box = document.getElementById('adminLicenseExpiryAlerts');
        if (!box) {
            box = document.createElement('div');
            box.id = 'adminLicenseExpiryAlerts';
            box.style.cssText = 'margin:0 0 14px;padding:14px;border:1px solid #f59e0b;border-radius:10px;background:#451a03;color:#fff;';
            const panel = deck.querySelector('.panel');
            const cards = document.getElementById('userCardsContainer');
            if (panel && cards) panel.insertBefore(box, cards);
            else deck.prepend(box);
        }
        const expiring = getStoredTenants().map(t => ({...t, days:getLicenseDaysRemaining(t)}))
            .filter(t => t.days !== null && t.days >= 0 && t.days <= 7 && t.status !== 'Suspended')
            .sort((a,b) => a.days-b.days);
        const expired = getStoredTenants().filter(t => t.expiryDate && getLicenseDaysRemaining(t) !== null && getLicenseDaysRemaining(t) < 0);
        if (!expiring.length && !expired.length) {
            box.style.display = 'none';
            box.innerHTML = '';
            return;
        }
        box.style.display = 'block';
        box.innerHTML = '<strong style="font-size:1rem;color:#fbbf24;">⏰ License Expiry Alerts</strong>' +
            (expired.length ? '<div style="margin-top:8px;color:#fecaca;font-weight:800;">🔴 Expired / suspended: ' +
                expired.map(t => escapeHtml(t.agencyName || t.tenantId) + ' (' + escapeHtml(t.expiryDate) + ')').join(' · ') + '</div>' : '') +
            (expiring.length ? '<div style="margin-top:8px;color:#fde68a;">🟠 Expiring within 7 days: ' +
                expiring.map(t => escapeHtml(t.agencyName || t.tenantId) + ' — ' + (t.days === 0 ? 'Today' : t.days + ' day(s)') + ' (' + escapeHtml(t.expiryDate) + ')').join(' · ') + '</div>' : '');
    }

    async function checkCurrentTenantExpiry() {
        const user = getCurrentSessionUser();
        if (!user || user.role === 'superadmin' || inspectingTenantId) return;
        const days = getLicenseDaysRemaining(user);
        if (days === null || days >= 0) {
            renderClientLicenseNotice(user);
            return;
        }
        try {
            const ref = tenantsCollection.doc(user.tenantId);
            await ref.set({
                status: 'Suspended',
                suspensionReason: 'License expired',
                suspendedAt: firebase.firestore.FieldValue.serverTimestamp(),
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            }, {merge:true});
        } catch (error) {
            console.error('Expired current tenant status update failed:', error);
        }
        setCurrentSessionUser(null);
        const overlay = document.getElementById('authOverlay');
        if (overlay) overlay.style.display = 'flex';
        const notice = document.getElementById('clientLicenseExpiryNotice');
        if (notice) notice.style.display = 'none';
        alert('Your license has expired and your account has been suspended. Your data is safe. Please contact your administrator to renew your license.');
    }

    async function loadTenantsFromFirestore() {
        try {
            const snapshot = await tenantsCollection.orderBy('tenantId').get();
            tenantsCache = [];
            snapshot.forEach(doc => {
                tenantsCache.push({ docId: doc.id, ...doc.data() });
            });
            await syncExpiredTenantStatuses(tenantsCache);
            tenantsReady = true;
            return tenantsCache;
        } catch (error) {
            console.error("Tenant load error:", error);
            tenantsReady = false;
            return [];
        }
    }

    async function ensureDefaultTenantAndMigrateLocalData() {
        // Default tenant creation with a hardcoded client-side password has been
        // removed for security. Tenants are loaded strictly from Firestore.
        try {
            localStorage.removeItem('haf_master_admin_pass');
        } catch (_) {}
        await loadTenantsFromFirestore();
    }

    function getCurrentSessionUser() {
        if (adminSessionUser && adminAuthToken) return adminSessionUser;
        try {
            const data = localStorage.getItem('haf_active_session_user_v2');
            if (!data || data === "undefined") return null;
            const parsed = JSON.parse(data);
            // Never trust a client-stored superadmin role in localStorage.
            if (!parsed || parsed.role === 'superadmin') {
                localStorage.removeItem('haf_active_session_user_v2');
                return null;
            }
            return parsed;
        } catch(e) {
            localStorage.removeItem('haf_active_session_user_v2');
            return null;
        }
    }

    function setCurrentSessionUser(userObj) {
        try {
            if (!userObj) {
                adminSessionUser = null;
                adminAuthToken = null;
                localStorage.removeItem('haf_active_session_user_v2');
            } else if (userObj.role === 'superadmin') {
                // Keep superadmin session strictly in memory, never in localStorage.
                adminSessionUser = {
                    tenantId: 'admin',
                    agencyName: userObj.agencyName || 'IT Master Company',
                    role: 'superadmin'
                };
                localStorage.removeItem('haf_active_session_user_v2');
            } else {
                // Never persist credentials or hashes in browser session storage.
                const safeUser = { ...userObj };
                delete safeUser.password;
                delete safeUser.passwordHash;
                delete safeUser.salt;
                localStorage.setItem('haf_active_session_user_v2', JSON.stringify(safeUser));
            }
        } catch(e) {
            console.error("Storage write error:", e);
        }

        applyPortalPermissions();
    }

    // Security: automatically end the CRM session after 90 seconds without user activity.
    // Redirect immediately to the login screen for every role. Do not call
    // setCurrentSessionUser(null) here: that helper applies portal permissions,
    // and a UI error there must never prevent the logout redirect.
    (function setupInactivityAutoLogout() {
        const IDLE_LIMIT_MS = 90 * 1000;
        const LAST_ACTIVITY_KEY = 'haf_crm_last_activity_v1';
        const SESSION_KEY = 'haf_active_session_user_v2';
        let idleCheckTimer = null;
        let hasLoggedOutForIdle = false;
        const activityEvents = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'scroll', 'click'];

        function isSessionActive() {
            return !!getCurrentSessionUser();
        }

        function recordActivity() {
            if (!isSessionActive() || hasLoggedOutForIdle) return;
            try {
                localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
            } catch (error) {
                console.warn('Could not update CRM inactivity timer:', error);
            }
        }

        function performIdleLogout() {
            if (hasLoggedOutForIdle || !isSessionActive()) return;
            hasLoggedOutForIdle = true;
            if (idleCheckTimer) {
                clearInterval(idleCheckTimer);
                idleCheckTimer = null;
            }

            // Clear the auth state directly so an unrelated UI/permission
            // exception cannot interrupt logout before the login page appears.
            const activeApiToken = adminAuthToken || (window.hafAuthToken && window.hafAuthToken.get());
            if (activeApiToken) {
                try {
                    const logoutPath = adminAuthToken ? '/api/admin/logout' : '/api/auth/logout';
                    const url = window.hafApiUrl ? window.hafApiUrl(logoutPath) : logoutPath;
                    fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + activeApiToken } }).catch(() => {});
                } catch (_) {}
            }
            if (window.hafAuthToken) window.hafAuthToken.clear();
            adminAuthToken = null;
            adminSessionUser = null;
            try { localStorage.removeItem(SESSION_KEY); } catch (error) {}
            try { localStorage.removeItem(LAST_ACTIVITY_KEY); } catch (error) {}

            const overlay = document.getElementById('authOverlay');
            if (overlay) overlay.style.display = 'flex';

            // Reload without a blocking alert. The cleared session means the
            // app boots directly into the login screen.
            window.setTimeout(function () {
                try {
                    window.location.replace(window.location.href);
                } catch (error) {
                    window.location.reload();
                }
            }, 50);
        }

        function checkIdleTimeout() {
            if (!isSessionActive()) return;
            let lastActivity = 0;
            try {
                lastActivity = Number(localStorage.getItem(LAST_ACTIVITY_KEY) || 0);
            } catch (error) {}
            if (!lastActivity) {
                lastActivity = Date.now();
                try { localStorage.setItem(LAST_ACTIVITY_KEY, String(lastActivity)); } catch (error) {}
            }
            if (Date.now() - lastActivity >= IDLE_LIMIT_MS) {
                performIdleLogout();
            }
        }

        function startIdleTimer() {
            if (isSessionActive()) {
                let lastActivity = 0;
                try { lastActivity = Number(localStorage.getItem(LAST_ACTIVITY_KEY) || 0); } catch (error) {}
                if (!lastActivity) {
                    try { localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now())); } catch (error) {}
                }
            }
            if (!idleCheckTimer) idleCheckTimer = window.setInterval(checkIdleTimeout, 1000);
        }

        activityEvents.forEach(function (eventName) {
            document.addEventListener(eventName, recordActivity, { passive: true });
        });

        window.addEventListener('storage', function (event) {
            if (event.key === SESSION_KEY && !event.newValue && hasLoggedOutForIdle === false) {
                // Another tab cleared the session; this tab must return to login too.
                const overlay = document.getElementById('authOverlay');
                if (overlay) overlay.style.display = 'flex';
                window.location.reload();
            }
        });

        document.addEventListener('visibilitychange', function () {
            if (!document.hidden) checkIdleTimeout();
        });

        startIdleTimer();
        checkIdleTimeout();
    })();

    // Route backup trigger to the AES-256 Encrypted Backup & Safe Restore Center when loaded.
    window.downloadCRMBackup = function() {
        if (!isFeatureEnabled('backupExport')) { alert('CRM Backup aapke plan mein enabled nahi hai.'); return; }
        if (window.hafUpgrades && typeof window.hafUpgrades.openBackupRestoreModal === 'function') {
            window.hafUpgrades.openBackupRestoreModal();
            return;
        }
        try {
            const user = getCurrentSessionUser();
            if (!user) { alert('Backup ke liye pehle login karein.'); return; }
            if (typeof getLeadScopedList !== 'function') {
                alert('Backup abhi ready nahi hai. Page refresh karke dobara try karein.');
                return;
            }
            const scoped = getLeadScopedList();
            if (!scoped.length) {
                const proceed = confirm('Is scope mein koi lead nahi hai. Kya phir bhi empty backup download karna hai?');
                if (!proceed) return;
            }
            const scopeName = inspectingTenantId || (user.role === 'superadmin' ? 'all-tenants' : user.tenantId) || 'crm';
            const safeName = String(scopeName).replace(/[^a-z0-9_-]/gi, '_').slice(0, 70) || 'crm';
            const payload = {
                product: 'Heritage FinTech Core',
                backupVersion: 1,
                createdAt: new Date().toISOString(),
                scope: scopeName,
                leadCount: scoped.length,
                leads: scoped,
                localSettings: { dealers: getStoredDealers() }
            };
            const blob = new Blob([JSON.stringify(payload, (key, value) => {
                if (value && typeof value.toDate === 'function') return value.toDate().toISOString();
                return value;
            }, 2)], { type: 'application/json;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            const date = new Date().toISOString().slice(0, 10);
            link.href = url;
            link.download = 'heritage-crm-backup-' + safeName + '-' + date + '.json';
            link.style.display = 'none';
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 3000);
            alert('✅ Backup download start ho gaya. JSON file ko secure jagah par rakhein; ismein customer ki confidential information ho sakti hai.');
        } catch (error) {
            console.error('CRM backup download failed:', error);
            alert('Backup download nahi ho paya. Browser Downloads permission check karein aur dobara try karein.');
        }
    };

    async function handleUserLogin(e) {
        e.preventDefault();

        const loginError = document.getElementById('loginError');
        const btn = document.getElementById('authSubmitBtn');
        const passEl = document.getElementById('loginPassword');
        const pass = passEl ? passEl.value.trim() : '';

        if (loginError) {
            loginError.style.display = 'none';
            loginError.textContent = 'Invalid credentials!';
        }

        // Master admin authentication is verified strictly by the backend server
        // (supports first-run claim setup when ADMIN_MASTER_PASSWORD is not yet set).
        if (currentAuthMode === 'admin') {
            if (!pass) {
                if (loginError) {
                    loginError.textContent = 'Password required.';
                    loginError.style.display = 'block';
                }
                return;
            }

            if (!adminAuthStatus.loaded) {
                await refreshAdminAuthStatus();
            }

            const needsSetup = adminAuthStatus.loaded && !adminAuthStatus.configured;
            if (needsSetup) {
                const confirmEl = document.getElementById('loginConfirmPassword');
                const confirmPass = confirmEl ? confirmEl.value.trim() : '';
                if (!staffPasswordIsStrong(pass)) {
                    if (loginError) {
                        loginError.textContent = 'Master password must be at least 8 characters and include both a letter and a number.';
                        loginError.style.display = 'block';
                    }
                    return;
                }
                if (pass !== confirmPass) {
                    if (loginError) {
                        loginError.textContent = 'Password and confirm password do not match.';
                        loginError.style.display = 'block';
                    }
                    return;
                }
            }

            const oldTextAdmin = btn ? btn.textContent : '';
            if (btn) {
                btn.disabled = true;
                btn.textContent = needsSetup ? 'Saving...' : 'Verifying...';
            }

            try {
                const endpoint = needsSetup ? '/api/admin/setup' : '/api/admin/login';
                const fetchFn = window.hafApiFetch || fetch;
                const res = await fetchFn(endpoint, {
                    method: 'POST',
                    skipAuth: true,
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ password: pass })
                });
                const payload = await res.json().catch(() => ({}));
                if (!res.ok || !payload.token) {
                    if (res.status === 409) await refreshAdminAuthStatus();
                    if (loginError) {
                        loginError.textContent = payload.error || 'Invalid admin password.';
                        loginError.style.display = 'block';
                    }
                    return;
                }

                adminAuthToken = payload.token;
                if (window.hafAuthToken) window.hafAuthToken.set(payload.token);
                adminAuthStatus.configured = true;
                adminAuthStatus.loaded = true;
                if (loginError) loginError.style.display = 'none';
                const overlay = document.getElementById('authOverlay');
                if (overlay) overlay.style.display = 'none';
                if (passEl) passEl.value = '';
                const confirmEl = document.getElementById('loginConfirmPassword');
                if (confirmEl) confirmEl.value = '';
                setCurrentSessionUser({
                    tenantId: 'admin',
                    agencyName: 'IT Master Company',
                    role: 'superadmin'
                });
                return;
            } catch (error) {
                console.error('Admin login error:', error);
                if (loginError) {
                    loginError.textContent = 'Admin authentication service unreachable. Please retry.';
                    loginError.style.display = 'block';
                }
                return;
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.textContent = oldTextAdmin || 'Unlock IT Master Console';
                }
            }
        }

        const uidEl = document.getElementById('loginUserId');
        const uid = uidEl ? uidEl.value.trim().toLowerCase() : '';

        if (!uid || !pass) {
            if (loginError) {
                loginError.textContent = 'Login ID and password required.';
                loginError.style.display = 'block';
            }
            return;
        }

        const oldText = btn ? btn.textContent : '';
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Checking...';
        }

        const finishLogin = function(user) {
            if (loginError) loginError.style.display = 'none';
            const overlay = document.getElementById('authOverlay');
            if (overlay) overlay.style.display = 'none';
            setCurrentSessionUser(user);

            // Firestore tenant/lead snapshots may resolve after the first login UI
            // pass. Re-apply permissions and render the lead pipeline after those
            // initial reads settle, so staff don't need to manually refresh.
            [250, 800, 1600].forEach(delay => window.setTimeout(() => {
                const current = getCurrentSessionUser();
                if (!current || String(current.tenantId || '').toLowerCase() !== String(user.tenantId || '').toLowerCase()) return;
                try {
                    applyPortalPermissions();
                    applyPlanFeatureGates();
                    if (typeof switchView === 'function') switchView('pipeline');
                    renderMetrics();
                    renderViews();
                } catch (refreshError) {
                    console.warn('Post-login CRM refresh skipped:', refreshError);
                }
            }, delay));
        };

        try {
            // Spark-compatible server-side login via Render API (when configured).
            // Never bypasses 401/403/429 rejections; gracefully falls back to existing
            // Firestore login only if server auth backend returns 503 not configured.
            try {
                const fetchFn = window.hafApiFetch || fetch;
                const authResp = await fetchFn('/api/auth/login', {
                    method: 'POST',
                    skipAuth: true,
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ loginId: uid, password: pass })
                });
                const authData = await authResp.json().catch(() => ({}));
                if (authResp.ok && authData.ok && authData.user) {
                    if (authData.token && window.hafAuthToken) {
                        window.hafAuthToken.set(authData.token);
                    }
                    if (authData.firebaseCustomToken && window.firebase && firebase.auth) {
                        try {
                            await firebase.auth().signInWithCustomToken(authData.firebaseCustomToken);
                        } catch (ctErr) {
                            console.warn('Firebase custom token sign-in skipped:', ctErr && ctErr.message);
                        }
                    }
                    finishLogin(authData.user);
                    return;
                }
                if (authResp.status === 401 || authResp.status === 403 || authResp.status === 429) {
                    const code = authResp.status === 429
                        ? 'RATE_LIMITED'
                        : (authData.code || 'INVALID_CREDENTIALS');
                    if (loginError) {
                        if (code === 'RATE_LIMITED') {
                            loginError.textContent = authData.error || 'Too many login attempts. Please wait and try again.';
                        } else if (code === 'ACCOUNT_DISABLED') {
                            loginError.textContent = authData.error || 'This staff account is inactive or deleted.';
                        } else if (code === 'TENANT_SUSPENDED') {
                            loginError.textContent = authData.error || 'This workspace is suspended. Please contact administrator.';
                        } else if (code === 'TENANT_NOT_FOUND') {
                            loginError.textContent = authData.error || 'Staff workspace was not found.';
                        } else {
                            loginError.textContent = authData.error || 'Invalid Login ID or password.';
                        }
                        loginError.style.display = 'block';
                    }
                    return;
                }
            } catch (serverErr) {
                console.warn('Render server auth unavailable; falling back to legacy Firestore verification:', serverErr && serverErr.message);
            }

            // Legacy compatibility fallback: read directly from Firestore so existing
            // users are never locked out before FIREBASE_SERVICE_ACCOUNT_JSON is set on Render.
            let snapshot = await tenantsCollection
                .where('tenantId', '==', uid)
                .limit(1)
                .get();

            if (!snapshot.empty) {
                const doc = snapshot.docs[0];
                const matched = { docId: doc.id, ...doc.data() };

                const validTenantPassword = await verifyTenantPassword(pass, matched);
                if (!validTenantPassword) {
                    throw new Error('INVALID_CREDENTIALS');
                }

                const licenseDays = getLicenseDaysRemaining(matched);
                if (licenseDays !== null && licenseDays < 0 && matched.status !== 'Suspended') {
                    try {
                        await doc.ref.update({
                            status: 'Suspended',
                            suspensionReason: 'License expired',
                            suspendedAt: firebase.firestore.FieldValue.serverTimestamp(),
                            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                        });
                        matched.status = 'Suspended';
                    } catch (expiryError) {
                        console.error('Login expiry suspension failed:', expiryError);
                    }
                }

                if (matched.status === 'Suspended') {
                    throw new Error('TENANT_SUSPENDED');
                }

                finishLogin(matched);
                return;
            }

            // Staff login: loginId is tenant-scoped and account must still exist.
            snapshot = await staffAccountsCollection
                .where('loginId', '==', uid)
                .limit(1)
                .get();

            if (snapshot.empty) {
                throw new Error('INVALID_CREDENTIALS');
            }

            const staffDoc = snapshot.docs[0];
            const staffAccount = { docId: staffDoc.id, ...staffDoc.data() };

            if (staffAccount.status === 'Inactive' || staffAccount.deleted === true) {
                throw new Error('ACCOUNT_DISABLED');
            }

            const validPassword = await verifyStaffPassword(pass, staffAccount);
            if (!validPassword) {
                throw new Error('INVALID_CREDENTIALS');
            }

            const tenantId = String(staffAccount.tenantId || '').trim().toLowerCase();
            if (!tenantId) throw new Error('TENANT_NOT_FOUND');

            const tenantSnapshot = await tenantsCollection
                .where('tenantId', '==', tenantId)
                .limit(1)
                .get();

            if (tenantSnapshot.empty) throw new Error('TENANT_NOT_FOUND');

            const tenantDoc = tenantSnapshot.docs[0];
            const tenant = { docId: tenantDoc.id, ...tenantDoc.data() };

            if (tenant.status === 'Suspended') throw new Error('TENANT_SUSPENDED');

            const tenantAllowed = getTenantAllowedFeatureKeys(tenant);
            const staffAllowed = Array.isArray(staffAccount.featureAccess)
                ? staffAccount.featureAccess.filter(key => tenantAllowed.includes(key))
                : tenantAllowed;

            // Load the tenant staff profile so legacy accounts also get the
            // correct staff name, role and branch at login time.
            let staffProfile = {};
            const profileId = String(staffAccount.staffId || staffDoc.id || '').trim();
            if (profileId) {
                try {
                    const profileSnap = await tenantsCollection.doc(tenantDoc.id).collection('staff').doc(profileId).get();
                    if (profileSnap.exists) staffProfile = profileSnap.data() || {};
                } catch (profileError) {
                    console.warn('Staff profile lookup failed:', profileError);
                }
            }

            const matchedStaff = {
                ...staffAccount,
                ...staffProfile,
                tenantId: tenant.tenantId || staffAccount.tenantId,
                agencyName: tenant.agencyName,
                headOffice: tenant.headOffice,
                contactPhone: tenant.contactPhone,
                subscriptionPlan: tenant.subscriptionPlan || 'Starter',
                tenantFeatureAccess: tenantAllowed,
                featureAccess: staffAllowed,
                // Carry the tenant's saved role-permission matrix into the
                // staff session. This avoids relying on a stale tenantsCache.
                rolePermissions: tenant.rolePermissions || {},
                role: 'staff',
                staffRole: staffAccount.role || staffAccount.staffRole || staffAccount.designation || staffProfile.role || staffProfile.staffRole || 'Viewer',
                staffId: staffAccount.staffId || staffProfile.staffId || staffDoc.id,
                // Preserve the actual account document ID so legacy-linked staff can change their own password.
                staffAccountDocId: staffDoc.id,
                branchId: staffAccount.branchId || staffProfile.branchId || '',
                branchName: staffAccount.branchName || staffProfile.branchName || '',
                staffLoginId: staffAccount.loginId
            };

            delete matchedStaff.passwordHash;
            delete matchedStaff.salt;
            delete matchedStaff.password;

            finishLogin(matchedStaff);
        } catch (error) {
            const code = error && error.message;
            const isExpectedAuthRejection = [
                'INVALID_CREDENTIALS',
                'ACCOUNT_DISABLED',
                'TENANT_SUSPENDED',
                'TENANT_NOT_FOUND',
                'RATE_LIMITED'
            ].includes(code);
            if (!isExpectedAuthRejection) {
                console.error('Login error:', error);
            }

            if (loginError) {
                if (code === 'INVALID_CREDENTIALS') {
                    loginError.textContent = 'Invalid Login ID or password.';
                } else if (code === 'RATE_LIMITED') {
                    loginError.textContent = 'Too many login attempts. Please wait and try again.';
                } else if (code === 'ACCOUNT_DISABLED') {
                    loginError.textContent = 'This staff account is inactive or deleted.';
                } else if (code === 'TENANT_SUSPENDED') {
                    loginError.textContent = 'This workspace is suspended. Please contact administrator.';
                } else if (code === 'TENANT_NOT_FOUND') {
                    loginError.textContent = 'Staff workspace was not found.';
                } else {
                    loginError.textContent = 'Login service error. Check Firebase connection/rules and try again.';
                }
                loginError.style.display = 'block';
            }
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = oldText || (currentAuthMode === 'admin' ? 'Unlock IT Master Console' : 'Launch Portal');
            }
        }
    }

    function logoutCurrentUser() {
        if (!confirm("Kya aap logout karna chahte hain?")) return;
        const activeToken = adminAuthToken || (window.hafAuthToken && window.hafAuthToken.get());
        if (activeToken) {
            const logoutPath = adminAuthToken ? '/api/admin/logout' : '/api/auth/logout';
            const url = window.hafApiUrl ? window.hafApiUrl(logoutPath) : logoutPath;
            fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + activeToken } }).catch(() => {});
        }
        if (window.hafAuthToken) window.hafAuthToken.clear();
        if (window.firebase && firebase.auth && firebase.auth().currentUser) {
            firebase.auth().signOut().catch(() => {});
        }
        setCurrentSessionUser(null);
        location.reload();
    }

    window.openChangeMyPasswordModal = function() {
        document.getElementById('cmp_oldPass').value = '';
        document.getElementById('cmp_newPass').value = '';
        document.getElementById('cmpError').textContent = 'Current password incorrect!';
        document.getElementById('cmpError').style.display = 'none';
        document.getElementById('changeMyPasswordModal').style.display = 'flex';
    };

    window.handleSaveMyPassword = async function(e) {
        e.preventDefault();
        const oldP = document.getElementById('cmp_oldPass').value.trim();
        const newP = document.getElementById('cmp_newPass').value.trim();
        const u = getCurrentSessionUser();

        if (!u) return;

        // Security hardening: require a stronger password for every password change.
        // Existing passwords remain usable so current users are not locked out.
        const strongPassword = newP.length >= 8 &&
            /[A-Za-z]/.test(newP) &&
            /[0-9]/.test(newP) &&
            newP !== oldP;
        if (!strongPassword) {
            const errorEl = document.getElementById('cmpError');
            errorEl.textContent = 'New password must be at least 8 characters, include a letter and a number, and differ from the current password.';
            errorEl.style.display = 'block';
            return;
        }

        if (u.role === 'superadmin') {
            const errorEl = document.getElementById('cmpError');
            try {
                const fetchFn = window.hafApiFetch || fetch;
                const res = await fetchFn('/api/admin/change-password', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        ...(adminAuthToken ? { Authorization: 'Bearer ' + adminAuthToken } : {})
                    },
                    body: JSON.stringify({ oldPassword: oldP, newPassword: newP })
                });
                const payload = await res.json().catch(() => ({}));
                if (!res.ok) {
                    errorEl.textContent = payload.error || 'Current password incorrect!';
                    errorEl.style.display = 'block';
                    return;
                }
                if (payload.token) {
                    adminAuthToken = payload.token;
                    if (window.hafAuthToken) window.hafAuthToken.set(payload.token);
                }
                alert("✓ Admin Master Password successfully update ho gaya!");
                document.getElementById('changeMyPasswordModal').style.display = 'none';
            } catch (error) {
                console.error('Admin password change error:', error);
                errorEl.textContent = 'Password update nahi ho paya. Dobara try karein.';
                errorEl.style.display = 'block';
            }
        } else {
            // Prefer Render server-side password update when a verified session token is active
            if (window.hafAuthToken && window.hafAuthToken.get()) {
                try {
                    const fetchFn = window.hafApiFetch || fetch;
                    const sRes = await fetchFn('/api/auth/change-password', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ oldPassword: oldP, newPassword: newP })
                    });
                    const sData = await sRes.json().catch(() => ({}));
                    if (sRes.ok && sData.ok) {
                        if (sData.token) window.hafAuthToken.set(sData.token);
                        alert("✓ Aapka password successfully update ho gaya!");
                        document.getElementById('changeMyPasswordModal').style.display = 'none';
                        return;
                    }
                    if (sRes.status === 401 || sRes.status === 400 || sRes.status === 403) {
                        const errorEl = document.getElementById('cmpError');
                        errorEl.textContent = sData.error || 'Current password incorrect!';
                        errorEl.style.display = 'block';
                        return;
                    }
                } catch (_) {}
            }
            try {
                if (u.role === 'staff') {
                    const staffId = String(u.staffId || '').trim();
                    if (!staffId) { document.getElementById('cmpError').style.display = 'block'; return; }
                    // New sessions carry the real account document ID. Older saved sessions
                    // fall back to the canonical staff ID, then search legacy staffId links.
                    let staffRef = staffAccountsCollection.doc(String(u.staffAccountDocId || staffId));
                    let staffSnap = await staffRef.get();
                    if (!staffSnap.exists && u.staffAccountDocId) {
                        staffRef = staffAccountsCollection.doc(staffId);
                        staffSnap = await staffRef.get();
                    }
                    if (!staffSnap.exists) {
                        const linked = await staffAccountsCollection.where('staffId', '==', staffId).limit(2).get();
                        if (!linked.empty) {
                            staffRef = linked.docs[0].ref;
                            staffSnap = linked.docs[0];
                        }
                    }
                    if (!staffSnap.exists) { document.getElementById('cmpError').style.display = 'block'; return; }
                    const account = staffSnap.data() || {};
                    const validCurrent = await verifyStaffPassword(oldP, account);
                    if (!validCurrent) { document.getElementById('cmpError').style.display = 'block'; return; }
                    const hashed = await makeStaffPasswordHash(newP);
                    await staffRef.set({
                        passwordHash: hashed.hash,
                        salt: hashed.salt,
                        password: firebase.firestore.FieldValue.delete(),
                        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                    }, {merge:true});
                    alert("✓ Staff password successfully update ho gaya!");
                    document.getElementById('changeMyPasswordModal').style.display = 'none';
                    return;
                }
                const uid = u.tenantId.toLowerCase();
                const snapshot = await tenantsCollection.where('tenantId', '==', uid).limit(1).get();
                if (!snapshot.empty) {
                    const doc = snapshot.docs[0];
                    const target = doc.data();
                    const validCurrent = await verifyTenantPassword(oldP, target);
                    if (validCurrent) {
                        const hashed = await makeStaffPasswordHash(newP);
                        await doc.ref.update({
                            passwordHash: hashed.hash,
                            salt: hashed.salt,
                            password: firebase.firestore.FieldValue.delete(),
                            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                        });
                        setCurrentSessionUser(u);
                        alert("✓ Aapka password successfully update ho gaya!");
                        document.getElementById('changeMyPasswordModal').style.display = 'none';
                    } else document.getElementById('cmpError').style.display = 'block';
                } else document.getElementById('cmpError').style.display = 'block';
            } catch (error) {
                console.error("Change login password error:", error);
                document.getElementById('cmpError').textContent = 'Password update nahi ho paya. Dobara try karein.';
                document.getElementById('cmpError').style.display = 'block';
            }
        }
    };

    window.switchView = function(viewKey) {
        window.showRejectedLeadsOnly = viewKey === 'rejected';
        if (viewKey === 'rejected') viewKey = 'pipeline';
        const activeUser = getCurrentSessionUser();
        // A stale view callback can run during logout/reload. Do not evaluate
        // tenant feature gates or show plan alerts when the login overlay is active.
        const authOverlay = document.getElementById('authOverlay');
        if (!activeUser || (authOverlay && authOverlay.style.display !== 'none')) return;
        const adminDashboardView = ADMIN_OPERATIONAL_VIEW_IDS.includes('view-' + viewKey);
        if (adminDashboardView && activeUser && activeUser.role === 'superadmin' && !inspectingTenantId) {
            setAdminOperationalDashboardHidden(true);
            return;
        }
        const requiredFeature = ({pipeline:'pipeline',disbursedhub:'disbursed',dealers:'dealerLedger',payoutdesk:'payoutDesk',followups:'followups',datahealth:'dataHealth',workflow:'smartWorkflow',analytics:'pipeline',automation:'pipeline'})[viewKey];
        if (requiredFeature && !isFeatureEnabled(requiredFeature)) {
            alert('Ye feature aapke current subscription plan mein enabled nahi hai. Plan upgrade ya admin se access enable karwayein.');
            return;
        }
        if (viewKey === 'payoutdesk' && !isPayoutDeskUnlocked) {
            document.getElementById('passwordGateModal').style.display = 'flex';
            document.getElementById('secretPinInput').value = '';
            document.getElementById('pinErrorMsg').style.display = 'none';
            return;
        }

        document.querySelectorAll('.tab-link').forEach(btn => btn.classList.remove('active'));
        
        const targetBtn = document.getElementById(
            viewKey === 'pipeline' ? (window.showRejectedLeadsOnly ? 'tabRejected' : 'tabPipeline') :
            viewKey === 'disbursedhub' ? 'tabDisbursed' :
            viewKey === 'dealers' ? 'tabDealers' :
            viewKey === 'payoutdesk' ? 'tabSecretPayouts' :
            viewKey === 'datahealth' ? 'tabDataHealth' :
            viewKey === 'workflow' ? 'tabWorkflow' :
            viewKey === 'analytics' ? 'tabAnalytics' :
            viewKey === 'automation' ? 'tabAutomation' : 'tabFollowups'
        );
        if (targetBtn) targetBtn.classList.add('active');

        const viewDisplayByKey = {
            pipeline: ['view-pipeline', 'grid'],
            disbursedhub: ['view-disbursedhub', 'block'],
            dealers: ['view-dealers', 'block'],
            payoutdesk: ['view-payoutdesk', 'block'],
            followups: ['view-followups', 'block'],
            datahealth: ['view-datahealth', 'block'],
            workflow: ['view-workflow', 'block'],
            analytics: ['view-analytics', 'block'],
            automation: ['view-automation', 'block']
        };
        // Use !important so stale/admin visibility styles cannot expose inactive views.
        Object.entries(viewDisplayByKey).forEach(([key, [id, display]]) => {
            const view = document.getElementById(id);
            if (!view) return;
            const requiredFeature = ({
                pipeline: 'pipeline', disbursedhub: 'disbursed', dealers: 'dealerLedger',
                payoutdesk: 'payoutDesk', followups: 'followups', datahealth: 'dataHealth',
                workflow: 'smartWorkflow', analytics: 'pipeline', automation: 'pipeline'
            })[key];
            const visible = key === viewKey && isFeatureEnabled(requiredFeature);
            view.style.setProperty('display', visible ? display : 'none', 'important');
            view.toggleAttribute('hidden', !visible);
            view.setAttribute('aria-hidden', visible ? 'false' : 'true');
        });

        // Re-render the selected module after every navigation event so it
        // uses the authenticated tenant scope and current reporting month.
        // Pipeline visibility is reasserted here because plan/permission refreshes
        // can run after a tab click and leave the parent or its child panels hidden.
        if (viewKey === 'pipeline') {
            const pipelineView = document.getElementById('view-pipeline');
            const canViewPipeline = isFeatureEnabled('pipeline');
            const canCreateLeads = canViewPipeline && hasStaffLeadPermission('Leads · Create/Edit');
            const canViewLeads = canViewPipeline && hasStaffLeadPermission('Leads · View');

            if (pipelineView) {
                pipelineView.toggleAttribute('hidden', !canViewPipeline);
                pipelineView.setAttribute('aria-hidden', canViewPipeline ? 'false' : 'true');
                pipelineView.style.setProperty('display', canViewPipeline ? 'grid' : 'none', 'important');
            }
            const leadForm = document.getElementById('colAddLeadForm');
            if (leadForm) {
                leadForm.toggleAttribute('hidden', !canCreateLeads);
                leadForm.setAttribute('aria-hidden', canCreateLeads ? 'false' : 'true');
                leadForm.style.setProperty('display', canCreateLeads ? 'block' : 'none', 'important');
            }
            const leadPanel = document.getElementById('clientPipelineTablePanel');
            if (leadPanel) {
                leadPanel.toggleAttribute('hidden', !canViewLeads);
                leadPanel.setAttribute('aria-hidden', canViewLeads ? 'false' : 'true');
                leadPanel.style.setProperty('display', canViewLeads ? 'block' : 'none', 'important');
            }

            if (canViewPipeline) {
                syncReportingMonthSelectors('liveMonthFilter');
                renderMetrics();
                renderViews();

                // One post-layout refresh covers tab switches that race with a
                // Firestore/plan visibility update. Never render into an inactive tab.
                window.requestAnimationFrame(() => {
                    const pipelineTab = document.getElementById(
                        window.showRejectedLeadsOnly ? 'tabRejected' : 'tabPipeline'
                    );
                    if (!pipelineTab || !pipelineTab.classList.contains('active')) return;
                    const view = document.getElementById('view-pipeline');
                    if (view && isFeatureEnabled('pipeline')) {
                        view.hidden = false;
                        view.setAttribute('aria-hidden', 'false');
                        view.style.setProperty('display', 'grid', 'important');
                        renderMetrics();
                        renderViews();
                    }
                });
            }
        }
        if (viewKey === 'disbursedhub') {
            syncReportingMonthSelectors('liveMonthFilter');
            renderDisbursedHubTable();
        }
        if (viewKey === 'workflow') renderSmartWorkflow();
        if (viewKey === 'dealers') renderDealerLedgerTable();
        if (viewKey === 'payoutdesk') renderPayoutDeskTable();
        rerenderActiveModule(viewKey);
        if (viewKey === 'followups') renderFollowups();
        if (viewKey === 'datahealth') renderDataHealth();
        if (viewKey === 'analytics' && window.hafUpgrades && typeof window.hafUpgrades.renderAnalyticsDashboard === 'function') {
            window.hafUpgrades.renderAnalyticsDashboard();
        }
        if (viewKey === 'automation' && window.hafNext && typeof window.hafNext.renderAutomationHub === 'function') {
            window.hafNext.renderAutomationHub();
        }
    };

    function lockPayoutDesk() {
        isPayoutDeskUnlocked = false;
        switchView('pipeline');
        alert("🔒 Payout Desk has been locked successfully.");
    }

    function closePasswordGate() {
        document.getElementById('passwordGateModal').style.display = 'none';
    }

    // Secret DSA Payout access credentials are stored as salted PBKDF2 hashes in Firestore.
    const payoutSecurityCollection = db.collection('payoutSecurity');
    const payoutPasswordIterations = 120000;
    function getPayoutTenantId() {
        const user = getCurrentSessionUser();
        return String(inspectingTenantId || (user && user.tenantId) || '').trim().toLowerCase();
    }
    function payoutUserSecurityRef(tenantId) {
        return payoutSecurityCollection.doc('user_' + encodeURIComponent(String(tenantId || '').trim().toLowerCase()));
    }
    function payoutPasswordIsStrong(value) {
        return typeof value === 'string' && value.length >= 8 && /[A-Za-z]/.test(value) && /[0-9]/.test(value);
    }
    function bytesToHex(bytes) {
        return Array.from(new Uint8Array(bytes)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    async function makePayoutPasswordHash(password, saltHex) {
        const salt = saltHex ? new Uint8Array((saltHex.match(/.{2}/g) || []).map(x => parseInt(x, 16))) : crypto.getRandomValues(new Uint8Array(16));
        const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
        const bits = await crypto.subtle.deriveBits({name:'PBKDF2', salt, iterations:payoutPasswordIterations, hash:'SHA-256'}, key, 256);
        return { salt: bytesToHex(salt), hash: bytesToHex(bits) };
    }
    async function verifyPayoutPassword(password, record) {
        if (!record || !record.passwordHash || !record.salt) return false;
        const computed = await makePayoutPasswordHash(password, record.salt);
        return timingSafeEqualHex(computed.hash, record.passwordHash);
    }
    async function readPayoutPasswordRecord(tenantId) {
        const snap = await payoutUserSecurityRef(tenantId).get();
        return snap.exists ? snap.data() : null;
    }
    async function readPayoutMasterRecord() {
        const snap = await payoutSecurityCollection.doc('master').get();
        return snap.exists ? snap.data() : null;
    }
    function showPayoutSecurityError(id, message) {
        const el = document.getElementById(id);
        if (el) { el.textContent = message; el.style.display = 'block'; }
    }
    function hidePayoutSecurityError(id) {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
    }
    window.openPayoutSecurityModal = async function() {
        if (!isFeatureEnabled('payoutDesk')) { alert('Payout Desk aapke plan mein enabled nahi hai.'); return; }
        const user = getCurrentSessionUser();
        if (!user) { alert('Pehle login karein.'); return; }
        const isAdmin = user.role === 'superadmin';
        document.getElementById('payoutOwnCurrentWrap').style.display = 'block';
        document.getElementById('payoutOwnCurrentPass').required = false;
        document.getElementById('payoutOwnCurrentPass').value = '';
        document.getElementById('payoutOwnNewPass').value = '';
        document.getElementById('payoutOwnConfirmPass').value = '';
        document.getElementById('payoutOwnPassError').style.display = 'none';
        document.getElementById('payoutAdminSecuritySection').style.display = isAdmin ? 'block' : 'none';
        document.getElementById('payoutMasterCurrentWrap').style.display = 'block';
        document.getElementById('payoutMasterCurrentPass').required = false;
        document.getElementById('payoutMasterCurrentPass').value = '';
        document.getElementById('payoutMasterNewPass').value = '';
        document.getElementById('payoutMasterConfirmPass').value = '';
        document.getElementById('payoutMasterPassError').style.display = 'none';
        document.getElementById('payoutAdminResetPass').value = '';
        document.getElementById('payoutAdminResetConfirm').value = '';
        document.getElementById('payoutAdminResetError').style.display = 'none';
        const tenantId = getPayoutTenantId();
        try {
            const own = tenantId ? await readPayoutPasswordRecord(tenantId) : null;
            document.getElementById('payoutOwnCurrentWrap').style.display = own ? 'block' : 'none';
            document.getElementById('payoutOwnCurrentPass').required = !!own;
            if (isAdmin) {
                const master = await readPayoutMasterRecord();
                document.getElementById('payoutMasterCurrentWrap').style.display = master ? 'block' : 'none';
                document.getElementById('payoutMasterCurrentPass').required = !!master;
                const select = document.getElementById('payoutAdminTargetTenant');
                select.innerHTML = '<option value="">Select user / tenant</option>';
                getStoredTenants().forEach(t => {
                    if (t && t.tenantId) {
                        const option = document.createElement('option');
                        option.value = t.tenantId;
                        option.textContent = (t.agencyName || t.tenantId) + ' (' + t.tenantId + ')';
                        select.appendChild(option);
                    }
                });
            }
        } catch (error) {
            console.error('Payout security settings load failed:', error);
            alert('Payout security settings load nahi ho payi. Firestore access/rules check karein.');
            return;
        }
        document.getElementById('payoutSecurityModal').style.display = 'flex';
    };
    window.handleSaveOwnPayoutPassword = async function(e) {
        e.preventDefault();
        const tenantId = getPayoutTenantId();
        if (!tenantId) { alert('Current user/tenant identify nahi hua.'); return; }
        const current = document.getElementById('payoutOwnCurrentPass').value;
        const next = document.getElementById('payoutOwnNewPass').value;
        const confirmNext = document.getElementById('payoutOwnConfirmPass').value;
        hidePayoutSecurityError('payoutOwnPassError');
        try {
            const ref = payoutUserSecurityRef(tenantId);
            const snap = await ref.get();
            if (snap.exists && !(await verifyPayoutPassword(current, snap.data()))) {
                showPayoutSecurityError('payoutOwnPassError', 'Current payout password galat hai.');
                return;
            }
            if (!payoutPasswordIsStrong(next) || next !== confirmNext) {
                showPayoutSecurityError('payoutOwnPassError', 'Password kam se kam 8 characters ka ho, letter aur number ho; dono password same hone chahiye.');
                return;
            }
            const hashed = await makePayoutPasswordHash(next);
            await ref.set({tenantId, passwordHash:hashed.hash, salt:hashed.salt, updatedAt:firebase.firestore.FieldValue.serverTimestamp(), updatedBy:tenantId}, {merge:true});
            alert('✓ Aapka payout password save ho gaya.');
            document.getElementById('payoutOwnCurrentPass').value = '';
            document.getElementById('payoutOwnNewPass').value = '';
            document.getElementById('payoutOwnConfirmPass').value = '';
        } catch (error) {
            console.error('Own payout password save failed:', error);
            showPayoutSecurityError('payoutOwnPassError', 'Password save nahi hua. Firestore rules/connection check karein.');
        }
    };
    window.handleSavePayoutMasterPassword = async function(e) {
        e.preventDefault();
        const user = getCurrentSessionUser();
        if (!user || user.role !== 'superadmin') { alert('Sirf admin universal payout password set/change kar sakta hai.'); return; }
        const current = document.getElementById('payoutMasterCurrentPass').value;
        const next = document.getElementById('payoutMasterNewPass').value;
        const confirmNext = document.getElementById('payoutMasterConfirmPass').value;
        hidePayoutSecurityError('payoutMasterPassError');
        try {
            const ref = payoutSecurityCollection.doc('master');
            const snap = await ref.get();
            if (snap.exists && !(await verifyPayoutPassword(current, snap.data()))) {
                showPayoutSecurityError('payoutMasterPassError', 'Current universal password galat hai.');
                return;
            }
            if (!payoutPasswordIsStrong(next) || next !== confirmNext) {
                showPayoutSecurityError('payoutMasterPassError', 'Universal password kam se kam 8 characters ka ho, letter aur number ho; confirmation match hona chahiye.');
                return;
            }
            const hashed = await makePayoutPasswordHash(next);
            await ref.set({passwordHash:hashed.hash, salt:hashed.salt, updatedAt:firebase.firestore.FieldValue.serverTimestamp(), updatedBy:user.tenantId || 'admin'}, {merge:true});
            alert('✓ Universal payout password set/update ho gaya.');
            document.getElementById('payoutMasterCurrentPass').value = '';
            document.getElementById('payoutMasterNewPass').value = '';
            document.getElementById('payoutMasterConfirmPass').value = '';
        } catch (error) {
            console.error('Universal payout password save failed:', error);
            showPayoutSecurityError('payoutMasterPassError', 'Universal password save nahi hua. Firestore rules/connection check karein.');
        }
    };
    window.handleAdminResetPayoutPassword = async function(e) {
        e.preventDefault();
        const user = getCurrentSessionUser();
        if (!user || user.role !== 'superadmin') { alert('Sirf admin user password reset kar sakta hai.'); return; }
        const tenantId = document.getElementById('payoutAdminTargetTenant').value;
        const next = document.getElementById('payoutAdminResetPass').value;
        const confirmNext = document.getElementById('payoutAdminResetConfirm').value;
        hidePayoutSecurityError('payoutAdminResetError');
        if (!tenantId) { showPayoutSecurityError('payoutAdminResetError', 'Pehle user select karein.'); return; }
        if (!payoutPasswordIsStrong(next) || next !== confirmNext) {
            showPayoutSecurityError('payoutAdminResetError', 'Password kam se kam 8 characters ka ho, letter aur number ho; confirmation match hona chahiye.');
            return;
        }
        try {
            const hashed = await makePayoutPasswordHash(next);
            await payoutUserSecurityRef(tenantId).set({tenantId, passwordHash:hashed.hash, salt:hashed.salt, updatedAt:firebase.firestore.FieldValue.serverTimestamp(), updatedBy:user.tenantId || 'admin', resetByAdmin:true}, {merge:true});
            alert('✓ Selected user ka payout password reset ho gaya.');
            document.getElementById('payoutAdminResetPass').value = '';
            document.getElementById('payoutAdminResetConfirm').value = '';
        } catch (error) {
            console.error('Admin payout password reset failed:', error);
            showPayoutSecurityError('payoutAdminResetError', 'Password reset nahi hua. Firestore rules/connection check karein.');
        }
    };
    function handlePinSubmit(e) {
        e.preventDefault();
        const entered = document.getElementById('secretPinInput').value;
        const user = getCurrentSessionUser();
        const tenantId = getPayoutTenantId();
        const errorEl = document.getElementById('pinErrorMsg');
        errorEl.style.display = 'none';
        (async () => {
            try {
                const master = await readPayoutMasterRecord();
                if (master && await verifyPayoutPassword(entered, master)) {
                    isPayoutDeskUnlocked = true;
                    document.getElementById('passwordGateModal').style.display = 'none';
                    switchView('payoutdesk');
                    return;
                }
                const own = tenantId ? await readPayoutPasswordRecord(tenantId) : null;
                if (own && await verifyPayoutPassword(entered, own)) {
                    isPayoutDeskUnlocked = true;
                    document.getElementById('passwordGateModal').style.display = 'none';
                    switchView('payoutdesk');
                    return;
                }
                if (!own) {
                    errorEl.textContent = 'Aapka payout password abhi set nahi hai. “Set / Change Password” par tap karke password banayein.';
                } else {
                    errorEl.textContent = 'Invalid payout password.';
                }
                errorEl.style.display = 'block';
            } catch (error) {
                console.error('Payout password verification failed:', error);
                errorEl.textContent = 'Payout password verify nahi hua. Internet/Firestore rules check karein.';
                errorEl.style.display = 'block';
            }
        })();
    }

    // Central subscription entitlements. UI gating is for presentation; Firestore rules/server checks are still required for security.
    const PLAN_FEATURES = {
        Starter: ['pipeline', 'followups', 'documents'],
        Professional: ['pipeline', 'disbursed', 'dealerLedger', 'followups', 'documents', 'emiCalculator', 'affordability', 'reports'],
        Business: ['pipeline', 'disbursed', 'dealerLedger', 'payoutDesk', 'followups', 'dataHealth', 'smartWorkflow', 'documents', 'emiCalculator', 'affordability', 'reports', 'backupExport'],
        Enterprise: ['pipeline', 'disbursed', 'dealerLedger', 'payoutDesk', 'followups', 'dataHealth', 'smartWorkflow', 'documents', 'emiCalculator', 'affordability', 'reports', 'backupExport']
    };
    const FEATURE_CATALOG = [
        ['pipeline', 'Lead / Customer Pipeline'],
        ['disbursed', 'Disbursed Files & Clearance Hub'],
        ['dealerLedger', 'Dealer / Broker Ledger & Statements'],
        ['payoutDesk', 'Private DSA Payout Desk'],
        ['followups', 'Follow-up Dashboard'],
        ['dataHealth', 'Data Health & Duplicate Scan'],
        ['smartWorkflow', 'Smart Workflow / Action Center'],
        ['documents', 'Customer Document Tracker'],
        ['emiCalculator', 'EMI Calculator'],
        ['affordability', 'Loan Affordability Calculator'],
        ['reports', 'Reports & CSV Export'],
        ['backupExport', 'CRM Backup / Data Export']
    ];
    // Role-based staff defaults: tenant plan is always the upper limit, while the
    // checkboxes remain editable so an admin can customize an individual staff account.
    const STAFF_ROLE_DEFAULT_FEATURES = {
        Administrator: FEATURE_CATALOG.map(item => item[0]),
        Manager: ['pipeline', 'disbursed', 'dealerLedger', 'followups', 'dataHealth', 'documents', 'emiCalculator', 'affordability', 'reports'],
        'Branch Manager': ['pipeline', 'disbursed', 'dealerLedger', 'followups', 'dataHealth', 'documents', 'emiCalculator', 'affordability', 'reports'],
        Operations: ['pipeline', 'disbursed', 'followups', 'documents', 'reports'],
        'Sales Executive': ['pipeline', 'followups', 'documents', 'emiCalculator', 'affordability'],
        Viewer: ['pipeline', 'reports']
    };
    function getStaffRoleDefaultFeatureKeys(role, tenantAllowed) {
        const configured = STAFF_ROLE_DEFAULT_FEATURES[String(role || '').trim()] || STAFF_ROLE_DEFAULT_FEATURES.Viewer;
        return configured.filter(key => tenantAllowed.includes(key));
    }
    window.applyStaffRoleDefaultFeatureAccess = function(forceRoleDefaults = true) {
        if (!forceRoleDefaults) return;
        renderManagementStaffFeatureAccess(getStaffRoleDefaultFeatureKeys(
            document.getElementById('mhStaffRole')?.value,
            getManagementAllowedStaffFeatures()
        ));
    };

    function resolveFeatureTenant() {
        const user = getCurrentSessionUser();
        const tenantId = inspectingTenantId || (user && user.role !== 'superadmin' ? user.tenantId : '');
        if (!tenantId) return user && user.role === 'superadmin' ? { role: 'superadmin' } : null;
        // During a staff login, the tenant record was just fetched from Firestore.
        // Prefer that fresh plan snapshot over an older tenant cached in localStorage;
        // otherwise the UI can incorrectly claim that the tenant's plan disables a feature.
        if (!inspectingTenantId && user && user.role !== 'superadmin' &&
            String(user.tenantId || '').toLowerCase() === String(tenantId).toLowerCase() &&
            user.subscriptionPlan) {
            return { ...user, featureAccess: Array.isArray(user.tenantFeatureAccess) ? user.tenantFeatureAccess : user.featureAccess };
        }
        const pool = typeof getStoredTenants === 'function' ? getStoredTenants() : [];
        return pool.find(t => String(t.tenantId || '').toLowerCase() === String(tenantId).toLowerCase()) || (user && String(user.tenantId || '').toLowerCase() === String(tenantId).toLowerCase() ? user : null);
    }
    function getTenantAllowedFeatureKeys(tenant) {
        if (!tenant) return [];
        const plan = String(tenant.subscriptionPlan || 'Starter');
        return plan === 'Custom' ? (Array.isArray(tenant.featureAccess) ? tenant.featureAccess : []) : (PLAN_FEATURES[plan] || PLAN_FEATURES.Starter);
    }
    function isFeatureEnabled(featureKey) {
        const user = getCurrentSessionUser();
        if (user && user.role === 'superadmin' && !inspectingTenantId) return true;
        const tenant = resolveFeatureTenant();
        // Fail closed when a tenant record is missing or not loaded. A missing
        // tenant must never silently grant access to every feature.
        if (!tenant) return false;
        const tenantAllowed = getTenantAllowedFeatureKeys(tenant);
        if (user && user.role === 'staff') {
            const staffAllowed = Array.isArray(user.featureAccess) ? user.featureAccess : tenantAllowed;
            return tenantAllowed.includes(featureKey) && staffAllowed.includes(featureKey);
        }
        return tenantAllowed.includes(featureKey);
    }
    function requireFeatureAccess(featureKey, featureLabel) {
        // Do not show plan alerts on the login screen or after logout. A plan
        // warning is only meaningful during an authenticated tenant session.
        const user = getCurrentSessionUser();
        if (!user) return false;
        if (isFeatureEnabled(featureKey)) return true;
        const tenant = resolveFeatureTenant();
        const plan = String(tenant && tenant.subscriptionPlan || user.subscriptionPlan || 'Starter');
        alert('Aapka current plan ' + plan + ' hai. ' + (featureLabel || 'Ye feature') + ' is plan mein enabled nahi hai. Is feature ke liye subscription plan upgrade karein ya administrator se sampark karein.');
        return false;
    }
    // IT Master Admin dashboard-only visibility guard.
    // These operational CRM modules remain fully available to tenant CRM users
    // and when the Master Admin explicitly inspects a tenant.
    const ADMIN_OPERATIONAL_TAB_IDS = [
        'tabDisbursed',
        'tabDealers',
        'tabSecretPayouts',
        'tabFollowups',
        'tabDataHealth',
        'tabWorkflow',
        'tabAnalytics',
        'tabAutomation'
    ];
    const ADMIN_OPERATIONAL_VIEW_IDS = [
        'view-disbursedhub',
        'view-dealers',
        'view-payoutdesk',
        'view-followups',
        'view-datahealth',
        'view-workflow',
        'view-analytics',
        'view-automation'
    ];
    const ADMIN_OPERATIONAL_METRIC_IDS = [
        'dashboardOperationalMetrics',
        'adminMetricOverdue',
        'adminMetricDueToday',
        'adminMetricNoFollowup',
        'adminMetricDocsPending',
        'cardCustomerHold'
    ];

    function setAdminOperationalDashboardHidden(hidden) {
        const root = document.documentElement;
        const body = document.body;
        [root, body].forEach(node => {
            if (node) node.classList.toggle('admin-operational-hidden', !!hidden);
        });

        const allIds = [
            ...ADMIN_OPERATIONAL_TAB_IDS,
            ...ADMIN_OPERATIONAL_VIEW_IDS,
            ...ADMIN_OPERATIONAL_METRIC_IDS
        ];
        allIds.forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            el.toggleAttribute('hidden', !!hidden);
            if (hidden) {
                el.style.setProperty('display', 'none', 'important');
                el.setAttribute('aria-hidden', 'true');
            } else {
                el.style.removeProperty('display');
                el.removeAttribute('hidden');
                el.setAttribute('aria-hidden', 'false');
            }
        });
    }

    function applyPlanFeatureGates() {
        const activeUser = getCurrentSessionUser();
        const isMasterAdminDesk = !!(activeUser && activeUser.role === 'superadmin' && !inspectingTenantId);
        const mappings = {
            tabPipeline:'pipeline', 'view-pipeline':'pipeline',
            tabDisbursed:'disbursed', 'view-disbursedhub':'disbursed',
            tabDealers:'dealerLedger', 'view-dealers':'dealerLedger',
            tabSecretPayouts:'payoutDesk', 'view-payoutdesk':'payoutDesk',
            tabFollowups:'followups', 'view-followups':'followups',
            tabDataHealth:'dataHealth', 'view-datahealth':'dataHealth',
            tabWorkflow:'smartWorkflow', 'view-workflow':'smartWorkflow',
            tabAnalytics:'pipeline', 'view-analytics':'pipeline',
            tabAutomation:'pipeline', 'view-automation':'pipeline'
        };
        const viewTabIds = {
            'view-pipeline':'tabPipeline',
            'view-disbursedhub':'tabDisbursed',
            'view-dealers':'tabDealers',
            'view-payoutdesk':'tabSecretPayouts',
            'view-followups':'tabFollowups',
            'view-datahealth':'tabDataHealth',
            'view-workflow':'tabWorkflow',
            'view-analytics':'tabAnalytics',
            'view-automation':'tabAutomation'
        };
        const viewDisplayValues = {
            'view-pipeline':'grid',
            'view-disbursedhub':'block',
            'view-dealers':'block',
            'view-payoutdesk':'block',
            'view-followups':'block',
            'view-datahealth':'block',
            'view-workflow':'block',
            'view-analytics':'block',
            'view-automation':'block'
        };

        // Hide unavailable modules completely. Do not leave a clickable tab/button
        // that produces a "plan not enabled" alert for the tenant.
        Object.entries(mappings).forEach(([id, feature]) => {
            const el = document.getElementById(id);
            if (!el) return;
            const enabled = isFeatureEnabled(feature);
            const isView = Object.prototype.hasOwnProperty.call(viewTabIds, id);
            const tab = isView ? document.getElementById(viewTabIds[id]) : null;
            const isActiveView = !!(tab && tab.classList.contains('active')) || (id === 'view-pipeline' && !!document.getElementById('tabRejected')?.classList.contains('active'));
            // The IT Master Admin desk is tenant-management only. Do not let
            // plan-gate rendering reveal the tenant operational CRM underneath it.
            // The Master Admin tenant cards live inside #view-pipeline.
            // Keep that parent layout visible for the admin deck, while its
            // customer pipeline/form children remain hidden by admin permissions.
            const visible = isMasterAdminDesk && id === 'view-pipeline'
                ? true
                : (!isMasterAdminDesk && enabled && (!isView || isActiveView));
            el.toggleAttribute('hidden', !visible);
            el.setAttribute('aria-hidden', visible ? 'false' : 'true');
            el.style.setProperty('display', visible ? (isView ? viewDisplayValues[id] : '') : 'none', 'important');
        });

        const selectorMappings = [
            ['#colAddLeadForm', 'pipeline'],
            ['#clientPipelineTablePanel', 'pipeline'],
            ['#cardCustomerHold', 'followups'],
            ['[onclick*="openDocumentTracker"]', 'documents'],
            ['[onclick*="showDocumentsComingSoon"]', 'documents'],
            ['[onclick*="openEmiCalculator"]', 'emiCalculator'],
            ['[onclick*="openAffordabilityCalculator"]', 'affordability'],
            ['[onclick*="openDealerStatementModal"]', 'reports'],
            ['[onclick*="downloadCRMBackup"]', 'backupExport'],
            ['[onclick*="exportToCSV"]', 'reports'],
            ['[onclick*="exportFollowupsCSV"]', 'followups'],
            ['[onclick*="openManagementHub"]', 'pipeline']
        ];
        selectorMappings.forEach(([selector, feature]) => {
            const enabled = !isMasterAdminDesk && isFeatureEnabled(feature);
            document.querySelectorAll(selector).forEach(el => {
                el.toggleAttribute('hidden', !enabled);
                el.setAttribute('aria-hidden', enabled ? 'false' : 'true');
                el.style.setProperty('display', enabled ? '' : 'none', 'important');
            });
        });

        // Plan-specific controls in Management & Reports.
        const moduleFeatureMap = {
            staff:'pipeline', branches:'pipeline', leads:'pipeline',
            reports:'reports', permissions:'pipeline'
        };
        document.querySelectorAll('[data-management-module]').forEach(el => {
            const key = el.getAttribute('data-management-module');
            const enabled = isFeatureEnabled(moduleFeatureMap[key] || 'pipeline');
            el.toggleAttribute('hidden', !enabled);
            el.setAttribute('aria-hidden', enabled ? 'false' : 'true');
            el.style.setProperty('display', enabled ? '' : 'none', 'important');
        });
        const reportsEnabled = isFeatureEnabled('reports');
        const reportsPanel = document.getElementById('managementPanelReports');
        if (reportsPanel && !reportsEnabled) {
            reportsPanel.style.setProperty('display', 'none', 'important');
            reportsPanel.setAttribute('hidden', '');
            reportsPanel.setAttribute('aria-hidden', 'true');
        }

        // Calculator, documents and backup containers may be opened by more than
        // one button, so hide their entry points consistently for the active plan.
        const extraFeatureSelectors = [
            ['#documentTrackerModal, #documentTrackerModal button', 'documents'],
            ['#emiCalculatorModal, #emiCalculatorModal button', 'emiCalculator'],
            ['#affordabilityCalculatorModal, #affordabilityCalculatorModal button', 'affordability'],
            ['#dealerStatementModal, #dealerStatementModal button', 'reports']
        ];
        extraFeatureSelectors.forEach(([selector, feature]) => {
            if (isFeatureEnabled(feature)) return;
            document.querySelectorAll(selector).forEach(el => {
                el.style.setProperty('display', 'none', 'important');
                el.setAttribute('aria-hidden', 'true');
            });
        });

        ['lbl-disburse-leads', 'lbl-month-business'].forEach(id => {
            const label = document.getElementById(id);
            const card = label && label.closest('.metric-card');
            if (card) card.style.setProperty('display', isFeatureEnabled('disbursed') ? '' : 'none', 'important');
        });
        const exportBtn = document.getElementById('btnExportExcel');
        if (exportBtn) exportBtn.style.setProperty('display', !isMasterAdminDesk && isFeatureEnabled('reports') ? '' : 'none', 'important');
    }
    window.handleSubscriptionPlanChange = function() {
        const plan = document.getElementById('t_subscriptionPlan').value;
        const wrap = document.getElementById('customFeatureAccessWrap');
        if (!wrap) return;
        wrap.style.display = plan === 'Custom' ? 'block' : 'none';
        const current = new Set(Array.from(document.querySelectorAll('#customFeatureAccessList input:checked')).map(el => el.value));
        const defaults = plan === 'Custom' ? current : new Set(PLAN_FEATURES[plan] || []);
        document.querySelectorAll('#customFeatureAccessList input[type="checkbox"]').forEach(el => { el.checked = defaults.has(el.value); });
        const summary = document.getElementById('customFeatureAccessSummary');
        if (summary) summary.textContent = plan === 'Custom' ? 'Custom plan: sirf checked features user ko milenge.' : 'Is plan ke default features apply honge; Custom select karne par alag access set kar sakte hain.';
    };
    function renderCustomFeatureAccess(selected) {
        const list = document.getElementById('customFeatureAccessList');
        if (!list) return;
        const chosen = new Set(Array.isArray(selected) ? selected : []);
        list.innerHTML = '';
        FEATURE_CATALOG.forEach(([key, label]) => {
            const row = document.createElement('label');
            row.style.cssText = 'display:flex;align-items:center;gap:9px;padding:8px 10px;border:1px solid var(--card-border);border-radius:7px;background:#0f121a;';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox'; checkbox.value = key; checkbox.checked = chosen.has(key);
            checkbox.style.cssText = 'width:auto;min-width:16px;';
            const text = document.createElement('span'); text.textContent = label;
            row.appendChild(checkbox); row.appendChild(text); list.appendChild(row);
        });
        window.handleSubscriptionPlanChange();
    }
    function applyPortalPermissions() {
        const u = getCurrentSessionUser();
        if (!u) {
            document.getElementById('authOverlay').style.display = 'flex';
            return;
        }
        document.getElementById('authOverlay').style.display = 'none';
        renderClientLicenseNotice(u);
        applyPlanFeatureGates();

        if (inspectingTenantId) {
            setAdminOperationalDashboardHidden(false);
            document.getElementById('activeUserBadge').textContent = `👁️ Viewing: ${inspectingTenantId}`;
            document.getElementById('headerTenantBrand').textContent = `🚗 ${inspectingTenantId.toUpperCase()} CRM`;
            document.getElementById('btnExitUserView').style.display = 'inline-block';
            document.getElementById('btnChangeMyPass').style.display = 'none';
            document.getElementById('btnExportExcel').style.display = 'none';
            
            document.getElementById('crmNavTabsBar').style.display = 'flex';
            document.getElementById('colAddLeadForm').style.display = isFeatureEnabled('pipeline') && hasStaffLeadPermission('Leads · Create/Edit') ? 'block' : 'none';
            document.querySelector('.crm-container').classList.remove('admin-mode');
            document.getElementById('adminUserMasterDeck').style.display = 'none';
            document.getElementById('clientPipelineTablePanel').style.display = isFeatureEnabled('pipeline') && hasStaffLeadPermission('Leads · View') ? 'block' : 'none';
            document.getElementById('cardCustomerHold').style.display = isFeatureEnabled('followups') ? 'block' : 'none';
            document.getElementById('tabSecretPayouts').style.display = isFeatureEnabled('payoutDesk') ? 'flex' : 'none';
            refreshDealerDropdowns();
            switchView('pipeline');
            // Reapply plan restrictions after tenant-view setup, because legacy
            // setup code above may set some tabs/buttons visible unconditionally.
            applyPlanFeatureGates();
            return;
        }

        document.getElementById('btnExitUserView').style.display = 'none';

        if (u.role === 'superadmin') {
            setAdminOperationalDashboardHidden(true);
            document.getElementById('crmNavTabsBar').style.display = 'none';
            document.getElementById('activeUserBadge').textContent = `👑 IT Master Admin`;
            document.getElementById('headerTenantBrand').textContent = `⚡ Heritage FinTech Core`;
            document.getElementById('btnChangeMyPass').style.display = 'inline-block';
            document.getElementById('btnExportExcel').style.display = 'none'; 
            
            document.getElementById('colAddLeadForm').style.display = 'none';
            document.querySelector('.crm-container').classList.add('admin-mode');
            document.getElementById('cardCustomerHold').style.display = 'none';

            document.getElementById('adminUserMasterDeck').style.display = 'block';
            document.getElementById('clientPipelineTablePanel').style.display = 'none';
            renderAdminMasterUserCards();
        } else {
            setAdminOperationalDashboardHidden(false);
            const managementBtn=document.querySelector('[onclick*="openManagementHub"]');
            if(managementBtn) managementBtn.style.display = u.role === 'staff' ? 'none' : '';
            document.getElementById('crmNavTabsBar').style.display = 'flex';
            document.getElementById('activeUserBadge').textContent = `👤 ${u.agencyName}`;
            document.getElementById('headerTenantBrand').textContent = `🚗 ${u.agencyName} CRM`;
            document.getElementById('btnChangeMyPass').style.display = 'inline-block';
            document.getElementById('btnExportExcel').style.display = 'none'; 

            document.getElementById('colAddLeadForm').style.display = hasStaffLeadPermission('Leads · Create/Edit') ? 'block' : 'none';
            document.querySelector('.crm-container').classList.remove('admin-mode');
            document.getElementById('adminUserMasterDeck').style.display = 'none';
            document.getElementById('clientPipelineTablePanel').style.display = hasStaffLeadPermission('Leads · View') ? 'block' : 'none';
            document.getElementById('cardCustomerHold').style.display = 'block';
            document.getElementById('tabSecretPayouts').style.display = 'flex';
            refreshDealerDropdowns();
            // Apply feature visibility first, then select the default view so enabled
            // modules remain hidden until their own navigation tab is opened.
            applyPlanFeatureGates();
            switchView('pipeline');
            // Firestore may deliver the initial leads snapshot before login finishes.
            // Re-render with the authenticated tenant scope immediately after portal setup
            // so leads appear without requiring a manual browser refresh.
            renderMetrics();
            renderViews();
            renderDisbursedHubTable();
            renderDealerLedgerTable();
        }
    }

    function renderAdminSaaSMetrics(tenants) {
        const list = Array.isArray(tenants) ? tenants : [];
        const active = list.filter(t => t.status === 'Active');
        const suspended = list.filter(t => t.status !== 'Active');
        const mrr = active.reduce((sum, t) => sum + (Number(t.rentAmount) || 0), 0);
        const expiring = active.filter(t => {
            const days = getLicenseDaysRemaining(t);
            return days !== null && days >= 0 && days <= 7;
        }).length;
        const setMetric = (id, value) => {
            const el = document.getElementById(id);
            if (el) el.textContent = value;
        };
        setMetric('saasMetricTenants', list.length);
        setMetric('saasMetricActive', active.length);
        setMetric('saasMetricMRR', formatINR(mrr));
        setMetric('saasMetricExpiring', expiring);
        setMetric('saasMetricSuspended', suspended.length);
    }

    function renderAdminMasterUserCards() {
        const tenants = getStoredTenants();
        renderAdminSaaSMetrics(tenants);
        renderAdminLicenseExpiryAlerts();
        if (!Array.isArray(tenants)) return;
        const container = document.getElementById('userCardsContainer');
        container.innerHTML = '';

        tenants.forEach(t => {
            let uLiveFiles = 0, uLiveAmt = 0;
            let uDisFiles = 0, uDisAmt = 0;

            leads.forEach(l => {
                const c = (l.tenantId || l.createdBy || 'heritage auto finance').toLowerCase();
                const isMatch = (c === t.tenantId.toLowerCase()) || 
                                (t.tenantId.includes('heritage') && (!c || c === 'admin'));

                if (isMatch) {
                    const lAmt = Number(String(l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
                    const disAmt = Number(String(l.disbursedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
                    if (l.status !== 'Disbursed' && l.status !== 'Rejected') {
                        uLiveFiles++;
                        uLiveAmt += lAmt;
                    }
                    if (l.status === 'Disbursed') {
                        uDisFiles++;
                        uDisAmt += disAmt;
                    }
                }
            });

            const card = document.createElement('div');
            card.className = 'user-master-card';
            card.innerHTML = `
                <div>
                    <div style="font-size:1.1rem; font-weight:700; color:var(--primary);">🏢 ${escapeHtml(t.agencyName)}</div>
                    <div style="font-size:0.75rem; color:var(--text-muted); margin-top:3px;">
                        Username: <strong style="color:var(--text);">${escapeHtml(t.tenantId)}</strong> | Plan: <strong style="color:#c084fc;">${escapeHtml(t.subscriptionPlan || 'Starter')}</strong> | Office: <strong style="color:#38bdf8;">${escapeHtml(t.headOffice || 'Mehsana')}</strong> | Phone: <strong style="color:#4ade80;">${escapeHtml(t.contactPhone || '-')}</strong> | Rent: <strong>₹${Number(t.rentAmount) || 0}/mo</strong> | Status: <span class="badge ${t.status === 'Active' ? 'badge-Active' : 'badge-Suspended'}">${escapeHtml(t.status)}</span>
                    </div>
                </div>

                <div style="display:flex; gap:8px; flex-wrap:wrap;">
                    <div class="user-stat-pill">
                        <div class="num" style="color:var(--primary);">${uLiveFiles}</div>
                        <div class="sub">Live Files</div>
                    </div>
                    <div class="user-stat-pill">
                        <div class="num">${formatINR(uLiveAmt)}</div>
                        <div class="sub">Live Amt</div>
                    </div>
                    <div class="user-stat-pill">
                        <div class="num" style="color:var(--success);">${uDisFiles}</div>
                        <div class="sub">Disbursed</div>
                    </div>
                    <div class="user-stat-pill">
                        <div class="num" style="color:var(--success);">${formatINR(uDisAmt)}</div>
                        <div class="sub">Disbursed Amt</div>
                    </div>
                </div>

                <div style="display:flex; gap:6px; flex-wrap:wrap;">
                    <button class="btn-action" style="background:#f59e0b; color:#000; font-weight:700;" onclick="openEditTenantModal('${escapeJsString(t.tenantId)}')">⚙️ Manage License</button>
                    <button class="btn-action" style="background:#38bdf8; color:#000; font-weight:700;" onclick="openAdminRentBillModal('${escapeJsString(t.tenantId)}', '${escapeJsString(t.agencyName)}', ${Number(t.rentAmount) || 0}, '${escapeJsString(t.expiryDate)}', '${escapeJsString(t.subscriptionPlan || 'Starter')}')">🧾 Bill</button>
                    <button class="btn-action" style="background:#10b981; color:#000; font-weight:700;" onclick="openAdminTenantReportModal('${escapeJsString(t.tenantId)}', '${escapeJsString(t.agencyName)}')">📊 Report</button>
                    <button class="btn-action" style="background:var(--saas); color:#000; font-weight:700;" onclick="inspectUserPortal('${escapeJsString(t.tenantId)}')">👁️ View</button>
                    <button class="btn-quick btn-del" onclick="deleteTenantAccount('${escapeJsString(t.tenantId)}')">🗑️</button>
                </div>
            `;
            container.appendChild(card);
        });
    }

    window.openEditTenantModal = function(tid) {
        const tenants = getStoredTenants();
        const t = tenants.find(x => x.tenantId && x.tenantId.toLowerCase() === tid.toLowerCase());
        if (!t) return;

        document.getElementById('tenantModalTitle').textContent = "⚙️ Manage Client License & Validity";
        document.getElementById('isEditingTenant').value = "true";
        document.getElementById('t_tenantId').value = t.tenantId;
        document.getElementById('t_tenantId').readOnly = true;
        document.getElementById('t_agencyName').value = t.agencyName || '';
        document.getElementById('t_headOffice').value = t.headOffice || 'Mehsana, Gujarat';
        document.getElementById('t_contactPhone').value = t.contactPhone || '+91 7600211085';
        document.getElementById('t_password').value = '';
        document.getElementById('t_password').required = false;
        const reqMark = document.getElementById('t_passwordRequiredMark');
        if (reqMark) reqMark.textContent = '(blank = keep current)';
        document.getElementById('t_monthlyRent').value = t.rentAmount || 0;
        document.getElementById('t_subscriptionPlan').value = t.subscriptionPlan || 'Starter';
        renderCustomFeatureAccess(t.featureAccess || []);
        document.getElementById('t_expiryDate').value = t.expiryDate || '';
        document.getElementById('t_status').value = t.status || 'Active';

        document.getElementById('saasTenantModal').style.display = 'flex';
    };

    window.openAddTenantModal = function() {
        document.getElementById('tenantModalTitle').textContent = "➕ Onboard New Client (Tenant Agency)";
        document.getElementById('isEditingTenant').value = "false";
        document.getElementById('t_tenantId').value = '';
        document.getElementById('t_tenantId').readOnly = false;
        document.getElementById('t_agencyName').value = '';
        document.getElementById('t_headOffice').value = 'Mehsana, Gujarat';
        document.getElementById('t_contactPhone').value = '';
        document.getElementById('t_password').value = '';
        document.getElementById('t_password').required = true;
        const reqMark = document.getElementById('t_passwordRequiredMark');
        if (reqMark) reqMark.textContent = '*';
        document.getElementById('t_monthlyRent').value = '3000';
        document.getElementById('t_subscriptionPlan').value = 'Starter';
        renderCustomFeatureAccess([]);
        const d = new Date(); d.setFullYear(d.getFullYear() + 1);
        document.getElementById('t_expiryDate').value = d.toISOString().split('T')[0];
        document.getElementById('t_status').value = 'Active';

        document.getElementById('saasTenantModal').style.display = 'flex';
    };

    function closeAddTenantModal() {
        document.getElementById('saasTenantModal').style.display = 'none';
    }

    async function handleSaveTenantClient(e) {
        e.preventDefault();
        const user = getCurrentSessionUser();
        if (!user || user.role !== 'superadmin' || !adminAuthToken) {
            alert('Admin authentication required.');
            return;
        }
        const isEditing = document.getElementById('isEditingTenant').value === "true";
        const tid = document.getElementById('t_tenantId').value.trim().toLowerCase();
        const agency = document.getElementById('t_agencyName').value.trim();
        const headOffice = document.getElementById('t_headOffice').value.trim();
        const contactPhone = document.getElementById('t_contactPhone').value.trim();
        const pass = document.getElementById('t_password').value.trim();
        const rent = Number(document.getElementById('t_monthlyRent').value) || 0;
        const subscriptionPlan = document.getElementById('t_subscriptionPlan').value || 'Starter';
        const featureAccess = subscriptionPlan === 'Custom' ? Array.from(document.querySelectorAll('#customFeatureAccessList input:checked')).map(el => el.value) : null;
        if (subscriptionPlan === 'Custom' && !featureAccess.length) { alert('Custom plan ke liye kam se kam ek feature select karein.'); return; }
        const exp = document.getElementById('t_expiryDate').value;
        const stat = document.getElementById('t_status').value;

        if (!tid || !agency || !headOffice || !contactPhone || (!isEditing && !pass)) {
            alert("Sabhi required fields bharein (Client ID, Agency Name, Head Office, Contact Phone" + (isEditing ? "" : ", Password") + ").");
            return;
        }
        if (pass && !staffPasswordIsStrong(pass)) {
            alert("Password kam se kam 8 characters ka ho aur usme letter aur number dono hon.");
            return;
        }
        if (stat === 'Active' && exp && getLicenseDaysRemaining({expiryDate:exp}) < 0) {
            alert("Expired license ko Active karne ke liye pehle Rent Expiry Date ko aaj ya future date par extend karein. Isse existing data safe rahega.");
            return;
        }

        try {
            const existingCached = isEditing
                ? getStoredTenants().find(x => x.tenantId && x.tenantId.toLowerCase() === tid)
                : null;
            const targetDocId = (existingCached && existingCached.docId) ? existingCached.docId : tid;
            const docRef = tenantsCollection.doc(targetDocId);
            const existing = await docRef.get();

            if (!isEditing && existing.exists) {
                alert("Ye Client ID pehle se registered hai.");
                return;
            }

            const tenantData = {
                tenantId: tid,
                agencyName: agency,
                headOffice: headOffice,
                contactPhone: contactPhone,
                role: "client",
                rentAmount: rent,
                subscriptionPlan: subscriptionPlan,
                ...(subscriptionPlan === 'Custom' ? { featureAccess } : { featureAccess: firebase.firestore.FieldValue.delete() }),
                expiryDate: exp,
                status: stat,
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            };

            let serverPasswordUpdated = false;
            if (pass) {
                const hashed = await makeStaffPasswordHash(pass);
                tenantData.passwordHash = hashed.hash;
                tenantData.salt = hashed.salt;
                tenantData.password = firebase.firestore.FieldValue.delete();

                // Persist password server-side via admin Bearer token so updates succeed even
                // without a Firebase Auth custom claim and also heal any duplicate tenant docs.
                try {
                    const fetchFn = window.hafApiFetch || fetch;
                    const pwResp = await fetchFn('/api/admin/tenants/set-password', {
                        method: 'POST',
                        skipAuth: true,
                        headers: {
                            'Content-Type': 'application/json',
                            Authorization: 'Bearer ' + adminAuthToken
                        },
                        body: JSON.stringify({ tenantId: tid, password: pass })
                    });
                    if (pwResp.ok) {
                        serverPasswordUpdated = true;
                    }
                } catch (_) {}
            }

            try {
                await docRef.set(tenantData, { merge: true });
            } catch (writeErr) {
                if (!serverPasswordUpdated) throw writeErr;
                console.warn('Direct Firestore tenant metadata update skipped after server password sync:', writeErr && writeErr.message);
            }
            await loadTenantsFromFirestore();
            closeAddTenantModal();
            renderAdminMasterUserCards();
            alert(`✓ Client "${agency}" successfully save ho gaya!`);
        } catch (error) {
            console.error("Save tenant error:", error);
            alert("❌ User save nahi hua.");
        }
    }

    window.openAdminRentBillModal = function(tid, agencyName, rentAmt, expiryDate, planName) {
        document.getElementById('billDate').textContent = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
        const billNow = new Date();
        const billMonthKey = String(billNow.getFullYear()) + String(billNow.getMonth() + 1).padStart(2, '0');
        document.getElementById('billInvNo').textContent = 'HFC-INV-' + billMonthKey + '-' + stableInvoiceCode(tid);
        document.getElementById('billAgencyName').textContent = agencyName;
        document.getElementById('billTenantId').textContent = tid;
        const billPlan = document.getElementById('billPlan');
        if (billPlan) billPlan.textContent = planName || 'Starter';
        document.getElementById('billPeriod').textContent = new Date().toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
        document.getElementById('billExpiry').textContent = expiryDate;
        document.getElementById('billRentAmt').textContent = formatINR(rentAmt);
        document.getElementById('billTotalPayable').textContent = formatINR(rentAmt);
        const billWords = document.getElementById('billAmountWords');
        if (billWords) billWords.textContent = amountInIndianWords(rentAmt);
        document.getElementById('adminRentBillModal').style.display = 'flex';
    };

    window.openAdminTenantReportModal = function(tid, agencyName) {
        activeReportingTenantId = tid;
        document.getElementById('admRptAgencyTitle').textContent = agencyName.toUpperCase();
        document.getElementById('admRptTenantId').textContent = tid;
        document.getElementById('admRptDate').textContent = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
        document.getElementById('admRptMonth').value = '';
        document.getElementById('admRptScope').value = 'All';

        generateAdminTenantReportView();
        document.getElementById('adminTenantReportModal').style.display = 'flex';
    };

    window.generateAdminTenantReportView = function() {
        if (!activeReportingTenantId) return;

        const scope = document.getElementById('admRptScope').value;
        const monthFilter = document.getElementById('admRptMonth').value;

        let tenantLeads = leads.filter(l => {
            const c = (l.tenantId || l.createdBy || 'heritage auto finance').toLowerCase();
            return (c === activeReportingTenantId.toLowerCase()) || 
                   (activeReportingTenantId.includes('heritage') && (!c || c === 'admin'));
        });

        if (scope === 'Live') {
            tenantLeads = tenantLeads.filter(l => l.status !== 'Disbursed' && l.status !== 'Rejected');
        } else if (scope === 'Disbursed') {
            tenantLeads = tenantLeads.filter(l => l.status === 'Disbursed');
        }

        if (monthFilter) {
            tenantLeads = tenantLeads.filter(l => {
                const checkDate = (l.status === 'Disbursed' && l.disbursedDate) ? l.disbursedDate : (l.leadDate || '');
                return checkDate.startsWith(monthFilter);
            });
        }

        document.getElementById('admRptFilterStatus').textContent = `${scope} Files (${monthFilter ? monthFilter : 'All Months'})`;
        document.getElementById('admRptTotalCount').textContent = `${tenantLeads.length} Records`;

        const tbody = document.getElementById('admRptTableBody');
        tbody.innerHTML = '';

        let sumApproved = 0, sumDisbursed = 0;

        if (tenantLeads.length === 0) {
            tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:#888; padding:20px;">Chune gaye filter ke liye koi files nahi mili.</td></tr>';
            document.getElementById('admRptSumApproved').textContent = '₹0';
            document.getElementById('admRptSumDisbursed').textContent = '₹0';
            return;
        }

        tenantLeads.forEach(l => {
            const app = Number(String(l.approvedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
            const dis = (l.status === 'Disbursed') ? (Number(String(l.disbursedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0) : 0;
            sumApproved += app;
            sumDisbursed += dis;

            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td><strong>${escapeHtml(l.name || 'Unnamed')}</strong><br><small style="color:#666;">${escapeHtml(l.city || 'Mehsana')}</small></td>
                <td>${escapeHtml(l.vehModel || '-')}<br><small style="color:#666;">${escapeHtml(l.vehType || 'Car')}</small></td>
                <td>${escapeHtml(l.leadDate || todayStr)}</td>
                <td><span style="font-weight:700; color:${l.status === 'Disbursed' ? '#10b981' : '#d4af37'};">${escapeHtml(l.status)}</span></td>
                <td style="text-align:right;">${formatINR(app)}</td>
                <td style="text-align:right; font-weight:700; color:#10b981;">${formatINR(dis)}</td>
                <td>${escapeHtml(l.dealerName || 'Direct')}</td>
            `;
            tbody.appendChild(tr);
        });

        document.getElementById('admRptSumApproved').textContent = formatINR(sumApproved);
        document.getElementById('admRptSumDisbursed').textContent = formatINR(sumDisbursed);
    };

    window.inspectUserPortal = function(tid) {
        inspectingTenantId = tid;
        applyPortalPermissions();
        renderMetrics();
        renderViews();
    };

    window.exitUserView = function() {
        inspectingTenantId = null;
        applyPortalPermissions();
        renderMetrics();
        renderViews();
    };

    async function deleteTenantAccount(tid) {
        const user = getCurrentSessionUser();
        if (!user || user.role !== 'superadmin' || !adminAuthToken) {
            alert('Admin authentication required.');
            return;
        }
        if (!confirm(`Kya aap client "${tid}" ko delete karna chahte hain?`)) return;

        try {
            await tenantsCollection.doc(tid.toLowerCase()).delete();
            tenantsCache = tenantsCache.filter(t => !t.tenantId || t.tenantId.toLowerCase() !== tid.toLowerCase());
            renderAdminMasterUserCards();
            alert("✓ Client account delete ho gaya.");
        } catch (error) {
            console.error("Delete tenant error:", error);
            alert("❌ Client account delete nahi hua.");
        }
    }

    function toggleResetUserField() {
        const r = document.getElementById('resetRoleTarget').value;
        document.getElementById('resetUserIdField').style.display = (r === 'admin') ? 'none' : 'block';
    }

    function openResetPasswordModal() {
        // Client/staff accounts must be reset by an administrator/support.
        // This is a login-page-only message; no modal or account details are exposed.
        if (currentAuthMode !== 'admin') {
            alert('Password reset ke liye kripya apne CRM Administrator ya Support Team se sampark karein.\n\nPlease contact your CRM administrator or support team to reset your password.');
            return;
        }
        if (adminAuthStatus.loaded && adminAuthStatus.envManaged) {
            alert('Admin password ADMIN_MASTER_PASSWORD secret se managed hai. Reset karne ke liye Settings → Secrets mein update karein.');
            return;
        }
        if (adminAuthStatus.loaded && !adminAuthStatus.resetEnabled) {
            alert('Phone-based admin password reset abhi enabled nahi hai. Server Secrets mein ADMIN_RESET_PHONE set karein.');
            return;
        }

        const roleTarget = document.getElementById('resetRoleTarget');
        if (roleTarget) {
            roleTarget.value = 'admin';
            roleTarget.disabled = true;
        }
        document.getElementById('resetErrorMsg').style.display = 'none';
        document.getElementById('resetInputPhone').value = '';
        document.getElementById('resetInputNewPass').value = '';
        document.getElementById('passwordResetModal').style.display = 'flex';
        toggleResetUserField();
    }

    function closeResetPasswordModal() {
        document.getElementById('passwordResetModal').style.display = 'none';
    }

    async function handleResetPasswordSubmit(e) {
        e.preventDefault();
        // Defense in depth: even a manually opened modal cannot reset a
        // client/staff password through this login-page flow.
        if (currentAuthMode !== 'admin') {
            closeResetPasswordModal();
            alert('Password reset ke liye kripya apne CRM Administrator ya Support Team se sampark karein.\n\nPlease contact your CRM administrator or support team to reset your password.');
            return;
        }
        const role = document.getElementById('resetRoleTarget').value;
        if (role !== 'admin') {
            alert('Sirf IT Admin apna password is page se reset kar sakta hai. Client/staff users ko administrator ya support team se sampark karna hoga.');
            return;
        }
        const phone = document.getElementById('resetInputPhone').value.replace(/\D/g, '');
        const newPass = document.getElementById('resetInputNewPass').value.trim();
        const resetError = document.getElementById('resetErrorMsg');

        if (newPass.length < 8 || !/[A-Za-z]/.test(newPass) || !/[0-9]/.test(newPass)) {
            resetError.textContent = 'New password must be at least 8 characters and include both a letter and a number.';
            resetError.style.display = 'block';
            return;
        }

        resetError.textContent = 'Verification failed. Please check the registered phone number.';

        if (role === 'admin') {
            try {
                const fetchFn = window.hafApiFetch || fetch;
                const res = await fetchFn('/api/admin/reset', {
                    method: 'POST',
                    skipAuth: true,
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ phone, newPassword: newPass })
                });
                const payload = await res.json().catch(() => ({}));
                if (!res.ok) {
                    resetError.textContent = payload.error || 'Verification failed. Please check the registered phone number.';
                    resetError.style.display = 'block';
                    return;
                }
                alert("✓ IT Admin Master Password successfully reset ho gaya!");
                closeResetPasswordModal();
            } catch (error) {
                console.error('Admin reset error:', error);
                resetError.textContent = 'Password reset service error. Please try again.';
                resetError.style.display = 'block';
            }
            return;
        }

        const uid = document.getElementById('resetInputUserId').value.trim().toLowerCase();
        if (!uid || !phone) {
            resetError.style.display = 'block';
            return;
        }

        try {
            const snapshot = await tenantsCollection
                .where('tenantId', '==', uid)
                .limit(1)
                .get();

            if (snapshot.empty) {
                resetError.style.display = 'block';
                return;
            }

            const doc = snapshot.docs[0];
            const tenant = doc.data();
            const registeredPhone = String(tenant.contactPhone || '').replace(/\D/g, '');

            if (!registeredPhone || phone !== registeredPhone) {
                resetError.style.display = 'block';
                return;
            }

            await doc.ref.update({
                password: newPass,
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            });

            alert("✓ Password update ho gaya!");
            closeResetPasswordModal();
        } catch (error) {
            console.error("Reset password error:", error);
            resetError.textContent = 'Password reset service error. Please try again.';
            resetError.style.display = 'block';
        }
    }

    function getCurrentStaffRoleName(user) {
        return String(user && (user.staffRole || user.roleName || user.designation) || 'Viewer').trim();
    }
    function hasStaffLeadPermission(permission) {
        const user = getCurrentSessionUser();
        if (!user || user.role !== 'staff') return true;
        const tenantId = String(user.tenantId || '').toLowerCase();
        const tenant = tenantsCache.find(t => String(t.tenantId || '').toLowerCase() === tenantId) || {};
        const matrix = (user.rolePermissions && typeof user.rolePermissions === 'object')
            ? user.rolePermissions
            : (tenant.rolePermissions || {});
        const role = getCurrentStaffRoleName(user);
        // Viewer is the read-only cross-branch reporting role.
        if (role === 'Viewer' && permission === 'Reports · View/Export') return true;
        // Treat the saved role matrix as an explicit grant list when it contains
        // the requested permission. Older tenant matrices may exist but omit newer
        // lead permissions; in that case fall back to the role defaults below so
        // Sales Executive staff do not lose Create/Edit simply because the matrix
        // predates this permission. Feature-level tenant/staff plan checks still apply.
        if (Array.isArray(matrix[role]) && matrix[role].includes(permission)) return true;
        const defaults = {
            'Leads · View': ['Administrator','Manager','Branch Manager','Sales Executive','Viewer'].includes(role),
            'Leads · Create/Edit': ['Administrator','Manager','Branch Manager','Sales Executive'].includes(role),
            'Leads · Delete': ['Administrator'].includes(role),
            'Staff · Manage': ['Administrator'].includes(role),
            'Branches · Manage': ['Administrator','Manager'].includes(role),
            'Reports · View/Export': ['Administrator','Manager','Viewer'].includes(role),
            'Documents · Access': ['Administrator','Manager','Sales Executive'].includes(role),
            'Payouts · Access': ['Administrator'].includes(role)
        };
        return Array.isArray(defaults[permission]) && defaults[permission].includes(role);
    }
    function canStaffAccessLead(lead) {
        const user = getCurrentSessionUser();
        if (!user || user.role !== 'staff') return true;

        const staffIds = new Set([
            user.staffId, user.docId, user.staffAccountDocId
        ].map(value => String(value || '').trim()).filter(Boolean));
        const role = getCurrentStaffRoleName(user);
        // Older assignments may store the profile ID, while newer/legacy account
        // flows may store the staff-account document ID. Accept either stable ID.
        const ownLead = [lead.createdByUserId, lead.createdByStaffId]
            .some(value => staffIds.has(String(value || '').trim()));
        const assignedLead = [lead.assignedStaffId, lead.assignedToStaffId, lead.assignedTo]
            .some(value => staffIds.has(String(value || '').trim()));

        // Viewer is a read-only dashboard role: show all leads within the staff member's tenant.
        // Tenant filtering is already applied by getLeadScopedList() before this check.
        if (role === 'Viewer') return hasStaffLeadPermission('Leads · View');

        // Manager / Branch Manager are branch-scoped: they can see the complete
        // lead, pipeline and report data belonging to their assigned branch.
        if (role === 'Manager' || role === 'Branch Manager') {
            const userBranchId = String(user.branchId || user.staffBranchId || '').trim();
            const userBranchName = String(user.branchName || '').trim().toLowerCase();
            const leadBranchId = String(lead.branchId || '').trim();
            const leadBranchName = String(lead.branchName || '').trim().toLowerCase();

            if (userBranchId && leadBranchId && leadBranchId === userBranchId) return true;
            if (userBranchName && leadBranchName && leadBranchName === userBranchName) return true;

            // Keep the manager's own leads visible even if an older record has
            // not yet been assigned a branch.
            if (ownLead) return true;

            return false;
        }

        // Sales Executive / other non-management staff: only own or assigned leads.
        return ownLead || assignedLead;
    }
    function getLeadScopedList() {
        const u = getCurrentSessionUser();
        let tenantLeads = [];
        // Resolve ownership using one authoritative field. A matching legacy
        // createdBy/agency value must never override a conflicting explicit tenantId.
        const belongsToTenant = (lead, aliases, isHeritage) => {
            const normalize = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
            const leadTenantId = normalize(lead.tenantId);
            const leadCreatedBy = normalize(lead.createdBy);
            const leadAgency = normalize(lead.agencyName);
            const leadTenantName = normalize(lead.tenantName);
            if (leadTenantId) return aliases.has(leadTenantId);
            if (leadCreatedBy) {
                if (aliases.has(leadCreatedBy)) return true;
                return isHeritage && (leadCreatedBy === 'admin' || leadCreatedBy === 'system');
            }
            const legacyOwner = leadAgency || leadTenantName;
            if (legacyOwner) return aliases.has(legacyOwner);
            return isHeritage;
        };
        if (inspectingTenantId) {
            const inspected = String(inspectingTenantId).trim().toLowerCase();
            const inspectedTenant = getStoredTenants().find(t =>
                String(t.tenantId || '').trim().toLowerCase() === inspected ||
                String(t.agencyName || '').trim().toLowerCase() === inspected
            );
            const aliases = new Set([
                inspected,
                String(inspectedTenant && inspectedTenant.tenantId || '').trim().toLowerCase(),
                String(inspectedTenant && inspectedTenant.agencyName || '').trim().toLowerCase()
            ].filter(Boolean));
            const isHeritage = Array.from(aliases).some(value => value.includes('heritage'));
            tenantLeads = leads.filter(l => belongsToTenant(l, aliases, isHeritage));
        } else if (u && u.role === 'superadmin') {
            tenantLeads = leads;
        } else if (u) {
            const userTenant = String(u.tenantId || '').trim().toLowerCase();
            const userAgency = String(u.agencyName || '').trim().toLowerCase();
            const tenantRecord = getStoredTenants().find(t =>
                String(t.tenantId || '').trim().toLowerCase() === userTenant ||
                String(t.agencyName || '').trim().toLowerCase() === userAgency
            );
            const aliases = new Set([
                userTenant,
                userAgency,
                String(tenantRecord && tenantRecord.tenantId || '').trim().toLowerCase(),
                String(tenantRecord && tenantRecord.agencyName || '').trim().toLowerCase()
            ].filter(Boolean));
            const isHeritage = Array.from(aliases).some(value => value.includes('heritage'));
            tenantLeads = leads.filter(l => belongsToTenant(l, aliases, isHeritage));
        }
        if (u && u.role === 'staff') {
            if (!hasStaffLeadPermission('Leads · View')) return [];
            return tenantLeads.filter(canStaffAccessLead);
        }
        return tenantLeads;
    }

    // Monthly reporting: a lead belongs to the month it was last created/edited.
    // Editing an older lead therefore brings it into the month of that edit.
    function currentReportingMonth() {
        const d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    }
    function reportingMonthOfLead(lead) {
        // activeReportingMonth is the operational month; leadDate remains the
        // immutable original acquisition date for historical/audit purposes.
        const activeMonth = String(lead && lead.activeReportingMonth || '').slice(0, 7);
        if (activeMonth) return activeMonth;
        const leadDate = String(lead && lead.leadDate || '').slice(0, 10);
        const created = lead && lead.createdAt;
        let createdDate = '';
        if (created && typeof created.toDate === 'function') createdDate = created.toDate().toISOString().slice(0, 10);
        else if (created) createdDate = String(created).slice(0, 10);
        return (leadDate || createdDate).slice(0, 7);
    }
    function selectedReportingMonth() {
        const el = document.getElementById('liveMonthFilter');
        if (el && !el.value) el.value = currentReportingMonth();
        return el ? (el.value || currentReportingMonth()) : currentReportingMonth();
    }

    // Keep month selectors across reporting tabs aligned unless a user explicitly
    // picks a different month in that module.
    function syncReportingMonthSelectors(sourceId) {
        const liveEl = document.getElementById('liveMonthFilter');
        const disbursedEl = document.getElementById('disbursedMonthFilter');
        let selected = selectedReportingMonth();
        if (sourceId === 'disbursedMonthFilter' && disbursedEl && disbursedEl.value) {
            selected = disbursedEl.value;
            if (liveEl) liveEl.value = selected;
        } else if (disbursedEl) {
            disbursedEl.value = selected;
        }
        return selected;
    }

    window.onReportingMonthChanged = function(sourceId) {
        const month = syncReportingMonthSelectors(sourceId);
        const liveEl = document.getElementById('liveMonthFilter');
        const disbursedEl = document.getElementById('disbursedMonthFilter');
        if (liveEl && sourceId !== 'liveMonthFilter') liveEl.value = month;
        if (disbursedEl && sourceId !== 'disbursedMonthFilter') disbursedEl.value = month;
        renderMetrics();
        renderViews();
        renderDisbursedHubTable();
        renderDealerLedgerTable();
    };

    function rerenderActiveModule(viewKey) {
        window.setTimeout(() => {
            if (viewKey === 'pipeline') { renderMetrics(); renderViews(); }
            if (viewKey === 'disbursedhub') renderDisbursedHubTable();
            if (viewKey === 'dealers') renderDealerLedgerTable();
        }, 0);
    }

    function renderMetrics() {
        const selectedMonth = selectedReportingMonth();
        const scopedLeads = getLeadScopedList().filter(l => reportingMonthOfLead(l) === selectedMonth);
        const u = getCurrentSessionUser();
        const isAdmin = (u && u.role === 'superadmin' && !inspectingTenantId);
        ['adminMetricOverdue','adminMetricDueToday','adminMetricNoFollowup','adminMetricDocsPending'].forEach(id => { const card = document.getElementById(id); if (card) card.style.display = isAdmin ? 'none' : ''; });
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const todayKey = [today.getFullYear(), String(today.getMonth()+1).padStart(2,'0'), String(today.getDate()).padStart(2,'0')].join('-');
        const isOpen = lead => !['Disbursed','Rejected','Not Interested','Cancelled'].includes(String(lead.status || ''));
        const safeDateKey = value => String(value || '').slice(0, 10);
        let liveCount = 0, loginCount = 0, loginAmount = 0;
        let disburseCount = 0, disbursedAmount = 0, approvedAmountTotal = 0, totalHoldPending = 0;
        let overdueCount = 0, dueTodayCount = 0, noFollowUpCount = 0, docsPendingCount = 0;
        scopedLeads.forEach(l => {
            const amt = Number(String(l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
            const disAmt = Number(String(l.disbursedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
            if (isOpen(l)) {
                liveCount++;
                const followKey = safeDateKey(l.followDate || l.followUpDate || '');
                if (!followKey) noFollowUpCount++;
                else {
                    const followDate = new Date(followKey + 'T00:00:00');
                    if (!Number.isNaN(followDate.getTime())) {
                        if (followKey < todayKey) overdueCount++;
                        else if (followKey === todayKey) dueTodayCount++;
                    }
                }
                if (String(l.status || '') === 'Documents Pending') docsPendingCount++;
            }
            if (['Login Done', 'Sanctioned', 'Disbursed'].includes(String(l.status || ''))) {
                loginCount++;
                loginAmount += amt;
            }
            // Normalize status so legacy records with casing/whitespace still count correctly.
            if (String(l.status || '').trim().toLowerCase() === 'disbursed') {
                disburseCount++;
                disbursedAmount += disAmt;
                // Only approvedAmount from a disbursed file contributes to this card.
                // Never fall back to requested loanAmount or disbursedAmount.
                approvedAmountTotal += Number(String(l.approvedAmount ?? 0).replace(/[^0-9.]/g, '')) || 0;
                if (l.holdStatus === 'Hold Kept') totalHoldPending += Number(String(l.holdAmount || 0).replace(/[^0-9.]/g, '')) || 0;
            }
        });
        const setText = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
        setText('lbl-live-leads', isAdmin ? 'All Users Live Files' : 'Live Open Files');
        setText('lbl-login-leads', isAdmin ? 'All Users Login Files' : 'Login Files');
        setText('lbl-login-amount', isAdmin ? 'All Users Login Amt (₹)' : 'Total Login Amt (₹)');
        setText('lbl-disburse-leads', isAdmin ? 'All Users Disbursed (No)' : 'Disbursed (Closed)');
        setText('lbl-month-business', isAdmin ? 'All Users Disbursed Approved Amt (₹)' : 'Disbursed Approved Amt (₹)');
        const rejectedCount = scopedLeads.filter(l => String(l.status || '').trim().toLowerCase() === 'rejected').length;
        setText('m-live-leads', liveCount); setText('badge-live-count', liveCount); setText('m-total-leads', scopedLeads.length);
        setText('badge-rejected-count', rejectedCount);
        setText('m-login-leads', loginCount); setText('m-login-amount', formatINR(loginAmount));
        setText('m-disburse-leads', disburseCount); setText('badge-disbursed-count', disburseCount);
        setText('m-month-business', formatINR(approvedAmountTotal));
        setText('m-total-hold', formatINR(totalHoldPending)); setText('tab-total-hold', formatINR(totalHoldPending));
        setText('m-overdue-followups', overdueCount); setText('m-today-followups', dueTodayCount);
        setText('m-no-followups', noFollowUpCount); setText('m-docs-pending', docsPendingCount);
    }
    window.clearPipelineFilters = function() {
        const q = document.getElementById('searchQuery');
        const st = document.getElementById('filterStatus');
        const mo = document.getElementById('liveMonthFilter');
        if (q) q.value = '';
        if (st) st.value = 'All';
        if (mo) mo.value = currentReportingMonth();
        renderMetrics();
        renderViews();
    };

    // Read-only quality scan: never edits or deletes customer records.
    window.renderDataHealth = function() {
        if (!requireFeatureAccess('dataHealth', 'Data Health & Duplicate Scan')) return;
        const records = getLeadScopedList();
        const body = document.getElementById('dataHealthTableBody');
        if (!body) return;
        body.textContent = '';
        const issues = [];
        const mobileGroups = new Map();
        const vehicleGroups = new Map();
        let missingCount = 0, duplicateCount = 0, overdueCount = 0;
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const normalize = value => String(value || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
        records.forEach(l => {
            const mobile = String(l.mobile || '').replace(/\D/g, '');
            const vehicle = normalize(l.vehRegNo);
            if (mobile.length >= 10) {
                const key = mobile.slice(-10);
                if (!mobileGroups.has(key)) mobileGroups.set(key, []);
                mobileGroups.get(key).push(l);
            }
            if (vehicle.length >= 5) {
                if (!vehicleGroups.has(vehicle)) vehicleGroups.set(vehicle, []);
                vehicleGroups.get(vehicle).push(l);
            }
            const missing = [];
            if (!String(l.name || '').trim()) missing.push('Customer name missing');
            if (mobile.length < 10) missing.push('Mobile number missing/invalid');
            if (!String(l.dealerName || '').trim()) missing.push('Dealer/partner missing');
            if (missing.length) {
                missingCount++;
                issues.push({type:'Missing details', lead:l, detail:missing.join(', ')});
            }
            const status = String(l.status || '');
            const follow = String(l.followDate || '').slice(0, 10);
            if (follow && status !== 'Disbursed' && status !== 'Rejected' && status !== 'Cancelled') {
                const d = new Date(follow + 'T00:00:00');
                if (!Number.isNaN(d.getTime()) && d < today) {
                    overdueCount++;
                    issues.push({type:'Overdue follow-up', lead:l, detail:'Follow-up date: ' + follow});
                }
            }
        });

        const addDuplicateIssues = (groups, label) => {
            groups.forEach((group, key) => {
                if (group.length > 1) {
                    duplicateCount += group.length - 1;
                    group.forEach(l => issues.push({type:'Possible duplicate', lead:l, detail:label + ': ' + key + ' (' + group.length + ' records)'}));
                }
            });
        };
        addDuplicateIssues(mobileGroups, 'Mobile');
        addDuplicateIssues(vehicleGroups, 'Vehicle');

        document.getElementById('dh-scanned').textContent = records.length;
        document.getElementById('dh-missing').textContent = missingCount;
        document.getElementById('dh-duplicates').textContent = duplicateCount;
        document.getElementById('dh-overdue').textContent = overdueCount;
        const badge = document.getElementById('badge-datahealth-count');
        if (badge) badge.textContent = String(issues.length);

        if (!issues.length) {
            const tr = document.createElement('tr'), td = document.createElement('td');
            td.colSpan = 6; td.textContent = '✅ Koi common data-quality issue nahi mila.';
            td.style.cssText = 'text-align:center;padding:18px;color:var(--success);';
            tr.appendChild(td); body.appendChild(tr); return;
        }
        issues.forEach(issue => {
            const tr = document.createElement('tr');
            const values = [
                issue.type,
                issue.lead.name || 'Unnamed customer',
                issue.lead.mobile || '—',
                issue.lead.vehRegNo || '—',
                issue.lead.status || '—',
                issue.detail
            ];
            values.forEach(value => {
                const td = document.createElement('td');
                td.textContent = String(value);
                tr.appendChild(td);
            });
            body.appendChild(tr);
        });
    };

    function renderViews() {
        const searchInput = document.getElementById('searchQuery');
        const q = String(searchInput && searchInput.value || '').trim().toLowerCase();
        const statusFilterEl = document.getElementById('filterStatus');
        // A blank/stale select value must never filter every lead out after navigation.
        // This can happen when another view or a permission refresh rebuilds the filter options.
        let statusFilter = statusFilterEl ? String(statusFilterEl.value || '').trim() : 'All';
        const validStatusFilters = new Set(['All', 'Sanctioned', 'Login Done', 'Documents Pending', 'Contacted', 'New', 'Rejected']);
        if (!validStatusFilters.has(statusFilter) || (statusFilterEl && !Array.from(statusFilterEl.options).some(option => option.value === statusFilter))) {
            statusFilter = 'All';
            if (statusFilterEl) statusFilterEl.value = 'All';
        }
        const liveMonthVal = selectedReportingMonth();

        const scopedLeads = getLeadScopedList();
        const branchFilterEl = document.getElementById('dashboardBranchFilter');
        const currentUser = getCurrentSessionUser();
        const showBranchTools = !!(currentUser && currentUser.role === 'staff' && getCurrentStaffRoleName(currentUser) === 'Viewer');
        if (branchFilterEl) {
            branchFilterEl.style.display = showBranchTools ? '' : 'none';
            const branchRows = scopedLeads.map(l => ({ id:String(l.branchId || l.branch || l.branchName || '').trim(), name:String(l.branchName || l.branch || l.branchId || '').trim() })).filter(b => b.id || b.name);
            const branchMap = new Map(); branchRows.forEach(b => { const key=b.id || b.name; if (!branchMap.has(key)) branchMap.set(key,b.name || key); });
            const selected = branchFilterEl.value;
            branchFilterEl.innerHTML = '<option value="">All Branches</option>' + Array.from(branchMap.entries()).sort((a,b)=>a[1].localeCompare(b[1])).map(([id,name])=>'<option value="'+escapeHtml(id)+'">'+escapeHtml(name)+'</option>').join('');
            if (showBranchTools && branchMap.has(selected)) branchFilterEl.value = selected;
            else branchFilterEl.value = '';
        }
        const csvButton = document.getElementById('btnViewerBranchCsv'); if (csvButton) csvButton.style.display = showBranchTools ? '' : 'none';
        let liveLeads = scopedLeads.filter(l => {
            if (window.showRejectedLeadsOnly) return l.status === 'Rejected';
            return !['Disbursed', 'Rejected'].includes(String(l.status || ''));
        });
        // Branch filtering is a Viewer-only tool. Ignore stale hidden selections for other roles.
        const selectedBranch = showBranchTools && branchFilterEl ? branchFilterEl.value : '';
        if (selectedBranch) liveLeads = liveLeads.filter(l => String(l.branchId || l.branch || l.branchName || '').trim() === selectedBranch || String(l.branchName || '').trim() === selectedBranch);

        liveLeads = liveLeads.filter(l => reportingMonthOfLead(l) === liveMonthVal);
        if (window.showRejectedLeadsOnly && statusFilterEl) {
            statusFilterEl.value = 'Rejected';
            statusFilter = 'Rejected';
        } else if (!window.showRejectedLeadsOnly && statusFilterEl && statusFilterEl.value === 'Rejected') {
            statusFilterEl.value = 'All';
            statusFilter = 'All';
        }

        const filtered = liveLeads.filter(l => {
            const matchesQuery = (l.name || '').toLowerCase().includes(q) || 
                                 (l.mobile || '').includes(q) || 
                                 (l.dealerName || '').toLowerCase().includes(q) || 
                                 (l.bankNbfc || '').toLowerCase().includes(q) ||
                                 (l.city || '').toLowerCase().includes(q) ||
                                 (l.vehRegNo || '').toLowerCase().includes(q) ||
                                 (l.vehModel || '').toLowerCase().includes(q) ||
                                 (l.doNo || '').toLowerCase().includes(q) ||
                                 (l.applicationNo || '').toLowerCase().includes(q);
            const matchesStatus = statusFilter === 'All' || l.status === statusFilter;
            return matchesQuery && matchesStatus;
        });

        const tbody = document.getElementById('leadsTableBody');
        // A view can be mounted/unmounted by role/plan UI updates. Never let a
        // missing table node abort navigation and leave the CRM looking blank.
        if (!tbody) {
            console.error('Pipeline render skipped: #leadsTableBody is not present in the DOM.');
            return;
        }
        tbody.innerHTML = '';

        if (filtered.length === 0) {
            tbody.innerHTML = '<tr><td colspan="11" style="text-align:center; color:var(--text-muted); padding:20px;">Koi active live lead match nahi hui.</td></tr>';
            return;
        }

        filtered.forEach(l => {
            const row = document.createElement('tr');
            const cleanMobile = (l.mobile || '').replace(/\D/g, '');

            let docStatusHtml = '';
            if (l.status === 'Documents Pending') {
                const docs = l.docsReceived || {};
                let rCount = 0;
                if (docs.aadhaar) rCount++;
                if (docs.pan) rCount++;
                if (docs.bank) rCount++;
                if (docs.rc) rCount++;
                docStatusHtml = `<span class="badge ${rCount === 4 ? 'badge-Sanctioned' : 'badge-New'}">${rCount}/4 Docs</span>`;
            } else if (l.status === 'Login Done' || l.status === 'Sanctioned') {
                docStatusHtml = `<span style="color:var(--success); font-size:0.75rem;">✓ Verified for Login</span>`;
            } else {
                docStatusHtml = `<span style="color:var(--text-muted); font-size:0.75rem;">-</span>`;
            }

            const rawApp = l.approvedAmount || l.loanAmount || 0;
            const appAmt = Number(String(rawApp).replace(/[^0-9.]/g, '')) || 0;
            const approvedDisplay = appAmt > 0 
                ? `<strong style="color:#4ade80;">${formatINR(appAmt)}</strong>` 
                : `<span style="color:var(--text-muted); font-size:0.75rem;">Pending</span>`;

            let lDateDisplay = l.leadDate || '';
            if (!lDateDisplay && l.updatedAt && typeof l.updatedAt.toDate === 'function') {
                lDateDisplay = l.updatedAt.toDate().toISOString().split('T')[0];
            }

            const doButtonHtml = (l.status === 'Sanctioned' || l.status === 'Disbursed')
                ? `<button class="btn-quick btn-do" onclick="generateDO('${escapeJsString(l.docId)}')" title="Print Delivery Order">📄 DO</button>`
                : '';
            const canForwardLead = !['Disbursed', 'Rejected', 'Not Interested', 'Cancelled'].includes(String(l.status || ''));
            const forwardButtonHtml = canForwardLead
                ? `<button class="btn-quick" style="background:rgba(34,197,94,.12);color:#22c55e;border:1px solid rgba(34,197,94,.3);" onclick="forwardLeadToNextMonth('${escapeJsString(l.docId)}')" title="Move active pipeline to next month">➡️ Forward</button>`
                : '';
            const reopenButtonHtml = (l.status === 'Rejected' && hasStaffLeadPermission('Leads · Create/Edit'))
                ? `<button class="btn-quick btn-reopen" onclick="reopenRejectedLead('${escapeJsString(l.docId)}')" title="Reopen rejected lead back to Active Pipeline">↩ Reopen</button>`
                : '';

            row.innerHTML = `
                <td>
                    <strong>${escapeHtml(l.name || 'Unnamed Client')}</strong><br>
                    <span style="color:var(--text-muted); font-size:0.75rem;">${escapeHtml(l.city || 'Mehsana')}</span>
                    <div style="font-size:.68rem;color:var(--text-muted);margin-top:4px;line-height:1.5;">
                      <div>Created by: ${escapeHtml(l.createdByUser || l.createdByUserName || l.createdBy || '—')}</div>
                      <div>Created: ${escapeHtml(l.createdAt ? formatActivityTime(l.createdAt) : (l.leadDate || '—'))}</div>
                      <div>Last edited: ${escapeHtml(formatActivityTime(l.updatedAt) || '—')} ${l.updatedByUserName ? '· '+escapeHtml(l.updatedByUserName) : ''}</div>
                    </div>
                    <div class="quick-actions">
                        ${cleanMobile ? `<a class="btn-quick btn-call" href="tel:${cleanMobile}">📞</a>` : ''}
                        ${(cleanMobile.length === 10 || (cleanMobile.length === 12 && cleanMobile.startsWith('91')))
                            ? `<a class="btn-quick btn-wa" href="https://wa.me/${cleanMobile.length === 10 ? '91' + cleanMobile : cleanMobile}" target="_blank" rel="noopener noreferrer">💬 WA</a>`
                            : ''}
                    </div>
                </td>
                <td>${escapeHtml(l.vehModel || '-')}<br><span style="color:var(--text-muted); font-size:0.72rem;">${escapeHtml(l.vehType || 'Used')}${l.vehRegNo ? ' • ' + escapeHtml(l.vehRegNo) : ''}</span></td>
                <td><small style="color:var(--primary);">📅 ${escapeHtml(lDateDisplay || todayStr)}</small></td>
                <td><strong style="color:var(--primary);">${formatINR(Number(String(l.loanAmount).replace(/[^0-9.]/g, '')) || 0)}</strong></td>
                <td>${approvedDisplay}</td>
                <td><strong style="color:#c084fc;">${escapeHtml(l.dealerName || 'Direct Customer')}</strong><br><small style="color:#60a5fa;">${escapeHtml(l.bankNbfc || 'Pending')}</small></td>
                <td><strong>${escapeHtml(l.branchName || l.branch || l.branchId || 'Unassigned')}</strong></td>
                <td><span class="badge badge-${safeClassToken(l.status || 'New')}">${escapeHtml(l.status || 'New')}</span></td>
                <td>${docStatusHtml}</td>
                <td style="max-width: 155px; font-size:0.78rem; color:#f4b41a;">💬 ${escapeHtml(l.lastConv || '-')}</td>
                <td>
                    <div style="display:flex; flex-direction:column; gap:4px;">
                        <div style="display:flex; gap:4px;">
                            ${hasStaffLeadPermission('Leads · Create/Edit') ? `<button class="btn-quick btn-edit" onclick="editLead('${escapeJsString(l.docId)}')">✏️</button>` : ''}
                            <button class="btn-quick" style="background:rgba(56,189,248,.12);color:#38bdf8;border:1px solid rgba(56,189,248,.3);" onclick="showLeadAudit('${escapeJsString(l.docId)}')" title="Audit details">🧾</button>
                            ${hasStaffLeadPermission('Leads · Delete') ? `<button class="btn-quick btn-del" onclick="deleteLead('${escapeJsString(l.docId)}')">🗑️</button>` : ''}
                        </div>
                        ${doButtonHtml}
                        ${forwardButtonHtml}
                        ${reopenButtonHtml}
                    </div>
                </td>
            `;
            tbody.appendChild(row);
        });
    }

    window.reopenRejectedLead = async function(docId) {
        const l = getLeadScopedList().find(item => item.docId === docId);
        if (!l) { alert('Ye lead aapke access mein nahi hai.'); return; }
        if (!hasStaffLeadPermission('Leads · Create/Edit')) { alert('Aapko lead reopen karne ki permission nahi hai.'); return; }
        if (!confirm((l.name || 'Is customer') + ' ko Rejected se Active Pipeline (Contacted) mein reopen karein?')) return;
        try {
            await leadsCollection.doc(docId).update({
                status: 'Contacted',
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            await logLeadActivity(docId, 'status_reopened', { from: 'Rejected', to: 'Contacted' });
            switchView('pipeline');
        } catch (error) {
            console.error('Reopen rejected lead failed:', error);
            alert('Lead reopen nahi ho payi. Dobara try karein.');
        }
    };

    window.forwardLeadToNextMonth = async function(docId) {
        const lead = getLeadScopedList().find(item => item.docId === docId);
        if (!lead) { alert('Ye lead aapke access mein nahi hai.'); return; }
        if (!hasStaffLeadPermission('Leads · Create/Edit')) { alert('Aapko lead forward karne ki permission nahi hai.'); return; }
        if (['Disbursed', 'Rejected', 'Not Interested', 'Cancelled'].includes(String(lead.status || ''))) {
            alert('Disbursed ya closed lead ko forward nahi kar sakte.');
            return;
        }
        const fromMonth = reportingMonthOfLead(lead) || currentReportingMonth();
        const parts = fromMonth.split('-').map(Number);
        const nextDate = new Date(parts[0], parts[1], 1);
        const toMonth = nextDate.getFullYear() + '-' + String(nextDate.getMonth() + 1).padStart(2, '0');
        const reason = prompt('Forward karne ka reason likhein (Bank Delay / Customer Delay / Disbursement Pending / Other):', 'Disbursement Pending');
        if (reason === null) return;
        const cleanReason = reason.trim();
        if (!cleanReason) { alert('Forward reason zaroori hai.'); return; }
        const confirmText = (lead.name || 'Is lead') + ' ko ' + fromMonth + ' se ' + toMonth + ' mein forward karein?\n\nLead original date aur history safe rahegi.';
        if (!confirm(confirmText)) return;
        const user = getCurrentSessionUser() || {};
        const forwardEvent = {
            fromMonth: fromMonth,
            toMonth: toMonth,
            reason: cleanReason,
            forwardedAt: new Date().toISOString(),
            forwardedBy: user.displayName || user.name || user.email || user.uid || 'Unknown'
        };
        try {
            await leadsCollection.doc(docId).update({
                activeReportingMonth: toMonth,
                forwardHistory: firebase.firestore.FieldValue.arrayUnion(forwardEvent),
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            await logLeadActivity(docId, 'month_forwarded', { fromMonth: fromMonth, toMonth: toMonth, reason: cleanReason });
            alert('Lead ' + toMonth + ' mein forward ho gayi.');
            renderMetrics();
            renderViews();
        } catch (error) {
            console.error('Forward lead failed:', error);
            alert('Lead forward nahi ho saki. Connection aur permissions check karein.');
        }
    };

    window.exportViewerBranchCSV = function() {
        const user = getCurrentSessionUser();
        if (!user || user.role !== 'staff' || getCurrentStaffRoleName(user) !== 'Viewer') { alert('CSV export is available for Viewer dashboard only.'); return; }
        const selectedBranch = document.getElementById('dashboardBranchFilter')?.value || '';
        const query = (document.getElementById('searchQuery')?.value || '').trim().toLowerCase();
        const status = document.getElementById('filterStatus')?.value || 'All';
        const month = selectedReportingMonth();
        const rows = getLeadScopedList().filter(l => {
            if (l.status === 'Disbursed') return false;
            const branchKey = String(l.branchId || l.branch || l.branchName || '').trim();
            if (selectedBranch && branchKey !== selectedBranch && String(l.branchName || '').trim() !== selectedBranch) return false;
            if (status !== 'All' && l.status !== status) return false;
            if (reportingMonthOfLead(l) !== month) return false;
            const hay=[l.name,l.mobile,l.dealerName,l.bankNbfc,l.city,l.vehRegNo,l.vehModel,l.doNo,l.applicationNo].join(' ').toLowerCase();
            return !query || hay.includes(query);
        });
        const headers=['Customer','Mobile','Branch','Branch ID','Lead Date','Vehicle','Registration','Dealer/Partner','Bank/NBFC','Requested Loan','Approved Amount','Status','Remarks'];
        const quote=v=>{let s=String(v ?? ''); if (/^[\t\r ]*[=+\-@]/.test(s)) s="'"+s; return '"'+s.replace(/"/g,'""')+'"';};
        const csv=[headers,...rows.map(l=>[l.name,l.mobile,l.branchName || l.branch || l.branchId || 'Unassigned',l.branchId,l.leadDate,l.vehModel,l.vehRegNo,l.dealerName,l.bankNbfc,l.loanAmount,l.approvedAmount,l.status,l.lastConv])].map(row=>row.map(quote).join(',')).join('\r\n');
        const blob=new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8;'}); const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download='Viewer-Leads-'+(selectedBranch || 'All-Branches')+'-'+new Date().toISOString().slice(0,10)+'.csv'; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    };
    function renderDisbursedHubTable() {
        const scopedLeads = getLeadScopedList();
        let disbursedLeads = scopedLeads.filter(l => l.status === 'Disbursed');
        const monthEl = document.getElementById('disbursedMonthFilter');
        const sharedMonth = selectedReportingMonth();
        const monthVal = monthEl ? (monthEl.value || sharedMonth) : sharedMonth;
        if (monthEl && !monthEl.value) monthEl.value = sharedMonth;

        if (monthVal) {
            disbursedLeads = disbursedLeads.filter(l =>
                String(l.disbursedDate || '').startsWith(monthVal) ||
                (!l.disbursedDate && reportingMonthOfLead(l) === monthVal)
            );
        }

        const tbody = document.getElementById('disbursedHubTableBody');
        tbody.innerHTML = '';

        if (disbursedLeads.length === 0) {
            tbody.innerHTML = '<tr><td colspan="12" style="text-align:center; color:var(--text-muted); padding:25px;">Chune gaye filter me koi Disbursed file nahi mili.</td></tr>';
            return;
        }

        disbursedLeads.forEach(l => {
            const row = document.createElement('tr');
            const appAmt = Number(String(l.approvedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
            const disAmt = Number(String(l.disbursedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
            const holdAmt = Number(String(l.holdAmount || 0).replace(/[^0-9.]/g, '')) || 0;

            row.innerHTML = `
                <td><strong>${escapeHtml(l.name || 'Unnamed Client')}</strong><br><small style="color:var(--text-muted);">${escapeHtml(l.city || 'Mehsana')}</small></td>
                <td>${escapeHtml(l.vehModel || '-')}<br><small style="color:#60a5fa;">${escapeHtml(l.bankNbfc || '-')}</small></td>
                <td><strong style="color:var(--primary); font-size:0.8rem;">📅 ${escapeHtml(l.disbursedDate || 'Not Set')}</strong></td>
                <td><strong style="color:#4ade80;">${formatINR(appAmt)}</strong></td>
                <td><strong style="color:var(--primary);">${formatINR(disAmt)}</strong></td>
                <td><strong style="color:${holdAmt > 0 && l.holdStatus === 'Hold Kept' ? '#f87171' : 'var(--text-muted)'};">${formatINR(holdAmt)}</strong></td>
                <td><span style="font-weight:600;">${escapeHtml(l.holdReason || '-')}</span></td>
                <td><span style="font-size:0.75rem; color:#f4b41a;">${escapeHtml(l.holdRemarks || '-')}</span></td>
                <td><span class="badge ${l.holdStatus === 'Hold Kept' ? 'badge-Suspended' : 'badge-Active'}">${escapeHtml(l.holdStatus || 'None')}</span></td>
                <td><strong>${formatINR(Number(String(l.rtoCharges || 0).replace(/[^0-9.]/g, '')) || 0)}</strong></td>
                <td><span class="badge ${l.rtoStatus === 'Completed' ? 'badge-Sanctioned' : 'badge-New'}">${escapeHtml(l.rtoStatus || 'Pending')}</span></td>
                <td>
                    <div style="display:flex; flex-direction:column; gap:4px;">
                        <button class="btn-quick btn-edit" onclick="openRtoHoldModal('${escapeJsString(l.docId)}')">⚙️ Manage</button>
                        <button class="btn-quick btn-do" onclick="generateDO('${escapeJsString(l.docId)}')">📄 DO</button>
                        <button class="btn-quick btn-reopen" onclick="revertToLive('${escapeJsString(l.docId)}')">↩ Revert</button>
                    </div>
                </td>
            `;
            tbody.appendChild(row);
        });
        if (window.hafUpgrades && typeof window.hafUpgrades.onDataUpdated === 'function') {
            window.hafUpgrades.onDataUpdated();
        }
    }

    window.revertToLive = async function(docId) {
        const l = leads.find(item => item.docId === docId);
        if (!l) return;

        const allowedStatuses = ['New', 'Contacted', 'Documents Pending', 'Login Done', 'Sanctioned'];
        const rawStatus = prompt(`Naya status type karein (${allowedStatuses.join(' / ')}):`, "Sanctioned");
        if (!rawStatus || rawStatus.trim() === "") return;
        const normalized = allowedStatuses.find(s => s.toLowerCase() === rawStatus.trim().toLowerCase());
        if (!normalized) {
            alert('Invalid status! Sirf inme se select karein: ' + allowedStatuses.join(', '));
            return;
        }

        try {
            await leadsCollection.doc(docId).update({
                status: normalized,
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            switchView('pipeline');
        } catch (error) {
            console.error('Revert lead failed:', error);
            alert('Lead status update nahi hua. Dobara try karein.');
        }
    };

    window.openRtoHoldModal = function(docId) {
        const l = leads.find(item => item.docId === docId);
        if (!l) return;

        document.getElementById('modalDocId').value = docId;
        document.getElementById('modalCustTitle').textContent = `Clearance: ${l.name || ''} (${l.vehModel || ''})`;
        document.getElementById('m_approvedAmount').value = Number(String(l.approvedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
        document.getElementById('m_disbursedAmount').value = Number(String(l.disbursedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
        document.getElementById('m_disbursedDate').value = l.disbursedDate || todayStr;
        document.getElementById('m_rtoCharges').value = Number(String(l.rtoCharges || 0).replace(/[^0-9.]/g, '')) || 0;
        document.getElementById('m_rtoStatus').value = l.rtoStatus || 'Pending';
        document.getElementById('m_holdAmount').value = Number(String(l.holdAmount || 0).replace(/[^0-9.]/g, '')) || 0;
        document.getElementById('m_holdReason').value = l.holdReason || 'None';
        document.getElementById('m_holdRemarks').value = l.holdRemarks || '';
        document.getElementById('m_holdStatus').value = l.holdStatus || 'Hold Kept';

        document.getElementById('rtoHoldModal').style.display = 'flex';
    };

    window.closeRtoHoldModal = function() {
        document.getElementById('rtoHoldModal').style.display = 'none';
    };

    document.getElementById('rtoHoldForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const docId = document.getElementById('modalDocId').value;
        if (!docId) return;

        await leadsCollection.doc(docId).update({
            approvedAmount: Number(document.getElementById('m_approvedAmount').value) || 0,
            disbursedAmount: Number(document.getElementById('m_disbursedAmount').value) || 0,
            disbursedDate: document.getElementById('m_disbursedDate').value || todayStr,
            rtoCharges: Number(document.getElementById('m_rtoCharges').value) || 0,
            rtoStatus: document.getElementById('m_rtoStatus').value,
            holdAmount: Number(document.getElementById('m_holdAmount').value) || 0,
            holdReason: document.getElementById('m_holdReason').value,
            holdRemarks: document.getElementById('m_holdRemarks').value,
            holdStatus: document.getElementById('m_holdStatus').value,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });

        closeRtoHoldModal();
    });

    window.openDealerStatementModal = function() {
        if (!isFeatureEnabled('reports')) { alert('Reports aapke plan mein enabled nahi hain.'); return; }
        const scopedLeads = getLeadScopedList();
        const selectedDealer = document.getElementById('dealerSelectFilter').value;
        const currentU = getCurrentSessionUser();
        let targetLeads = scopedLeads;
        if (selectedDealer !== 'All') {
            targetLeads = scopedLeads.filter(l => (l.dealerName || 'Direct Customer').trim() === selectedDealer);
        }

        if (targetLeads.length === 0) {
            alert("Statement ke liye koi files nahi hain!");
            return;
        }

        const activeTenantId = inspectingTenantId || (currentU ? currentU.tenantId : '');
        const currentTenantObj = tenantsCache.find(t => t.tenantId && t.tenantId.toLowerCase() === (activeTenantId || '').toLowerCase());
        const brandName = currentTenantObj ? currentTenantObj.agencyName : (currentU ? currentU.agencyName : "HERITAGE AUTO FINANCE");

        document.getElementById('stmt_brand_title').textContent = brandName.toUpperCase();
        document.getElementById('stmt_date').textContent = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
        document.getElementById('stmt_dealer').textContent = selectedDealer === 'All' ? 'All Partners' : selectedDealer;
        document.getElementById('stmt_total_files').textContent = targetLeads.length + ' Files';

        let sumApproved = 0, sumPayable = 0;
        const tbody = document.getElementById('stmt_table_body');
        tbody.innerHTML = '';

        targetLeads.forEach(l => {
            const app = Number(String(l.approvedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
            const dis = l.status === 'Disbursed' ? (Number(String(l.disbursedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0) : 0;
            const cut = Number(String(l.dealerCut || 0).replace(/[^0-9.]/g, '')) || 0;

            sumApproved += app;
            sumPayable += cut;

            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td><strong>${escapeHtml(l.name || 'Unnamed')}</strong></td>
                <td>${escapeHtml(l.vehModel || '-')}</td>
                <td>${escapeHtml(l.status || '-')}</td>
                <td style="text-align:right;">${formatINR(app)}</td>
                <td style="text-align:right;">${formatINR(dis)}</td>
                <td style="text-align:right; font-weight:700; color:#b89628;">${formatINR(cut)}</td>
            `;
            tbody.appendChild(tr);
        });

        document.getElementById('stmt_total_approved').textContent = formatINR(sumApproved);
        document.getElementById('stmt_total_payable').textContent = formatINR(sumPayable);

        document.getElementById('dealerStatementModal').style.display = 'flex';
    };

    window.closeDealerStatementModal = function() {
        document.getElementById('dealerStatementModal').style.display = 'none';
    };

    function renderDealerLedgerTable() {
        const selectedMonth = selectedReportingMonth();
        const scopedLeads = getLeadScopedList().filter(l => reportingMonthOfLead(l) === selectedMonth);
        const dealerSet = new Set(["Direct Customer"]);
        scopedLeads.forEach(l => {
            const dName = (l.dealerName || 'Direct Customer').trim();
            if (dName) dealerSet.add(dName);
        });

        const selectBox = document.getElementById('dealerSelectFilter');
        const currentSelected = selectBox.value;
        selectBox.innerHTML = '<option value="All">All Dealers / Partners</option>';
        dealerSet.forEach(d => {
            const opt = document.createElement('option');
            opt.value = d;
            opt.textContent = d;
            if (d === currentSelected) opt.selected = true;
            selectBox.appendChild(opt);
        });

        const selectedDealer = selectBox.value;
        let displayedLeads = scopedLeads;
        if (selectedDealer !== 'All') {
            displayedLeads = scopedLeads.filter(l => (l.dealerName || 'Direct Customer').trim() === selectedDealer);
        }

        let totalPayable = 0;
        const tbody = document.getElementById('dealerLedgerTableBody');
        tbody.innerHTML = '';

        displayedLeads.forEach(l => {
            const dName = (l.dealerName || 'Direct Customer').trim();
            const appAmt = Number(String(l.approvedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
            const disAmt = l.status === 'Disbursed' ? (Number(String(l.disbursedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0) : 0;
            const cut = Number(String(l.dealerCut || 0).replace(/[^0-9.]/g, '')) || 0;
            totalPayable += cut;

            const row = document.createElement('tr');
            row.innerHTML = `
                <td><strong style="color:#c084fc;">🤝 ${escapeHtml(dName)}</strong></td>
                <td><strong>${escapeHtml(l.name || 'Unnamed')}</strong></td>
                <td>${escapeHtml(l.vehModel || '-')}</td>
                <td><span class="badge badge-${safeClassToken(l.status || 'New')}">${escapeHtml(l.status || 'New')}</span></td>
                <td><strong style="color:#4ade80;">${formatINR(appAmt)}</strong></td>
                <td><strong style="color:var(--primary);">${formatINR(disAmt)}</strong></td>
                <td><strong style="color:${cut > 0 ? 'var(--danger)' : 'var(--text-muted)'}; font-size:0.95rem;">${formatINR(cut)}</strong></td>
                <td>
                    <button class="btn-quick btn-edit" onclick="openEditDealerCutModal('${escapeJsString(l.docId)}')">⚙️ Set Cut</button>
                </td>
            `;
            tbody.appendChild(row);
        });

        document.getElementById('tab-dealer-payout-total').textContent = formatINR(totalPayable);
        document.getElementById('badge-dealers-count').textContent = dealerSet.size;
        if (window.hafUpgrades && typeof window.hafUpgrades.onDataUpdated === 'function') {
            window.hafUpgrades.onDataUpdated();
        }
    }

    window.openEditDealerCutModal = function(docId) {
        const l = leads.find(item => item.docId === docId);
        if (!l) return;

        document.getElementById('dc_leadDocId').value = docId;
        document.getElementById('dc_custName').textContent = l.name || 'Customer';
        document.getElementById('dc_dealerName').value = l.dealerName || 'Direct Customer';
        document.getElementById('dc_approvedAmt').value = Number(String(l.approvedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
        document.getElementById('dc_dealerCut').value = Number(String(l.dealerCut || 0).replace(/[^0-9.]/g, '')) || 0;
        document.getElementById('editDealerCutModal').style.display = 'flex';
    };

    window.handleSaveDealerCutFromLedger = async function(e) {
        e.preventDefault();
        const docId = document.getElementById('dc_leadDocId').value;
        const newCut = Math.max(0, Number(document.getElementById('dc_dealerCut').value) || 0);
        const l = leads.find(item => item.docId === docId);
        if (!l) { alert('Lead record nahi mila.'); return; }

        const approvedAmt = Number(String(l.approvedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
        const rate = Number(l.commRate || 1.5);
        const gross = Math.round((approvedAmt * rate) / 100);
        const net = Math.max(0, gross - newCut);

        try {
            await leadsCollection.doc(docId).update({
                dealerCut: newCut,
                netComm: net,
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            document.getElementById('editDealerCutModal').style.display = 'none';
            alert("✓ Dealer Cut update ho gaya!");
        } catch (error) {
            console.error('Dealer cut update failed:', error);
            alert('❌ Dealer Cut save nahi hua. Dobara try karein.');
        }
    };

    function renderPayoutDeskTable() {
        const scopedLeads = getLeadScopedList();
        let disbursedLeads = scopedLeads.filter(l => l.status === 'Disbursed');
        const monthVal = document.getElementById('payoutMonthFilter').value;

        if (monthVal) {
            disbursedLeads = disbursedLeads.filter(l => (l.disbursedDate || '').startsWith(monthVal));
        }

        const tbody = document.getElementById('payoutDeskTableBody');
        tbody.innerHTML = '';

        let totalGross = 0, totalCuts = 0, totalNet = 0, totalReceived = 0;

        if (disbursedLeads.length === 0) {
            tbody.innerHTML = '<tr><td colspan="11" style="text-align:center; color:var(--text-muted); padding:25px;">Koi payout record nahi mila.</td></tr>';
            return;
        }

        disbursedLeads.forEach(l => {
            const row = document.createElement('tr');
            const approvedBase = Number(String(l.approvedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
            const rate = Number(l.commRate || 1.5);
            const gross = Math.round((approvedBase * rate) / 100);
            
            let cut = 0;
            const cutType = l.dealerCutType || 'amount';
            const cutRaw = Number(String(l.dealerCutRaw !== undefined ? l.dealerCutRaw : (l.dealerCut || 0)).replace(/[^0-9.]/g, '')) || 0;
            if (cutType === 'percent') {
                cut = Math.round((approvedBase * cutRaw) / 100);
            } else {
                cut = cutRaw;
            }

            const net = Math.max(0, gross - cut);
            const pStatus = l.payoutStatus || 'Pending';
            const payoutBadge = 'payout-' + safeClassToken(pStatus.replace(/\s+/g, ''));

            totalGross += gross;
            totalCuts += cut;
            totalNet += net;
            if (pStatus === 'Received' || pStatus === 'Cleared') totalReceived += net;

            row.innerHTML = `
                <td><strong>${escapeHtml(l.name || 'Unnamed')}</strong><br><small style="color:var(--text-muted);">${escapeHtml(l.city || 'Mehsana')}</small></td>
                <td><strong style="color:#60a5fa;">${escapeHtml(l.bankNbfc || '-')}</strong></td>
                <td><span style="color:#c084fc;">${escapeHtml(l.dealerName || 'Direct')}</span></td>
                <td><span style="color:var(--primary); font-size:0.8rem;">📅 ${escapeHtml(l.disbursedDate || '-')}</span></td>
                <td><strong style="color:#4ade80;">${formatINR(approvedBase)}</strong></td>
                <td>${rate}%</td>
                <td>${formatINR(gross)}</td>
                <td style="color:var(--danger);">${formatINR(cut)}</td>
                <td><strong style="color:var(--success); font-size:0.95rem;">${formatINR(net)}</strong></td>
                <td><span class="badge ${payoutBadge}">${escapeHtml(pStatus)}</span></td>
                <td>
                    <button class="btn-quick btn-edit" style="background:rgba(16,185,129,0.2); color:#34d399; border:1px solid #10b981; cursor:pointer;" onclick="openPayoutModal('${escapeJsString(l.docId)}')">💰 Edit</button>
                </td>
            `;
            tbody.appendChild(row);
        });

        document.getElementById('sec-gross-comm').textContent = formatINR(totalGross);
        document.getElementById('sec-dealer-cuts').textContent = formatINR(totalCuts);
        document.getElementById('sec-net-comm').textContent = formatINR(totalNet);
        document.getElementById('sec-received-payout').textContent = formatINR(totalReceived);
        if (window.hafUpgrades && typeof window.hafUpgrades.onDataUpdated === 'function') {
            window.hafUpgrades.onDataUpdated();
        }
    }

    window.openPayoutModal = function(docId) {
        const l = leads.find(item => item.docId === docId);
        if (!l) return;

        document.getElementById('ep_docId').value = docId;
        document.getElementById('ep_custName').textContent = l.name || 'Customer';
        document.getElementById('ep_approvedAmt').value = Number(String(l.approvedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
        document.getElementById('ep_commRate').value = Number(l.commRate || 1.5);
        
        const cutVal = Number(String(l.dealerCut || 0).replace(/[^0-9.]/g, '')) || 0;
        const cutType = l.dealerCutType || 'amount';
        document.getElementById('ep_cutType').value = cutType;
        document.getElementById('ep_dealerCutVal').value = l.dealerCutRaw !== undefined ? l.dealerCutRaw : cutVal;
        document.getElementById('ep_status').value = l.payoutStatus || 'Pending';
        
        toggleCutTypeInput();
        recalcPayoutModal();
        document.getElementById('editPayoutModal').style.display = 'flex';
    };

    window.toggleCutTypeInput = function() {
        const t = document.getElementById('ep_cutType').value;
        const label = document.getElementById('ep_cutLabel');
        if (t === 'percent') {
            label.textContent = "Dealer Cut (%)";
        } else {
            label.textContent = "Dealer Cut Value (₹)";
        }
        recalcPayoutModal();
    };

    window.recalcPayoutModal = function() {
        const appAmt = Number(document.getElementById('ep_approvedAmt').value) || 0;
        const rate = Number(document.getElementById('ep_commRate').value) || 0;
        const cutType = document.getElementById('ep_cutType').value;
        const cutInputVal = Number(document.getElementById('ep_dealerCutVal').value) || 0;

        const gross = Math.round((appAmt * rate) / 100);
        let actualCutAmt = cutType === 'percent' ? Math.round((appAmt * cutInputVal) / 100) : cutInputVal;
        const net = Math.max(0, gross - actualCutAmt);

        document.getElementById('ep_calcGross').value = formatINR(gross);
        document.getElementById('ep_calcCutAmt').value = formatINR(actualCutAmt);
        document.getElementById('ep_calcNet').value = formatINR(net);
    };

    window.handleSavePayoutData = async function(e) {
        e.preventDefault();
        const docId = document.getElementById('ep_docId').value;
        if (!docId) return;

        const appAmt = Number(document.getElementById('ep_approvedAmt').value) || 0;
        const rate = Number(document.getElementById('ep_commRate').value) || 1.5;
        const cutType = document.getElementById('ep_cutType').value;
        const cutInputVal = Number(document.getElementById('ep_dealerCutVal').value) || 0;
        const status = document.getElementById('ep_status').value;

        const gross = Math.round((appAmt * rate) / 100);
        let actualCutAmt = cutType === 'percent' ? Math.round((appAmt * cutInputVal) / 100) : cutInputVal;
        const net = Math.max(0, gross - actualCutAmt);

        await leadsCollection.doc(docId).update({
            approvedAmount: appAmt,
            commRate: rate,
            commAmount: gross,
            dealerCutType: cutType,
            dealerCutRaw: cutInputVal,
            dealerCut: actualCutAmt,
            netComm: net,
            payoutStatus: status,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });

        document.getElementById('editPayoutModal').style.display = 'none';
        alert("✓ Payout update ho gaya!");
    };

    function renderSmartWorkflow() {
        // This renderer also runs in the background after every Firestore lead
        // snapshot. A disabled optional module must never interrupt lead create/edit
        // with a subscription alert; access messaging belongs to explicit navigation.
        if (!isFeatureEnabled('smartWorkflow')) {
            const body = document.getElementById('smartWorkflowBody');
            if (body) body.textContent = '';
            return;
        }
        const scoped = getLeadScopedList();
        const active = scoped.filter(l => !['Disbursed','Rejected','Not Interested'].includes(l.status));
        const overdue = active.filter(l => l.followDate && l.followDate < todayStr);
        const dueToday = active.filter(l => l.followDate === todayStr);
        const docs = active.filter(l => l.status === 'Documents Pending');
        const unscheduled = active.filter(l => !l.followDate);
        const counts = [['wf-overdue',overdue.length],['wf-today',dueToday.length],['wf-docs',docs.length],['wf-unscheduled',unscheduled.length]];
        counts.forEach(([id,value]) => { const el=document.getElementById(id); if(el) el.textContent=value; });
        const badge=document.getElementById('badge-workflow-count'); if(badge) badge.textContent=overdue.length+dueToday.length+docs.length+unscheduled.length;
        const tasks=[];
        overdue.forEach(l=>tasks.push({l,priority:0,label:'Overdue',action:'Follow-up date nikal chuki hai — customer ko contact karein.'}));
        dueToday.forEach(l=>tasks.push({l,priority:1,label:'Today',action:'Aaj customer follow-up karein.'}));
        docs.forEach(l=>tasks.push({l,priority:2,label:'Documents',action:'Pending documents collect/verify karein.'}));
        unscheduled.forEach(l=>tasks.push({l,priority:3,label:'Schedule',action:'Agla follow-up date set karein.'}));
        tasks.sort((a,b)=>a.priority-b.priority);
        const body=document.getElementById('smartWorkflowBody'); if(!body)return; body.textContent='';
        if(!tasks.length){body.innerHTML='<tr><td colspan="7" style="text-align:center;padding:22px;color:var(--success);">✓ Abhi koi suggested action pending nahi hai.</td></tr>';return;}
        tasks.forEach(({l,label,action})=>{
            const tr=document.createElement('tr');
            const values=[label,action,l.name||'Unnamed customer',l.mobile||'—',l.status||'New',l.followDate||'Not set'];
            values.forEach((value,index)=>{const td=document.createElement('td');td.textContent=String(value);if(index===0){td.style.fontWeight='800';td.style.color=label==='Overdue'?'#f87171':label==='Today'?'#fbbf24':'var(--primary)';}tr.appendChild(td);});
            const td=document.createElement('td');const btn=document.createElement('button');btn.className='btn-quick btn-edit';btn.textContent='✏️ Update';btn.onclick=()=>openFollowupEditModal(l.docId);td.appendChild(btn);tr.appendChild(td);body.appendChild(tr);
        });
        if (window.hafUpgrades && typeof window.hafUpgrades.onDataUpdated === 'function') {
            window.hafUpgrades.onDataUpdated();
        }
    }

    let followupFilter = 'urgent';
    let followupSearchTerm = '';
    window.setFollowupFilter = function (filter) {
        const allowed = ['urgent', 'overdue', 'today', 'upcoming', 'all'];
        followupFilter = allowed.includes(filter) ? filter : 'urgent';
        renderFollowups();
    };
    window.setFollowupSearch = function (value) {
        followupSearchTerm = String(value || '').trim().toLowerCase();
        renderFollowups();
    };

    window.enableFollowupNotifications = async function () {
        if (!('Notification' in window)) {
            alert('Is browser mein notifications supported nahi hain.');
            return;
        }
        let permission = Notification.permission;
        if (permission === 'default') permission = await Notification.requestPermission();
        if (permission !== 'granted') {
            alert('Browser notifications allow nahi hui. Browser site settings mein permission enable karein.');
            return;
        }

        const due = getLeadScopedList().filter(l =>
            l.followDate && l.followDate <= todayStr &&
            l.status !== 'Disbursed' && l.status !== 'Rejected'
        );
        if (!due.length) {
            alert('Aaj ya overdue follow-up koi pending nahi hai.');
            return;
        }
        const title = due.length + ' Follow-up' + (due.length === 1 ? '' : 's') + ' Due';
        const names = due.slice(0, 4).map(l => String(l.name || 'Customer')).join(', ');
        const more = due.length > 4 ? ' +' + (due.length - 4) + ' more' : '';
        const notification = new Notification(title, {
            body: names + more + '. CRM kholkar follow-ups check karein.',
            tag: 'haf-followup-due'
        });
        notification.onclick = function () {
            window.focus();
            switchView('followups');
            notification.close();
        };
    };

    let dailyFollowupTimer = null;
    const DAILY_FOLLOWUP_KEY = 'haf_daily_followup_reminder';

    function scheduleNextDailyFollowupReminder() {
        if (dailyFollowupTimer) clearTimeout(dailyFollowupTimer);
        let enabled = false;
        try { enabled = localStorage.getItem(DAILY_FOLLOWUP_KEY) === '1'; } catch (_) {}
        if (!enabled || !('Notification' in window) || Notification.permission !== 'granted') return;

        const now = new Date();
        const next = new Date(now);
        next.setHours(9, 0, 0, 0);
        if (next <= now) next.setDate(next.getDate() + 1);
        dailyFollowupTimer = setTimeout(() => {
            const due = getLeadScopedList().filter(l =>
                l.followDate && l.followDate <= new Date().toISOString().slice(0, 10) &&
                !['Disbursed', 'Rejected', 'Cancelled'].includes(String(l.status || ''))
            );
            if (due.length) {
                const names = due.slice(0, 4).map(l => String(l.name || 'Customer')).join(', ');
                const more = due.length > 4 ? ' +' + (due.length - 4) + ' more' : '';
                const note = new Notification(due.length + ' Follow-up' + (due.length === 1 ? '' : 's') + ' Due', {
                    body: names + more + '. CRM kholkar follow-ups check karein.',
                    tag: 'haf-daily-followup'
                });
                note.onclick = function () {
                    window.focus();
                    if (typeof switchView === 'function') switchView('followups');
                    note.close();
                };
            }
            scheduleNextDailyFollowupReminder();
        }, Math.max(1000, next.getTime() - now.getTime()));
    }

    window.enableDailyFollowupReminder = async function () {
        if (!('Notification' in window)) {
            alert('Is browser mein notifications supported nahi hain.');
            return;
        }
        let permission = Notification.permission;
        if (permission === 'default') permission = await Notification.requestPermission();
        if (permission !== 'granted') {
            alert('Notification permission allow karein, phir daily reminder enable karein.');
            return;
        }
        try { localStorage.setItem(DAILY_FOLLOWUP_KEY, '1'); } catch (_) {
            alert('Reminder preference save nahi ho saki. Browser storage check karein.');
            return;
        }
        scheduleNextDailyFollowupReminder();
        alert('Daily reminder enable ho gaya. Roz subah 9:00 baje reminder ke liye CRM/browser khula rehna chahiye.');
    };

    window.disableDailyFollowupReminder = function () {
        try { localStorage.removeItem(DAILY_FOLLOWUP_KEY); } catch (_) {}
        if (dailyFollowupTimer) clearTimeout(dailyFollowupTimer);
        dailyFollowupTimer = null;
        alert('Daily follow-up reminder band kar diya gaya.');
    };

    try {
        if (localStorage.getItem(DAILY_FOLLOWUP_KEY) === '1') {
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', scheduleNextDailyFollowupReminder, { once: true });
            } else {
                scheduleNextDailyFollowupReminder();
            }
        }
    } catch (_) {}

    function getFollowupWhatsAppUrl(lead) {
        const digits = String(lead && lead.mobile || '').replace(/\D/g, '');
        const phone = digits.length === 10 ? '91' + digits : (digits.length === 12 && digits.startsWith('91') ? digits : '');
        if (!phone) return '';
        const customerName = String(lead.name || 'Customer').trim();
        const followDate = String(lead.followDate || 'as discussed');
        const vehicle = String(lead.vehModel || '').trim();
        const message = [
            'Namaste ' + customerName + ' ji,',
            'Heritage Auto Finance ki taraf se aapke vehicle loan ke follow-up ke liye message hai.',
            'Follow-up date: ' + followDate + (vehicle ? '\nVehicle: ' + vehicle : ''),
            'Kripya apni suvidha ke anusaar humein reply karein. Dhanyavaad.'
        ].join('\n');
        return 'https://wa.me/' + phone + '?text=' + encodeURIComponent(message);
    }

    function renderFollowups() {
        const scopedLeads = getLeadScopedList();
        // Calculate the 7-day horizon before metrics use it; otherwise the
        // temporal-dead-zone ReferenceError stops all follow-up rendering.
        const futureLimit = new Date();
        futureLimit.setDate(futureLimit.getDate() + 7);
        const futureLimitStr = [futureLimit.getFullYear(), String(futureLimit.getMonth()+1).padStart(2,'0'), String(futureLimit.getDate()).padStart(2,'0')].join('-');
        const pendingForMetrics = scopedLeads.filter(l => l.followDate && !['Disbursed', 'Rejected', 'Cancelled'].includes(String(l.status || '')));
        const metrics = {
            pending: pendingForMetrics.length,
            overdue: pendingForMetrics.filter(l => l.followDate < todayStr).length,
            today: pendingForMetrics.filter(l => l.followDate === todayStr).length,
            upcoming: pendingForMetrics.filter(l => l.followDate > todayStr && l.followDate <= futureLimitStr).length,
            escalated: pendingForMetrics.filter(l => {
                if (l.followDate >= todayStr) return false;
                const due = new Date(String(l.followDate).slice(0, 10) + 'T00:00:00');
                const today = new Date(todayStr + 'T00:00:00');
                return !Number.isNaN(due.getTime()) && Math.floor((today.getTime() - due.getTime()) / 86400000) >= 3;
            }).length
        };
        Object.entries(metrics).forEach(([key, value]) => {
            const node = document.getElementById('fu-metric-' + key);
            if (node) node.textContent = String(value);
        });

        const activeLeads = scopedLeads.filter(l => l.followDate && !['Disbursed', 'Rejected', 'Cancelled'].includes(String(l.status || '')));
        const todayLeads = activeLeads.filter(l => {
            if (followupFilter === 'overdue') return l.followDate < todayStr;
            if (followupFilter === 'today') return l.followDate === todayStr;
            if (followupFilter === 'upcoming') return l.followDate > todayStr && l.followDate <= futureLimitStr;
            if (followupFilter === 'all') return true;
            return l.followDate <= todayStr;
        }).filter(l => {
            if (!followupSearchTerm) return true;
            const searchable = [l.name, l.mobile, l.city, l.vehModel, l.vehRegNo, l.dealerName, l.bankNbfc]
                .map(value => String(value || '').toLowerCase()).join(' ');
            return searchable.includes(followupSearchTerm);
        }).sort((a, b) => {
            const priority = lead => lead.followDate < todayStr ? 0 : (lead.followDate === todayStr ? 1 : 2);
            return priority(a) - priority(b) || String(a.followDate).localeCompare(String(b.followDate));
        });
        document.getElementById('badge-followup-count').textContent = todayLeads.length;

        const overdueDays = followDate => {
            if (!followDate || followDate >= todayStr) return 0;
            const due = new Date(String(followDate).slice(0, 10) + 'T00:00:00');
            const today = new Date(todayStr + 'T00:00:00');
            return Number.isNaN(due.getTime()) ? 0 : Math.floor((today.getTime() - due.getTime()) / 86400000);
        };

        const tbody = document.getElementById('followupsTableBody');
        tbody.innerHTML = '';

        if (todayLeads.length === 0) {
            tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--text-muted); padding:25px;">Aaj ke liye koi follow-up pending nahi hai.</td></tr>';
            return;
        }

        todayLeads.forEach(l => {
            const cleanMobile = (l.mobile || '').replace(/\D/g, '');
            const row = document.createElement('tr');
            row.innerHTML = `
                <td><strong>${escapeHtml(l.name || 'Unnamed')}</strong><br><small style="color:var(--text-muted);">${escapeHtml(l.city || 'Mehsana')}</small></td>
                <td>
                    <a class="btn-quick btn-call" href="tel:${cleanMobile}">📞 Call</a>
                    <a class="btn-quick btn-wa" href="${getFollowupWhatsAppUrl(l) || '#'}" target="_blank" rel="noopener noreferrer" ${getFollowupWhatsAppUrl(l) ? '' : 'aria-disabled="true" title="Valid 10-digit mobile number required"'}>💬 WhatsApp</a>
                    <a class="btn-quick btn-wa" href="${getFollowupWhatsAppUrl(l) || '#'}" target="_blank" rel="noopener noreferrer" ${getFollowupWhatsAppUrl(l) ? '' : 'aria-disabled="true" title="Valid 10-digit mobile number required"'}>🔔 Send Reminder</a>
                </td>
                <td>${formatINR(Number(String(l.loanAmount).replace(/[^0-9.]/g, '')) || 0)}</td>
                <td><span class="badge badge-${safeClassToken(l.status || 'New')}">${escapeHtml(l.status)}</span></td>
                <td style="font-weight:600;">
                    <span class="badge" style="display:inline-block;margin-bottom:4px;background:${overdueDays(l.followDate) >= 3 ? '#581c1c' : (l.followDate < todayStr ? '#7f1d1d' : (l.followDate === todayStr ? '#78350f' : '#14532d'))};color:#fff;">${overdueDays(l.followDate) >= 3 ? '🔥 ESCALATED (' + overdueDays(l.followDate) + 'd)' : (l.followDate < todayStr ? '🔴 OVERDUE' : (l.followDate === todayStr ? '🟠 TODAY' : '🟢 UPCOMING'))}</span><br>
                    <span>${escapeHtml(l.followDate || 'Today')}</span>
                </td>
                <td><small style="color:var(--primary);">${escapeHtml(l.lastConv || '-')}</small></td>
                <td><button class="btn-quick btn-edit" onclick="openFollowupEditModal('${escapeJsString(l.docId)}')">✏️ Edit Follow-up</button></td>
            `;
            tbody.appendChild(row);
        });
    }

    window.exportFollowupsCSV = function () {
        if (!requireFeatureAccess('followups', 'Follow-up Export')) return;
        const scopedLeads = getLeadScopedList();
        const activeLeads = scopedLeads.filter(l => l.followDate && l.status !== 'Disbursed' && l.status !== 'Rejected');
        const futureLimit = new Date();
        futureLimit.setDate(futureLimit.getDate() + 7);
        const futureLimitStr = [futureLimit.getFullYear(), String(futureLimit.getMonth()+1).padStart(2,'0'), String(futureLimit.getDate()).padStart(2,'0')].join('-');
        const rows = activeLeads.filter(l => {
            if (followupFilter === 'overdue') return l.followDate < todayStr;
            if (followupFilter === 'today') return l.followDate === todayStr;
            if (followupFilter === 'upcoming') return l.followDate > todayStr && l.followDate <= futureLimitStr;
            if (followupFilter === 'all') return true;
            return l.followDate <= todayStr;
        }).filter(l => {
            if (!followupSearchTerm) return true;
            const searchable = [l.name, l.mobile, l.city, l.vehModel, l.vehRegNo, l.dealerName, l.bankNbfc]
                .map(value => String(value || '').toLowerCase()).join(' ');
            return searchable.includes(followupSearchTerm);
        }).sort((a, b) => String(a.followDate).localeCompare(String(b.followDate)));

        if (!rows.length) {
            alert('Current filter me export karne ke liye koi follow-up nahi hai.');
            return;
        }

        const columns = [
            ['Customer Name', l => l.name], ['Mobile', l => l.mobile], ['City', l => l.city],
            ['Vehicle Model', l => l.vehModel], ['Vehicle Registration', l => l.vehRegNo],
            ['Dealer', l => l.dealerName], ['Bank / NBFC', l => l.bankNbfc],
            ['Loan Amount', l => l.loanAmount], ['Status', l => l.status],
            ['Follow-up Date', l => l.followDate], ['Latest Remarks', l => l.lastConv]
        ];
        const csvCell = value => {
            let text = String(value ?? '');
            if (/^[=+@\-\t\r]/.test(text)) text = "'" + text;
            return '"' + text.replace(/"/g, '""') + '"';
        };
        const csv = [columns.map(([label]) => csvCell(label)).join(',')]
            .concat(rows.map(l => columns.map(([, getValue]) => csvCell(getValue(l))).join(','))).join('\r\n');
        const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'followups-' + todayStr + '.csv';
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
    };

    window.openEmiCalculator = function () {
        if (!isFeatureEnabled('emiCalculator')) { alert('EMI Calculator aapke plan mein enabled nahi hai.'); return; }
        const modal = document.getElementById('emiCalculatorModal');
        if (!modal) return;
        modal.style.display = 'flex';
        const error = document.getElementById('emiCalcError');
        if (error) error.style.display = 'none';
        const amount = document.getElementById('emiLoanAmount');
        if (amount) amount.focus();
    };

    window.closeEmiCalculator = function () {
        const modal = document.getElementById('emiCalculatorModal');
        if (modal) modal.style.display = 'none';
    };

    window.calculateLoanEMI = function () {
        const amount = Number(document.getElementById('emiLoanAmount').value);
        const annualRate = Number(document.getElementById('emiInterestRate').value);
        const months = Number(document.getElementById('emiTenureMonths').value);
        const error = document.getElementById('emiCalcError');
        const result = document.getElementById('emiCalcResult');
        const showError = message => {
            error.textContent = message;
            error.style.display = 'block';
            result.style.display = 'none';
        };
        if (!Number.isFinite(amount) || amount <= 0) return showError('Loan amount 0 se zyada enter karein.');
        if (!Number.isFinite(annualRate) || annualRate < 0 || annualRate > 100) return showError('Interest rate 0 se 100% ke beech enter karein.');
        if (!Number.isInteger(months) || months < 1 || months > 600) return showError('Tenure 1 se 600 months ke beech whole number mein enter karein.');

        const monthlyRate = annualRate / 1200;
        const emi = monthlyRate === 0
            ? amount / months
            : amount * monthlyRate * Math.pow(1 + monthlyRate, months) / (Math.pow(1 + monthlyRate, months) - 1);
        const totalPayment = emi * months;
        const formatMoney = value => new Intl.NumberFormat('en-IN', {
            style: 'currency', currency: 'INR', maximumFractionDigits: 0
        }).format(value);
        document.getElementById('emiMonthlyValue').textContent = formatMoney(emi);
        document.getElementById('emiTotalInterest').textContent = formatMoney(Math.max(0, totalPayment - amount));
        document.getElementById('emiTotalPayment').textContent = formatMoney(totalPayment);
        error.style.display = 'none';
        result.style.display = 'block';
    };

    document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') window.closeEmiCalculator();
    });

    window.openAffordabilityCalculator = function () {
        if (!isFeatureEnabled('affordability')) { alert('Loan Affordability aapke plan mein enabled nahi hai.'); return; }
        const modal = document.getElementById('affordabilityModal');
        if (!modal) {
            console.error('Loan affordability modal not found.');
            alert('Loan Affordability window load nahi hui. Page refresh karke dobara try karein.');
            return;
        }
        // Force the modal above other CRM overlays and make it visible.
        modal.style.setProperty('display', 'flex', 'important');
        modal.style.setProperty('visibility', 'visible', 'important');
        modal.style.setProperty('opacity', '1', 'important');
        modal.style.setProperty('z-index', '20000', 'important');
        const income = document.getElementById('affMonthlyIncome');
        if (income) window.setTimeout(() => income.focus(), 0);
    };

    window.closeAffordabilityCalculator = function () {
        const modal = document.getElementById('affordabilityModal');
        if (modal) {
            modal.style.removeProperty('visibility');
            modal.style.removeProperty('opacity');
            modal.style.removeProperty('z-index');
            modal.style.setProperty('display', 'none', 'important');
        }
    };

    window.calculateAffordability = function () {
        const income = Number(document.getElementById('affMonthlyIncome').value);
        const existingEmi = Number(document.getElementById('affExistingEmi').value);
        const principal = Number(document.getElementById('affLoanAmount').value);
        const annualRate = Number(document.getElementById('affInterestRate').value);
        const months = Number(document.getElementById('affTenureMonths').value);
        const limitPercent = Number(document.getElementById('affFoirLimit').value);
        const error = document.getElementById('affCalcError');
        const result = document.getElementById('affCalcResult');
        const showError = message => {
            error.textContent = message;
            error.style.display = 'block';
            result.style.display = 'none';
        };
        if (!Number.isFinite(income) || income <= 0) return showError('Net monthly income 0 se zyada enter karein.');
        if (!Number.isFinite(existingEmi) || existingEmi < 0) return showError('Existing EMI 0 ya usse zyada enter karein.');
        if (!Number.isFinite(principal) || principal <= 0) return showError('Requested loan amount 0 se zyada enter karein.');
        if (!Number.isFinite(annualRate) || annualRate < 0 || annualRate > 100) return showError('Interest rate 0 se 100% ke beech enter karein.');
        if (!Number.isInteger(months) || months < 1 || months > 600) return showError('Tenure 1 se 600 months ke beech whole number mein enter karein.');
        if (!Number.isFinite(limitPercent) || limitPercent <= 0 || limitPercent > 100) return showError('Ratio 1 se 100% ke beech enter karein.');

        const rate = annualRate / 1200;
        const emiFor = amount => rate === 0 ? amount / months : amount * rate * Math.pow(1 + rate, months) / (Math.pow(1 + rate, months) - 1);
        const principalForEmi = emi => rate === 0 ? emi * months : emi * (Math.pow(1 + rate, months) - 1) / (rate * Math.pow(1 + rate, months));
        const emi = emiFor(principal);
        const totalEmi = existingEmi + emi;
        const ratio = totalEmi / income * 100;
        const capacity = Math.max(0, income * limitPercent / 100 - existingEmi);
        const maxLoan = principalForEmi(capacity);
        const fmt = value => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(value);
        document.getElementById('affMonthlyEmi').textContent = fmt(emi);
        document.getElementById('affTotalEmi').textContent = fmt(totalEmi);
        document.getElementById('affFoirValue').textContent = ratio.toFixed(1) + '%';
        document.getElementById('affCapacity').textContent = fmt(capacity);
        document.getElementById('affMaxLoan').textContent = fmt(maxLoan);
        const status = document.getElementById('affEligibilityStatus');
        const withinLimit = totalEmi <= income * limitPercent / 100;
        status.textContent = withinLimit ? '✓ Within entered affordability limit' : '⚠ Above entered affordability limit';
        status.style.color = withinLimit ? '#4ade80' : '#f87171';
        error.style.display = 'none';
        result.style.display = 'block';
    };

    document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') window.closeAffordabilityCalculator();
    });

    window.generateDO = async function(docId) {
        const l = leads.find(item => item.docId === docId);
        if (!l) return;

        if (l.status !== 'Sanctioned' && l.status !== 'Disbursed') {
            alert(`⚠️ Delivery Order sirf Sanctioned ya Disbursed files ke liye hai.`);
            return;
        }

        const currentU = getCurrentSessionUser();
        const activeTenantId = l.tenantId || l.createdBy || inspectingTenantId || (currentU ? currentU.tenantId : '');
        const tenantObj = tenantsCache.find(t => t.tenantId && t.tenantId.toLowerCase() === (activeTenantId || '').toLowerCase());

        const brandName = tenantObj ? tenantObj.agencyName : (currentU ? currentU.agencyName : "HERITAGE AUTO FINANCE");
        const headOffice = tenantObj ? (tenantObj.headOffice || "Mehsana, Gujarat") : "Mehsana, Gujarat";
        const contactPhone = tenantObj ? (tenantObj.contactPhone || "+91 7600211085") : "+91 7600211085";

        const appAmt = Number(String(l.approvedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || 0;
        const grossDisbursed = Number(String(l.disbursedAmount || l.loanAmount || 0).replace(/[^0-9.]/g, '')) || appAmt;
        const rtoCharges = Number(String(l.rtoCharges || 0).replace(/[^0-9.]/g, '')) || 0;

        let bankCharges = Math.max(0, appAmt - grossDisbursed);
        let netDealerPayable = Math.max(0, grossDisbursed - rtoCharges);

        document.getElementById('do_brand_title').textContent = brandName.toUpperCase();
        document.getElementById('do_brand_sub').textContent = `HEAD OFFICE: ${headOffice.toUpperCase()} | CONTACT: ${contactPhone}`;
        const doDate = new Date();
        const ddmmyyyy = String(doDate.getDate()).padStart(2,'0') + String(doDate.getMonth()+1).padStart(2,'0') + doDate.getFullYear();
        let doSequence = Number(l.doSequence) || 0;
        if (!doSequence) {
            const seqSnap = await leadsCollection.where('doDateKey', '==', ddmmyyyy).get();
            let maxSeq = 0;
            seqSnap.forEach(doc => {
                const n = Number(doc.data().doSequence) || 0;
                if (n > maxSeq) maxSeq = n;
            });
            doSequence = maxSeq + 1;
            await leadsCollection.doc(docId).update({ doSequence, doDateKey: ddmmyyyy, doNo: 'HAF-DO-' + ddmmyyyy + '-' + doSequence, applicationNo: 'HAF' + ddmmyyyy + doSequence, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
        }
        const generatedDoNo = l.doNo || ('HAF-DO-' + ddmmyyyy + '-' + doSequence);
        document.getElementById('do_date').textContent = doDate.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
        const doPrintTime = document.getElementById('do_print_time');
        if (doPrintTime) doPrintTime.textContent = new Date().toLocaleString('en-IN', { dateStyle:'medium', timeStyle:'short' });
        document.getElementById('do_ref').textContent = generatedDoNo;
        document.getElementById('do_application').textContent = l.applicationNo || ('HAF' + ddmmyyyy + doSequence);
        document.getElementById('do_cust').textContent = l.name || '-';
        document.getElementById('do_mobile').textContent = l.mobile || '-';
        document.getElementById('do_vehicle').textContent = (l.vehModel || '-') + ' (' + (l.vehType || 'Car') + ')' + (l.vehRegNo ? ' | Reg. No: ' + l.vehRegNo : ' | Reg. No: -');
        document.getElementById('do_bank').textContent = l.bankNbfc || 'Financier';
        document.getElementById('do_dealer').textContent = l.dealerName || 'Direct';
        document.getElementById('do_city').textContent = l.city || 'Mehsana';
        document.getElementById('do_branch').textContent = headOffice;
        document.getElementById('do_regno').textContent = l.vehRegNo || 'NOT PROVIDED';

        document.getElementById('do_approved').textContent = formatINR(appAmt);
        document.getElementById('do_bank_charges').textContent = bankCharges > 0 ? ('- ' + formatINR(bankCharges)) : '₹0 (Nil)';
        document.getElementById('do_gross_disbursed').textContent = formatINR(grossDisbursed);
        document.getElementById('do_rto').textContent = rtoCharges > 0 ? ('- ' + formatINR(rtoCharges)) : '₹0 (Nil)';
        document.getElementById('do_net_dealer_payable').textContent = formatINR(netDealerPayable);
        const doNetWords = document.getElementById('do_net_words');
        if (doNetWords) doNetWords.textContent = amountInIndianWords(netDealerPayable);

        document.getElementById('doModal').style.display = 'flex';

        // Immutable point-in-time DO snapshot for the lead's document history.
        // A new version entry is recorded each time the DO is opened/generated.
        const doSnapshot = {
            documentType: 'Delivery Order',
            doNo: generatedDoNo,
            applicationNo: l.applicationNo || ('HAF' + ddmmyyyy + doSequence),
            customer: l.name || '',
            mobile: l.mobile || '',
            vehicle: l.vehModel || '',
            vehicleType: l.vehType || 'Car',
            vehicleRegNo: l.vehRegNo || '',
            financier: l.bankNbfc || '',
            dealer: l.dealerName || '',
            city: l.city || '',
            branch: headOffice,
            agency: brandName,
            approvedAmount: appAmt,
            bankCharges: bankCharges,
            grossDisbursed: grossDisbursed,
            rtoCharges: rtoCharges,
            netDealerPayable: netDealerPayable,
            statusAtGeneration: l.status || '',
            capturedAt: new Date().toISOString()
        };
        await logLeadActivity(docId, 'delivery_order_version', doSnapshot);
        await logLeadActivity(docId, 'delivery_order_opened', {
            doNo: generatedDoNo,
            applicationNo: l.applicationNo || ('HAF' + ddmmyyyy + doSequence),
            customer: l.name || '-'
        });
    };

    async function logLeadActivity(docId, type, details) {
        try {
            if (!docId) return;
            const u = getCurrentSessionUser();
            const tenantId = (u && u.tenantId) || inspectingTenantId || 'system';
            await leadsCollection.doc(docId).collection('activity').add({
                type: type || 'record_update',
                details: details || {},
                tenantId: tenantId,
                createdBy: (u && (u.tenantId || u.userId)) || 'system',
                createdAt: firebase.firestore.FieldValue.serverTimestamp()
            });
        } catch (err) {
            console.warn('Activity log skipped:', err);
        }
    }

    function formatActivityTime(v) {
        try {
            if (!v) return 'Just now';
            if (typeof v.toDate === 'function') return v.toDate().toLocaleString('en-IN');
            if (v.seconds) return new Date(v.seconds * 1000).toLocaleString('en-IN');
        } catch(e) {}
        return String(v);
    }

    window.addLeadActivityNote = async function() {
        const docId = document.getElementById('leadAuditDocId').value;
        const input = document.getElementById('leadActivityNoteText');
        const typeSelect = document.getElementById('leadActivityNoteType');
        const button = document.getElementById('btnSaveLeadActivityNote');
        const note = String(input && input.value || '').trim();
        if (!docId) { alert('Customer record select nahi hua.'); return; }
        if (!note) { alert('Pehle note likhein.'); input && input.focus(); return; }
        if (note.length > 1000) { alert('Note 1000 characters se chhota rakhein.'); return; }
        const u = getCurrentSessionUser();
        const tenantId = (u && u.tenantId) || inspectingTenantId;
        if (!tenantId) { alert('Secure tenant session nahi mila. Dobara login karein.'); return; }
        if (button) { button.disabled = true; button.textContent = '⏳ Saving…'; }
        try {
            await leadsCollection.doc(docId).collection('activity').add({
                type: 'Note · ' + String(typeSelect && typeSelect.value || 'General'),
                details: { note },
                tenantId,
                createdBy: (u && (u.tenantId || u.userId)) || tenantId,
                createdAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            input.value = '';
            const counter = document.getElementById('leadActivityNoteCount');
            if (counter) counter.textContent = '0/1000';
            await loadLeadActivity(docId);
            alert('✅ Note activity timeline mein save ho gaya.');
        } catch (error) {
            console.error('Lead note save failed:', error);
            alert('❌ Note save nahi hua. Firestore permissions/network check karein. ' + (error && error.message || ''));
        } finally {
            if (button) { button.disabled = false; button.textContent = '➕ Save Note'; }
        }
    };

    window.loadLeadActivity = async function(docIdOverride) {
        const docId = docIdOverride || document.getElementById('leadAuditDocId').value;
        const box = document.getElementById('leadActivityTimeline');
        if (!docId || !box) return;
        box.innerHTML = '<div style="font-size:.75rem;color:var(--text-muted);padding:12px;">Loading history...</div>';
        try {
            const snap = await leadsCollection.doc(docId).collection('activity').orderBy('createdAt','desc').limit(50).get();
            if (snap.empty) {
                box.innerHTML = '<div style="font-size:.75rem;color:var(--text-muted);padding:12px;background:#0f121a;border:1px solid #242938;border-radius:8px;">Abhi activity history available nahi hai. New updates yahan automatically record honge.</div>';
                return;
            }
            box.innerHTML = '';
            snap.forEach(doc => {
                const a = doc.data() || {};
                const event = document.createElement('div');
                event.className = 'activity-event';
                const details = a.details && typeof a.details === 'object'
                    ? Object.entries(a.details).map(([k, v]) => String(k) + ': ' + String(v)).join(' • ')
                    : String(a.details || '');
                const head = document.createElement('div');
                head.className = 'activity-head';
                const type = document.createElement('span');
                type.className = 'activity-type';
                type.textContent = String(a.type || 'Record Update');
                const time = document.createElement('span');
                time.className = 'activity-time';
                time.textContent = String(formatActivityTime(a.createdAt));
                head.append(type, time);
                const detail = document.createElement('div');
                detail.className = 'activity-detail';
                detail.textContent = details || 'Record activity';
                event.append(head, detail);
                box.appendChild(event);
            });
        } catch (err) {
            console.error('Activity history error:', err);
            box.innerHTML = '<div style="font-size:.75rem;color:#fca5a5;padding:12px;background:#1a1012;border:1px solid #7f1d1d;border-radius:8px;">History load nahi hui. Firestore activity permission/index check karein.</div>';
        }
    };

    window.showLeadAudit = function(docId) {
        const l = leads.find(item => item.docId === docId);
        if (!l) return;

        const fmt = (v) => {
            if (!v) return '—';
            try {
                if (typeof v.toDate === 'function') return v.toDate().toLocaleString('en-IN');
                if (v.seconds) return new Date(v.seconds * 1000).toLocaleString('en-IN');
            } catch (e) {}
            return String(v);
        };

        const rows = [
            ['Customer', l.name || '—'],
            ['Mobile', l.mobile || '—'],
            ['Vehicle Reg. No', l.vehRegNo || '—'],
            ['Lead Status', l.status || '—'],
            ['Tenant / Agency', l.tenantId || l.createdBy || '—'],
            ['Created At', fmt(l.createdAt)],
            ['Created By', l.createdByUser || l.createdBy || '—'],
            ['Updated At', fmt(l.updatedAt)],
            ['Updated By', l.updatedBy || '—'],
            ['DO No', l.doNo || 'Not generated'],
            ['Application No', l.applicationNo || 'Not generated'],
            ['DO Sequence', l.doSequence || '—']
        ];

        const body = document.getElementById('leadAuditBody');
        body.innerHTML = '';
        rows.forEach(([label,value]) => {
            const box = document.createElement('div');
            box.style.cssText = 'background:#0f121a;border:1px solid #242938;border-radius:7px;padding:9px;min-width:0;';
            const lab = document.createElement('div');
            lab.style.cssText = 'font-size:.66rem;color:var(--text-muted);text-transform:uppercase;margin-bottom:3px;';
            lab.textContent = label;
            const val = document.createElement('div');
            val.style.cssText = 'font-size:.78rem;color:var(--text);font-weight:600;word-break:break-word;';
            val.textContent = value;
            box.appendChild(lab);
            box.appendChild(val);
            body.appendChild(box);
        });

        document.getElementById('leadAuditDocId').value = docId;
        document.getElementById('leadAuditModal').style.display = 'flex';
        loadLeadActivity(docId);
    };

    window.closeLeadAudit = function() {
        document.getElementById('leadAuditModal').style.display = 'none';
    };

    window.printSelectedDocument = function(sectionId) {
        const section = document.getElementById(sectionId);
        if (!section) {
            alert('Print area nahi mila.');
            return;
        }

        // Open synchronously from the click so popup blockers do not reject it.
        const printWindow = window.open('', '_blank', 'width=900,height=1200');
        if (!printWindow) {
            alert('Print window browser ne block ki hai. Is site ke liye pop-up allow karein.');
            return;
        }

        printWindow.opener = null;
        const printTitles = {
            printableRentBillArea: 'Heritage FinTech Core - Rent Invoice',
            printableDOArea: 'Heritage Auto Finance - Delivery Order',
            printableDealerArea: 'Heritage Auto Finance - Dealer Statement',
            printableAdminTenantReport: 'Heritage FinTech Core - Agency Report'
        };
        const printTitle = printTitles[sectionId] || 'Heritage FinTech Core - Document';
        const stylesheetUrl = new URL('assets/css/styles.css', window.location.href).href;
        const clone = section.cloneNode(true);
        clone.removeAttribute('id');

        // Build print document safely using DOM APIs instead of document.write().
        const pDoc = printWindow.document;
        const head = pDoc.head || pDoc.createElement('head');
        const body = pDoc.body || pDoc.createElement('body');
        head.textContent = '';
        body.textContent = '';
        if (!head.parentNode) pDoc.documentElement.appendChild(head);
        if (!body.parentNode) pDoc.documentElement.appendChild(body);
        pDoc.documentElement.lang = 'en';

        const metaCharset = pDoc.createElement('meta');
        metaCharset.setAttribute('charset', 'UTF-8');
        const metaViewport = pDoc.createElement('meta');
        metaViewport.name = 'viewport';
        metaViewport.content = 'width=device-width, initial-scale=1.0';
        const baseEl = pDoc.createElement('base');
        baseEl.href = window.location.href;
        const titleEl = pDoc.createElement('title');
        titleEl.textContent = printTitle;
        const cssLinkEl = pDoc.createElement('link');
        cssLinkEl.id = 'printStylesheet';
        cssLinkEl.rel = 'stylesheet';
        cssLinkEl.href = stylesheetUrl;
        const styleEl = pDoc.createElement('style');
        styleEl.textContent =
            'html,body{margin:0!important;padding:0!important;background:#fff!important;color:#111!important;font-family:Arial,sans-serif!important;}' +
            '#printRoot{display:block!important;width:100%!important;margin:0 auto!important;padding:0!important;background:#fff!important;}' +
            '#printRoot .printable-section{display:block!important;position:relative!important;inset:auto!important;width:100%!important;max-width:none!important;height:auto!important;min-height:0!important;max-height:none!important;margin:0 auto!important;padding:5mm!important;box-sizing:border-box!important;overflow:visible!important;background:#fff!important;color:#111!important;border:1px solid #c9a227!important;border-radius:0!important;box-shadow:none!important;}' +
            '#printRoot .do-paper{width:100%!important;max-width:none!important;height:auto!important;min-height:0!important;max-height:none!important;margin:0!important;padding:5mm!important;box-sizing:border-box!important;overflow:visible!important;background:#fff!important;color:#111!important;box-shadow:none!important;}' +
            '#printRoot .do-grid{grid-template-columns:repeat(2,minmax(0,1fr))!important;}' +
            '#printRoot table{width:100%!important;border-collapse:collapse!important;}' +
            '#printRoot tr,#printRoot .do-grid-item,#printRoot .do-signatures{break-inside:avoid!important;page-break-inside:avoid!important;}' +
            '#printRoot .do-paper{background:linear-gradient(180deg,#fff 0%,#fbfcfe 100%)!important;color:#243447!important;border:1px solid #c9a227!important;border-top:7px solid #102a43!important;border-radius:10px!important;box-shadow:inset 0 0 0 1px rgba(212,175,55,.28)!important;padding:9mm!important;-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important;}' +
            '#printRoot .do-paper h2{color:#102a43!important;font-size:17pt!important;letter-spacing:.35px!important;padding:9px 10px 7px!important;margin:0 0 3px!important;border-bottom:3px solid #d4af37!important;}' +
            '#printRoot .do-paper h4{color:#9a7615!important;font-size:8.5pt!important;margin:0 0 12px!important;letter-spacing:1.25px!important;text-transform:uppercase!important;}' +
            '#printRoot .do-paper .do-grid{background:#f7f9fc!important;border:1px solid #d8dee8!important;border-radius:7px!important;padding:5px!important;grid-template-columns:minmax(0,1fr) minmax(0,1fr)!important;gap:0 10px!important;}' +
            '#printRoot .do-paper .do-grid-item{border-bottom:1px solid #dfe4eb!important;padding:7px 8px!important;color:#263648!important;line-height:1.35!important;}' +
            '#printRoot .do-paper .do-grid-item strong{color:#102a43!important;}' +
            '#printRoot .do-paper .do-table{border:1px solid #b9c3d0!important;background:#fff!important;}' +
            '#printRoot .do-paper .do-table th{background:#102a43!important;color:#fff!important;border-color:#102a43!important;text-transform:uppercase!important;font-size:8pt!important;letter-spacing:.25px!important;}' +
            '#printRoot .do-paper .do-table td{border-color:#d7dde5!important;color:#243447!important;background:#fff!important;}' +
            '#printRoot .do-paper .do-table tr:nth-child(even) td{background:#f7f9fc!important;}' +
            '#printRoot .do-paper .do-table tr:last-child td{background:#eaf8f2!important;color:#075e45!important;font-weight:800!important;border-top:2px solid #10b981!important;}' +
            '#printRoot .do-paper p{color:#536273!important;line-height:1.45!important;}' +
            '#printRoot .do-paper .do-signatures{border-top:1px solid #d9dee6!important;padding-top:18px!important;}' +
            '#printRoot .rent-bill-paper #billTotalPayable{font-size:18pt!important;font-weight:900!important;color:#075e45!important;}' +
            '#printRoot .delivery-order-paper #do_net_dealer_payable{color:#075e45!important;font-size:17pt!important;font-weight:900!important;}' +
            '@page{size:A4 portrait;margin:10mm;}' +
            '@media print{html,body{width:auto!important;height:auto!important;min-height:0!important;overflow:visible!important;}#printRoot{width:100%!important;height:auto!important;overflow:visible!important;}#printRoot .printable-section,#printRoot .do-paper{height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important;}}' +
            '#printRoot.print-a4-document{display:block!important;width:190mm!important;max-width:190mm!important;height:auto!important;min-height:0!important;max-height:none!important;margin:0 auto!important;padding:0!important;overflow:visible!important;}' +
            '#printRoot.print-a4-document .printable-section,#printRoot.print-a4-document .do-paper{display:block!important;width:190mm!important;max-width:190mm!important;height:auto!important;min-height:0!important;max-height:none!important;margin:0!important;padding:9mm!important;box-sizing:border-box!important;overflow:visible!important;}' +
            '#printRoot.print-a4-document .do-paper .do-signatures{margin-top:30px!important;padding-top:18px!important;}';
        head.append(metaCharset, metaViewport, baseEl, titleEl, cssLinkEl, styleEl);

        const root = pDoc.createElement('main');
        root.id = 'printRoot';
        if (sectionId === 'printableDOArea' || sectionId === 'printableRentBillArea' || sectionId === 'printableDealerArea') {
            root.classList.add('print-a4-document');
        }
        root.appendChild(pDoc.importNode(clone, true));
        body.appendChild(root);

        let printed = false;
        const doPrint = () => {
            if (printed || printWindow.closed) return;
            printed = true;
            printWindow.focus();
            printWindow.print();
        };

        const cssLink = printWindow.document.getElementById('printStylesheet');
        if (cssLink) {
            cssLink.addEventListener('load', () => setTimeout(doPrint, 150), { once: true });
            cssLink.addEventListener('error', () => {
                console.warn('Print stylesheet load nahi hui; fallback print styles use honge.');
                setTimeout(doPrint, 250);
            }, { once: true });
        }
        // Fallback for browsers that do not fire stylesheet load events.
        setTimeout(doPrint, 1800);

        printWindow.addEventListener('afterprint', () => {
            setTimeout(() => {
                try { printWindow.close(); } catch (e) {}
            }, 250);
        }, { once: true });
    };

    window.closeDoModal = function() {
        document.getElementById('doModal').style.display = 'none';
    };

    function getCurrentTenantKey() {
        const u = getCurrentSessionUser();
        if (inspectingTenantId) return inspectingTenantId.trim().toLowerCase();
        if (u && u.role !== 'superadmin' && u.tenantId) return u.tenantId.trim().toLowerCase();
        return 'heritage_auto_finance_default';
    }

    function getStoredDealers() {
        const tenantKey = getCurrentTenantKey();
        const storageKey = 'haf_saved_dealers_' + tenantKey;
        const defaultDealers = ["Direct Customer", "Dipakbhai", "Ramadhani", "Patel Motors"];
        try {
            const saved = JSON.parse(localStorage.getItem(storageKey));
            if (Array.isArray(saved) && saved.length > 0) return saved;
        } catch(e) {}
        return defaultDealers;
    }

    function saveStoredDealers(dealersArr) {
        const tenantKey = getCurrentTenantKey();
        const storageKey = 'haf_saved_dealers_' + tenantKey;
        localStorage.setItem(storageKey, JSON.stringify(dealersArr));
        refreshDealerDropdowns();
    }

    function refreshDealerDropdowns() {
        const dealers = getStoredDealers();
        const formSelect = document.getElementById('dealerNameSelect');
        if (!formSelect) return;
        const currentVal = formSelect.value;
        formSelect.innerHTML = '';
        dealers.forEach(d => {
            const opt = document.createElement('option');
            opt.value = d;
            opt.textContent = d;
            if (d === currentVal) opt.selected = true;
            formSelect.appendChild(opt);
        });
    }

    function promptAddNewDealer() {
        if (!requireFeatureAccess('dealerLedger', 'Dealer / Broker Management')) return;
        const name = prompt("Naye Dealer / Sub-Broker ka naam darj karein:");
        if (!name || name.trim() === '') return;
        const clean = name.trim();
        const dealers = getStoredDealers();
        if (!dealers.includes(clean)) {
            dealers.push(clean);
            saveStoredDealers(dealers);
            document.getElementById('dealerNameSelect').value = clean;
            alert(`✓ Dealer "${clean}" is tenant ke liye add ho gaya!`);
        } else {
            document.getElementById('dealerNameSelect').value = clean;
        }
    }

    function openManageDealersModal() {
        if (!requireFeatureAccess('dealerLedger', 'Dealer / Broker Management')) return;
        const dealers = getStoredDealers();
        const container = document.getElementById('dealersListContainer');
        container.innerHTML = '';

        dealers.forEach(d => {
            const row = document.createElement('div');
            row.style.cssText = "display:flex; justify-content:space-between; align-items:center; background:#0f121a; padding:8px 12px; margin-bottom:6px; border-radius:6px; border:1px solid #242938;";

            const label = document.createElement('span');
            label.style.cssText = 'font-weight:600; color:#c084fc;';
            label.textContent = '🤝 ' + String(d);
            row.appendChild(label);

            if (d === 'Direct Customer') {
                const protectedLabel = document.createElement('span');
                protectedLabel.style.cssText = 'color:#555; font-size:0.7rem;';
                protectedLabel.textContent = '(Default)';
                row.appendChild(protectedLabel);
            } else {
                const deleteButton = document.createElement('button');
                deleteButton.type = 'button';
                deleteButton.textContent = '🗑️ Delete';
                deleteButton.style.cssText = 'background:#ef4444; color:#fff; border:none; border-radius:4px; padding:3px 8px; cursor:pointer; font-size:0.72rem;';
                deleteButton.addEventListener('click', () => deleteDealerItem(d));
                row.appendChild(deleteButton);
            }
            container.appendChild(row);
        });

        document.getElementById('manageDealersModal').style.display = 'flex';
    }

    function closeManageDealersModal() {
        document.getElementById('manageDealersModal').style.display = 'none';
    }

    function deleteDealerItem(dealerName) {
        if (!requireFeatureAccess('dealerLedger', 'Dealer / Broker Management')) return;
        if (!confirm(`Kya aap "${dealerName}" ko delete karna chahte hain?`)) return;
        let dealers = getStoredDealers();
        dealers = dealers.filter(d => d !== dealerName);
        saveStoredDealers(dealers);
        openManageDealersModal();
        renderDealerLedgerTable();
    }

    window.exportAllClientsToCSV = function() {
        const user = getCurrentSessionUser();
        if (!user || user.role !== 'superadmin' || !adminAuthToken) {
            alert("Sirf IT Master Admin hi sabhi agencies ka master report export kar sakta hai.");
            return;
        }
        if (!leads || leads.length === 0) {
            alert("Export ke liye koi leads nahi hain!");
            return;
        }

        const tenants = getStoredTenants();
        const agencyMap = {};
        tenants.forEach(t => {
            if (t.tenantId) agencyMap[t.tenantId.toLowerCase()] = t.agencyName;
        });

        const headers = ["Agency Name", "Customer Name", "Mobile Number", "City", "Vehicle Registration", "Vehicle Model", "Vehicle Type", "Dealer/Partner", "Lead Date", "Requested Loan", "Approved Loan", "Disbursed Loan", "Dealer Cut", "Disbursed Date", "Bank/NBFC", "Lead Status", "DO No", "Application No", "Remarks"];

        const rows = leads.map(l => {
            const tId = (l.tenantId || l.createdBy || 'heritage auto finance').toLowerCase();
            const agencyName = agencyMap[tId] || l.tenantId || 'Heritage Auto Finance';
            return [
                agencyName, l.name || '', l.mobile || '', l.city || '', l.vehRegNo || '',
                l.vehModel || '', l.vehType || '', l.dealerName || 'Direct Customer',
                l.leadDate || todayStr, Number(l.loanAmount) || 0,
                Number(l.approvedAmount || l.loanAmount) || 0,
                Number(l.disbursedAmount || l.loanAmount) || 0,
                Number(l.dealerCut) || 0, l.disbursedDate || '', l.bankNbfc || '',
                l.status || '', l.doNo || '', l.applicationNo || '', l.lastConv || ''
            ];
        });

        downloadManagementCsv(`All_Agencies_Master_Report_${todayStr}.csv`, [headers, ...rows]);
    };

    // The header Export Excel button must export only the signed-in user's allowed lead scope.
    // Do not route this button to exportAllClientsToCSV, which is intended for master-level exports.
    window.exportToCSV = function() {
        if (!requireFeatureAccess('reports', 'Reports & CSV Export')) return;
        const scoped = getLeadScopedList();
        const headers = ['Customer Name','Mobile Number','City','Vehicle Registration','Vehicle Model','Vehicle Type','Dealer / Partner','Lead Date','Requested Loan','Approved Loan','Disbursed Loan','Bank / NBFC','Status','Branch','Assigned Staff','Follow-up Date','Remarks'];
        const rows = scoped.map(l => [
            l.name || '', l.mobile || '', l.city || '', l.vehRegNo || '', l.vehModel || '',
            l.vehType || '', l.dealerName || 'Direct Customer', l.leadDate || '',
            l.loanAmount || 0, l.approvedAmount || l.loanAmount || 0, l.disbursedAmount || 0,
            l.bankNbfc || '', l.status || '', l.branchName || l.branchId || '',
            l.assignedStaffName || '', l.followDate || l.followUpDate || '', l.lastConv || ''
        ]);
        downloadManagementCsv('heritage-crm-leads-' + todayStr + '.csv', [headers, ...rows]);
    };

    tenantsCollection.onSnapshot((snapshot) => {
        tenantsCache = [];
        snapshot.forEach(doc => {
            tenantsCache.push({ docId: doc.id, ...doc.data() });
        });
        tenantsReady = true;
        renderAdminMasterUserCards();

        // The first permission pass can run before Firestore returns tenant plans.
        // Re-apply plan visibility as soon as the tenant cache is ready, without
        // requiring the user to refresh the page.
        if (getCurrentSessionUser()) {
            applyPlanFeatureGates();
            renderMetrics();
            renderViews();
        }
    }, (error) => {
        console.error("Tenant sync error:", error);
    });

    ensureDefaultTenantAndMigrateLocalData();

    leadsCollection.orderBy('updatedAt', 'desc').onSnapshot((snapshot) => {
        leads = [];
        snapshot.forEach(doc => {
            const data = doc.data();
            leads.push({ docId: doc.id, ...data });
        });
        renderMetrics();
        renderViews();
        renderDisbursedHubTable();
        renderDealerLedgerTable();
        renderAdminMasterUserCards();
        renderSmartWorkflow();
        // Keep an already-open report current when the Firestore lead snapshot arrives.
        const reportPanel=document.getElementById('managementPanelReports');
        const reportModal=document.getElementById('managementHubModal');
        if(reportPanel && reportModal && reportModal.style.display==='flex' && reportPanel.style.display!=='none'){
            window.generateManagementReport();
        }
        if (window.hafUpgrades && typeof window.hafUpgrades.onDataUpdated === 'function') {
            window.hafUpgrades.onDataUpdated();
        }
    });

    function formatINR(val) {
        if (!val || isNaN(val)) return '₹0';
        return '₹' + Number(val).toLocaleString('en-IN');
    }

    function amountInIndianWords(value) {
        const n = Math.round(Number(value) || 0);
        if (n === 0) return 'Rupees Zero Only';
        if (n < 0 || n > 9999999999) return 'Amount not available in words';
        const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
        const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
        const underThousand = (num) => {
            let out = '';
            if (num >= 100) { out += ones[Math.floor(num / 100)] + ' Hundred'; num %= 100; if (num) out += ' '; }
            if (num >= 20) { out += tens[Math.floor(num / 10)]; num %= 10; if (num) out += ' ' + ones[num]; }
            else if (num > 0) out += ones[num];
            return out;
        };
        const parts = [];
        const crore = Math.floor(n / 10000000); if (crore) parts.push(underThousand(crore) + ' Crore');
        const lakh = Math.floor((n % 10000000) / 100000); if (lakh) parts.push(underThousand(lakh) + ' Lakh');
        const thousand = Math.floor((n % 100000) / 1000); if (thousand) parts.push(underThousand(thousand) + ' Thousand');
        const rest = n % 1000; if (rest) parts.push(underThousand(rest));
        return 'Rupees ' + parts.join(' ') + ' Only';
    }

    function stableInvoiceCode(value) {
        const input = String(value || 'tenant').toLowerCase();
        let hash = 2166136261;
        for (let i = 0; i < input.length; i++) {
            hash ^= input.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        return (hash >>> 0).toString(36).toUpperCase().padStart(7, '0');
    }

    function handleStatusChange() {
        const status = document.getElementById('status').value;
        const docBox = document.getElementById('docChecklistSection');
        const sanctionedBox = document.getElementById('sanctionedBox');
        const disbursedDateGroup = document.getElementById('disbursedDateGroup');

        docBox.style.display = (status === 'Documents Pending') ? 'block' : 'none';

        if (status === 'Sanctioned' || status === 'Disbursed') {
            sanctionedBox.style.display = 'block';
            syncApproveAmountDefault();
            disbursedDateGroup.style.display = (status === 'Disbursed') ? 'block' : 'none';
            if (status === 'Disbursed' && !document.getElementById('disbursedDate').value) {
                document.getElementById('disbursedDate').value = todayStr;
            }
        } else {
            sanctionedBox.style.display = 'none';
        }
    }

    function syncApproveAmountDefault() {
        const loan = document.getElementById('loanAmount').value;
        const appInput = document.getElementById('approvedAmount');
        if (!appInput.value || appInput.value === '0') appInput.value = loan;
    }

    document.getElementById('leadForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const editDocId = document.getElementById('editDocId').value;
        if (!hasStaffLeadPermission('Leads · Create/Edit')) { alert('Aapko lead create/edit karne ki permission nahi hai.'); return; }
        if (editDocId && !getLeadScopedList().some(item => item.docId === editDocId)) { alert('Ye lead aapke access mein nahi hai.'); return; }
        const currentStatus = document.getElementById('status').value;
        const requestedLoan = Number(document.getElementById('loanAmount').value) || 0;
        let approvedLoan = Number(document.getElementById('approvedAmount').value) || requestedLoan;
        let disbursedLoan = Number(document.getElementById('disbursedAmount').value) || approvedLoan;
        let formCut = Number(document.getElementById('formDealerCut').value) || 0;
        let disbursedDateVal = document.getElementById('disbursedDate').value || (currentStatus === 'Disbursed' ? todayStr : '');
        const priorForDateCheck = editDocId ? (leads.find(item => item.docId === editDocId) || {}) : {};
        const priorDisbursedDate = String(priorForDateCheck.disbursedDate || '').slice(0, 10);
        if (disbursedDateVal && disbursedDateVal < todayStr && disbursedDateVal !== priorDisbursedDate) {
            alert('Past disbursement date select nahi kar sakte. Aaj ya future date select karein.');
            return;
        }
        const selectedFollowDate = document.getElementById('followDate').value;
        if (selectedFollowDate && selectedFollowDate < todayStr) {
            alert('Past follow-up date select nahi kar sakte. Aaj ya future date select karein.');
            return;
        }

        const sessionUser = getCurrentSessionUser();
        let tenantIdTag = "heritage auto finance";
        if (inspectingTenantId) tenantIdTag = inspectingTenantId;
        else if (sessionUser && sessionUser.role !== 'superadmin') tenantIdTag = sessionUser.tenantId;

        const mobileRaw = document.getElementById('mobile').value.trim();
        if (!/^\d{10}$/.test(mobileRaw.replace(/\D/g, ''))) { alert('Mobile number 10 digits ka hona chahiye.'); return; }
        if (requestedLoan <= 0) { alert('Requested Loan amount valid hona chahiye.'); return; }
        const vehRegNo = (document.getElementById('vehRegNo').value || '').trim().toUpperCase();

        const customerName = document.getElementById('custName').value.trim();
        if (!customerName) { alert('Customer name required hai.'); return; }

        if (!editDocId) {
            const cleanNewMobile = mobileRaw.replace(/\D/g, '');
            const duplicate = getLeadScopedList().find(x =>
                (x.mobile || '').replace(/\D/g, '') === cleanNewMobile &&
                x.status !== 'Rejected'
            );
            if (duplicate) {
                const proceed = confirm(
                    '⚠️ Is mobile number ki ek existing active file mil gayi hai.\n\n' +
                    'Customer: ' + (duplicate.name || 'Unknown') + '\n' +
                    'Status: ' + (duplicate.status || 'New') + '\n' +
                    'Vehicle: ' + (duplicate.vehModel || '-') + '\n\n' +
                    'Kya aap phir bhi nayi lead create karna chahte hain?'
                );
                if (!proceed) return;
            }

            if (vehRegNo) {
                const duplicateReg = getLeadScopedList().find(x =>
                    (x.vehRegNo || '').trim().toUpperCase() === vehRegNo &&
                    x.status !== 'Rejected'
                );
                if (duplicateReg) {
                    const proceedReg = confirm(
                        '⚠️ Is vehicle registration number ki existing active file mil gayi hai.\n\n' +
                        'Customer: ' + (duplicateReg.name || 'Unknown') + '\n' +
                        'Status: ' + (duplicateReg.status || 'New') + '\n' +
                        'Mobile: ' + (duplicateReg.mobile || '-') + '\n\n' +
                        'Kya aap phir bhi nayi lead create karna chahte hain?'
                    );
                    if (!proceedReg) return;
                }
            }
        }

        const leadData = {
            name: document.getElementById('custName').value.trim(),
            mobile: mobileRaw.replace(/\D/g, ''),
            city: document.getElementById('city').value.trim(),
            vehRegNo: vehRegNo,
            vehType: document.getElementById('vehType').value,
            vehModel: document.getElementById('vehModel').value,
            dealerName: document.getElementById('dealerNameSelect').value || 'Direct Customer',
            loanAmount: requestedLoan,
            approvedAmount: approvedLoan,
            disbursedAmount: disbursedLoan,
            disbursedDate: disbursedDateVal,
            bankNbfc: document.getElementById('bankNbfc').value || '',
            status: currentStatus,
            followDate: document.getElementById('followDate').value,
            lastConv: document.getElementById('lastConv').value.trim(),
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            updatedBy: (sessionUser && sessionUser.tenantId) ? sessionUser.tenantId : 'system',
            updatedByUserId: sessionUser && sessionUser.role === 'staff' ? String(sessionUser.staffId || sessionUser.docId || '') : '',
            updatedByUserName: sessionUser ? (sessionUser.name || sessionUser.fullName || sessionUser.staffLoginId || sessionUser.tenantId || 'system') : 'system'
        };

        if (formCut > 0) {
            leadData.dealerCut = formCut;
        }

        const saveBtn = document.getElementById('submitBtn');
        const oldSaveText = saveBtn ? saveBtn.textContent : '';
        if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving...'; }
        try {
        if (editDocId) {
            const previousLead = leads.find(item => item.docId === editDocId) || {};
            await leadsCollection.doc(editDocId).update(leadData);
            await logLeadActivity(editDocId, previousLead.status !== currentStatus ? 'status_change' : 'record_updated', {
                status: currentStatus,
                customer: leadData.name,
                vehicle: leadData.vehRegNo || '-',
                loan: formatINR(requestedLoan)
            });
        } else {
            leadData.tenantId = tenantIdTag;
            leadData.createdBy = tenantIdTag;
            leadData.leadDate = todayStr;
            leadData.createdAt = firebase.firestore.FieldValue.serverTimestamp();
            leadData.createdByUser = sessionUser ? (sessionUser.name || sessionUser.fullName || sessionUser.staffLoginId || sessionUser.tenantId || 'system') : 'system';
            leadData.createdByUserId = sessionUser && sessionUser.role === 'staff' ? String(sessionUser.staffId || sessionUser.docId || '') : '';
            leadData.createdByUserRole = sessionUser && sessionUser.role === 'staff' ? getCurrentStaffRoleName(sessionUser) : 'Administrator';
            leadData.branchId = sessionUser && sessionUser.role === 'staff' ? String(sessionUser.branchId || sessionUser.staffBranchId || '') : '';
            leadData.branchName = sessionUser && sessionUser.role === 'staff' ? String(sessionUser.branchName || '') : '';
            leadData.updatedByUserId = leadData.createdByUserId;
            leadData.updatedByUserName = leadData.createdByUser;
            leadData.updatedByUserRole = leadData.createdByUserRole;
            leadData.commRate = 1.5;
            leadData.commAmount = Math.round((approvedLoan * 1.5) / 100);
            leadData.dealerCut = formCut;
            leadData.netComm = Math.max(0, leadData.commAmount - formCut);
            leadData.payoutStatus = 'Pending';
            leadData.holdAmount = 0;
            leadData.holdReason = 'None';
            leadData.holdRemarks = '';
            leadData.holdStatus = 'None';
            leadData.rtoCharges = 0;
            leadData.rtoStatus = 'Pending';
            const newLeadRef = leadsCollection.doc();
            await newLeadRef.set(leadData);
            await logLeadActivity(newLeadRef.id, 'lead_created', {
                status: currentStatus,
                customer: leadData.name,
                vehicle: leadData.vehRegNo || '-',
                loan: formatINR(requestedLoan)
            });
        }
        resetForm();
        } catch (error) {
            console.error('Lead save error:', error);
            alert('❌ Lead save nahi hui. Internet/Firebase permission check karein.');
        } finally {
            if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = oldSaveText || 'Save to Cloud'; }
        }
    });

    let leadEditFormPlaceholder = null;

    function restoreLeadFormFromModal() {
        const form = document.getElementById('leadForm');
        const modal = document.getElementById('leadEditModal');
        if (leadEditFormPlaceholder && leadEditFormPlaceholder.parentNode && form) {
            leadEditFormPlaceholder.parentNode.insertBefore(form, leadEditFormPlaceholder);
            leadEditFormPlaceholder.remove();
        }
        leadEditFormPlaceholder = null;
        if (modal) modal.style.display = 'none';
    }

    window.editLead = function(docId) {
        const l = getLeadScopedList().find(item => item.docId === docId);
        if (!l) { alert('Ye lead aapke access mein nahi hai.'); return; }
        if (!hasStaffLeadPermission('Leads · Create/Edit')) { alert('Aapko lead edit karne ki permission nahi hai.'); return; }
        restoreLeadFormFromModal();

        document.getElementById('editDocId').value = docId;
        document.getElementById('custName').value = l.name || '';
        document.getElementById('mobile').value = l.mobile || '';
        document.getElementById('city').value = l.city || '';
        document.getElementById('vehType').value = l.vehType || 'Used';
        document.getElementById('vehModel').value = l.vehModel || '';
        document.getElementById('vehRegNo').value = l.vehRegNo || '';
        document.getElementById('loanAmount').value = Number(String(l.loanAmount).replace(/[^0-9.]/g, '')) || 0;
        document.getElementById('approvedAmount').value = Number(String(l.approvedAmount || l.loanAmount).replace(/[^0-9.]/g, '')) || 0;
        document.getElementById('disbursedAmount').value = Number(String(l.disbursedAmount || l.loanAmount).replace(/[^0-9.]/g, '')) || 0;
        document.getElementById('formDealerCut').value = Number(String(l.dealerCut || 0).replace(/[^0-9.]/g, '')) || '';
        document.getElementById('disbursedDate').value = l.disbursedDate || todayStr;
        document.getElementById('bankNbfc').value = l.bankNbfc || '';
        document.getElementById('status').value = l.status || 'New';
        document.getElementById('followDate').value = l.followDate || '';
        document.getElementById('lastConv').value = l.lastConv || '';

        handleStatusChange();
        document.getElementById('form-heading').textContent = 'Update Lead Details';
        document.getElementById('submitBtn').textContent = 'Update in Cloud';
        document.getElementById('cancelBtn').style.display = 'block';

        const form = document.getElementById('leadForm');
        const modal = document.getElementById('leadEditModal');
        const target = document.getElementById('leadEditFormHost');
        if (form && modal && target) {
            leadEditFormPlaceholder = document.createComment('lead-form-location');
            form.parentNode.insertBefore(leadEditFormPlaceholder, form);
            target.appendChild(form);
            document.getElementById('leadEditModalTitle').textContent = '✏️ Edit Lead — ' + (l.name || 'Customer');
            modal.style.display = 'flex';
            modal.scrollTop = 0;
        }
    };

    window.closeLeadEditModal = function() {
        window.resetForm();
    };

    window.resetForm = function() {
        const form = document.getElementById('leadForm');
        if (form) form.reset();
        document.getElementById('editDocId').value = '';
        document.getElementById('form-heading').textContent = 'Add New Lead';
        document.getElementById('submitBtn').textContent = 'Save to Cloud';
        document.getElementById('cancelBtn').style.display = 'none';
        handleStatusChange();
        restoreLeadFormFromModal();
    };

    window.openFollowupEditModal = function(docId) {
        if (!hasStaffLeadPermission('Leads · Create/Edit')) { alert('Aapko follow-up edit karne ki permission nahi hai.'); return; }
        const lead = getLeadScopedList().find(item => item.docId === docId);
        if (!lead) { alert('Ye lead aapke access mein nahi hai.'); return; }
        document.getElementById('followupEditDocId').value = docId;
        document.getElementById('followupEditCustomer').textContent = (lead.name || 'Customer') + (lead.mobile ? ' · ' + lead.mobile : '');
        document.getElementById('followupEditDate').value = lead.followDate || '';
        document.getElementById('followupEditRemarks').value = lead.lastConv || '';
        document.getElementById('followupEditError').style.display = 'none';
        document.getElementById('followupEditModal').style.display = 'flex';
    };

    window.closeFollowupEditModal = function() {
        document.getElementById('followupEditModal').style.display = 'none';
    };

    window.handleSaveFollowupEdit = async function(event) {
        event.preventDefault();
        const docId = document.getElementById('followupEditDocId').value;
        const followDate = document.getElementById('followupEditDate').value;
        const lastConv = document.getElementById('followupEditRemarks').value.trim();
        const saveBtn = document.getElementById('followupEditSaveBtn');
        const errorBox = document.getElementById('followupEditError');
        if (followDate && followDate < todayStr) {
            errorBox.textContent = 'Past follow-up date allowed nahi hai. Aaj ya future date select karein.';
            errorBox.style.display = 'block';
            return;
        }
        const sessionUser = getCurrentSessionUser();
        if (!docId) return;
        if (!hasStaffLeadPermission('Leads · Create/Edit')) {
            errorBox.textContent = 'Aapko follow-up edit karne ki permission nahi hai.';
            errorBox.style.display = 'block';
            return;
        }
        if (!getLeadScopedList().some(item => item.docId === docId)) {
            errorBox.textContent = 'Ye lead aapke access mein nahi hai.';
            errorBox.style.display = 'block';
            return;
        }
        if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving...'; }
        errorBox.style.display = 'none';
        try {
            await leadsCollection.doc(docId).update({
                followDate,
                lastConv,
                updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
                updatedBy: (sessionUser && sessionUser.tenantId) ? sessionUser.tenantId : 'system'
            });
            await logLeadActivity(docId, 'followup_updated', { followDate: followDate || 'Not set', remarks: lastConv });
            closeFollowupEditModal();
        } catch (error) {
            console.error('Follow-up update failed:', error);
            errorBox.textContent = 'Follow-up update nahi hua. Internet/Firebase permission check karein.';
            errorBox.style.display = 'block';
        } finally {
            if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save Follow-up'; }
        }
    };

    window.deleteLead = async function(docId) {
        if (!hasStaffLeadPermission('Leads · Delete')) { alert('Aapko lead delete karne ki permission nahi hai.'); return; }
        const lead = getLeadScopedList().find(item => item.docId === docId);
        if (!lead) { alert('Ye lead aapke access mein nahi hai.'); return; }
        if (confirm('Delete lead from Cloud?')) {
            try { await leadsCollection.doc(docId).delete(); }
            catch (error) { console.error('Lead delete failed:', error); alert('Lead delete nahi hui. Permission/network check karein.'); }
        }
    };


    // Customer document checklist tracker (metadata/status only; no sensitive file uploads).
    const documentChecklistTemplates = [
        'Aadhaar Card', 'PAN Card', 'Bank Statement', 'Passport Size Photo',
        'Address Proof', 'RC Book / Smart Card', 'Driving Licence',
        'Income Proof / Salary Slip', 'Insurance Copy', 'Quotation / Invoice', 'Other'
    ];
    const documentUploadAccept = '.pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.txt,.csv';
    function safeDocumentFileName(value) { return String(value || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120); }
    // Zero-cost local document store: files stay in this browser/device (not cloud-synced).
    const LOCAL_DOC_DB='heritage-local-documents-v1';
    function openLocalDocumentDB(){
        return new Promise((resolve,reject)=>{
            if(!window.indexedDB){reject(new Error('Is browser mein local file storage (IndexedDB) available nahi hai.'));return;}
            const request=indexedDB.open(LOCAL_DOC_DB,1);
            request.onupgradeneeded=()=>{const db=request.result;if(!db.objectStoreNames.contains('files'))db.createObjectStore('files',{keyPath:'id'});};
            request.onsuccess=()=>resolve(request.result);
            request.onerror=()=>reject(request.error||new Error('Local document database open nahi hua.'));
        });
    }
    async function saveLocalDocument(id,file){
        const db=await openLocalDocumentDB();
        return new Promise((resolve,reject)=>{
            const tx=db.transaction('files','readwrite');
            tx.objectStore('files').put({id,name:file.name,type:file.type||'application/octet-stream',size:file.size,blob:file,createdAt:new Date().toISOString()});
            tx.oncomplete=()=>{db.close();resolve();};
            tx.onerror=()=>{const err=tx.error;db.close();reject(err||new Error('Local file save fail hua.'));};
            tx.onabort=()=>{const err=tx.error;db.close();reject(err||new Error('Local file save cancel hua.'));};
        });
    }
    async function getLocalDocument(id){
        const db=await openLocalDocumentDB();
        return new Promise((resolve,reject)=>{
            const tx=db.transaction('files','readonly'),request=tx.objectStore('files').get(id);
            request.onsuccess=()=>{const value=request.result||null;db.close();resolve(value);};
            request.onerror=()=>{const err=request.error;db.close();reject(err||new Error('Local file read fail hua.'));};
        });
    }
    async function deleteLocalDocument(id){
        const db=await openLocalDocumentDB();
        return new Promise((resolve,reject)=>{
            const tx=db.transaction('files','readwrite');tx.objectStore('files').delete(id);
            tx.oncomplete=()=>{db.close();resolve();};
            tx.onerror=()=>{const err=tx.error;db.close();reject(err||new Error('Local file delete fail hua.'));};
        });
    }
    function documentEntryFor(lead, name) { return (Array.isArray(lead.documents) ? lead.documents : []).find(item => item.name === name) || {name,status:'Pending',remarks:'',attachments:[]}; }
    const LOCAL_DOC_META_KEY='heritage-local-document-meta-v1';
    function readLocalDocumentMeta(leadId){
        try{const all=JSON.parse(localStorage.getItem(LOCAL_DOC_META_KEY)||'{}');return Array.isArray(all[leadId])?all[leadId]:[];}catch(_){return [];}
    }
    function writeLocalDocumentMeta(leadId,documents){
        try{const all=JSON.parse(localStorage.getItem(LOCAL_DOC_META_KEY)||'{}');all[leadId]=documents;localStorage.setItem(LOCAL_DOC_META_KEY,JSON.stringify(all));return true;}catch(error){console.warn('Local document metadata save failed:',error);return false;}
    }
    function mergeLocalDocumentMeta(lead){
        const localDocs=readLocalDocumentMeta(lead.docId);if(!localDocs.length)return;
        const cloudDocs=Array.isArray(lead.documents)?lead.documents:[];
        const merged=cloudDocs.map(doc=>({...doc,attachments:[...(doc.attachments||[])]}));
        localDocs.forEach(localDoc=>{
            const target=merged.find(doc=>doc.name===localDoc.name);
            if(!target){merged.push({...localDoc,attachments:[...(localDoc.attachments||[])]});return;}
            const keys=new Set((target.attachments||[]).map(file=>file.localKey||file.path||file.url||file.name));
            (localDoc.attachments||[]).forEach(file=>{const key=file.localKey||file.path||file.url||file.name;if(!keys.has(key)){target.attachments.push(file);keys.add(key);}});
        });
        lead.documents=merged;
        const cached=leads.find(item=>item.docId===lead.docId);if(cached)cached.documents=merged;
    }
    function renderDocumentAttachments(row, attachments, name) {
        if (!Array.isArray(attachments) || !attachments.length) return;
        const wrap=document.createElement('div'); wrap.style.cssText='grid-column:1/-1;display:flex;flex-wrap:wrap;gap:6px;font-size:.78rem;';
        attachments.forEach((file,index)=>{
            const item=document.createElement('span'); item.style.cssText='display:inline-flex;align-items:center;gap:6px;border:1px solid var(--card-border);border-radius:7px;padding:5px 8px;max-width:100%;';
            const link=document.createElement('a'); link.href=file.url||'#'; link.target='_blank'; link.rel='noopener noreferrer'; link.textContent=file.name||'Document'; link.style.cssText='color:var(--primary);overflow-wrap:anywhere;';
            if(file.localKey)link.onclick=async event=>{event.preventDefault();try{const saved=await getLocalDocument(file.localKey);if(!saved||!saved.blob){alert('Ye file isi browser/device ke local storage mein nahi mili. Original device par open karein ya file dobara upload karein.');return;}const url=URL.createObjectURL(saved.blob);const tab=window.open(url,'_blank');if(!tab){const a=document.createElement('a');a.href=url;a.download=saved.name||file.name||'document';a.click();}setTimeout(()=>URL.revokeObjectURL(url),60000);}catch(e){alert('Local file open nahi hui: '+(e.message||e));}};
            const badge=document.createElement('span');
            const isLocal=!!file.localKey||file.storageType==='local-device';
            badge.textContent=isLocal?'📍 Device':'☁️ Cloud';
            badge.title=isLocal?'Saved in this browser Device Vault (sync to Cloud when Storage rules/Auth are active)':'Stored in Firebase Cloud Storage';
            badge.style.cssText='font-size:.66rem;padding:1px 6px;border-radius:999px;font-weight:700;border:1px solid '+(isLocal?'rgba(251,191,36,.45);color:#fbbf24;background:rgba(251,191,36,.1);':'rgba(16,185,129,.45);color:#34d399;background:rgba(16,185,129,.1);');
            const ocrBtn=document.createElement('button');
            ocrBtn.type='button';ocrBtn.textContent='🔍 OCR';ocrBtn.title='Verify document with automated OCR';ocrBtn.className='btn-quick';
            ocrBtn.style.cssText='padding:2px 6px;font-size:.68rem;background:rgba(56,189,248,.16);color:#7dd3fc;border:1px solid rgba(56,189,248,.4);';
            ocrBtn.onclick=()=>{if(window.hafNext&&typeof window.hafNext.verifyAttachment==='function')window.hafNext.verifyAttachment(file,name);else alert('OCR module abhi load ho raha hai.');};
            const remove=document.createElement('button'); remove.type='button'; remove.textContent='✕'; remove.title='Remove uploaded file'; remove.className='btn-quick';
            remove.onclick=async()=>{if(!confirm('Is file ko checklist se remove karein?'))return;const id=document.getElementById('docTrackerLead').value;const current=getLeadScopedList().find(x=>x.docId===id);if(!current)return;const docs=(current.documents||[]).map(d=>d.name===name?{...d,attachments:(d.attachments||[]).filter((_,i)=>i!==index)}:d);try{await leadsCollection.doc(id).update({documents:docs});if(file.localKey)await deleteLocalDocument(file.localKey);if(file.path){try{const storage=file.bucket?firebase.app().storage('gs://'+file.bucket):firebase.storage();await storage.ref().child(file.path).delete();}catch(storageError){console.warn('Cloud file delete failed:',storageError);alert('File reference remove ho gaya, lekin Storage file delete nahi hui. Firebase Storage permission check karein.');}}writeLocalDocumentMeta(id,docs);current.documents=docs;loadDocumentChecklist();}catch(e){alert('File reference remove nahi hua: '+(e.message||e));}};
            item.append(badge,link,ocrBtn);
            if(isLocal){
                const syncBtn=document.createElement('button');
                syncBtn.type='button';syncBtn.textContent='☁️ Sync';syncBtn.title='Retry upload to Firebase Cloud Storage';syncBtn.className='btn-quick';
                syncBtn.style.cssText='padding:2px 6px;font-size:.68rem;background:rgba(212,175,55,.16);color:#f5d061;border:1px solid rgba(212,175,55,.4);';
                syncBtn.onclick=()=>{if(window.hafNext&&typeof window.hafNext.retryLocalAttachmentToCloud==='function')window.hafNext.retryLocalAttachmentToCloud(file,name,index);};
                item.appendChild(syncBtn);
            }
            item.appendChild(remove);wrap.appendChild(item);
        }); row.appendChild(wrap);
    }
    window.uploadChecklistFiles=async function(input,name,statusEl,options){
        const files=(options&&Array.isArray(options.files))?options.files:Array.from(input.files||[]);
        const forceCloud=!!(options&&options.forceCloud);
        const setStatus=(message,color)=>{if(statusEl){statusEl.textContent=message;statusEl.style.color=color||'var(--text-muted)';}};
        if(!files.length){setStatus('File select nahi hui.');return;}
        const leadId=document.getElementById('docTrackerLead').value;
        const lead=getLeadScopedList().find(x=>x.docId===leadId);
        if(!lead){setStatus('❌ Pehle customer select karein.','#f87171');input.value='';return;}
        if(files.some(file=>!file.size)){setStatus('❌ Empty file upload nahi ho sakti.','#f87171');input.value='';return;}
        if(files.some(file=>file.size>15*1024*1024)){setStatus('❌ Har file 15 MB ya usse chhoti honi chahiye.','#f87171');input.value='';return;}
        const sessionUser=getCurrentSessionUser(),tenantId=sessionUser&&sessionUser.tenantId;
        if(!tenantId){setStatus('❌ Secure tenant session nahi mila. Logout karke dobara login karein.','#f87171');input.value='';return;}
        const uploaded=[],storageRefs=[];
        const uploadButton=input.parentElement&&input.parentElement.querySelector('button');
        const safeSegment=value=>String(value||'unknown').replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,100);
        const setBusy=busy=>{input.disabled=busy;if(uploadButton){uploadButton.disabled=busy;uploadButton.textContent=busy?'⏳ Uploading…':(documentEntryFor(lead,name).attachments||[]).length?'＋ Add More ('+(documentEntryFor(lead,name).attachments||[]).length+')':'⬆ Upload';}};
        const mergeAttachments=(...groups)=>{
            const result=[],seen=new Set();
            groups.flat().forEach(file=>{
                const key=file.localKey||file.path||file.url||[file.name,file.size,file.uploadedAt].join('|');
                if(!seen.has(key)){seen.add(key);result.push(file);}
            });
            return result;
        };
        const saveLocalFallback=async reason=>{
            setStatus('💾 Device Vault par local save ho raha hai…','#fbbf24');
            const localFiles=[];
            for(let index=0;index<files.length;index++){
                const file=files[index];
                const localKey=[tenantId,leadId,name,Date.now(),index,safeDocumentFileName(file.name)].join('_');
                await saveLocalDocument(localKey,file);
                localFiles.push({name:file.name,localKey,contentType:file.type||'application/octet-stream',size:file.size,uploadedAt:new Date().toISOString(),uploadedBy:tenantId,storageType:'local-device'});
            }
            const priorDocs=Array.isArray(lead.documents)?lead.documents:[];
            const prior=priorDocs.find(doc=>doc.name===name)||{name,status:'Pending',remarks:'',attachments:[]};
            const savedDocs=priorDocs.filter(doc=>doc.name!==name);
            savedDocs.push({...prior,name,status:prior.status==='Received'?'Received':'Pending',attachments:mergeAttachments(prior.attachments||[],localFiles),updatedAt:new Date().toISOString(),updatedBy:tenantId});
            lead.documents=savedDocs;
            const cachedLead=leads.find(item=>item.docId===leadId);if(cachedLead)cachedLead.documents=savedDocs;
            writeLocalDocumentMeta(leadId,savedDocs);
            loadDocumentChecklist();
            const row=Array.from(document.querySelectorAll('#docTrackerRows [data-doc-name]')).find(el=>el.dataset.docName===name);
            const freshStatus=row&&row.querySelector('.doc-upload-status');
            if(freshStatus){freshStatus.textContent='✅ '+localFiles.length+' file(s) is browser ke Device Vault mein save ho gayi. Cloud sync baad mein "☁️ Sync" se kar sakte hain. ('+String(reason||'Pending Firebase Auth/Rules').slice(0,140)+')';freshStatus.style.color='#34d399';}
        };
        const renderUploadRecovery=(rootCause,reasonForVault)=>{
            if(statusEl){
                statusEl.textContent='';
                const msgSpan=document.createElement('span');
                msgSpan.style.color='#fbbf24';
                msgSpan.textContent='⚠️ '+rootCause+' ';
                const vaultBtn=document.createElement('button');
                vaultBtn.type='button';
                vaultBtn.className='btn-quick';
                vaultBtn.style.cssText='margin-left:6px;background:#0f766e;color:#fff;font-weight:700;padding:3px 9px;';
                vaultBtn.textContent='💾 Save in Device Vault Now';
                vaultBtn.onclick=async()=>{
                    vaultBtn.disabled=true;
                    vaultBtn.textContent='Saving…';
                    try{
                        await saveLocalFallback(reasonForVault);
                        try{
                            const docsNow=Array.isArray(lead.documents)?lead.documents:[];
                            await leadsCollection.doc(leadId).update({documents:docsNow});
                        }catch(metaErr){console.warn('Metadata sync skipped:',metaErr);}
                    }catch(saveErr){
                        setStatus('❌ Device Vault save failed: '+(saveErr&&saveErr.message||saveErr),'#f87171');
                    }
                };
                const retryBtn=document.createElement('button');
                retryBtn.type='button';
                retryBtn.className='btn-quick';
                retryBtn.style.cssText='margin-left:6px;background:#1e293b;color:#f8fafc;border:1px solid #475569;font-weight:600;padding:3px 9px;';
                retryBtn.textContent='↻ Try Cloud Upload';
                retryBtn.onclick=()=>{
                    window.uploadChecklistFiles(input,name,statusEl,{files,forceCloud:true});
                };
                const fixBtn=document.createElement('button');
                fixBtn.type='button';
                fixBtn.className='btn-quick';
                fixBtn.style.cssText='margin-left:6px;background:#38bdf8;color:#082f49;font-weight:700;padding:3px 9px;';
                fixBtn.textContent='🔧 Fix Cloud Setup';
                fixBtn.onclick=()=>{closeDocumentTracker();if(typeof window.switchView==='function')window.switchView('automation');};
                statusEl.append(msgSpan,vaultBtn,retryBtn,fixBtn);
            }
            if(window.hafNext&&typeof window.hafNext.showUploadDiagnosticsBanner==='function'){
                window.hafNext.showUploadDiagnosticsBanner(rootCause,safeSegment(tenantId));
            }
        };
        const currentAuthUser=(window.firebase&&firebase.auth)?firebase.auth().currentUser:null;
        if(!currentAuthUser&&!forceCloud){
            const preflightReason='Firebase Auth sign-in active nahi hai, isliye Cloud Storage upload abhi pause kiya gaya hai (customer-documents/'+safeSegment(tenantId)+'/).';
            renderUploadRecovery(preflightReason,'Firebase Auth signed out');
            input.value='';
            return;
        }
        setBusy(true);
        try{
            let cloudFailure=null;
            try{
                if(!window.firebase||!firebase.storage)throw new Error('Firebase Storage SDK load nahi hui.');
                const bucket=String(firebaseConfig.storageBucket||'').trim();
                if(!bucket)throw new Error('Firebase Storage bucket config missing.');
                for(let index=0;index<files.length;index++){
                    const file=files[index];
                    setStatus('☁️ Uploading '+(index+1)+'/'+files.length+' · '+file.name+' · 0%','#fbbf24');
                    const path='customer-documents/'+safeSegment(tenantId)+'/'+safeSegment(leadId)+'/'+Date.now()+'_'+index+'_'+safeDocumentFileName(file.name);
                    // Use the explicitly configured bucket; the default SDK bucket can
                    // otherwise point at a different/legacy bucket and remain at 0%.
                    const storage=firebase.app().storage('gs://'+bucket);
                    const ref=storage.ref().child(path);
                    const task=ref.put(file,{contentType:file.type||'application/octet-stream',customMetadata:{tenantId:String(tenantId),leadId:String(leadId),category:String(name),originalName:String(file.name)}});
                    await new Promise((resolve,reject)=>{
                        let settled=false;
                        const finish=(error)=>{
                            if(settled)return;
                            settled=true;
                            clearTimeout(uploadTimeout);
                            if(error)reject(error);else resolve();
                        };
                        const uploadTimeout=setTimeout(()=>{
                            try{task.cancel();}catch(e){}
                            finish(new Error('Firebase Storage upload 60 seconds se respond nahi kar raha. Storage bucket/API/rules aur network check karein.'));
                        },60000);
                        task.on('state_changed',snapshot=>{
                            const percent=snapshot.totalBytes?Math.round(snapshot.bytesTransferred/snapshot.totalBytes*100):0;
                            setStatus('☁️ Uploading '+(index+1)+'/'+files.length+' · '+file.name+' · '+percent+'%','#fbbf24');
                        },error=>finish(error),()=>finish());
                    });
                    storageRefs.push(ref);
                    const url=await ref.getDownloadURL();
                    uploaded.push({name:file.name,url,path:ref.fullPath,bucket:ref.bucket,contentType:file.type||'application/octet-stream',size:file.size,uploadedAt:new Date().toISOString(),uploadedBy:tenantId,storageType:'firebase-storage'});
                }
                const leadRef=leadsCollection.doc(leadId);
                let savedDocs=[];
                await db.runTransaction(async transaction=>{
                    const snapshot=await transaction.get(leadRef);
                    if(!snapshot.exists)throw new Error('Customer record cloud mein nahi mila. Lead refresh karke retry karein.');
                    const data=snapshot.data()||{},baseDocs=Array.isArray(data.documents)?data.documents:[];
                    const cloudPrior=baseDocs.find(doc=>doc.name===name)||{name,status:'Pending',remarks:'',attachments:[]};
                    const localPrior=(Array.isArray(lead.documents)?lead.documents:[]).find(doc=>doc.name===name)||{attachments:[]};
                    const attachments=mergeAttachments(cloudPrior.attachments||[],localPrior.attachments||[],uploaded);
                    savedDocs=baseDocs.filter(doc=>doc.name!==name);
                    savedDocs.push({...cloudPrior,name,status:cloudPrior.status==='Received'||localPrior.status==='Received'?'Received':'Pending',remarks:localPrior.remarks||cloudPrior.remarks||'',attachments,updatedAt:new Date().toISOString(),updatedBy:tenantId});
                    transaction.update(leadRef,{documents:savedDocs});
                });
                const cachedLead=leads.find(item=>item.docId===leadId);if(cachedLead)cachedLead.documents=savedDocs;
                lead.documents=savedDocs;writeLocalDocumentMeta(leadId,savedDocs);
                loadDocumentChecklist();
                const row=Array.from(document.querySelectorAll('#docTrackerRows [data-doc-name]')).find(el=>el.dataset.docName===name);
                const freshStatus=row&&row.querySelector('.doc-upload-status');
                if(freshStatus){freshStatus.textContent='✅ Cloud par uploaded · '+uploaded.length+' new file(s) · Total '+(savedDocs.find(doc=>doc.name===name)?.attachments||[]).length+' file(s). File names neeche hain.';freshStatus.style.color='#4ade80';}
                return;
            }catch(error){
                cloudFailure=error;
                await Promise.all(storageRefs.map(ref=>ref.delete().catch(()=>{})));
                storageRefs.length=0;
                uploaded.length=0;
            }
            const cloudMessage=String(cloudFailure&&cloudFailure.message||'Firebase Storage upload error');
            const isAuthErr=/storage\/unauthorized|unauthorized|permission/i.test(cloudMessage);
            const activeAuthUser=(window.firebase&&firebase.auth)?firebase.auth().currentUser:null;
            const rootCause=isAuthErr
                ? (activeAuthUser
                    ? 'Firebase Auth signed in ('+(activeAuthUser.email||activeAuthUser.uid)+'), lekin Storage rules path customer-documents/'+safeSegment(tenantId)+'/... allow nahi kar rahi hain.'
                    : 'Firebase Auth user is signed out (Storage Rules block unauthenticated uploads).')
                : 'Cloud upload failed: '+cloudMessage.slice(0,180);
            if(isAuthErr){
                console.warn('Cloud document upload blocked by Storage rules:',cloudFailure&&cloudFailure.code||cloudMessage);
            }else{
                console.warn('Cloud document upload failed:',cloudMessage);
            }
            renderUploadRecovery(rootCause,cloudMessage);
        }catch(error){
            console.warn('Document upload failed:',error&&error.message||error);
            setStatus('❌ Upload/save failed: '+(error&&error.message||error),'#f87171');
        }finally{setBusy(false);input.value='';}
    };
    // File sharing is deliberately two-step: prepare/download bytes first, then
    // invoke navigator.share directly from a fresh user click so transient user
    // activation is not lost during Firebase fetch/ZIP preparation.
    window.shareChecklistDocuments=async function(){
        const leadId=document.getElementById('docTrackerLead').value,lead=getLeadScopedList().find(x=>x.docId===leadId);
        if(!lead){alert('Pehle customer select karein.');return;}
        const pending=window.__heritagePendingDocumentShare;
        if(pending&&pending.leadId===leadId&&pending.files&&pending.files.length){
            if(navigator.share&&navigator.canShare&&navigator.canShare({files:pending.files})){
                try{
                    await navigator.share({title:pending.title,text:pending.message,files:pending.files});
                    window.__heritagePendingDocumentShare=null;
                    alert('Share dialog open/complete hua. WhatsApp mein recipient select karke Send zaroor karein.');
                    return;
                }catch(error){
                    if(error&&error.name==='AbortError')return;
                    console.warn('Native file share failed:',error);
                    alert('Browser ne direct file sharing reject ki. Prepared file download kar di jayegi; WhatsApp chat mein manually attach karein.');
                }
            }else{
                alert('Is browser/device par direct file sharing available nahi hai. Prepared file download kar di jayegi; WhatsApp chat mein manually attach karein.');
            }
            pending.files.forEach(file=>{const url=URL.createObjectURL(file);const a=document.createElement('a');a.href=url;a.download=file.name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);});
            window.__heritagePendingDocumentShare=null;
            return;
        }
        const allDocs=Array.isArray(lead.documents)?lead.documents:[];
        const availableDocs=allDocs.filter(d=>Array.isArray(d.attachments)&&d.attachments.length);
        if(!availableDocs.length){alert('Is customer ke liye abhi koi document file upload nahi hai. Pehle Upload button se file upload karein.');return;}
        let checked=Array.from(document.querySelectorAll('#docTrackerRows .doc-share-check:checked')).map(el=>el.dataset.docName).filter(Boolean);
        if(!checked.length){
            checked=availableDocs.map(d=>d.name);
            document.querySelectorAll('#docTrackerRows .doc-share-check').forEach(el=>{if(checked.includes(el.dataset.docName))el.checked=true;});
        }
        const chosen=availableDocs.filter(d=>checked.includes(d.name)).flatMap(d=>(Array.isArray(d.attachments)?d.attachments:[]).map(f=>({...f,category:d.name})));
        if(!chosen.length){alert('Selected document ki file upload nahi hai. Pehle Upload button se file add karein.');return;}
        const safeName=value=>String(value||'document').replace(/[^a-zA-Z0-9._-]/g,'_').slice(-120);
        try{
            const files=[];
            for(const item of chosen){
                let blob;
                if(item.localKey){const saved=await getLocalDocument(item.localKey);if(!saved||!saved.blob)throw new Error('“'+item.name+'” file is browser/device par nahi mili. Original device par open karein ya dobara upload karein.');blob=saved.blob;}
                else if(item.path){const storage=item.bucket?firebase.app().storage('gs://'+item.bucket):firebase.storage();const url=await storage.ref().child(item.path).getDownloadURL();const response=await fetch(url);if(!response.ok)throw new Error('File download failed: '+item.name+' ('+response.status+')');blob=await response.blob();}
                else if(item.url){const response=await fetch(item.url);if(!response.ok)throw new Error('File download failed: '+item.name+' ('+response.status+')');blob=await response.blob();}
                else throw new Error('File ka storage reference nahi mila: '+item.name);
                files.push(new File([blob],safeName(item.name),{type:item.contentType||blob.type||'application/octet-stream'}));
            }
            let shareFiles=files;
            if(files.length>1){
                if(!window.JSZip)throw new Error('ZIP library load nahi hui.');
                const zip=new JSZip();files.forEach((file,index)=>zip.file((index+1)+'_'+safeName(file.name),file));
                const blob=await zip.generateAsync({type:'blob',compression:'DEFLATE'});
                shareFiles=[new File([blob],safeName((lead.name||'Customer')+'_Documents.zip'),{type:'application/zip'})];
            }
            window.__heritagePendingDocumentShare={leadId,files:shareFiles,title:'Customer Documents - '+(lead.name||'Customer'),message:'Customer: '+(lead.name||'')+' ('+(lead.mobile||'')+')\nSelected document files attached.'};
            alert('Documents share ke liye ready hain. Ab Share Documents button par dobara click karein; doosre click se direct share dialog khulega.');
        }catch(error){
            console.error('Document share preparation failed:',error);
            alert('File prepare nahi ho payi. '+(error&&error.message?error.message:'Local file access ya ZIP library check karein.'));
        }
    };
    const documentChecklistStatuses = ['Pending', 'Received'];

    window.showDocumentsComingSoon = function() {
        alert('Documents feature abhi temporarily disabled hai. Ye feature future upgrade mein available hoga. Filhaal is par kaam chal raha hai.');
    };

    window.openDocumentTracker = function() {
        if (!isFeatureEnabled('documents')) { alert('Document Tracker aapke plan mein enabled nahi hai.'); return; }
        const modal=document.getElementById('documentTrackerModal');
        if(!modal){alert('Document Tracker interface nahi mila. Page refresh karein.');return;}
        const list=getLeadScopedList();
        const select=document.getElementById('docTrackerLead');
        select.innerHTML='';
        if(!list.length){
            const option=document.createElement('option');
            option.value='';option.textContent='No customer records available';
            select.appendChild(option);
        }else{
            list.slice().sort((a,b)=>String(a.name||'').localeCompare(String(b.name||''))).forEach(lead=>{
                const option=document.createElement('option');
                option.value=lead.docId;
                option.textContent=(lead.name||'Unnamed')+' · '+(lead.mobile||'No mobile')+' · '+(lead.vehModel||'Vehicle not set');
                select.appendChild(option);
            });
        }
        modal.style.display='flex';
        loadDocumentChecklist();
    };

    window.closeDocumentTracker = function() {
        const modal = document.getElementById('documentTrackerModal');
        if (modal) modal.style.display = 'none';
    };

    window.loadDocumentChecklist = function() {
        const leadId = document.getElementById('docTrackerLead').value;
        const lead = getLeadScopedList().find(item => item.docId === leadId);
        const rows = document.getElementById('docTrackerRows');
        rows.innerHTML = '';
        if (!lead) {
            document.getElementById('docTrackerSummary').textContent = 'Is tenant mein customer record available nahi hai.';
            return;
        }
        mergeLocalDocumentMeta(lead);
        const saved = Array.isArray(lead.documents) ? lead.documents : [];
        documentChecklistTemplates.forEach(name => {
            const old=saved.find(item=>item.name===name)||{};
            const row=document.createElement('div');row.dataset.docName=name;row.style.cssText='display:grid;grid-template-columns:minmax(125px,1fr) minmax(130px,.8fr) minmax(130px,1fr);gap:8px;align-items:center;padding:10px;border:1px solid var(--card-border);border-radius:9px;';
            const title=document.createElement('strong');title.textContent=name;title.style.fontSize='.82rem';
            const status=document.createElement('select');status.className='doc-check-status';status.dataset.docName=name;status.style.cssText='width:100%;min-width:0;';
            documentChecklistStatuses.forEach(value=>{const option=document.createElement('option');option.value=value;option.textContent=value;status.appendChild(option);});
            status.value=(old.status==='Received')?'Received':'Pending';
            const remarks=document.createElement('input');remarks.type='text';remarks.className='doc-check-remarks';remarks.dataset.docName=name;remarks.placeholder='Remarks / reason';remarks.value=old.remarks||'';remarks.maxLength=300;remarks.style.cssText='width:100%;min-width:0;box-sizing:border-box;';
            const actions=document.createElement('div');actions.style.cssText='display:flex;gap:8px;align-items:center;flex-wrap:wrap;';
            const attachmentCount=Array.isArray(old.attachments)?old.attachments.length:0;
            const uploadWrap=document.createElement('span');uploadWrap.style.cssText='display:inline-flex;align-items:center;';
            const upload=document.createElement('button');upload.type='button';upload.className='btn-action';upload.textContent=attachmentCount?'＋ Add More ('+attachmentCount+')':'⬆ Upload';upload.title=attachmentCount?attachmentCount+' file(s) uploaded. Click to add more.':'Upload '+name+' document(s).';
            const fileInput=document.createElement('input');fileInput.type='file';fileInput.accept=documentUploadAccept;fileInput.multiple=(name==='Other'||name==='Aadhaar Card');fileInput.setAttribute('aria-label','Upload '+name);fileInput.title='Choose '+name+' file(s)';fileInput.style.display='none';
            const uploadStatus=document.createElement('div');uploadStatus.className='doc-upload-status';uploadStatus.style.cssText='grid-column:1/-1;font-size:.78rem;overflow-wrap:anywhere;color:var(--text-muted);';
            const cloudCount=(old.attachments||[]).filter(file=>file.storageType==='firebase-storage'||file.path).length;const localCount=attachmentCount-cloudCount;uploadStatus.textContent=attachmentCount?(cloudCount===attachmentCount?'✅ '+cloudCount+' file(s) cloud par uploaded — file names neeche hain.':cloudCount?'☁️ '+cloudCount+' cloud · ⚠️ '+localCount+' local/old file(s)':'⚠️ '+attachmentCount+' file(s) local/old record mein hain; cloud upload confirm nahi hai.'):'📎 Abhi koi file upload nahi hui.';
            upload.onclick=()=>{fileInput.value='';fileInput.click();};
            fileInput.onchange=()=>uploadChecklistFiles(fileInput,name,uploadStatus);
            uploadWrap.append(upload,fileInput);
            const label=document.createElement('label');label.style.cssText='display:inline-flex;align-items:center;gap:4px;font-size:.78rem;';
            const share=document.createElement('input');share.type='checkbox';share.className='doc-share-check';share.dataset.docName=name;share.dataset.attachmentCount=String(attachmentCount);
            share.disabled=attachmentCount===0;
            share.title=attachmentCount===0?'Pehle is document ki file upload karein':'Uploaded file(s) share karne ke liye select karein';
            label.append(share,document.createTextNode(attachmentCount?'Share ('+attachmentCount+')':'Share'));
            actions.append(uploadWrap,label);row.append(title,status,remarks,actions,uploadStatus);renderDocumentAttachments(row,old.attachments||[],name);rows.appendChild(row);
        });
        updateDocumentChecklistSummary();
        rows.querySelectorAll('.doc-check-status').forEach(el => el.addEventListener('change', updateDocumentChecklistSummary));
    };

    function updateDocumentChecklistSummary() {
        const statuses = Array.from(document.querySelectorAll('#docTrackerRows .doc-check-status')).map(el => el.value);
        const received = statuses.filter(s => s === 'Received').length;
        const pending = statuses.filter(s => s === 'Pending').length;
        const uploadedFiles = Array.from(document.querySelectorAll('#docTrackerRows .doc-share-check')).reduce((sum, el) => sum + Number(el.dataset.attachmentCount || 0), 0);
        const summary = document.getElementById('docTrackerSummary');
        summary.textContent = statuses.length ? 'Received: ' + received + '/' + statuses.length + ' · Pending: ' + pending + ' · Uploaded files: ' + uploadedFiles : 'Customer select karein.';
    }

    window.saveDocumentChecklist = async function() {
        const leadId = document.getElementById('docTrackerLead').value;
        const lead = getLeadScopedList().find(item => item.docId === leadId);
        if (!lead) { alert('Pehle customer select karein.'); return; }
        const sessionUser = getCurrentSessionUser();
        const documents = Array.from(document.querySelectorAll('#docTrackerRows .doc-check-status')).map(statusEl => {
            const name = statusEl.dataset.docName;
            const remarksEl = document.querySelector('#docTrackerRows .doc-check-remarks[data-doc-name="' + name.replace(/"/g, '') + '"]');
            const prior = (Array.isArray(lead.documents) ? lead.documents : []).find(item => item.name === name) || {};
            const status = statusEl.value;
            const remarks = remarksEl ? remarksEl.value.trim().slice(0,300) : '';
            const entry = {
                name, status, remarks,
                attachments: prior.attachments || [],
                updatedAt: new Date().toISOString(),
                updatedBy: sessionUser && sessionUser.tenantId ? sessionUser.tenantId : 'system'
            };
            return entry;
        });
        try {
            await leadsCollection.doc(leadId).update({
                documents,
                documentChecklistUpdatedAt: firebase.firestore.FieldValue.serverTimestamp(),
                documentChecklistUpdatedBy: sessionUser && sessionUser.tenantId ? sessionUser.tenantId : 'system'
            });
            lead.documents=documents;
            const cachedLead=leads.find(item=>item.docId===leadId);if(cachedLead)cachedLead.documents=documents;
            writeLocalDocumentMeta(leadId,documents);
            alert('✅ Document checklist cloud mein save ho gayi.');
        } catch (error) {
            console.error('Document checklist save error:', error);
            alert('❌ Checklist save nahi hui. Firebase permission / internet check karein.');
        }
    };

    window.exportDocumentChecklist = function() {
        const leadId = document.getElementById('docTrackerLead').value;
        const lead = getLeadScopedList().find(item => item.docId === leadId);
        if (!lead) { alert('Pehle customer select karein.'); return; }
        const statuses = new Map(Array.from(document.querySelectorAll('#docTrackerRows .doc-check-status')).map(el => [el.dataset.docName, el.value]));
        const remarks = new Map(Array.from(document.querySelectorAll('#docTrackerRows .doc-check-remarks')).map(el => [el.dataset.docName, el.value]));
        const rows = [['Customer','Mobile','Document','Status','Remarks']];
        documentChecklistTemplates.forEach(name => rows.push([lead.name || '', lead.mobile || '', name, statuses.get(name) || 'Pending', remarks.get(name) || '']));
        downloadManagementCsv('document-checklist-' + String(lead.name || 'customer').replace(/[^a-z0-9_-]/gi,'_') + '.csv', rows);
    };


    // Management & Reports Center — tenant-scoped management tools.
    const staffPasswordIterations = 120000;
    let managementStaff = [];
    let managementBranches = [];
    let managementEditingStaffId = '';
    let managementEditingBranchId = '';
    let managementTenantRecordCache = null;
    let managementReportRows = [];
    const managementRoleNames = ['Administrator','Manager','Sales Executive','Viewer'];
    const managementPermissionModules = ['Leads · View','Leads · Create/Edit','Leads · Delete','Staff · Manage','Branches · Manage','Reports · View/Export','Documents · Access','Payouts · Access'];
    function managementTenantId() {
        const u = getCurrentSessionUser();
        return String(inspectingTenantId || (u && u.tenantId && u.role !== 'superadmin' ? u.tenantId : '') || '').trim();
    }
    function managementTenantRef() {
        const id = managementTenantId();
        if (!id) return null;

        // Tenant document IDs are not guaranteed to equal the visible tenantId.
        // Prefer the Firestore document ID resolved during management data load,
        // then the cached tenant record's docId, and only then legacy doc(id).
        const normalized = String(id).trim().toLowerCase();
        const cached = managementTenantRecordCache;
        if (cached && cached.docId &&
            String(cached.tenantId || '').trim().toLowerCase() === normalized) {
            return tenantsCollection.doc(cached.docId);
        }
        const known = (Array.isArray(tenantsCache) ? tenantsCache : []).find(t =>
            String(t.tenantId || '').trim().toLowerCase() === normalized && t.docId
        );
        return tenantsCollection.doc(known ? known.docId : id);
    }
    function staffPasswordIsStrong(value){const p=String(value||'');return p.length>=8&&/[A-Za-z]/.test(p)&&/\d/.test(p);}
    function bytesToHex(buffer){return Array.from(new Uint8Array(buffer)).map(b=>b.toString(16).padStart(2,'0')).join('');}
    function hexToBytes(hex){const out=new Uint8Array(hex.length/2);for(let i=0;i<out.length;i++)out[i]=parseInt(hex.slice(i*2,i*2+2),16);return out;}
    async function makeStaffPasswordHash(password,saltHex){
        const salt=saltHex?hexToBytes(saltHex):crypto.getRandomValues(new Uint8Array(16));
        const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveBits']);
        const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations:staffPasswordIterations,hash:'SHA-256'},key,256);
        return {hash:bytesToHex(bits),salt:bytesToHex(salt)};
    }
    async function verifyStaffPassword(password,account){if(!account||!account.passwordHash||!account.salt)return false;const computed=await makeStaffPasswordHash(password,account.salt);return timingSafeEqualHex(computed.hash,account.passwordHash);}
    function getManagementTenantRecord(){
        const id=managementTenantId().toLowerCase();
        if(managementTenantRecordCache && String(managementTenantRecordCache.tenantId||'').toLowerCase()===id)return managementTenantRecordCache;
        const cached=tenantsCache.find(t=>String(t.tenantId||'').toLowerCase()===id)||null;
        if(cached)managementTenantRecordCache=cached;
        return cached;
    }
    function getManagementAllowedStaffFeatures(){return getTenantAllowedFeatureKeys(getManagementTenantRecord());}
    function renderManagementStaffFeatureAccess(selected){
        const list=document.getElementById('mhStaffFeatureAccessList'),summary=document.getElementById('mhStaffPlanSummary'),note=document.getElementById('mhStaffAccessNote');if(!list)return;
        const tenant=getManagementTenantRecord(),allowed=getManagementAllowedStaffFeatures(),role=document.getElementById('mhStaffRole')?.value||'Sales Executive';
        const roleDefaults=new Set(getStaffRoleDefaultFeatureKeys(role,allowed));
        const chosen=new Set(Array.isArray(selected)&&selected.length?selected.filter(key=>allowed.includes(key)):roleDefaults);
        if(summary)summary.textContent='Tenant plan: '+String(tenant?.subscriptionPlan||'Starter')+' · Role: '+role+' · '+allowed.length+' feature(s) available. Role defaults are auto-assigned; checkboxes can be edited.';
        list.innerHTML='';
        FEATURE_CATALOG.forEach(([key,label])=>{
            const enabled=allowed.includes(key),assigned=enabled&&chosen.has(key),roleDefault=enabled&&roleDefaults.has(key),row=document.createElement('label');
            row.style.cssText='display:flex;align-items:center;gap:9px;padding:9px 10px;border:1px solid var(--card-border);border-radius:8px;background:#0f121a;'+(enabled?'':'opacity:.48;');
            const cb=document.createElement('input');cb.type='checkbox';cb.value=key;cb.checked=assigned;cb.disabled=!enabled;cb.style.cssText='width:auto;min-width:16px;';
            const wrap=document.createElement('span');
            const title=document.createElement('strong');title.textContent=label;
            const status=document.createElement('small');status.style.cssText='display:block;margin-top:2px;color:'+(assigned?'#86efac':'var(--text-muted)')+';';
            status.textContent=enabled?(assigned?(roleDefault?'✓ Assigned by role':'✓ Assigned · Custom'):'Not assigned'):'Not available in tenant plan';
            wrap.appendChild(title);wrap.appendChild(status);row.appendChild(cb);row.appendChild(wrap);list.appendChild(row);
        });
        if(note)note.textContent=allowed.length?'Role ke hisab se default access automatically check hai. Aap checkbox se access add/remove kar sakte hain; save ke baad wahi customized access staff login par apply hoga. Tenant plan is always the upper limit.':'Current tenant plan has no configured features.';
    }
    function managementNotice(message, isError=false) {
        const el=document.getElementById('managementHubNotice');
        if(el){el.textContent=message;el.style.color=isError?'#fca5a5':'var(--text-muted)';el.style.borderColor=isError?'#ef4444':'var(--card-border)';}
    }
    function managementEscape(value){return escapeHtml(String(value??''));}
    function managementSetOptions(id, rows, firstLabel) {
        const el=document.getElementById(id); if(!el)return;
        const previous=el.value;
        el.innerHTML='';
        if(firstLabel!==null){const op=document.createElement('option');op.value='';op.textContent=firstLabel;el.appendChild(op);}
        rows.forEach(row=>{const op=document.createElement('option');op.value=row.value;op.textContent=row.label;el.appendChild(op);});
        if(Array.from(el.options).some(o=>o.value===previous))el.value=previous;
    }
    async function loadManagementData() {
        const ref=managementTenantRef();
        if(!ref){managementNotice('Staff/branch management ke liye tenant login karein ya Admin se tenant view open karein.',true);return false;}
        try{
            let tenantRecord=null;
            try{
                const tenantSnap=await tenantsCollection.where('tenantId','==',managementTenantId()).limit(1).get();
                if(!tenantSnap.empty){
                    const tenantDoc=tenantSnap.docs[0];
                    tenantRecord={docId:tenantDoc.id,...tenantDoc.data()};
                }
            }catch(tenantLookupError){
                console.warn('Management tenant lookup failed, trying tenant document ref.',tenantLookupError);
            }
            if(!tenantRecord){
                const directTenantSnap=await ref.get();
                if(directTenantSnap.exists)tenantRecord={docId:directTenantSnap.id,...directTenantSnap.data()};
            }
            managementTenantRecordCache=tenantRecord;
            if(tenantRecord){
                const cacheIndex=tenantsCache.findIndex(t=>String(t.tenantId||'').toLowerCase()===String(tenantRecord.tenantId||'').toLowerCase());
                if(cacheIndex>=0)tenantsCache[cacheIndex]=tenantRecord;else tenantsCache.push(tenantRecord);
            }
            const [staffSnap,branchSnap]=await Promise.all([ref.collection('staff').orderBy('name').get(),ref.collection('branches').orderBy('name').get()]);
            const staffRows=staffSnap.docs.map(d=>({id:d.id,...d.data()}));
            // Login credentials live in the global staffAccounts collection. Merge the
            // non-sensitive Login ID into the tenant staff rows so Edit always loads it.
            const accountPairs=await Promise.all(staffRows.map(async staff=>{
                try{
                    // Prefer the canonical staff-ID document, but support older accounts
                    // whose document ID differs and are linked through their staffId field.
                    let snap=await staffAccountsCollection.doc(staff.id).get();
                    if(!snap.exists){
                        const linked=await staffAccountsCollection.where('staffId','==',staff.id).limit(2).get();
                        if(!linked.empty)snap=linked.docs[0];
                    }
                    if(!snap.exists)return [staff.id,{}];
                    const account=snap.data()||{};
                    const profileFeatures=Array.isArray(staff.featureAccess)?staff.featureAccess:[];
                    const accountFeatures=Array.isArray(account.featureAccess)?account.featureAccess:[];
                    // The tenant staff profile is the canonical source for the
                    // visible Access count; account data can be stale after legacy edits.
                    // Use account permissions only when the profile has no saved array.
                    const mergedFeatures=Array.isArray(staff.featureAccess)
                        ? profileFeatures
                        : accountFeatures;
                    return [staff.id,{
                        loginId:account.loginId||'',
                        staffAccountStatus:account.status||'',
                        featureAccess:mergedFeatures,
                        accountFeatureAccess:accountFeatures
                    }];
                }catch(error){
                    console.warn('Staff account lookup failed for',staff.id,error);
                    return [staff.id,{}];
                }
            }));
            const accountMap=new Map(accountPairs);
            managementStaff=staffRows.map(staff=>({...staff,...(accountMap.get(staff.id)||{})}));
            managementBranches=branchSnap.docs.map(d=>({id:d.id,...d.data()}));
            const activeStaff=managementStaff.filter(x=>x.status!=='Inactive');
            const activeBranches=managementBranches.filter(x=>x.status!=='Inactive');
            managementSetOptions('mhStaffBranch',activeBranches.map(x=>({value:x.id,label:x.name})), 'Unassigned');
            managementSetOptions('mhLeadStaff',activeStaff.map(x=>({value:x.id,label:x.name+' · '+(x.role||'Staff')})), 'Unassigned');
            managementSetOptions('mhLeadBranch',activeBranches.map(x=>({value:x.id,label:x.name})), 'Unassigned');
            managementSetOptions('mhReportStaff',activeStaff.map(x=>({value:x.id,label:x.name})), 'All staff');
            managementSetOptions('mhReportBranch',activeBranches.map(x=>({value:x.id,label:x.name})), 'All branches');
            renderManagementStaff();
            renderManagementBranches();
            renderManagementLeadOptions();
            renderManagementPermissionTable();
            renderManagementStaffFeatureAccess();
            return true;
        }catch(error){
            console.error('Management data load failed:',error);
            managementNotice('Data load nahi hua. Firestore rules/connection check karein: '+(error.message||''),true);
            return false;
        }
    }
    window.showManagementModule=function(module){
        const activeUser=getCurrentSessionUser();
        const requiredModuleFeature = ({leads:'pipeline', reports:'reports'})[module];
        if (requiredModuleFeature && !requireFeatureAccess(requiredModuleFeature, module === 'reports' ? 'Reports & CSV Export' : 'Lead Management')) return false;
        // Staff can enter the Management & Reports center only for the Reports
        // module when their saved role policy grants Reports · View/Export.
        if(activeUser && activeUser.role==='staff'){
            if(module!=='reports' || !hasStaffLeadPermission('Reports · View/Export')){
                alert('Aapko is Management module ki permission nahi hai.');
                return false;
            }
        }
        document.querySelectorAll('.management-module-panel').forEach(el=>{el.style.display='none';el.setAttribute('aria-hidden','true');});
        document.querySelectorAll('[data-management-module]').forEach(el=>{
            const active=el.dataset.managementModule===module;
            el.style.outline=active?'3px solid rgba(255,255,255,.82)':'none';
            el.style.boxShadow=active?'0 8px 24px rgba(0,0,0,.22)':'none';
            el.setAttribute('aria-pressed',active?'true':'false');
            // Staff report users should not see management/edit controls.
            if(activeUser && activeUser.role==='staff') el.style.display=el.dataset.managementModule==='reports'?'':'none';
        });
        const panel=document.getElementById('managementPanel'+module.charAt(0).toUpperCase()+module.slice(1));
        if(!panel){console.error('Management panel missing:',module);return false;}
        panel.style.display='block';
        panel.removeAttribute('aria-hidden');
        if(module==='reports')window.generateManagementReport();
        if(module==='leads')renderManagementLeadOptions();
        if(module==='permissions')renderManagementPermissionTable();
        return true;
    };
    window.resetManagementStaffForm=function(){
        if(managementEditingStaffId&&document.getElementById('mhStaffEditModal')?.style.display==='flex')window.closeManagementStaffEdit();
        managementEditingStaffId='';
        ['mhStaffName','mhStaffPhone','mhStaffEmail','mhStaffLoginId','mhStaffLoginPassword'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
        const role=document.getElementById('mhStaffRole');if(role)role.value='Sales Executive';
        const branch=document.getElementById('mhStaffBranch');if(branch)branch.value='';
        const status=document.getElementById('mhStaffStatus');if(status)status.value='Active';
        const req=document.getElementById('mhStaffPasswordRequired');if(req)req.textContent='*';
        const title=document.getElementById('mhStaffEditorTitle');if(title)title.textContent='➕ Create Staff';
        const saveBtn=document.querySelector('#mhStaffEditor button[onclick="saveManagementStaff()"]');if(saveBtn)saveBtn.textContent='➕ Save Staff Profile';
        renderManagementStaffFeatureAccess();
    };
    window.saveManagementStaff=async function(){
        const ref=managementTenantRef(),tenant=getManagementTenantRecord(),name=String((managementEditingStaffId?document.getElementById('mhStaffEditName')?.value:document.getElementById('mhStaffName')?.value)||'').trim(),loginId=String((managementEditingStaffId?document.getElementById('mhStaffEditLoginId')?.value:document.getElementById('mhStaffLoginId')?.value)||'').trim().toLowerCase(),loginPassword=String((managementEditingStaffId?document.getElementById('mhStaffEditPassword')?.value:document.getElementById('mhStaffLoginPassword')?.value)||'');
        if(!ref||!tenant){managementNotice('Tenant select nahi hua.',true);return;}if(!name){alert('Staff name required hai.');return;}
        if(!loginId||!/^[-a-z0-9._@]+$/i.test(loginId)){alert('Staff Login ID required hai.');return;}
        if(!managementEditingStaffId&&!staffPasswordIsStrong(loginPassword)){alert('Naya password kam se kam 8 characters ka ho aur letter + number contain kare.');return;}
        if(managementEditingStaffId&&loginPassword&&!staffPasswordIsStrong(loginPassword)){alert('Password kam se kam 8 characters ka ho aur letter + number contain kare.');return;}
        const duplicateSnap=await staffAccountsCollection.where('loginId','==',loginId).limit(10).get(),duplicate=duplicateSnap.docs.find(d=>{
            const account=d.data()||{};
            return d.id!==managementEditingStaffId && String(account.staffId||'')!==String(managementEditingStaffId||'');
        });
        if(duplicate){alert('Ye Staff Login ID already use ho rahi hai. Dusri ID choose karein.');return;}
        let staffAccountRef=managementEditingStaffId?staffAccountsCollection.doc(managementEditingStaffId):null;
        if(managementEditingStaffId){
            const canonical=await staffAccountRef.get();
            if(!canonical.exists){
                const linked=await staffAccountsCollection.where('staffId','==',managementEditingStaffId).limit(1).get();
                if(!linked.empty)staffAccountRef=linked.docs[0].ref;
            }
        }
        const formPrefix=managementEditingStaffId?'mhStaffEdit':'mhStaff';
        const field=id=>document.getElementById(formPrefix+id);
        const branchId=String(field('Branch')?.value||''),branch=managementBranches.find(x=>x.id===branchId);
        const featureListSelector=managementEditingStaffId&&document.getElementById('mhStaffEditFeatureAccessList')
            ? '#mhStaffEditFeatureAccessList input[type="checkbox"]:checked'
            : '#mhStaffFeatureAccessList input[type="checkbox"]:checked';
        const checked=Array.from(document.querySelectorAll(featureListSelector)).map(el=>el.value),tenantAllowed=getManagementAllowedStaffFeatures();
        // Password-only edits must never wipe existing feature permissions if a
        // cloned edit form renders its checkbox list empty/not yet synced.
        const existingStaff=managementEditingStaffId
            ? managementStaff.find(item=>String(item.id)===String(managementEditingStaffId))
            : null;
        const checkedFeatureAccess=checked.filter(key=>tenantAllowed.includes(key));
        const originalRole=String(existingStaff?.role||'');
        const selectedRole=String(field('Role')?.value||'Sales Executive');
        const roleChanged=!!existingStaff && originalRole!==selectedRole;
        const roleDefaultsForSelection=getStaffRoleDefaultFeatureKeys(selectedRole,tenantAllowed);
        const featureAccess=(checkedFeatureAccess.length===0 && roleDefaultsForSelection.length>0 &&
            (roleChanged || !existingStaff || !Array.isArray(existingStaff.featureAccess) || existingStaff.featureAccess.length===0))
            ? roleDefaultsForSelection.filter(key=>tenantAllowed.includes(key))
            : (managementEditingStaffId && checkedFeatureAccess.length===0 &&
                existingStaff && Array.isArray(existingStaff.featureAccess) && existingStaff.featureAccess.length>0 && !roleChanged
                ? existingStaff.featureAccess.filter(key=>tenantAllowed.includes(key))
                : checkedFeatureAccess);
        const payload={name,phone:String(field('Phone')?.value||'').trim(),email:String(field('Email')?.value||'').trim(),role:String(field('Role')?.value||'Sales Executive'),branchId:branchId||'',branchName:branch?branch.name:'',status:String(field('Status')?.value||'Active'),featureAccess,updatedAt:firebase.firestore.FieldValue.serverTimestamp()};
        try{
            let staffId=managementEditingStaffId;
            if(staffId) await ref.collection('staff').doc(staffId).set(payload,{merge:true});
            else {payload.createdAt=firebase.firestore.FieldValue.serverTimestamp();staffId=(await ref.collection('staff').add(payload)).id;}
            const accountPayload={staffId,tenantId:tenant.tenantId,loginId,name,role:payload.role,staffRole:payload.role,phone:payload.phone||'',email:payload.email||'',branchId:payload.branchId||'',branchName:payload.branchName||'',agencyName:tenant.agencyName||'',subscriptionPlan:tenant.subscriptionPlan||'Starter',featureAccess,status:payload.status,updatedAt:firebase.firestore.FieldValue.serverTimestamp()};
            if(!managementEditingStaffId)accountPayload.createdAt=firebase.firestore.FieldValue.serverTimestamp();
            // Keep both profile and login account permissions aligned on every save.
            accountPayload.featureAccess=featureAccess;
            if(loginPassword){const hashed=await makeStaffPasswordHash(loginPassword);accountPayload.passwordHash=hashed.hash;accountPayload.salt=hashed.salt;}
            if(!staffAccountRef)staffAccountRef=staffAccountsCollection.doc(staffId);
            await staffAccountRef.set(accountPayload,{merge:true});
            const wasEditing=!!managementEditingStaffId;
            await loadManagementData();
            if(wasEditing) window.closeManagementStaffEdit();
            window.resetManagementStaffForm();
            managementNotice('Staff profile + login account + feature access successfully save ho gaya.');
        }catch(error){console.error(error);managementNotice('Staff account save nahi hua: '+(error.message||''),true);}
    };
    function renderManagementStaff(){
        const box=document.getElementById('mhStaffList');if(!box)return;
        const query=String(document.getElementById('mhStaffSearch')?.value||'').trim().toLowerCase();
        const rows=managementStaff.filter(x=>[x.name,x.phone,x.email,x.role,x.branchName,x.status,x.loginId].some(v=>String(v||'').toLowerCase().includes(query)));
        if(!rows.length){box.innerHTML='<p style="color:var(--text-muted);font-size:.82rem;">'+(query?'Search ke liye staff record nahi mila.':'Abhi staff profiles nahi hain. Upar form se add karein.')+'</p>';return;}
        box.innerHTML='<table style="width:100%;border-collapse:collapse;min-width:820px;"><thead><tr><th align="left">Staff</th><th align="left">Role / Branch</th><th align="left">Contact</th><th>Login</th><th>Access</th><th>Status</th><th>Actions</th></tr></thead><tbody>'+rows.map(x=>'<tr><td style="padding:9px;border-top:1px solid var(--card-border);">'+managementEscape(x.name)+'</td><td style="padding:9px;border-top:1px solid var(--card-border);">'+managementEscape(x.role||'Staff')+'<br><small>'+managementEscape(x.branchName||'Unassigned')+'</small></td><td style="padding:9px;border-top:1px solid var(--card-border);">'+managementEscape(x.phone||'—')+'<br>'+managementEscape(x.email||'')+'</td><td style="padding:9px;border-top:1px solid var(--card-border);">'+(x.loginId?'<strong>'+managementEscape(x.loginId)+'</strong><br><small style="color:#86efac;">Enabled</small>':'<small style="color:#fbbf24;">Not created</small>')+'</td><td style="padding:9px;border-top:1px solid var(--card-border);">'+(Array.isArray(x.featureAccess)?x.featureAccess.length:0)+' feature(s)</td><td>'+managementEscape(x.status||'Active')+'</td><td><button class="btn-quick" type="button" onclick="editManagementStaff(\''+escapeJsString(x.id)+'\')">Edit</button> <button class="btn-quick" type="button" onclick="toggleManagementStaff(\''+escapeJsString(x.id)+'\')">'+(x.status==='Inactive'?'Activate':'Deactivate')+'</button> <button class="btn-quick" type="button" style="background:#b91c1c;color:#fff;" onclick="deleteManagementStaff(\''+escapeJsString(x.id)+'\')">Delete</button></td></tr>').join('')+'</tbody></table>';
    }
    window.closeManagementStaffEdit=function(){
        const modal=document.getElementById('mhStaffEditModal');
        if(modal)modal.style.display='none';
        managementEditingStaffId='';
    };
        window.editManagementStaff=function(id){
        const x=managementStaff.find(y=>y.id===id);if(!x)return;
        managementEditingStaffId=id;
        const modal=document.getElementById('mhStaffEditModal');
        const mount=document.getElementById('mhStaffEditMount');
        const editor=document.getElementById('mhStaffEditor');
        if(!modal||!mount||!editor)return;

        // Keep the original create form in place. The edit modal uses a dedicated
        // cloned form so moving DOM nodes can never make the login fields disappear.
        let editForm=document.getElementById('mhStaffEditForm');
        if(!editForm){
            editForm=document.createElement('div');
            editForm.id='mhStaffEditForm';
            editForm.innerHTML=editor.innerHTML;
            const idMap={
                mhStaffEditorTitle:'mhStaffEditTitle',
                mhStaffName:'mhStaffEditName',mhStaffPhone:'mhStaffEditPhone',mhStaffEmail:'mhStaffEditEmail',
                mhStaffRole:'mhStaffEditRole',mhStaffBranch:'mhStaffEditBranch',mhStaffStatus:'mhStaffEditStatus',
                mhStaffLoginId:'mhStaffEditLoginId',mhStaffLoginPassword:'mhStaffEditPassword',
                mhStaffPasswordRequired:'mhStaffEditPasswordRequired',mhStaffPlanSummary:'mhStaffEditPlanSummary',
                mhStaffFeatureAccessList:'mhStaffEditFeatureAccessList',mhStaffAccessNote:'mhStaffEditAccessNote'
            };
            editForm.querySelectorAll('[id]').forEach(el=>{
                if(idMap[el.id]) el.id=idMap[el.id];
            });
            const title=editForm.querySelector('#mhStaffEditTitle');if(title)title.textContent='✏️ Edit Staff';
            const roleSelect=editForm.querySelector('#mhStaffEditRole');
            if(roleSelect){
                roleSelect.onchange=function(){
                    // Changing the staff role should load that role's default features,
                    // not carry the previous role's checkbox selection forward.
                    const mainRole=document.getElementById('mhStaffRole');if(mainRole)mainRole.value=roleSelect.value;
                    renderManagementStaffFeatureAccess();
                    const mainList=document.getElementById('mhStaffFeatureAccessList'),editList=document.getElementById('mhStaffEditFeatureAccessList');
                    if(mainList&&editList)syncStaffFeatureCheckboxes(mainList,editList);
                    const mainSummary=document.getElementById('mhStaffPlanSummary'),editSummary=document.getElementById('mhStaffEditPlanSummary');
                    if(mainSummary&&editSummary)editSummary.textContent=mainSummary.textContent;
                    const mainNote=document.getElementById('mhStaffAccessNote'),editNote=document.getElementById('mhStaffEditAccessNote');
                    if(mainNote&&editNote)editNote.textContent=mainNote.textContent;
                };
            }
            const save=editForm.querySelector('[onclick="saveManagementStaff()"]');
            if(save){save.textContent='💾 Save Staff Changes';save.onclick=null;save.addEventListener('click',async()=>{syncStaffEditFormToMain();await window.saveManagementStaff();});}
            const cancel=editForm.querySelector('[onclick="resetManagementStaffForm()"]');
            if(cancel){cancel.textContent='Cancel / Close';cancel.onclick=null;cancel.addEventListener('click',()=>window.closeManagementStaffEdit());}
            mount.appendChild(editForm);
        }
        const set=(id,v)=>{const el=document.getElementById(id);if(el)el.value=v??'';};
        set('mhStaffEditName',x.name);set('mhStaffEditPhone',x.phone);set('mhStaffEditEmail',x.email);
        set('mhStaffEditRole',x.role||'Sales Executive');set('mhStaffEditBranch',x.branchId);set('mhStaffEditStatus',x.status||'Active');
        set('mhStaffEditLoginId',x.loginId);set('mhStaffEditPassword','');
        const req=document.getElementById('mhStaffEditPasswordRequired');if(req)req.textContent='(blank = keep current password)';
        const pass=document.getElementById('mhStaffEditPassword');if(pass)pass.placeholder='New password (leave blank to keep current)';
        renderManagementStaffFeatureAccess(x.featureAccess);
        const mainList=document.getElementById('mhStaffFeatureAccessList'),editList=document.getElementById('mhStaffEditFeatureAccessList');
        if(mainList&&editList)syncStaffFeatureCheckboxes(mainList,editList);
        const mainSummary=document.getElementById('mhStaffPlanSummary'),editSummary=document.getElementById('mhStaffEditPlanSummary');
        if(mainSummary&&editSummary)editSummary.textContent=mainSummary.textContent;
        const mainNote=document.getElementById('mhStaffAccessNote'),editNote=document.getElementById('mhStaffEditAccessNote');
        if(mainNote&&editNote)editNote.textContent=mainNote.textContent;
        modal.style.display='flex';
        setTimeout(()=>document.getElementById('mhStaffEditLoginId')?.focus(),0);
    };
    function syncStaffFeatureCheckboxes(sourceList,targetList){
        if(!sourceList||!targetList)return;
        const stateByKey=new Map();
        sourceList.querySelectorAll('input[type="checkbox"]').forEach(cb=>{
            stateByKey.set(cb.value,{checked:cb.checked,disabled:cb.disabled});
        });
        targetList.innerHTML=sourceList.innerHTML;
        targetList.querySelectorAll('input[type="checkbox"]').forEach(cb=>{
            const state=stateByKey.get(cb.value);
            if(state){cb.checked=state.checked;cb.disabled=state.disabled;}
        });
    }
    function syncStaffEditFormToMain(){
        const pairs=[
            ['mhStaffEditName','mhStaffName'],['mhStaffEditPhone','mhStaffPhone'],['mhStaffEditEmail','mhStaffEmail'],
            ['mhStaffEditRole','mhStaffRole'],['mhStaffEditBranch','mhStaffBranch'],['mhStaffEditStatus','mhStaffStatus'],
            ['mhStaffEditLoginId','mhStaffLoginId'],['mhStaffEditPassword','mhStaffLoginPassword']
        ];
        pairs.forEach(([from,to])=>{const a=document.getElementById(from),b=document.getElementById(to);if(a&&b)b.value=a.value;});
        const mainList=document.getElementById('mhStaffFeatureAccessList'),editList=document.getElementById('mhStaffEditFeatureAccessList');
        if(mainList&&editList)syncStaffFeatureCheckboxes(editList,mainList);
    };
    window.deleteManagementStaff=async function(id){
        const x=managementStaff.find(y=>y.id===id);if(!x)return;
        const ref=managementTenantRef();if(!ref)return;
        const confirmed=confirm('Staff "'+(x.name||'Staff')+'" ko permanently delete karna hai?\n\nDelete ke baad staff ka CRM profile aur login account dono remove ho jayenge, aur wo login nahi kar payega.');
        if(!confirmed)return;
        try{
            // Remove every login account linked to this staff first. This guarantees
            // the deleted staff cannot authenticate even if the profile delete fails.
            const accountRefs=new Map();
            accountRefs.set(id,staffAccountsCollection.doc(id));
            const linkedSnap=await staffAccountsCollection.where('staffId','==',id).get();
            linkedSnap.forEach(doc=>accountRefs.set(doc.id,doc.ref));
            await Promise.all(Array.from(accountRefs.values()).map(accountRef=>accountRef.delete()));
            await ref.collection('staff').doc(id).delete();
            if(managementEditingStaffId===id)window.closeManagementStaffEdit();
            await loadManagementData();
            window.resetManagementStaffForm();
            managementNotice('Staff permanently delete ho gaya. Login account bhi remove ho gaya.');
        }catch(error){
            console.error('Staff delete failed:',error);
            managementNotice('Staff delete nahi hua: '+(error.message||''),true);
        }
    };
    window.toggleManagementStaff=async function(id){
        const ref=managementTenantRef();const x=managementStaff.find(y=>y.id===id);if(!ref||!x)return;
        try{const next=x.status==='Inactive'?'Active':'Inactive';await ref.collection('staff').doc(id).update({status:next,updatedAt:firebase.firestore.FieldValue.serverTimestamp()});await staffAccountsCollection.doc(id).set({status:next,updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});await loadManagementData();managementNotice('Staff status + login status update ho gaya.');}
        catch(error){managementNotice('Status update nahi hua: '+(error.message||''),true);}
    };
    function ensureManagementBranchEditModal(){
        let modal=document.getElementById('mhBranchEditModal');
        if(modal)return modal;
        modal=document.createElement('div');
        modal.id='mhBranchEditModal';
        modal.style.cssText='display:none;position:fixed;inset:0;z-index:1001001;background:rgba(0,0,0,.72);align-items:center;justify-content:center;padding:16px;';
        modal.innerHTML='<div role="dialog" aria-modal="true" aria-labelledby="mhBranchEditTitle" style="width:min(620px,96vw);max-height:92vh;overflow:auto;background:var(--card-bg,#111827);color:var(--text-color,#fff);border:1px solid #34d399;border-radius:14px;padding:18px;box-shadow:0 24px 80px rgba(0,0,0,.5);"><div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px;"><strong id="mhBranchEditTitle" style="font-size:1rem;color:#6ee7b7;">✏️ Edit Branch</strong><button class="btn-action" type="button" onclick="closeManagementBranchEdit()">✕ Close</button></div><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:10px;"><div><label for="mhBranchEditName">Branch name *</label><input id="mhBranchEditName" style="width:100%;box-sizing:border-box;"></div><div><label for="mhBranchEditCode">Branch code</label><input id="mhBranchEditCode" style="width:100%;box-sizing:border-box;"></div><div><label for="mhBranchEditPhone">Contact number</label><input id="mhBranchEditPhone" type="tel" style="width:100%;box-sizing:border-box;"></div><div><label for="mhBranchEditStatus">Status</label><select id="mhBranchEditStatus" style="width:100%;box-sizing:border-box;"><option>Active</option><option>Inactive</option></select></div><div style="grid-column:1/-1;"><label for="mhBranchEditAddress">Address</label><input id="mhBranchEditAddress" style="width:100%;box-sizing:border-box;"></div></div><div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:16px;"><button class="btn-action" type="button" onclick="closeManagementBranchEdit()">Cancel</button><button class="btn-action" type="button" onclick="saveManagementBranch()" style="background:#059669;color:#fff;">💾 Save Changes</button></div></div>';
        modal.addEventListener('click',event=>{if(event.target===modal)window.closeManagementBranchEdit();});
        // Keep the editor inside Management & Reports so it cannot appear as a
        // free-floating dialog over the Dashboard when the hub is hidden.
        const branchPanel=document.getElementById('managementPanelBranches');
        const hub=document.getElementById('managementHubModal');
        // Mount the editor within the Branches panel so it is never a dashboard-level dialog.
        (branchPanel||hub||document.body).appendChild(modal);
        return modal;
    }
    window.closeManagementBranchEdit=function(){
        const modal=document.getElementById('mhBranchEditModal');if(modal)modal.style.display='none';
        managementEditingBranchId='';
    };
    window.resetManagementBranchForm=function(){
        managementEditingBranchId='';
        ['mhBranchName','mhBranchCode','mhBranchPhone','mhBranchAddress'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
        const status=document.getElementById('mhBranchStatus');if(status)status.value='Active';
        const modal=document.getElementById('mhBranchEditModal');if(modal)modal.style.display='none';
    };
    window.saveManagementBranch=async function(){
        const ref=managementTenantRef();
        const editing=!!managementEditingBranchId;
        const prefix=editing?'mhBranchEdit':'mhBranch';
        const value=id=>String(document.getElementById(prefix+id).value||'').trim();
        const name=value('Name');
        if(!ref){managementNotice('Tenant select nahi hua.',true);return;}
        if(!name){alert('Branch name required hai.');return;}
        // Enforce tenant subscription branch caps before creating a new branch.
        // Editing an existing branch does not consume another branch slot.
        if(!editing){
            const tenant=managementTenantRecordCache || tenantsCache.find(t=>String(t.tenantId||'').trim().toLowerCase()===managementTenantId().toLowerCase()) || resolveFeatureTenant();
            const plan=String(tenant&&tenant.subscriptionPlan||'Starter').trim();
            const configured=tenant&&Number(tenant.branchLimit);
            const limits={Starter:1,Professional:3,Business:10};
            const cap=Number.isFinite(configured)&&configured>=0?configured:(Object.prototype.hasOwnProperty.call(limits,plan)?limits[plan]:Infinity);
            if(managementBranches.length>=cap){
                const planMessage='Aapka current plan '+plan+' hai. Is plan mein maximum '+cap+' branch'+(cap===1?'':'es')+' hi add kar sakte hain. Nayi branch add karne ke liye apna subscription plan upgrade karein.';
                const notice=document.getElementById('mhBranchNotice');
                if(notice){notice.textContent='⚠️ '+planMessage;notice.style.display='block';notice.style.borderColor='#f59e0b';notice.style.background='rgba(245,158,11,.12)';notice.style.color='#fde68a';notice.scrollIntoView({behavior:'smooth',block:'nearest'});}
                managementNotice(planMessage,true);
                return;
            }
        }
        const payload={name,code:value('Code'),phone:value('Phone'),address:value('Address'),status:document.getElementById(prefix+'Status').value,updatedAt:firebase.firestore.FieldValue.serverTimestamp()};
        try{
            if(editing)await ref.collection('branches').doc(managementEditingBranchId).set(payload,{merge:true});
            else{payload.createdAt=firebase.firestore.FieldValue.serverTimestamp();await ref.collection('branches').add(payload);}
            await loadManagementData();
            if(editing)window.closeManagementBranchEdit();else window.resetManagementBranchForm();
            managementNotice(editing?'Branch details update ho gayi.':'Branch cloud mein save ho gayi.');
        }catch(error){console.error(error);managementNotice('Branch save nahi hui: '+(error.message||''),true);}
    };
    function renderManagementBranches(){
        const box=document.getElementById('mhBranchList');if(!box)return;
        if(!managementBranches.length){box.innerHTML='<p style="color:var(--text-muted);font-size:.82rem;">Abhi branch records nahi hain. Upar form se add karein.</p>';return;}
        box.innerHTML='<table style="width:100%;border-collapse:collapse;min-width:650px;"><thead><tr><th align="left">Branch</th><th align="left">Address</th><th align="left">Contact</th><th>Status</th><th>Actions</th></tr></thead><tbody>'+managementBranches.map(x=>'<tr><td style="padding:9px;border-top:1px solid var(--card-border);">'+managementEscape(x.name)+'<br><small>'+managementEscape(x.code||'')+'</small></td><td style="padding:9px;border-top:1px solid var(--card-border);">'+managementEscape(x.address||'—')+'</td><td>'+managementEscape(x.phone||'—')+'</td><td>'+managementEscape(x.status||'Active')+'</td><td style="white-space:nowrap;"><button class="btn-quick" type="button" data-branch-action="edit" data-branch-id="'+managementEscape(x.id)+'">Edit</button> <button class="btn-quick" type="button" data-branch-action="toggle" data-branch-id="'+managementEscape(x.id)+'">'+(x.status==='Inactive'?'Activate':'Deactivate')+'</button> <button class="btn-quick" type="button" style="background:#b91c1c;color:#fff;" data-branch-action="delete" data-branch-id="'+managementEscape(x.id)+'">Delete</button></td></tr>').join('')+'</tbody></table>';
        box.onclick=function(event){
            const button=event.target.closest('button[data-branch-action]');if(!button||!box.contains(button))return;
            const id=button.getAttribute('data-branch-id');
            const action=button.getAttribute('data-branch-action');
            if(action==='edit')window.editManagementBranch(id);
            else if(action==='toggle')window.toggleManagementBranch(id);
            else if(action==='delete')window.deleteManagementBranch(id);
        };
    }
    window.editManagementBranch=function(id){
        const x=managementBranches.find(y=>y.id===id);if(!x)return;
        // The branch editor belongs to the Branches module, not the Dashboard.
        const hub=document.getElementById('managementHubModal');
        if(hub){hub.style.display='flex';hub.style.zIndex='1001000';}
        if(typeof window.showManagementModule==='function')window.showManagementModule('branches');
        const branchPanel=document.getElementById('managementPanelBranches');
        if(branchPanel){branchPanel.style.display='block';branchPanel.setAttribute('aria-hidden','false');}
        managementEditingBranchId=id;
        ensureManagementBranchEditModal();
        document.getElementById('mhBranchEditName').value=x.name||'';
        document.getElementById('mhBranchEditCode').value=x.code||'';
        document.getElementById('mhBranchEditPhone').value=x.phone||'';
        document.getElementById('mhBranchEditAddress').value=x.address||'';
        document.getElementById('mhBranchEditStatus').value=x.status||'Active';
        document.getElementById('mhBranchEditModal').style.display='flex';
        document.getElementById('mhBranchEditName').focus();
    };
    window.deleteManagementBranch=async function(id){
        const x=managementBranches.find(y=>y.id===id);const ref=managementTenantRef();if(!x||!ref)return;
        const confirmed=confirm('Branch "'+(x.name||'Branch')+'" ko permanently delete karna hai?\n\nBranch record delete hoga. Is branch se jude customer/lead records automatically delete nahi honge.');
        if(!confirmed)return;
        try{
            await ref.collection('branches').doc(id).delete();
            if(managementEditingBranchId===id)window.closeManagementBranchEdit();
            await loadManagementData();
            managementNotice('Branch delete ho gayi. Existing customer/lead records delete nahi hue.');
        }catch(error){console.error('Branch delete failed:',error);managementNotice('Branch delete nahi hui: '+(error.message||''),true);}
    };
    window.toggleManagementBranch=async function(id){
        const ref=managementTenantRef();const x=managementBranches.find(y=>y.id===id);if(!ref||!x)return;
        try{await ref.collection('branches').doc(id).update({status:x.status==='Inactive'?'Active':'Inactive',updatedAt:firebase.firestore.FieldValue.serverTimestamp()});await loadManagementData();managementNotice('Branch status update ho gaya.');}
        catch(error){managementNotice('Branch status update nahi hua: '+(error.message||''),true);}
    };
    function renderManagementLeadOptions(){
        const all=getLeadScopedList();
        const statusFilter=document.getElementById('mhLeadStatusFilter');
        if(statusFilter&&statusFilter.options.length<=1){
            [...new Set(all.map(l=>String(l.status||'New')).filter(Boolean))].sort().forEach(v=>{const op=document.createElement('option');op.value=v;op.textContent=v;statusFilter.appendChild(op);});
        }
        const query=String(document.getElementById('mhLeadSearch')?.value||'').trim().toLowerCase();
        const status=statusFilter?.value||'';
        const list=all.filter(l=>(!status||String(l.status||'New')===status)&&(!query||[l.name,l.mobile,l.status,l.city].some(v=>String(v||'').toLowerCase().includes(query))));
        const previous=document.getElementById('mhLeadSelect')?.value;
        managementSetOptions('mhLeadSelect',list.map(l=>({value:l.docId,label:(l.name||'Unnamed')+' · '+(l.mobile||'')+' · '+(l.status||'New')})),'Select customer / lead');
        const select=document.getElementById('mhLeadSelect');if(previous&&list.some(x=>x.docId===previous))select.value=previous;
        const selected=select?.value;const lead=list.find(x=>x.docId===selected);
        if(lead){document.getElementById('mhLeadStaff').value=lead.assignedStaffId||'';document.getElementById('mhLeadBranch').value=lead.branchId||'';}
        const sum=document.getElementById('mhLeadSummary');if(sum)sum.textContent='Showing '+list.length+' of '+all.length+' lead(s). Filtered lead list export karein.';
    }
    document.getElementById('mhLeadSelect')?.addEventListener('change',renderManagementLeadOptions);
    window.saveManagementLeadAssignment = async function () {
        // Lead assignment is a tenant-admin operation, not a staff action.
        const actor = getCurrentSessionUser();
        if (!actor || actor.role === 'staff') {
            managementNotice('Lead assignment change karne ke liye tenant administrator login zaroori hai.', true);
            return;
        }

        const tenantRef = managementTenantRef();
        if (!tenantRef) {
            managementNotice('Active tenant select nahi hai. Lead assignment save nahi hua.', true);
            return;
        }

        const id = String(document.getElementById('mhLeadSelect')?.value || '').trim();
        const lead = getLeadScopedList().find(item => item.docId === id);
        if (!id || !lead) {
            alert('Selected lead current tenant/access mein nahi mili. Lead list refresh karke dobara try karein.');
            return;
        }

        const staffId = String(document.getElementById('mhLeadStaff')?.value || '').trim();
        const branchId = String(document.getElementById('mhLeadBranch')?.value || '').trim();
        const staff = staffId ? managementStaff.find(item => item.id === staffId) : null;
        const branch = branchId ? managementBranches.find(item => item.id === branchId) : null;

        if (staffId && !staff) {
            alert('Selected staff account current tenant mein nahi mila. Staff list refresh karein.');
            return;
        }
        if (branchId && !branch) {
            alert('Selected branch current tenant mein nahi mili. Branch list refresh karein.');
            return;
        }

        try {
            await leadsCollection.doc(id).update({
                assignedStaffId: staffId,
                assignedStaffName: staff ? staff.name : '',
                branchId,
                branchName: branch ? branch.name : '',
                assignmentUpdatedAt: firebase.firestore.FieldValue.serverTimestamp(),
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            const local = leads.find(item => item.docId === id);
            if (local) Object.assign(local, {
                assignedStaffId: staffId,
                assignedStaffName: staff ? staff.name : '',
                branchId,
                branchName: branch ? branch.name : ''
            });
            managementNotice('Lead assignment save ho gaya.');
            window.generateManagementReport();
        } catch (error) {
            console.error('Lead assignment save failed:', error);
            managementNotice('Lead assignment save nahi hua: ' + (error.message || ''), true);
        }
    };
    function managementDateKey(value){
        try{
            if(value&&typeof value.toDate==='function')return value.toDate().toISOString().slice(0,10);
            if(value&&typeof value.seconds==='number')return new Date(value.seconds*1000).toISOString().slice(0,10);
            const raw=String(value||'').trim();
            const match=raw.match(/^\d{4}-\d{2}-\d{2}/);
            if(match)return match[0];
            const date=new Date(raw);
            return raw&&!Number.isNaN(date.getTime())?date.toISOString().slice(0,10):'';
        }catch(e){return '';}
    }
    function getManagementReportBaseRows(){
        const u=getCurrentSessionUser();
        // Viewers with Reports · View/Export may see the complete tenant report
        // across branches. Managers and other staff remain within their normal
        // branch/assignment scope so the reporting screen cannot widen access.
        if(u && u.role==='staff' && getCurrentStaffRoleName(u)==='Viewer' &&
           hasStaffLeadPermission('Reports · View/Export')){
            // Apply one authoritative ownership field per lead. Checking every
            // legacy field independently can accidentally include a foreign-tenant
            // lead when, for example, tenantId is foreign but createdBy matches.
            const normalize=value=>String(value||'').trim().toLowerCase().replace(/\s+/g,' ');
            const tenantId=normalize(u.tenantId);
            const agencyName=normalize(u.agencyName);
            const tenantKeys=new Set([tenantId,agencyName].filter(Boolean));
            const isHeritage=tenantId.includes('heritage') || agencyName.includes('heritage auto finance');
            return leads.filter(l=>{
                const leadTenantId=normalize(l.tenantId);
                const leadCreatedBy=normalize(l.createdBy);
                const leadAgency=normalize(l.agencyName);
                const leadTenantName=normalize(l.tenantName);
                // Prefer explicit tenantId, then legacy createdBy, then legacy
                // agency/tenant names. Conflicting secondary fields cannot override
                // a foreign explicit tenantId.
                if(leadTenantId) return leadTenantId===tenantId;
                if(leadCreatedBy) {
                    if(tenantKeys.has(leadCreatedBy)) return true;
                    // Older Heritage records sometimes used admin/system as owner.
                    return isHeritage && (leadCreatedBy==='admin' || leadCreatedBy==='system');
                }
                const legacyOwner=leadAgency||leadTenantName;
                if(legacyOwner) return tenantKeys.has(legacyOwner);
                // Preserve ownerless legacy Heritage records only for Heritage.
                return isHeritage;
            });
        }
        return getLeadScopedList();
    }
    function managementReportFiltered(){
        const from=document.getElementById('mhReportFrom').value;const to=document.getElementById('mhReportTo').value;const status=document.getElementById('mhReportStatus').value;const staff=document.getElementById('mhReportStaff').value;const branch=document.getElementById('mhReportBranch').value;
        return getManagementReportBaseRows().filter(l=>{
            const date=managementDateKey(l.createdAt||l.createdDate||l.date||l.updatedAt||'');
            if(from&&(!date||date<from))return false;if(to&&(!date||date>to))return false;if(status&&String(l.status||'')!==status)return false;if(staff&&l.assignedStaffId!==staff)return false;if(branch&&l.branchId!==branch)return false;return true;
        });
    }
    window.generateManagementReport=function(){
        if (!requireFeatureAccess('reports', 'Reports & CSV Export')) return;
        const statusEl=document.getElementById('mhReportStatus');if(statusEl&&statusEl.options.length<=1){const statuses=[...new Set(getManagementReportBaseRows().map(l=>String(l.status||'New')).filter(Boolean))].sort();statuses.forEach(v=>{const o=document.createElement('option');o.value=v;o.textContent=v;statusEl.appendChild(o);});}
        managementReportRows=managementReportFiltered();
        const total=managementReportRows.length;const disb=managementReportRows.filter(l=>l.status==='Disbursed');const amount=disb.reduce((n,l)=>n+(Number(String(l.disbursedAmount||l.loanAmount||0).replace(/[^0-9.]/g,''))||0),0);
        const sum=document.getElementById('mhReportSummary');if(sum)sum.innerHTML='<div style="display:flex;gap:10px;flex-wrap:wrap;"><div class="metric-card"><div class="metric-title">Filtered Leads</div><div class="metric-value">'+total+'</div></div><div class="metric-card"><div class="metric-title">Disbursed Files</div><div class="metric-value">'+disb.length+'</div></div><div class="metric-card"><div class="metric-title">Disbursed Amount</div><div class="metric-value">'+formatINR(amount)+'</div></div></div>';
        const box=document.getElementById('mhReportTable');if(!box)return;
        box.innerHTML=total?'<table style="width:100%;border-collapse:collapse;min-width:720px;"><thead><tr>'+['Customer','Mobile','Status','Loan Amount','Assigned Staff','Branch','Follow-up'].map(x=>'<th align="left" style="padding:8px;border-bottom:1px solid var(--card-border);">'+x+'</th>').join('')+'</tr></thead><tbody>'+managementReportRows.slice(0,250).map(l=>'<tr>'+[l.name||'',l.mobile||'',l.status||'',formatINR(Number(l.loanAmount)||0),l.assignedStaffName||'',l.branchName||'',l.followDate||l.followUpDate||''].map(x=>'<td style="padding:8px;border-bottom:1px solid var(--card-border);">'+managementEscape(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table>'+(total>250?'<p>First 250 records shown; CSV mein all filtered records honge.</p>':''):'<p style="color:var(--text-muted);">Filter ke liye koi record nahi mila.</p>';
    };
    function downloadManagementCsv(filename,rows){
        // Quote every field and neutralize spreadsheet formula prefixes in text values.
        const encodeCell = value => {
            let text = String(value ?? '');
            if (typeof value !== 'number' && /^[\s]*[=+@\-]/.test(text)) text = "'" + text;
            return '"' + text.replace(/"/g, '""') + '"';
        };
        const csv=rows.map(row=>row.map(encodeCell).join(',')).join('\r\n');
        const blob=new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8;'});const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=filename;document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),2000);
    }
    window.exportManagementReport=function(){
        if (!requireFeatureAccess('reports', 'Reports & CSV Export')) return;
        const rows=[['Customer','Mobile','Status','Loan Amount','Disbursed Amount','Staff','Branch','Follow-up'],...managementReportFiltered().map(l=>[l.name||'',l.mobile||'',l.status||'',l.loanAmount||0,l.disbursedAmount||0,l.assignedStaffName||'',l.branchName||'',l.followDate||l.followUpDate||''])];
        downloadManagementCsv('management-report-'+new Date().toISOString().slice(0,10)+'.csv',rows);
    };
    window.exportManagementLeadList=function(){
        if (!requireFeatureAccess('reports', 'Reports & CSV Export')) return;
        const query=String(document.getElementById('mhLeadSearch')?.value||'').trim().toLowerCase();
        const status=document.getElementById('mhLeadStatusFilter')?.value||'';
        const filtered=getLeadScopedList().filter(l=>(!status||String(l.status||'New')===status)&&(!query||[l.name,l.mobile,l.status,l.city].some(v=>String(v||'').toLowerCase().includes(query))));
        const rows=[['Customer','Mobile','Status','Loan Amount','Staff','Branch','Follow-up'],...filtered.map(l=>[l.name||'',l.mobile||'',l.status||'',l.loanAmount||0,l.assignedStaffName||'',l.branchName||'',l.followDate||l.followUpDate||''])];
        downloadManagementCsv('lead-management-'+new Date().toISOString().slice(0,10)+'.csv',rows);
    };
    function renderManagementPermissionTable(){
        const body=document.getElementById('mhPermissionBody');if(!body)return;
        const u=getCurrentSessionUser();const tenant=tenantsCache.find(t=>String(t.tenantId||'').toLowerCase()===managementTenantId().toLowerCase());
        const saved=(tenant&&tenant.rolePermissions)||{};
        body.innerHTML=managementPermissionModules.map((module,idx)=>'<tr><td style="padding:9px;border-bottom:1px solid var(--card-border);">'+managementEscape(module)+'</td>'+managementRoleNames.map(role=>{const defaults=role==='Administrator'||(role==='Manager'&&idx!==2&&idx!==7)||(role==='Sales Executive'&&[0,1,6].includes(idx))||role==='Viewer'&&[0,5].includes(idx);const checked=Object.prototype.hasOwnProperty.call(saved,role)&&Array.isArray(saved[role])?saved[role].includes(module):defaults;return '<td style="text-align:center;padding:9px;border-bottom:1px solid var(--card-border);"><input type="checkbox" data-mh-role="'+managementEscape(role)+'" data-mh-module="'+managementEscape(module)+'" '+(checked?'checked':'')+' style="width:18px;height:18px;"></td>';}).join('')+'</tr>').join('');
        const note=document.getElementById('mhPermissionNote');if(note)note.textContent='Role policy config load ho gaya. Role checks app/server security ke saath enforce karna abhi zaroori hai.';
    }
    window.saveManagementPermissions=async function(){
        const ref=managementTenantRef();if(!ref){managementNotice('Tenant select nahi hua.',true);return;}
        const matrix={};managementRoleNames.forEach(role=>matrix[role]=[]);
        document.querySelectorAll('#mhPermissionBody input[type="checkbox"]').forEach(el=>{if(el.checked)matrix[el.dataset.mhRole].push(el.dataset.mhModule);});
        try{await ref.set({rolePermissions:matrix,rolePermissionsUpdatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});const tenant=tenantsCache.find(t=>String(t.tenantId||'').toLowerCase()===managementTenantId().toLowerCase());if(tenant)tenant.rolePermissions=matrix;managementNotice('Role permissions configuration save ho gayi.');}
        catch(error){console.error(error);managementNotice('Permissions save nahi hui: '+(error.message||''),true);}
    };

    window.openManagementHub = async function() {
        const activeUser=getCurrentSessionUser();
        const isStaffReportUser=!!(activeUser&&activeUser.role==='staff'&&hasStaffLeadPermission('Reports · View/Export'));
        if(activeUser&&activeUser.role==='staff'&&!isStaffReportUser){
            alert('Aapko Management & Reports ki permission nahi hai.');
            return;
        }
        const modal = document.getElementById('managementHubModal');
        if (modal) modal.style.display = 'flex';
        await loadManagementData();
        window.showManagementModule(isStaffReportUser?'reports':'staff');
    };
    window.closeManagementHub = function() {
        const modal = document.getElementById('managementHubModal');
        if (modal) modal.style.display = 'none';
    };
    document.addEventListener('keydown', function(event) {
        if (event.key === 'Escape') window.closeManagementHub();
    });
    document.addEventListener('click', function(event) {
        const modal = document.getElementById('managementHubModal');
        if (modal && event.target === modal) window.closeManagementHub();
    });

    applyPortalPermissions();
    refreshDealerDropdowns();
    handleStatusChange();
    // Recheck active client licenses while the portal remains open.
    checkCurrentTenantExpiry();
    setInterval(async () => {
        const activeUser = getCurrentSessionUser();
        if (activeUser && activeUser.role === 'superadmin') {
            await syncExpiredTenantStatuses(getStoredTenants());
            renderAdminMasterUserCards();
        } else {
            checkCurrentTenantExpiry();
        }
    }, 60000);

    // Expose a minimal clean bridge for the modular crm-upgrades.js and next-level.js layers.
    window.hafCore = {
        getLeadScopedList,
        getCurrentSessionUser,
        getStoredTenants,
        getStoredDealers,
        getInspectingTenantId: () => inspectingTenantId,
        getLeadsCollection: () => leadsCollection,
        getFirebaseConfig: () => ({ ...firebaseConfig }),
        getAdminAuthToken: () => adminAuthToken,
        getLocalDocument,
        writeLocalDocumentMeta,
        loadDocumentChecklist,
        downloadManagementCsv,
        formatINR,
        escapeHtml,
        todayStr: () => todayStr,
        selectedReportingMonth,
        reportingMonthOfLead,
        isFeatureEnabled,
        requireFeatureAccess,
        apiUrl: (path) => (window.hafApiUrl ? window.hafApiUrl(path) : path),
        getUserAuthToken: () => (window.hafAuthToken ? window.hafAuthToken.get() : null)
    };


// Progressive Web App install action. Keep the button functional even when the
// browser does not expose an install prompt (e.g. unsupported browser/context).
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    deferredInstallPrompt = event;
    const button = document.getElementById('btnInstallApp');
    if (button) {
        button.disabled = false;
        button.title = 'Install Heritage Auto Finance CRM';
    }
});
window.addEventListener('appinstalled', function () {
    deferredInstallPrompt = null;
    const button = document.getElementById('btnInstallApp');
    if (button) {
        button.textContent = '✓ App Installed';
        button.disabled = true;
        button.title = 'Heritage CRM is installed on this device';
    }
});
window.installPWA = async function () {
    const button = document.getElementById('btnInstallApp');
    if (deferredInstallPrompt) {
        const promptEvent = deferredInstallPrompt;
        deferredInstallPrompt = null;
        try {
            await promptEvent.prompt();
            const choice = await promptEvent.userChoice;
            if (button) button.textContent = choice && choice.outcome === 'accepted' ? '✓ App Installed' : '📲 Install App';
        } catch (error) {
            console.error('PWA install prompt failed:', error);
            alert('App install prompt open nahi hua. Browser menu se Install App / Add to Home Screen try karein.');
        }
        return;
    }
    if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) {
        alert('Heritage CRM is already installed on this device.');
        return;
    }
    const isStandalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
    const isChrome = /Chrome/.test(navigator.userAgent) && !/Edg|OPR|SamsungBrowser/.test(navigator.userAgent);
    if (isStandalone) {
        alert('Heritage CRM app mode mein already open hai.');
    } else if (isChrome) {
        alert('Chrome ne is page ke liye direct install prompt abhi nahi diya. Aapke screenshot mein address bar ke paas “Open in app” dikh raha hai—use click karke installed app khol sakte hain. Install option ke liye Chrome ⋮ menu → Cast, save, and share (ya Save and share) → Install page as app check karein. Agar app pehle se installed hai, Install option nahi dikhega.');
    } else {
        alert('Is browser mein install prompt available nahi hai. Browser menu mein “Install app” ya “Add to Home Screen” check karein. iPhone/iPad par Safari Share → Add to Home Screen use karein.');
    }
};
