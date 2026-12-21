/* Heritage FinTech Core — Environment-Safe Frontend Runtime Config
 * Routes API requests to the Render backend when hosted on GitHub Pages
 * (crm.heritageautofinance.in / *.github.io), and uses same-origin (/api/*)
 * when running locally or in Node-backed preview hosts.
 *
 * Security: Contains NO secrets, passwords, or private tokens.
 * Server session Bearer tokens are kept strictly in JavaScript memory.
 */
(function () {
    'use strict';

    var DEFAULT_RENDER_API_URL = 'https://heritage-crm-new-test-api.onrender.com';

    function normalizeBaseUrl(raw) {
        var val = String(raw || '').trim();
        if (!val) return '';
        try {
            var parsed = new URL(val);
            if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
            return (parsed.origin + parsed.pathname).replace(/\/+$/, '');
        } catch (_) {
            return '';
        }
    }

    function detectApiBaseUrl() {
        if (typeof window !== 'undefined' && window.HAF_API_BASE_URL) {
            return normalizeBaseUrl(window.HAF_API_BASE_URL);
        }
        var meta = typeof document !== 'undefined'
            ? document.querySelector('meta[name="haf-api-base-url"]')
            : null;
        if (meta && meta.content) {
            return normalizeBaseUrl(meta.content);
        }
        var host = (typeof location !== 'undefined' && location.hostname) ? location.hostname.toLowerCase() : '';
        var isLocalOrPreview =
            host === 'localhost' ||
            host === '127.0.0.1' ||
            host.endsWith('.run.app') ||
            host.endsWith('.onrender.com');
        if (isLocalOrPreview) return '';
        if (host === 'crm.heritageautofinance.in' || host.endsWith('.github.io')) {
            return DEFAULT_RENDER_API_URL;
        }
        return DEFAULT_RENDER_API_URL;
    }

    var apiBaseUrl = detectApiBaseUrl();
    var inMemoryAuthToken = null;
    var onUnauthorizedCallback = null;

    function apiUrl(path) {
        var cleanPath = String(path || '');
        if (/^https?:\/\//i.test(cleanPath)) return cleanPath;
        if (!cleanPath.startsWith('/')) cleanPath = '/' + cleanPath;
        return apiBaseUrl ? (apiBaseUrl + cleanPath) : cleanPath;
    }

    function getAuthToken() {
        return inMemoryAuthToken;
    }

    function setAuthToken(token) {
        inMemoryAuthToken = token ? String(token) : null;
    }

    function clearAuthToken() {
        inMemoryAuthToken = null;
    }

    function setOnUnauthorized(fn) {
        onUnauthorizedCallback = typeof fn === 'function' ? fn : null;
    }

    async function apiFetch(path, options) {
        var opts = Object.assign({}, options || {});
        var headers = Object.assign({}, opts.headers || {});
        var skipAuth = !!opts.skipAuth;
        delete opts.skipAuth;
        if (!skipAuth && inMemoryAuthToken && !headers.Authorization && !headers.authorization) {
            headers.Authorization = 'Bearer ' + inMemoryAuthToken;
        }
        opts.headers = headers;
        var res = await fetch(apiUrl(path), opts);
        if (res.status === 401 && !skipAuth && inMemoryAuthToken && onUnauthorizedCallback) {
            try {
                onUnauthorizedCallback(path);
            } catch (_) {}
        }
        return res;
    }

    window.HAF_RUNTIME_CONFIG = {
        apiBaseUrl: apiBaseUrl,
        defaultRenderApiUrl: DEFAULT_RENDER_API_URL,
        isCrossOriginApi: Boolean(apiBaseUrl),
        firebaseProdProjectId: 'heritage-crm-f179a',
        firebaseStagingProjectId: 'heritage-crm-staging'
    };
    window.hafApiUrl = apiUrl;
    window.hafApiFetch = apiFetch;
    window.hafAuthToken = {
        get: getAuthToken,
        set: setAuthToken,
        clear: clearAuthToken,
        onUnauthorized: setOnUnauthorized
    };
})();
