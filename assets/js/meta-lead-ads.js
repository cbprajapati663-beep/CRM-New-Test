/* Heritage FinTech Core — Facebook & Instagram Lead Ads Admin Module
 * Purely client-side view controller talking to server-side /api/meta-leads/* routes.
 *
 * Security:
 * - Zero App Secrets, verify tokens, or long-lived access tokens stored in browser code or localStorage.
 * - Optional Page Access Token input is masked, cleared immediately before submit, and never logged.
 * - Uses strict DOM APIs (createElement / textContent) only — zero innerHTML.
 * - Never marks integration as "Live" until an actual Meta test lead webhook has been received.
 */
(function () {
    'use strict';

    var disconnectArmedUntil = 0;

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

    function isSecureEndpoint(path) {
        var resolved = typeof window.hafApiUrl === 'function' ? window.hafApiUrl(path) : path;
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

    function setStatus(type, text) {
        var box = document.getElementById('metaLeadsStatusMsg');
        if (!box) return;
        box.className = 'haf-status-msg ' + (type || 'info');
        box.textContent = String(text || '');
    }

    function setBadge(variant, label) {
        var badge = document.getElementById('metaLeadsBadge');
        if (!badge) return;
        badge.className = 'haf-pill ' + (variant || 'warn');
        badge.textContent = String(label || 'Not Configured');
    }

    function formatIso(iso) {
        if (!iso) return 'Never';
        var s = String(iso);
        return s.length >= 19 ? s.slice(0, 19).replace('T', ' ') : s;
    }

    function renderGrid(data) {
        var grid = document.getElementById('metaLeadsDetails');
        if (!grid) return;
        grid.textContent = '';

        var fbLabel = data.facebookConnected
            ? ('Connected' + (data.pageName ? ' · ' + data.pageName : '') + (data.pageId ? ' (' + data.pageId + ')' : ''))
            : (data.pageId ? ('Configured (' + data.pageId + ') · Awaiting token') : 'Not Connected');
        var igLabel = data.instagramConnected
            ? ('Connected' + (data.instagramUsername ? ' · @' + data.instagramUsername : '') + (data.instagramAccountId ? ' (' + data.instagramAccountId + ')' : ''))
            : (data.instagramAccountId ? ('Linked ID (' + data.instagramAccountId + ')') : 'Not Linked');
        var liveLabel = data.liveLeadReceived
            ? ('Verified · ' + formatIso(data.lastWebhookLeadAt))
            : 'Awaiting Real Test Lead';
        var counts = 'Saved: ' + Number(data.syncedCount || 0) + ' · Dupes: ' + Number(data.duplicatesSkipped || 0) + ' · Err: ' + Number(data.errorCount || 0);

        var rows = [
            ['Connection', data.connected ? 'Configured / Ready' : (data.status === 'disconnected' ? 'Disconnected' : 'Not Connected')],
            ['Facebook Page', fbLabel],
            ['Instagram Lead Ads', igLabel],
            ['Connected Forms', String(Array.isArray(data.forms) ? data.forms.length : Number(data.formCount || 0))],
            ['Last Successful Sync', formatIso(data.lastSyncAt)],
            ['Real Webhook Test', liveLabel],
            ['Sync Stats', counts],
            ['Webhook Callback', '/api/webhooks/meta-leads']
        ];

        rows.forEach(function (pair) {
            var cell = el('div');
            cell.appendChild(el('small', null, pair[0]));
            cell.appendChild(el('div', null, pair[1]));
            grid.appendChild(cell);
        });

        var errBox = document.getElementById('metaLeadsErrorBox');
        if (errBox) {
            if (data.lastError) {
                errBox.style.display = 'block';
                errBox.textContent = 'Last Sync Error (' + formatIso(data.lastErrorAt) + '): ' + String(data.lastError);
            } else {
                errBox.style.display = 'none';
                errBox.textContent = '';
            }
        }
    }

    function renderForms(forms) {
        var box = document.getElementById('metaLeadsFormsList');
        if (!box) return;
        box.textContent = '';
        var list = Array.isArray(forms) ? forms : [];
        if (!list.length) {
            box.textContent = 'No connected Meta lead forms fetched yet. Connect a Page & click Refresh Forms.';
            return;
        }
        list.forEach(function (f) {
            var row = el('div', { className: 'haf-wa-msg-row' });
            row.appendChild(el('div', { className: 'haf-wa-msg-meta' },
                String(f.status || 'UNKNOWN') +
                ' · ID: ' + String(f.id || '') +
                (f.leadsCount !== null && f.leadsCount !== undefined ? (' · Meta Leads: ' + String(f.leadsCount)) : '')
            ));
            row.appendChild(el('div', { className: 'haf-wa-msg-body' }, String(f.name || 'Untitled Lead Form')));
            box.appendChild(row);
        });
    }

    function renderEvents(events) {
        var box = document.getElementById('metaLeadsEventsList');
        if (!box) return;
        box.textContent = '';
        var list = Array.isArray(events) ? events : [];
        if (!list.length) {
            box.textContent = 'No Meta Lead Ads events recorded yet. Webhook endpoint: /api/webhooks/meta-leads';
            return;
        }
        list.forEach(function (ev) {
            var cls = ev.outcome === 'created' ? 'inbound' : (ev.outcome === 'error' ? 'outbound' : '');
            var row = el('div', { className: 'haf-wa-msg-row' + (cls ? ' ' + cls : '') });
            row.appendChild(el('div', { className: 'haf-wa-msg-meta' },
                String(ev.source || ev.platform || 'Meta') +
                ' · ' + String(ev.outcome || 'event').toUpperCase() +
                (ev.matchedOn ? ' (' + String(ev.matchedOn) + ')' : '') +
                ' · ' + formatIso(ev.receivedAt) +
                (ev.metaLeadId ? ' · Lead ID: ' + String(ev.metaLeadId) : '')
            ));
            row.appendChild(el('div', { className: 'haf-wa-msg-body' },
                ev.message || (ev.customerName ? (String(ev.customerName) + (ev.mobile ? ' · ' + String(ev.mobile) : '')) : 'Meta lead event processed')
            ));
            box.appendChild(row);
        });
    }

    window.refreshMetaLeadAdsStatus = async function () {
        if (!document.getElementById('metaLeadAdsCard')) return;
        if (!getAuthToken()) {
            setBadge('warn', 'Login Required');
            renderGrid({ connected: false, forms: [], syncedCount: 0, duplicatesSkipped: 0, errorCount: 0 });
            setStatus('info', 'Sign in as Tenant Admin or IT Admin to manage Facebook & Instagram Lead Ads.');
            return;
        }
        try {
            var resp = await apiFetch('/api/meta-leads/status', { headers: authHeaders() });
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok) {
                setBadge('warn', 'Unavailable');
                setStatus('err', data.error || 'Could not load Meta Lead Ads status.');
                return;
            }
            if (data.liveLeadReceived) {
                setBadge('ok', 'Live (Test Lead Received)');
                setStatus('ok', 'Meta Lead Ads active and verified with a real incoming webhook lead.');
            } else if (data.connected) {
                setBadge('warn', 'Connected · Awaiting Test Lead');
                setStatus('info', 'Connected. Not yet marked live until a real Meta test lead reaches /api/webhooks/meta-leads.');
            } else if (!data.serverConfigured) {
                setBadge('warn', 'Preview / Not Configured');
                setStatus('info', 'Safe preview mode: configure META_APP_SECRET, META_LEAD_ADS_VERIFY_TOKEN, and Page token on the server.');
            } else if (data.status === 'disconnected') {
                setBadge('warn', 'Disconnected');
                setStatus('info', 'Meta Lead Ads is disconnected from this workspace. Existing CRM leads are preserved.');
            } else {
                setBadge('warn', 'Ready to Connect');
                setStatus('info', 'Enter your Facebook Page ID (and optional Page Access Token) to connect Meta Lead Ads.');
            }
            renderGrid(data);
            renderForms(data.forms || []);
            var pageInput = document.getElementById('metaLeadsPageIdInput');
            var igInput = document.getElementById('metaLeadsIgIdInput');
            if (pageInput && !pageInput.value && data.pageId) pageInput.value = String(data.pageId);
            if (igInput && !igInput.value && data.instagramAccountId) igInput.value = String(data.instagramAccountId);
        } catch (err) {
            setBadge('warn', 'Offline');
            setStatus('err', String((err && err.message) || err));
        }
    };

    window.refreshMetaLeadAdsForms = async function () {
        if (!getAuthToken()) {
            setStatus('err', 'Please sign in first.');
            return;
        }
        setStatus('info', 'Refreshing connected Meta lead forms...');
        try {
            var resp = await apiFetch('/api/meta-leads/forms?refresh=1', { headers: authHeaders() });
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok) {
                setStatus('err', data.error || 'Could not fetch Meta lead forms.');
                return;
            }
            renderForms(data.forms || []);
            setStatus('ok', 'Loaded ' + String((data.forms || []).length) + ' lead form(s).');
        } catch (err) {
            setStatus('err', String((err && err.message) || err));
        }
    };

    window.refreshMetaLeadAdsEvents = async function () {
        if (!getAuthToken()) return;
        try {
            var resp = await apiFetch('/api/meta-leads/events?limit=25', { headers: authHeaders() });
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok) return;
            renderEvents(data.events || []);
        } catch (_) {}
    };

    window.connectMetaLeadAds = async function () {
        if (!getAuthToken()) {
            setStatus('err', 'Pehle Tenant Admin ya IT Admin account se login karein.');
            return;
        }
        if (!isSecureEndpoint('/api/meta-leads/connect')) {
            var tokClear = document.getElementById('metaLeadsTokenInput');
            if (tokClear) tokClear.value = '';
            setStatus('err', 'Refused: Meta Page token can only be sent over HTTPS (or localhost preview).');
            return;
        }
        var pageEl = document.getElementById('metaLeadsPageIdInput');
        var igEl = document.getElementById('metaLeadsIgIdInput');
        var tokEl = document.getElementById('metaLeadsTokenInput');
        var btn = document.getElementById('metaLeadsConnectBtn');

        var pageId = pageEl ? String(pageEl.value || '').replace(/\D/g, '') : '';
        var instagramAccountId = igEl ? String(igEl.value || '').replace(/\D/g, '') : '';
        var pageAccessToken = tokEl ? String(tokEl.value || '').trim() : '';

        if (tokEl) tokEl.value = ''; // Wipe token from DOM immediately before request.

        if (!pageId) {
            setStatus('err', 'Facebook Page ID (digits) is required.');
            return;
        }
        if (btn) btn.disabled = true;
        setStatus('info', 'Verifying Meta Page & Instagram Lead Ads connection...');
        try {
            var resp = await apiFetch('/api/meta-leads/connect', {
                method: 'POST',
                headers: authHeaders(),
                body: JSON.stringify({
                    pageId: pageId,
                    instagramAccountId: instagramAccountId,
                    pageAccessToken: pageAccessToken
                })
            });
            pageAccessToken = '';
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok) {
                setStatus('err', data.error || 'Meta Page connection failed.');
                return;
            }
            var details = document.getElementById('metaLeadsConfigDetails');
            if (details) details.open = false;
            setStatus('ok', data.message || 'Meta Lead Ads settings saved. Awaiting real test lead to mark Live.');
            window.refreshMetaLeadAdsStatus();
            window.refreshMetaLeadAdsEvents();
        } catch (err) {
            pageAccessToken = '';
            setStatus('err', String((err && err.message) || err));
        } finally {
            pageAccessToken = '';
            if (btn) btn.disabled = false;
        }
    };

    window.syncMetaLeadAdsNow = async function () {
        if (!getAuthToken()) {
            setStatus('err', 'Pehle Tenant Admin ya IT Admin account se login karein.');
            return;
        }
        var btn = document.getElementById('metaLeadsSyncBtn');
        if (btn) btn.disabled = true;
        setStatus('info', 'Syncing recent Facebook & Instagram leads from Meta...');
        try {
            var resp = await apiFetch('/api/meta-leads/sync', {
                method: 'POST',
                headers: authHeaders(),
                body: JSON.stringify({ limit: 25 })
            });
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok) {
                setStatus('err', data.error || 'Manual sync failed.');
                window.refreshMetaLeadAdsStatus();
                return;
            }
            setStatus('ok',
                'Sync complete — Fetched: ' + Number(data.fetched || 0) +
                ', New Saved: ' + Number(data.created || 0) +
                ', Duplicates Skipped: ' + Number(data.duplicates || 0) +
                ', Errors: ' + Number(data.errors || 0)
            );
            window.refreshMetaLeadAdsStatus();
            window.refreshMetaLeadAdsEvents();
        } catch (err) {
            setStatus('err', String((err && err.message) || err));
        } finally {
            if (btn) btn.disabled = false;
        }
    };

    window.disconnectMetaLeadAds = async function () {
        if (!getAuthToken()) {
            setStatus('err', 'Pehle Tenant Admin ya IT Admin account se login karein.');
            return;
        }
        if (Date.now() > disconnectArmedUntil) {
            disconnectArmedUntil = Date.now() + 8000;
            setStatus('info', 'Click "Disconnect" again within 8 seconds to confirm. Existing CRM leads will NOT be deleted.');
            return;
        }
        disconnectArmedUntil = 0;
        setStatus('info', 'Disconnecting Meta Lead Ads token from CRM...');
        try {
            var resp = await apiFetch('/api/meta-leads/disconnect', {
                method: 'POST',
                headers: authHeaders()
            });
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok) {
                setStatus('err', data.error || 'Failed to disconnect Meta Lead Ads.');
                return;
            }
            setStatus('ok', 'Meta Lead Ads disconnected safely. Existing CRM leads are untouched.');
            window.refreshMetaLeadAdsStatus();
            window.refreshMetaLeadAdsEvents();
        } catch (err) {
            setStatus('err', String((err && err.message) || err));
        }
    };

    window.hafMetaLeadAds = {
        refreshStatus: window.refreshMetaLeadAdsStatus,
        refreshForms: window.refreshMetaLeadAdsForms,
        refreshEvents: window.refreshMetaLeadAdsEvents,
        connect: window.connectMetaLeadAds,
        syncNow: window.syncMetaLeadAdsNow,
        disconnect: window.disconnectMetaLeadAds
    };
})();
