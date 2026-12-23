/* Heritage FinTech Core — WhatsApp Business App Coexistence Module
 * Uses Meta Embedded Signup v4 (featureType: 'whatsapp_business_app_onboarding',
 * sessionInfoVersion: '3') while preserving the existing WhatsApp Business App number.
 *
 * Security:
 * - Zero secrets, App Secrets, or long-lived tokens in browser code.
 * - Strict origin validation on window postMessage events from Meta.
 * - All OAuth code exchange, token encryption, and sync triggers happen server-side.
 * - Uses strict DOM APIs (createElement / textContent) only.
 */
(function () {
    'use strict';

    var sdkPromise = null;
    var messageListenerBound = false;
    var pendingSession = {
        wabaId: '',
        phoneNumberId: '',
        businessId: '',
        event: ''
    };
    var pendingAuthCode = '';
    var exchangeInFlight = false;

    function el(tag, attrs, text) {
        var node = document.createElement(tag);
        if (attrs && typeof attrs === 'object') {
            Object.keys(attrs).forEach(function (k) {
                var v = attrs[k];
                if (v === null || v === undefined) return;
                if (k === 'className') node.className = String(v);
                else if (k === 'style') node.style.cssText = String(v);
                else if (k.indexOf('on') === 0 && typeof v === 'function') {
                    node.addEventListener(k.slice(2).toLowerCase(), v);
                } else {
                    node.setAttribute(k, String(v));
                }
            });
        }
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function isTrustedMetaOrigin(origin) {
        var raw = String(origin || '').trim();
        if (!raw) return false;
        try {
            var parsed = new URL(raw);
            if (parsed.protocol !== 'https:') return false;
            var host = parsed.hostname.toLowerCase();
            return host === 'facebook.com' || host.slice(-13) === '.facebook.com';
        } catch (_) {
            return false;
        }
    }

    function getAuthToken() {
        var c = window.hafCore || {};
        var adminTok = typeof c.getAdminAuthToken === 'function' ? c.getAdminAuthToken() : '';
        var userTok = window.hafAuthToken && typeof window.hafAuthToken.get === 'function' ? window.hafAuthToken.get() : '';
        return adminTok || userTok || '';
    }

    function authHeaders() {
        var headers = { 'Content-Type': 'application/json' };
        var token = getAuthToken();
        if (token) headers.Authorization = 'Bearer ' + token;
        return headers;
    }

    function apiFetch(path, options) {
        if (typeof window.hafApiFetch === 'function') {
            return window.hafApiFetch(path, options);
        }
        return fetch(path, options);
    }

    function setStatus(type, text) {
        var box = document.getElementById('waCoexStatusMsg');
        if (!box) return;
        box.className = 'haf-status-msg ' + (type || 'info');
        box.textContent = text;
    }

    function setBadge(ok, label) {
        var badge = document.getElementById('waCoexBadge');
        if (!badge) return;
        badge.className = 'haf-pill ' + (ok ? 'ok' : 'warn');
        badge.textContent = label;
    }

    function bindMetaMessageListener() {
        if (messageListenerBound) return;
        messageListenerBound = true;
        window.addEventListener('message', function (event) {
            if (!isTrustedMetaOrigin(event.origin)) return;
            var data = event.data;
            if (typeof data === 'string') {
                try {
                    data = JSON.parse(data);
                } catch (_) {
                    return;
                }
            }
            if (!data || typeof data !== 'object' || data.type !== 'WA_EMBEDDED_SIGNUP') return;
            var evName = String(data.event || '').trim();
            var details = data.data && typeof data.data === 'object' ? data.data : {};
            var wabaId = String(details.waba_id || details.waac_id || '').replace(/\D/g, '');
            var phoneNumberId = String(details.phone_number_id || '').replace(/\D/g, '');
            var businessId = String(details.business_id || '').replace(/\D/g, '');
            var currentStep = String(details.current_step || '').trim();

            if (evName === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' || evName === 'FINISH') {
                pendingSession = {
                    event: evName,
                    wabaId: wabaId,
                    phoneNumberId: phoneNumberId,
                    businessId: businessId
                };
                setStatus('info', 'Meta onboarding finished. Completing secure server-side setup...');
                attemptPendingExchange();
            } else if (evName === 'CANCEL') {
                pendingAuthCode = '';
                setStatus('info', 'WhatsApp onboarding cancelled' + (currentStep ? ' at step: ' + currentStep : '') + '. Your WhatsApp Business App was not changed.');
            } else if (evName === 'ERROR') {
                pendingAuthCode = '';
                setStatus('err', 'Meta onboarding reported an error. Existing WhatsApp Business App remains untouched.');
            }

            if (getAuthToken() && evName) {
                apiFetch('/api/whatsapp/coexistence/session', {
                    method: 'POST',
                    headers: authHeaders(),
                    body: JSON.stringify({
                        event: evName,
                        wabaId: wabaId,
                        phoneNumberId: phoneNumberId,
                        businessId: businessId,
                        currentStep: currentStep
                    })
                }).catch(function () {});
            }
        });
    }

    function loadMetaSdk(appId, graphVersion) {
        if (sdkPromise) return sdkPromise;
        sdkPromise = new Promise(function (resolve, reject) {
            if (window.FB && typeof window.FB.init === 'function') {
                window.FB.init({
                    appId: appId,
                    autoLogAppEvents: false,
                    xfbml: false,
                    version: graphVersion || 'v21.0'
                });
                return resolve(window.FB);
            }
            window.fbAsyncInit = function () {
                try {
                    window.FB.init({
                        appId: appId,
                        autoLogAppEvents: false,
                        xfbml: false,
                        version: graphVersion || 'v21.0'
                    });
                    resolve(window.FB);
                } catch (err) {
                    sdkPromise = null;
                    reject(err);
                }
            };
            var script = document.createElement('script');
            script.src = 'https://connect.facebook.net/en_US/sdk.js';
            script.async = true;
            script.defer = true;
            script.crossOrigin = 'anonymous';
            script.onerror = function () {
                sdkPromise = null;
                reject(new Error('Could not load Meta JavaScript SDK. Check network/ad-blocker settings.'));
            };
            document.head.appendChild(script);
        });
        return sdkPromise;
    }

    function renderMetaDetails(info) {
        var box = document.getElementById('waCoexDetails');
        if (!box) return;
        box.textContent = '';
        var rows = [
            ['Connection', info.connected ? 'Connected (Coexistence Active)' : (info.status || 'Not Connected')],
            ['WABA ID', info.wabaId || '—'],
            ['Phone Number ID', info.phoneNumberId || '—'],
            ['History Sync', info.lastHistorySyncAt ? (String(info.historySyncProgress || 0) + '% · ' + String(info.lastHistorySyncAt).slice(0, 19).replace('T', ' ')) : 'Pending']
        ];
        rows.forEach(function (pair) {
            var cell = el('div');
            cell.appendChild(el('small', null, pair[0]));
            cell.appendChild(el('div', null, pair[1]));
            box.appendChild(cell);
        });
    }

    window.refreshWhatsAppCoexistenceStatus = async function () {
        if (!document.getElementById('waCoexCard')) return;
        if (!getAuthToken()) {
            setBadge(false, 'Login Required');
            renderMetaDetails({ connected: false, status: 'Sign in required' });
            return;
        }
        try {
            var resp = await apiFetch('/api/whatsapp/coexistence/status', { headers: authHeaders() });
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok) {
                setBadge(false, 'Unavailable');
                setStatus('err', data.error || 'Unable to load Coexistence status.');
                return;
            }
            if (data.connected) {
                setBadge(true, 'Connected');
                setStatus('ok', 'Existing WhatsApp Business App is linked in Coexistence mode.');
            } else if (!data.configured) {
                setBadge(false, 'Not Configured');
                setStatus('info', 'Not configured in this preview. Keep real Meta Coexistence credentials configured only in Render Staging.');
            } else {
                setBadge(false, 'Ready to Connect');
                setStatus('info', 'Ready to link your existing WhatsApp Business App without disconnecting it.');
            }
            renderMetaDetails(data);
        } catch (err) {
            setBadge(false, 'Offline');
            setStatus('err', String(err && err.message || err));
        }
    };

    function attemptPendingExchange() {
        if (exchangeInFlight || !pendingAuthCode || !pendingSession.wabaId || !pendingSession.phoneNumberId) {
            return;
        }
        var code = pendingAuthCode;
        var sessionSnapshot = Object.assign({}, pendingSession);
        pendingAuthCode = '';
        exchangeInFlight = true;
        setStatus('info', 'Exchanging authorization code securely on backend...');
        apiFetch('/api/whatsapp/coexistence/exchange', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({
                code: code,
                wabaId: sessionSnapshot.wabaId,
                phoneNumberId: sessionSnapshot.phoneNumberId,
                businessId: sessionSnapshot.businessId
            })
        }).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; });
        }).then(function (result) {
            exchangeInFlight = false;
            if (!result.ok) {
                setStatus('err', result.d.error || 'Secure token exchange failed.');
                return;
            }
            setStatus('ok', 'Coexistence connected! Click "Sync Contacts & History" right away (Meta 7-day window).');
            window.refreshWhatsAppCoexistenceStatus();
        }).catch(function (err) {
            exchangeInFlight = false;
            setStatus('err', String(err && err.message || err));
        });
    }

    window.launchWhatsAppCoexistenceSignup = async function () {
        if (!getAuthToken()) {
            setStatus('err', 'Pehle IT Admin (/admin/) ya Tenant Admin account se login karein.');
            return;
        }
        setStatus('info', 'Checking server-side Meta Coexistence configuration...');
        try {
            var cfgResp = await apiFetch('/api/whatsapp/coexistence/config', { headers: authHeaders() });
            var cfg = await cfgResp.json().catch(function () { return {}; });
            if (!cfgResp.ok) {
                setStatus('err', cfg.error || 'Could not fetch Coexistence configuration.');
                return;
            }
            if (!cfg.oauthConfigured || !cfg.tokenEncryptionConfigured || !cfg.appId || !cfg.configId) {
                setStatus('info', 'Not Configured in this preview. Live Meta Embedded Signup is enabled only after server credentials are configured in Render Staging.');
                return;
            }
            bindMetaMessageListener();
            pendingSession = { wabaId: '', phoneNumberId: '', businessId: '', event: '' };
            pendingAuthCode = '';
            var FB = await loadMetaSdk(cfg.appId, cfg.graphVersion);
            FB.login(
                function (response) {
                    var code = response && response.authResponse ? String(response.authResponse.code || '') : '';
                    if (!code) {
                        pendingAuthCode = '';
                        setStatus('info', 'Signup popup closed without authorization code. Existing WhatsApp Business App is unchanged.');
                        return;
                    }
                    pendingAuthCode = code;
                    if (!pendingSession.wabaId || !pendingSession.phoneNumberId) {
                        setStatus('info', 'Waiting for Meta onboarding session confirmation...');
                    }
                    attemptPendingExchange();
                },
                {
                    config_id: cfg.configId,
                    response_type: 'code',
                    override_default_response_type: true,
                    extras: {
                        setup: {},
                        featureType: 'whatsapp_business_app_onboarding',
                        sessionInfoVersion: '3'
                    }
                }
            );
        } catch (err) {
            setStatus('err', String(err && err.message || err));
        }
    };

    window.triggerWhatsAppCoexistenceSync = async function () {
        if (!getAuthToken()) {
            setStatus('err', 'Pehle Tenant Admin ya IT Admin login karein.');
            return;
        }
        setStatus('info', 'Requesting contacts & chat history sync from Meta...');
        try {
            var resp = await apiFetch('/api/whatsapp/coexistence/sync', {
                method: 'POST',
                headers: authHeaders(),
                body: JSON.stringify({ syncTypes: ['history', 'smb_app_state_sync'] })
            });
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok) {
                setStatus('err', data.error || 'Sync request failed.');
                return;
            }
            setStatus('ok', 'Sync triggered! Incoming history chunks and contacts will appear in the timeline below.');
            window.refreshWhatsAppCoexistenceStatus();
        } catch (err) {
            setStatus('err', String(err && err.message || err));
        }
    };

    window.refreshWhatsAppCoexistenceMessages = async function () {
        var box = document.getElementById('waCoexTimeline');
        if (!box) return;
        box.textContent = '';
        if (!getAuthToken()) {
            box.textContent = 'Sign in to view synced WhatsApp messages & mobile app echoes.';
            return;
        }
        try {
            var resp = await apiFetch('/api/whatsapp/coexistence/messages?limit=30', { headers: authHeaders() });
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok) {
                box.textContent = data.error || 'Unable to fetch WhatsApp timeline.';
                return;
            }
            if (!data.messages || !data.messages.length) {
                box.textContent = 'No synced messages or echoes yet. Webhook endpoint: /api/webhooks/whatsapp';
                return;
            }
            data.messages.forEach(function (m) {
                var row = el('div', { className: 'haf-wa-msg-row ' + (m.direction === 'outbound' ? 'outbound' : 'inbound') });
                var meta = el('div', { className: 'haf-wa-msg-meta' },
                    (m.direction === 'outbound' ? 'App/API Echo → ' : 'Customer ← ') +
                    (m.contactName || m.waId || 'Unknown') +
                    ' · ' + String(m.timestampIso || '').slice(0, 19).replace('T', ' ') +
                    ' · ' + String(m.sourceField || 'messages')
                );
                row.appendChild(meta);
                row.appendChild(el('div', { className: 'haf-wa-msg-body' }, m.textPreview || '[' + (m.type || 'message') + ']'));
                box.appendChild(row);
            });
        } catch (err) {
            box.textContent = 'Timeline error: ' + String(err && err.message || err);
        }
    };

    window.refreshWhatsAppCoexistenceContacts = async function () {
        var box = document.getElementById('waCoexContacts');
        if (!box) return;
        box.textContent = '';
        if (!getAuthToken()) {
            box.textContent = 'Sign in to view synced WhatsApp contacts.';
            return;
        }
        try {
            var resp = await apiFetch('/api/whatsapp/coexistence/contacts?limit=30', { headers: authHeaders() });
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok) {
                box.textContent = data.error || 'Unable to fetch synced contacts.';
                return;
            }
            if (!data.contacts || !data.contacts.length) {
                box.textContent = 'No synced WhatsApp contacts yet.';
                return;
            }
            data.contacts.forEach(function (c) {
                box.appendChild(el('div', { className: 'haf-wa-msg-row' }, (c.fullName || 'Contact') + ' · +' + (c.waId || '')));
            });
        } catch (err) {
            box.textContent = 'Contacts error: ' + String(err && err.message || err);
        }
    };

    var unlinkArmedUntil = 0;

    window.unlinkWhatsAppCoexistence = async function () {
        if (!getAuthToken()) {
            setStatus('err', 'Pehle Tenant Admin ya IT Admin login karein.');
            return;
        }
        if (Date.now() > unlinkArmedUntil) {
            unlinkArmedUntil = Date.now() + 8000;
            setStatus('info', 'Click "Unlink CRM Token" again within 8 seconds to confirm. Your WhatsApp Business App and phone number will NOT be disconnected.');
            return;
        }
        unlinkArmedUntil = 0;
        setStatus('info', 'Removing stored CRM token...');
        try {
            var resp = await apiFetch('/api/whatsapp/coexistence/disconnect', {
                method: 'POST',
                headers: authHeaders()
            });
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok) {
                setStatus('err', data.error || 'Failed to unlink CRM credentials.');
                return;
            }
            setStatus('ok', 'Unlinked from CRM safely. Your WhatsApp Business App remains active.');
            window.refreshWhatsAppCoexistenceStatus();
        } catch (err) {
            setStatus('err', String(err && err.message || err));
        }
    };

    function isSecureExchangeEndpoint() {
        var endpoint = '/api/whatsapp/coexistence/exchange';
        var resolved = typeof window.hafApiUrl === 'function' ? window.hafApiUrl(endpoint) : endpoint;
        try {
            var base = (typeof location !== 'undefined' && location.href) ? location.href : 'https://localhost';
            var parsed = new URL(resolved, base);
            if (parsed.protocol === 'https:') return true;
            var host = String(parsed.hostname || '').toLowerCase();
            return parsed.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1');
        } catch (_) {
            return false;
        }
    }

    function clearManualFieldValues(includeIds) {
        var codeEl = document.getElementById('waCoexManualCode');
        if (codeEl) codeEl.value = '';
        if (includeIds) {
            ['waCoexManualWabaId', 'waCoexManualPhoneNumberId', 'waCoexManualBusinessId'].forEach(function (id) {
                var node = document.getElementById(id);
                if (node) node.value = '';
            });
        }
    }

    window.clearWhatsAppCoexistenceManualCode = function () {
        clearManualFieldValues(true);
        setStatus('info', 'Temporary code input cleared.');
    };

    window.submitWhatsAppCoexistenceManualCode = async function () {
        if (!getAuthToken()) {
            setStatus('err', 'Pehle IT Admin (/admin/) ya Tenant Admin account se login karein.');
            return;
        }
        if (exchangeInFlight) {
            setStatus('info', 'A secure code exchange is already in progress. Please wait...');
            return;
        }
        if (!isSecureExchangeEndpoint()) {
            clearManualFieldValues(false);
            setStatus('err', 'Refused: ES Response Code can only be sent over HTTPS (or localhost preview).');
            return;
        }
        var codeEl = document.getElementById('waCoexManualCode');
        var wabaEl = document.getElementById('waCoexManualWabaId');
        var phoneEl = document.getElementById('waCoexManualPhoneNumberId');
        var bizEl = document.getElementById('waCoexManualBusinessId');
        var submitBtn = document.getElementById('waCoexManualSubmitBtn');

        var code = codeEl ? String(codeEl.value || '').trim() : '';
        var wabaId = wabaEl ? String(wabaEl.value || '').replace(/\D/g, '') : '';
        var phoneNumberId = phoneEl ? String(phoneEl.value || '').replace(/\D/g, '') : '';
        var businessId = bizEl ? String(bizEl.value || '').replace(/\D/g, '') : '';

        if (!code || !wabaId || !phoneNumberId) {
            setStatus('err', 'ES Response Code, WABA ID, and Phone Number ID are required.');
            return;
        }

        // Clear the sensitive authorization code from the DOM immediately before network transmission.
        clearManualFieldValues(false);
        exchangeInFlight = true;
        if (submitBtn) submitBtn.disabled = true;
        setStatus('info', 'Exchanging authorization code securely on backend...');

        try {
            var resp = await apiFetch('/api/whatsapp/coexistence/exchange', {
                method: 'POST',
                headers: authHeaders(),
                body: JSON.stringify({
                    code: code,
                    wabaId: wabaId,
                    phoneNumberId: phoneNumberId,
                    businessId: businessId
                })
            });
            var data = await resp.json().catch(function () { return {}; });
            code = '';
            if (!resp.ok) {
                setStatus('err', data.error || 'Secure token exchange failed.');
                return;
            }
            clearManualFieldValues(true);
            var detailsEl = document.getElementById('waCoexManualDetails');
            if (detailsEl) detailsEl.open = false;
            setStatus('ok', 'Coexistence connected! Click "Sync Contacts & History" right away (Meta 7-day window).');
            window.refreshWhatsAppCoexistenceStatus();
        } catch (err) {
            code = '';
            setStatus('err', String(err && err.message || 'Secure token exchange request failed.'));
        } finally {
            code = '';
            exchangeInFlight = false;
            if (submitBtn) submitBtn.disabled = false;
        }
    };

    window.hafWaCoexistence = {
        isTrustedMetaOrigin: isTrustedMetaOrigin,
        isSecureExchangeEndpoint: isSecureExchangeEndpoint,
        refreshStatus: window.refreshWhatsAppCoexistenceStatus,
        refreshMessages: window.refreshWhatsAppCoexistenceMessages,
        refreshContacts: window.refreshWhatsAppCoexistenceContacts,
        submitManualCode: window.submitWhatsAppCoexistenceManualCode,
        clearManualCode: window.clearWhatsAppCoexistenceManualCode
    };
})();
