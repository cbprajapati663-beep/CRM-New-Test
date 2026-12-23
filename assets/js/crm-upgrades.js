/* Heritage FinTech Core — Upgrades Module
 * Adds: Analytics Dashboard (SVG charts), AES-GCM Encrypted Backup & Safe Restore,
 * WhatsApp/Email Template Center, EMI Split Bar & Amortization Schedule,
 * Data Health CSV/Fix Actions, Smart Workflow Filters, Disbursed Hold/RTO Filter & CSV,
 * Dealer Ledger Summary & CSV, Payout Desk Margin % & CSV.
 *
 * Security: Strictly uses DOM APIs (createElement/createElementNS/textContent),
 * validates outbound URLs (https:/mailto:/tel:), and enforces tenant/feature scopes.
 */
(function () {
    'use strict';

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const BACKUP_FORMAT = 'haf-encrypted-backup-v1';
    const PBKDF2_ITERATIONS = 120000;
    const TEMPLATE_STORAGE_PREFIX = 'haf_msg_templates_v1_';

    const DEFAULT_TEMPLATES = [
        {
            id: 'followup',
            name: 'Follow-up Reminder',
            subject: 'Auto Finance Follow-up — {{vehicle}}',
            body: 'Namaste {{name}} ji,\n\n{{agency}} se sampark kar rahe hain aapke {{vehicle}} loan ({{loanAmount}}) ke follow-up ke liye.\nAgli update date: {{followDate}}.\n\nKripya batayein agar aapko koi help chahiye.\nDhanyawad!'
        },
        {
            id: 'docs_pending',
            name: 'Document Checklist Pending',
            subject: 'Pending Documents for Your Vehicle Loan',
            body: 'Namaste {{name}} ji,\n\nAapke {{vehicle}} loan file ({{loanAmount}}) ko process karne ke liye ye documents pending hain:\n{{pendingDocs}}\n\nKripya ye documents jald WhatsApp par bhej dein taaki approval fast ho sake.\n— {{agency}}'
        },
        {
            id: 'sanctioned',
            name: 'Loan Sanctioned Confirmation',
            subject: 'Congratulations! Loan Sanctioned — {{vehicle}}',
            body: 'Badhai ho {{name}} ji! 🎉\n\nAapka {{vehicle}} loan {{bank}} se {{loanAmount}} ke liye SANCTION ho gaya hai.\nDelivery Order (DO) aur disbursement process ke liye hamari team aapse jald sampark karegi.\n— {{agency}}'
        },
        {
            id: 'disbursed',
            name: 'Disbursement & DO Update',
            subject: 'Loan Disbursed Confirmation — {{vehicle}}',
            body: 'Namaste {{name}} ji,\n\nAapka {{vehicle}} loan ({{loanAmount}}) {{bank}} se successfully DISBURSE ho gaya hai.\nDO copy aur RTO process details ke liye hamse contact karein.\nDhanyawad {{agency}} chunne ke liye!'
        },
        {
            id: 'rto_hold',
            name: 'RTO / Hold Clearance Update',
            subject: 'RTO & Hold Clearance Status — {{vehicle}}',
            body: 'Namaste {{name}} ji,\n\nAapke {{vehicle}} loan file ke RTO / Hold clearance ke status ke baare mein update dene ke liye message kar rahe hain.\nPending formalities complete hote hi hold release kar diya jayega.\n— {{agency}}'
        }
    ];

    const state = {
        workflowFilter: 'all',
        disbursedFilter: 'all',
        pendingRestoreData: null,
        pendingRestoreLeads: null,
        analyticsMonth: '',
        activeTemplateId: 'followup',
        lastEmiCalc: null,
        amortOpen: false
    };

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
                else if (k === 'dataset' && typeof v === 'object') {
                    Object.entries(v).forEach(([dk, dv]) => { node.dataset[dk] = String(dv); });
                } else if (k.startsWith('on') && typeof v === 'function') {
                    node.addEventListener(k.slice(2).toLowerCase(), v);
                } else {
                    node.setAttribute(k, String(v));
                }
            });
        }
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function svgEl(tag, attrs, text) {
        const node = document.createElementNS(SVG_NS, tag);
        if (attrs && typeof attrs === 'object') {
            Object.entries(attrs).forEach(([k, v]) => {
                if (v !== null && v !== undefined) node.setAttribute(k, String(v));
            });
        }
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function parseNum(value) {
        const n = Number(String(value ?? 0).replace(/[^0-9.-]/g, ''));
        return Number.isFinite(n) ? n : 0;
    }

    function formatINR(value) {
        const c = core();
        if (typeof c.formatINR === 'function') return c.formatINR(value);
        const n = parseNum(value);
        return '₹' + Math.round(n).toLocaleString('en-IN');
    }

    function formatShortINR(value) {
        const n = parseNum(value);
        if (n >= 10000000) return '₹' + (n / 10000000).toFixed(2) + 'Cr';
        if (n >= 100000) return '₹' + (n / 100000).toFixed(1) + 'L';
        if (n >= 1000) return '₹' + (n / 1000).toFixed(0) + 'K';
        return '₹' + Math.round(n);
    }

    function getScopedLeads() {
        const c = core();
        if (typeof c.getLeadScopedList === 'function') {
            try { return c.getLeadScopedList() || []; } catch (_) { return []; }
        }
        return [];
    }

    function getSelectedMonth() {
        const c = core();
        if (typeof c.selectedReportingMonth === 'function') {
            const m = c.selectedReportingMonth();
            if (m) return m;
        }
        const now = new Date();
        return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
    }

    function getLeadMonth(lead) {
        const c = core();
        if (typeof c.reportingMonthOfLead === 'function') return c.reportingMonthOfLead(lead);
        const raw = String(lead.disbursedDate || lead.leadDate || lead.activeReportingMonth || '');
        if (/^\d{4}-\d{2}/.test(raw)) return raw.slice(0, 7);
        return getSelectedMonth();
    }

    function getTodayStr() {
        const c = core();
        if (typeof c.todayStr === 'function' && c.todayStr()) return c.todayStr();
        const now = new Date();
        return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    }

    function getAgencyName() {
        const c = core();
        const u = typeof c.getCurrentSessionUser === 'function' ? c.getCurrentSessionUser() : null;
        if (u && (u.agencyName || u.tenantName)) return String(u.agencyName || u.tenantName);
        const brand = document.getElementById('headerTenantBrand');
        if (brand && brand.textContent) return brand.textContent.replace(/^[^\w\u0900-\u097F]+/, '').trim();
        return 'Heritage Auto Finance';
    }

    function getTenantKey() {
        const c = core();
        const u = typeof c.getCurrentSessionUser === 'function' ? c.getCurrentSessionUser() : null;
        const insp = typeof c.getInspectingTenantId === 'function' ? c.getInspectingTenantId() : '';
        const raw = insp || (u && u.tenantId) || (u && u.role === 'superadmin' ? 'superadmin' : 'default');
        return String(raw).replace(/[^a-z0-9_-]/gi, '_').slice(0, 64) || 'default';
    }

    function normalizeWhatsAppUrl(mobile, message) {
        const digits = String(mobile || '').replace(/\D/g, '');
        let normalized = '';
        if (digits.length === 10) normalized = '91' + digits;
        else if (digits.length === 12 && digits.startsWith('91')) normalized = digits;
        if (!normalized) return '';
        const base = 'https://wa.me/' + normalized;
        if (message) return base + '?text=' + encodeURIComponent(String(message));
        return base;
    }

    function downloadCsv(filename, rows) {
        const c = core();
        if (typeof c.downloadManagementCsv === 'function') {
            c.downloadManagementCsv(filename, rows);
            return;
        }
        const quote = v => {
            let s = String(v ?? '');
            if (/^[\t\r ]*[=+\-@]/.test(s)) s = "'" + s;
            return '"' + s.replace(/"/g, '""') + '"';
        };
        const csv = rows.map(row => row.map(quote).join(',')).join('\r\n');
        const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 2500);
    }

    function showToast(msg) {
        let wrap = document.getElementById('hafToastWrap');
        if (!wrap) {
            wrap = el('div', { id: 'hafToastWrap', className: 'haf-toast-wrap', 'aria-live': 'polite' });
            document.body.appendChild(wrap);
        }
        const toast = el('div', { className: 'haf-toast' }, msg);
        wrap.appendChild(toast);
        window.setTimeout(() => toast.remove(), 3400);
    }

    function setStatus(id, type, message) {
        const node = document.getElementById(id);
        if (!node) return;
        node.className = 'haf-status-msg ' + (type || 'info');
        node.textContent = message;
    }

    function clearStatus(id) {
        const node = document.getElementById(id);
        if (!node) return;
        node.className = 'haf-status-msg';
        node.textContent = '';
    }

    // --- Web Crypto AES-GCM 256-bit Backup Encryption ---
    function bytesToBase64(bytes) {
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin);
    }

    function base64ToBytes(b64) {
        const bin = atob(String(b64 || ''));
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }

    async function deriveAesKey(passphrase, saltBytes, iterations) {
        const enc = new TextEncoder();
        const keyMaterial = await window.crypto.subtle.importKey(
            'raw',
            enc.encode(passphrase),
            { name: 'PBKDF2' },
            false,
            ['deriveKey']
        );
        return window.crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt: saltBytes, iterations: iterations || PBKDF2_ITERATIONS, hash: 'SHA-256' },
            keyMaterial,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
    }

    async function encryptBackupPayload(payloadObject, passphrase) {
        if (!window.crypto || !window.crypto.subtle) {
            throw new Error('Encrypted backup requires HTTPS or a modern browser with Web Crypto support.');
        }
        const salt = window.crypto.getRandomValues(new Uint8Array(16));
        const iv = window.crypto.getRandomValues(new Uint8Array(12));
        const key = await deriveAesKey(passphrase, salt, PBKDF2_ITERATIONS);
        const json = JSON.stringify(payloadObject, (k, v) => (v && typeof v.toDate === 'function' ? v.toDate().toISOString() : v));
        const ciphertext = await window.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv },
            key,
            new TextEncoder().encode(json)
        );
        return {
            format: BACKUP_FORMAT,
            cipher: 'AES-GCM-256',
            kdf: 'PBKDF2-SHA256',
            iterations: PBKDF2_ITERATIONS,
            createdAt: new Date().toISOString(),
            salt: bytesToBase64(salt),
            iv: bytesToBase64(iv),
            data: bytesToBase64(new Uint8Array(ciphertext))
        };
    }

    async function decryptBackupPayload(envelope, passphrase) {
        if (!envelope || envelope.format !== BACKUP_FORMAT) {
            throw new Error('Invalid encrypted backup format.');
        }
        const salt = base64ToBytes(envelope.salt);
        const iv = base64ToBytes(envelope.iv);
        const data = base64ToBytes(envelope.data);
        const iterations = Number(envelope.iterations) || PBKDF2_ITERATIONS;
        const key = await deriveAesKey(passphrase, salt, iterations);
        const plainBuf = await window.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
        return JSON.parse(new TextDecoder().decode(plainBuf));
    }

    function triggerDownload(filename, text, mimeType) {
        const blob = new Blob([text], { type: mimeType || 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = el('a', { href: url, download: filename, style: 'display:none;' });
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 3000);
    }

    // --- 1. Analytics & Visual Insights Dashboard ---
    function getLastSixMonths(anchorMonth) {
        const m = /^\d{4}-\d{2}$/.test(anchorMonth || '') ? anchorMonth : getSelectedMonth();
        const [y, mo] = m.split('-').map(Number);
        const list = [];
        for (let i = 5; i >= 0; i--) {
            const d = new Date(y, mo - 1 - i, 1);
            list.push({
                key: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'),
                label: d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
            });
        }
        return list;
    }

    function renderTrendSvg(container, monthBuckets) {
        container.textContent = '';
        const width = 520;
        const height = 220;
        const padLeft = 56;
        const padRight = 18;
        const padTop = 26;
        const padBottom = 38;
        const chartW = width - padLeft - padRight;
        const chartH = height - padTop - padBottom;
        const maxVal = Math.max(1, ...monthBuckets.map(b => b.amount));

        const svg = svgEl('svg', {
            viewBox: '0 0 ' + width + ' ' + height,
            class: 'haf-svg-chart',
            role: 'img',
            'aria-label': '6-Month Disbursement Trend Bar Chart'
        });

        const defs = svgEl('defs');
        const grad = svgEl('linearGradient', { id: 'hafGoldBar', x1: '0', y1: '0', x2: '0', y2: '1' });
        grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': '#f5d061' }));
        grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': '#b4831f' }));
        defs.appendChild(grad);
        svg.appendChild(defs);

        // Horizontal gridlines
        for (let i = 0; i <= 4; i++) {
            const y = padTop + (chartH * i) / 4;
            const val = maxVal * (1 - i / 4);
            svg.appendChild(svgEl('line', {
                x1: padLeft, y1: y, x2: width - padRight, y2: y,
                stroke: '#242938', 'stroke-dasharray': i === 4 ? '' : '3,3'
            }));
            svg.appendChild(svgEl('text', {
                x: padLeft - 8, y: y + 4, 'text-anchor': 'end',
                fill: '#9ca3af', 'font-size': '10'
            }, i === 4 ? '₹0' : formatShortINR(val)));
        }

        const slotW = chartW / monthBuckets.length;
        const barW = Math.min(44, Math.max(18, slotW * 0.56));
        monthBuckets.forEach((b, idx) => {
            const x = padLeft + idx * slotW + (slotW - barW) / 2;
            const barH = b.amount > 0 ? Math.max(4, (b.amount / maxVal) * chartH) : 0;
            const y = padTop + chartH - barH;
            const rect = svgEl('rect', {
                x, y, width: barW, height: barH, rx: '5',
                fill: b.amount > 0 ? 'url(#hafGoldBar)' : '#1e2433'
            });
            rect.appendChild(svgEl('title', null, b.label + ': ' + formatINR(b.amount) + ' (' + b.count + ' files)'));
            svg.appendChild(rect);

            if (b.amount > 0) {
                svg.appendChild(svgEl('text', {
                    x: x + barW / 2, y: Math.max(12, y - 6), 'text-anchor': 'middle',
                    fill: '#f5d061', 'font-size': '9.5', 'font-weight': '700'
                }, formatShortINR(b.amount)));
            }

            svg.appendChild(svgEl('text', {
                x: x + barW / 2, y: height - 18, 'text-anchor': 'middle',
                fill: '#cbd5e1', 'font-size': '10.5', 'font-weight': '600'
            }, b.label));
            svg.appendChild(svgEl('text', {
                x: x + barW / 2, y: height - 5, 'text-anchor': 'middle',
                fill: '#64748b', 'font-size': '9'
            }, b.count + ' files'));
        });

        container.appendChild(svg);
    }

    function renderBarList(container, items, emptyText) {
        container.textContent = '';
        if (!items.length) {
            container.appendChild(el('div', { className: 'haf-empty-state' }, emptyText));
            return;
        }
        const maxVal = Math.max(1, ...items.map(i => i.metric));
        items.forEach(item => {
            const pct = Math.max(2, Math.round((item.metric / maxVal) * 100));
            const row = el('div', { className: 'haf-funnel-row' });
            const meta = el('div', { className: 'haf-funnel-meta' });
            meta.appendChild(el('span', { className: 'haf-funnel-name' }, item.label));
            meta.appendChild(el('span', { className: 'haf-funnel-stat' }, item.stat));
            const track = el('div', { className: 'haf-bar-track' });
            track.appendChild(el('div', {
                className: 'haf-bar-fill',
                style: 'width:' + (item.metric > 0 ? pct : 0) + '%;background:' + item.color + ';'
            }));
            row.appendChild(meta);
            row.appendChild(track);
            container.appendChild(row);
        });
    }

    window.renderAnalyticsDashboard = function () {
        const root = document.getElementById('analyticsContentArea');
        if (!root) return;
        const c = core();
        const user = typeof c.getCurrentSessionUser === 'function' ? c.getCurrentSessionUser() : null;
        if (!user) return;

        const monthInput = document.getElementById('analyticsMonthFilter');
        const scopeSelect = document.getElementById('analyticsScopeFilter');
        const scopeMode = scopeSelect ? scopeSelect.value : 'month';
        const activeMonth = (monthInput && monthInput.value) ? monthInput.value : (state.analyticsMonth || getSelectedMonth());
        state.analyticsMonth = activeMonth;
        if (monthInput && !monthInput.value) monthInput.value = activeMonth;

        const allLeads = getScopedLeads();
        const scoped = scopeMode === 'all'
            ? allLeads
            : allLeads.filter(l => getLeadMonth(l) === activeMonth);

        const disbursed = scoped.filter(l => String(l.status || '').trim().toLowerCase() === 'disbursed');
        const totalDisbursedAmt = disbursed.reduce((sum, l) => sum + parseNum(l.approvedAmount || l.disbursedAmount || l.loanAmount), 0);
        const totalHoldPending = disbursed
            .filter(l => l.holdStatus === 'Hold Kept')
            .reduce((sum, l) => sum + parseNum(l.holdAmount), 0);
        const conversionRate = scoped.length > 0 ? ((disbursed.length / scoped.length) * 100).toFixed(1) : '0.0';
        const avgTicket = disbursed.length > 0 ? totalDisbursedAmt / disbursed.length : 0;

        // KPIs
        const setTxt = (id, val) => { const n = document.getElementById(id); if (n) n.textContent = val; };
        setTxt('an-total-leads', String(scoped.length));
        setTxt('an-disbursed-count', String(disbursed.length));
        setTxt('an-disbursed-amt', formatShortINR(totalDisbursedAmt));
        setTxt('an-disbursed-amt-sub', formatINR(totalDisbursedAmt));
        setTxt('an-conversion-rate', conversionRate + '%');
        setTxt('an-avg-ticket', formatShortINR(avgTicket));
        setTxt('an-hold-pending', formatShortINR(totalHoldPending));

        // 1. 6-month trend (always uses allLeads up to activeMonth)
        const trendWrap = document.getElementById('anChartTrend');
        if (trendWrap) {
            const buckets = getLastSixMonths(activeMonth).map(m => {
                const mLeads = allLeads.filter(l =>
                    String(l.status || '').trim().toLowerCase() === 'disbursed' &&
                    (String(l.disbursedDate || '').startsWith(m.key) || (!l.disbursedDate && getLeadMonth(l) === m.key))
                );
                return {
                    ...m,
                    count: mLeads.length,
                    amount: mLeads.reduce((s, l) => s + parseNum(l.approvedAmount || l.disbursedAmount || l.loanAmount), 0)
                };
            });
            renderTrendSvg(trendWrap, buckets);
        }

        // 2. Status Funnel
        const funnelWrap = document.getElementById('anChartFunnel');
        if (funnelWrap) {
            const stages = [
                { key: 'New', color: '#38bdf8' },
                { key: 'Contacted', color: '#818cf8' },
                { key: 'Documents Pending', color: '#f59e0b' },
                { key: 'Login Done', color: '#a855f7' },
                { key: 'Under Process', color: '#c084fc' },
                { key: 'Property Verification', color: '#f472b6' },
                { key: 'Legal Verification', color: '#fb7185' },
                { key: 'Technical Verification', color: '#fbbf24' },
                { key: 'Sanctioned', color: '#22d3ee' },
                { key: 'Disbursed', color: '#10b981' },
                { key: 'Rejected', color: '#ef4444' }
            ];
            const total = Math.max(1, scoped.length);
            const hlStageKeys = new Set(['Property Verification', 'Legal Verification', 'Technical Verification']);
            const items = stages
                .map(st => {
                    const count = scoped.filter(l => String(l.status || 'New').trim().toLowerCase() === st.key.toLowerCase()).length;
                    const pct = ((count / total) * 100).toFixed(0);
                    return { label: st.key, metric: count, stat: count + ' leads (' + pct + '%)', color: st.color };
                })
                .filter(it => !hlStageKeys.has(it.label) || it.metric > 0);
            renderBarList(funnelWrap, items, 'Is scope mein koi leads nahi hain.');
        }

        // 3. Top Banks / NBFCs
        const banksWrap = document.getElementById('anChartBanks');
        if (banksWrap) {
            const bankMap = new Map();
            disbursed.forEach(l => {
                const name = String(l.bankNbfc || 'Unspecified').trim() || 'Unspecified';
                const prev = bankMap.get(name) || { count: 0, amount: 0 };
                prev.count += 1;
                prev.amount += parseNum(l.approvedAmount || l.disbursedAmount || l.loanAmount);
                bankMap.set(name, prev);
            });
            const topBanks = Array.from(bankMap.entries())
                .sort((a, b) => b[1].amount - a[1].amount)
                .slice(0, 6)
                .map(([name, info]) => ({
                    label: name,
                    metric: info.amount,
                    stat: info.count + ' files · ' + formatINR(info.amount),
                    color: 'linear-gradient(90deg,#38bdf8,#0ea5e9)'
                }));
            renderBarList(banksWrap, topBanks, 'Is period mein koi disbursed bank data nahi hai.');
        }

        // 4. Top Dealers / Partners
        const dealersWrap = document.getElementById('anChartDealers');
        if (dealersWrap) {
            const dealerMap = new Map();
            scoped.forEach(l => {
                const name = String(l.dealerName || 'Direct Customer').trim() || 'Direct Customer';
                const prev = dealerMap.get(name) || { count: 0, amount: 0, cut: 0 };
                prev.count += 1;
                if (String(l.status || '').trim().toLowerCase() === 'disbursed') {
                    prev.amount += parseNum(l.approvedAmount || l.disbursedAmount || l.loanAmount);
                }
                prev.cut += parseNum(l.dealerCut);
                dealerMap.set(name, prev);
            });
            const topDealers = Array.from(dealerMap.entries())
                .sort((a, b) => (b[1].amount - a[1].amount) || (b[1].count - a[1].count))
                .slice(0, 6)
                .map(([name, info]) => ({
                    label: name,
                    metric: info.amount > 0 ? info.amount : info.count,
                    stat: info.count + ' files · ' + formatShortINR(info.amount) + (info.cut > 0 ? ' · Cut ' + formatShortINR(info.cut) : ''),
                    color: 'linear-gradient(90deg,#a855f7,#c084fc)'
                }));
            renderBarList(dealersWrap, topDealers, 'Is period mein koi dealer/partner activity nahi hai.');
        }
    };

    window.exportAnalyticsSummaryCSV = function () {
        const allLeads = getScopedLeads();
        const scopeSelect = document.getElementById('analyticsScopeFilter');
        const scopeMode = scopeSelect ? scopeSelect.value : 'month';
        const prodFilter = document.getElementById('analyticsProductFilter')?.value || 'All';
        const activeMonth = state.analyticsMonth || getSelectedMonth();
        const hlApi = window.hafHomeLoan;
        let scoped = scopeMode === 'all' ? allLeads : allLeads.filter(l => getLeadMonth(l) === activeMonth);
        if (prodFilter !== 'All' && hlApi && typeof hlApi.inferFinanceProduct === 'function') {
            scoped = scoped.filter(l => hlApi.inferFinanceProduct(l) === prodFilter);
        }
        const rows = [
            ['Product', 'Customer', 'Mobile', 'City', 'Vehicle / Property', 'Reg No', 'Bank/NBFC', 'Dealer', 'Branch', 'Status', 'Lead Date', 'Disbursed Date', 'Requested Loan', 'Approved Amount', 'Disbursed Amount', 'Hold Pending', 'RTO Status'],
            ...scoped.map(l => {
                const prod = hlApi && typeof hlApi.inferFinanceProduct === 'function' ? hlApi.inferFinanceProduct(l) : (l.financeProduct || l.vehType || 'New Car Finance');
                return [
                    prod, l.name || '', l.mobile || '', l.city || '', l.vehModel || l.propertyLocation || '', l.vehRegNo || '',
                    l.bankNbfc || '', l.dealerName || 'Direct Customer', l.branchName || l.branch || '',
                    l.status || '', l.leadDate || '', l.disbursedDate || '',
                    parseNum(l.loanAmount), parseNum(l.approvedAmount), parseNum(l.disbursedAmount),
                    l.holdStatus === 'Hold Kept' ? parseNum(l.holdAmount) : 0, l.rtoStatus || ''
                ];
            })
        ];
        downloadCsv('heritage-analytics-' + (scopeMode === 'all' ? 'all-time' : activeMonth) + '.csv', rows);
        showToast('Analytics CSV download ho gayi.');
    };

    // --- 2. Encrypted Backup & Safe Restore Center ---
    window.openBackupRestoreModal = function () {
        const c = core();
        if (typeof c.isFeatureEnabled === 'function' && !c.isFeatureEnabled('backupExport')) {
            alert('CRM Backup aapke plan mein enabled nahi hai.');
            return;
        }
        const modal = document.getElementById('backupRestoreModal');
        if (!modal) return;
        const scoped = getScopedLeads();
        const info = document.getElementById('brScopeSummary');
        if (info) {
            info.textContent = 'Current scope: ' + getAgencyName() + ' · ' + scoped.length + ' leads available for backup.';
        }
        clearStatus('brExportStatus');
        clearStatus('brImportStatus');
        const preview = document.getElementById('brRestorePreview');
        if (preview) preview.style.display = 'none';
        const passEl = document.getElementById('brEncryptPassword');
        if (passEl) passEl.value = '';
        const decPass = document.getElementById('brDecryptPassword');
        if (decPass) decPass.value = '';
        const fileEl = document.getElementById('brImportFile');
        if (fileEl) fileEl.value = '';
        state.pendingRestoreData = null;
        state.pendingRestoreLeads = null;
        modal.style.display = 'flex';
    };

    window.closeBackupRestoreModal = function () {
        const modal = document.getElementById('backupRestoreModal');
        if (modal) modal.style.display = 'none';
    };

    function buildBackupPayload() {
        const c = core();
        const u = typeof c.getCurrentSessionUser === 'function' ? c.getCurrentSessionUser() : null;
        if (!u) throw new Error('Backup ke liye pehle login karein.');
        const scoped = getScopedLeads();
        const insp = typeof c.getInspectingTenantId === 'function' ? c.getInspectingTenantId() : '';
        const scopeName = insp || (u.role === 'superadmin' ? 'all-tenants' : u.tenantId) || 'crm';
        const dealers = typeof c.getStoredDealers === 'function' ? c.getStoredDealers() : [];
        return {
            product: 'Heritage FinTech Core',
            backupVersion: 2,
            createdAt: new Date().toISOString(),
            scope: scopeName,
            agency: getAgencyName(),
            leadCount: scoped.length,
            leads: scoped,
            localSettings: { dealers }
        };
    }

    window.exportEncryptedBackup = async function () {
        clearStatus('brExportStatus');
        const pass = String(document.getElementById('brEncryptPassword')?.value || '');
        if (pass.length < 8) {
            setStatus('brExportStatus', 'err', 'Encrypted backup ke liye kam se kam 8 characters ka strong passphrase dalein.');
            return;
        }
        try {
            const payload = buildBackupPayload();
            setStatus('brExportStatus', 'info', 'AES-256 encryption ho raha hai...');
            const envelope = await encryptBackupPayload(payload, pass);
            const safeScope = String(payload.scope).replace(/[^a-z0-9_-]/gi, '_').slice(0, 60) || 'crm';
            const date = new Date().toISOString().slice(0, 10);
            triggerDownload(
                'heritage-crm-encrypted-' + safeScope + '-' + date + '.hafenc.json',
                JSON.stringify(envelope, null, 2),
                'application/json;charset=utf-8'
            );
            setStatus('brExportStatus', 'ok', '✅ Encrypted backup (.hafenc.json) download ho gaya! Passphrase ko safe jagah par note rakhein — bina passphrase ke restore nahi hoga.');
        } catch (err) {
            console.error('Encrypted backup failed:', err);
            setStatus('brExportStatus', 'err', 'Backup encrypt nahi ho paya: ' + (err.message || err));
        }
    };

    window.exportPlainJsonBackup = function () {
        clearStatus('brExportStatus');
        try {
            const payload = buildBackupPayload();
            const safeScope = String(payload.scope).replace(/[^a-z0-9_-]/gi, '_').slice(0, 60) || 'crm';
            const date = new Date().toISOString().slice(0, 10);
            const text = JSON.stringify(payload, (k, v) => (v && typeof v.toDate === 'function' ? v.toDate().toISOString() : v), 2);
            triggerDownload(
                'heritage-crm-backup-' + safeScope + '-' + date + '.json',
                text,
                'application/json;charset=utf-8'
            );
            setStatus('brExportStatus', 'ok', '⚠️ Standard JSON backup download ho gaya. Is file mein customer data plain text mein hai — ise secure rakhein.');
        } catch (err) {
            setStatus('brExportStatus', 'err', 'JSON backup fail: ' + (err.message || err));
        }
    };

    window.previewBackupRestoreFile = async function () {
        clearStatus('brImportStatus');
        const preview = document.getElementById('brRestorePreview');
        if (preview) preview.style.display = 'none';
        state.pendingRestoreData = null;
        state.pendingRestoreLeads = null;

        const fileInput = document.getElementById('brImportFile');
        const file = fileInput && fileInput.files && fileInput.files[0];
        if (!file) {
            setStatus('brImportStatus', 'err', 'Pehle backup file (.hafenc.json ya .json) select karein.');
            return;
        }
        try {
            const rawText = await file.text();
            let parsed = JSON.parse(rawText);
            if (parsed && parsed.format === BACKUP_FORMAT) {
                const pass = String(document.getElementById('brDecryptPassword')?.value || '');
                if (!pass) {
                    setStatus('brImportStatus', 'err', 'Ye encrypted backup file hai. Decrypt karne ke liye upar passphrase enter karein.');
                    return;
                }
                setStatus('brImportStatus', 'info', 'Backup decrypt ho raha hai...');
                parsed = await decryptBackupPayload(parsed, pass);
            }
            if (!parsed || !Array.isArray(parsed.leads)) {
                setStatus('brImportStatus', 'err', 'Valid Heritage CRM backup file nahi hai (leads array missing).');
                return;
            }

            const existing = getScopedLeads();
            const existingIds = new Set(existing.map(l => String(l.docId || '')).filter(Boolean));
            const existingMobiles = new Set(
                existing.map(l => String(l.mobile || '').replace(/\D/g, '').slice(-10)).filter(m => m.length === 10)
            );
            let duplicates = 0;
            parsed.leads.forEach(l => {
                const id = String(l.docId || '');
                const mob = String(l.mobile || '').replace(/\D/g, '').slice(-10);
                if ((id && existingIds.has(id)) || (mob.length === 10 && existingMobiles.has(mob))) {
                    duplicates++;
                }
            });

            state.pendingRestoreData = parsed;
            state.pendingRestoreLeads = parsed.leads;

            const details = document.getElementById('brPreviewDetails');
            if (details) {
                details.textContent = '';
                const lines = [
                    'Product: ' + (parsed.product || 'Heritage CRM'),
                    'Source Agency / Scope: ' + (parsed.agency || parsed.scope || 'Unknown'),
                    'Backup Date: ' + (parsed.createdAt ? new Date(parsed.createdAt).toLocaleString('en-IN') : 'Unknown'),
                    'Total Leads in File: ' + parsed.leads.length,
                    'Already Matching (docId / mobile): ' + duplicates,
                    'New Leads Ready to Import: ' + Math.max(0, parsed.leads.length - duplicates)
                ];
                lines.forEach(line => details.appendChild(el('div', null, line)));
            }
            if (preview) preview.style.display = 'block';
            setStatus('brImportStatus', 'ok', 'Backup verified! Niche preview check karke Restore button dabayein.');
        } catch (err) {
            console.error('Backup preview failed:', err);
            setStatus('brImportStatus', 'err', 'File read/decrypt nahi hui. Passphrase aur file check karein.');
        }
    };

    window.executeBackupRestore = async function () {
        const c = core();
        const leadsCol = typeof c.getLeadsCollection === 'function' ? c.getLeadsCollection() : null;
        const user = typeof c.getCurrentSessionUser === 'function' ? c.getCurrentSessionUser() : null;
        if (!user || !leadsCol) {
            setStatus('brImportStatus', 'err', 'Restore ke liye active login aur database connection zaroori hai.');
            return;
        }
        if (!state.pendingRestoreLeads || !state.pendingRestoreLeads.length) {
            setStatus('brImportStatus', 'err', 'Import ke liye koi lead preview nahi mili.');
            return;
        }
        const skipDup = !!document.getElementById('brSkipDuplicates')?.checked;
        const existing = getScopedLeads();
        const existingIds = new Set(existing.map(l => String(l.docId || '')).filter(Boolean));
        const existingMobiles = new Set(
            existing.map(l => String(l.mobile || '').replace(/\D/g, '').slice(-10)).filter(m => m.length === 10)
        );
        const insp = typeof c.getInspectingTenantId === 'function' ? c.getInspectingTenantId() : '';
        const targetTenantId = insp || (user.role !== 'superadmin' ? user.tenantId : '');

        let imported = 0;
        let skipped = 0;
        let failed = 0;
        setStatus('brImportStatus', 'info', 'Records safely restore ho rahe hain...');

        for (const rawLead of state.pendingRestoreLeads) {
            if (!rawLead || typeof rawLead !== 'object') { skipped++; continue; }
            const oldId = String(rawLead.docId || '');
            const mob = String(rawLead.mobile || '').replace(/\D/g, '').slice(-10);
            if (skipDup && ((oldId && existingIds.has(oldId)) || (mob.length === 10 && existingMobiles.has(mob)))) {
                skipped++;
                continue;
            }
            const clean = { ...rawLead };
            delete clean.docId;
            if (targetTenantId) clean.tenantId = targetTenantId;
            clean.restoredFromBackupAt = new Date().toISOString();
            if (window.firebase && window.firebase.firestore) {
                clean.updatedAt = window.firebase.firestore.FieldValue.serverTimestamp();
            }
            try {
                await leadsCol.add(clean);
                imported++;
            } catch (err) {
                console.error('Restore lead failed:', err);
                failed++;
            }
        }

        const msg = '✅ Restore complete: ' + imported + ' imported, ' + skipped + ' skipped' + (failed ? ', ' + failed + ' failed' : '') + '.';
        setStatus('brImportStatus', failed ? 'info' : 'ok', msg);
        showToast(msg);
    };

    // --- 3. WhatsApp & Email Template Center ---
    function loadTemplates() {
        try {
            const raw = localStorage.getItem(TEMPLATE_STORAGE_PREFIX + getTenantKey());
            if (!raw) return DEFAULT_TEMPLATES.map(t => ({ ...t }));
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed) || !parsed.length) return DEFAULT_TEMPLATES.map(t => ({ ...t }));
            return parsed.map(t => ({
                id: String(t.id || 'custom_' + Math.random().toString(36).slice(2, 7)),
                name: String(t.name || 'Template'),
                subject: String(t.subject || ''),
                body: String(t.body || '')
            }));
        } catch (_) {
            return DEFAULT_TEMPLATES.map(t => ({ ...t }));
        }
    }

    function saveTemplates(list) {
        try {
            localStorage.setItem(TEMPLATE_STORAGE_PREFIX + getTenantKey(), JSON.stringify(list));
        } catch (err) {
            console.error('Save templates failed:', err);
        }
    }

    function computePendingDocsText(lead) {
        if (!lead) return '• Aadhaar Card\n• PAN Card\n• Bank Statement\n• Vehicle RC';
        const missing = [];
        if (Array.isArray(lead.documents) && lead.documents.length) {
            lead.documents.forEach(d => {
                if (d && String(d.status || '').toLowerCase() !== 'received' && String(d.status || '').toLowerCase() !== 'verified') {
                    missing.push('• ' + String(d.name || 'Document'));
                }
            });
        } else if (lead.docs && typeof lead.docs === 'object') {
            [['aadhaar', 'Aadhaar Card'], ['pan', 'PAN Card'], ['bank', 'Bank Statement'], ['rc', 'Vehicle RC']].forEach(([k, label]) => {
                if (!lead.docs[k]) missing.push('• ' + label);
            });
        }
        return missing.length ? missing.join('\n') : '• All basic documents received ✓';
    }

    function renderTemplateText(text, lead) {
        const isHl = lead && window.hafHomeLoan && typeof window.hafHomeLoan.isHomeLoanLead === 'function'
            ? window.hafHomeLoan.isHomeLoanLead(lead)
            : String((lead && (lead.financeProduct || lead.vehType)) || '').toLowerCase().includes('home');
        const replacements = {
            '{{name}}': (lead && lead.name) ? String(lead.name) : 'Customer',
            '{{vehicle}}': (lead && lead.vehModel) ? String(lead.vehModel) : (isHl ? 'Home Loan' : 'Vehicle'),
            '{{loanAmount}}': lead ? formatINR(parseNum(lead.approvedAmount || lead.loanAmount)) : '₹0',
            '{{followDate}}': (lead && lead.followDate) ? String(lead.followDate) : 'TBD',
            '{{pendingDocs}}': computePendingDocsText(lead),
            '{{bank}}': (lead && lead.bankNbfc) ? String(lead.bankNbfc) : 'Bank/NBFC',
            '{{agency}}': getAgencyName()
        };
        let out = String(text || '');
        Object.entries(replacements).forEach(([token, val]) => {
            out = out.split(token).join(val);
        });
        return out;
    }

    function getSelectedTemplateLead() {
        const id = document.getElementById('tplLeadSelect')?.value || '';
        if (!id) return null;
        return getScopedLeads().find(l => l.docId === id) || null;
    }

    function refreshTemplatePreview() {
        const lead = getSelectedTemplateLead();
        const bodyVal = document.getElementById('tplBodyInput')?.value || '';
        const subjVal = document.getElementById('tplSubjectInput')?.value || '';
        const preview = document.getElementById('tplLivePreview');
        if (preview) {
            preview.textContent = 'Subject: ' + renderTemplateText(subjVal, lead) + '\n\n' + renderTemplateText(bodyVal, lead);
        }
    }

    window.openMessageTemplatesModal = function (leadDocId) {
        const modal = document.getElementById('messageTemplatesModal');
        if (!modal) return;
        const leadsList = getScopedLeads();
        const leadSel = document.getElementById('tplLeadSelect');
        if (leadSel) {
            leadSel.textContent = '';
            leadSel.appendChild(el('option', { value: '' }, '— Select Customer (Optional) —'));
            leadsList.forEach(l => {
                const label = (l.name || 'Unnamed') + (l.mobile ? ' · ' + l.mobile : '') + (l.vehModel ? ' (' + l.vehModel + ')' : '');
                const opt = el('option', { value: l.docId }, label);
                if (leadDocId && l.docId === leadDocId) opt.selected = true;
                leadSel.appendChild(opt);
            });
        }
        const templates = loadTemplates();
        const tplSel = document.getElementById('tplPresetSelect');
        if (tplSel) {
            tplSel.textContent = '';
            templates.forEach(t => {
                const opt = el('option', { value: t.id }, t.name);
                if (t.id === state.activeTemplateId) opt.selected = true;
                tplSel.appendChild(opt);
            });
            if (!templates.some(t => t.id === state.activeTemplateId) && templates[0]) {
                state.activeTemplateId = templates[0].id;
            }
        }
        window.onTemplateSelectionChange();
        clearStatus('tplStatusMsg');
        modal.style.display = 'flex';
    };

    window.closeMessageTemplatesModal = function () {
        const modal = document.getElementById('messageTemplatesModal');
        if (modal) modal.style.display = 'none';
    };

    window.onTemplateSelectionChange = function () {
        const templates = loadTemplates();
        const selId = document.getElementById('tplPresetSelect')?.value || state.activeTemplateId;
        state.activeTemplateId = selId;
        const tpl = templates.find(t => t.id === selId) || templates[0];
        if (!tpl) return;
        const sEl = document.getElementById('tplSubjectInput');
        const bEl = document.getElementById('tplBodyInput');
        if (sEl) sEl.value = tpl.subject;
        if (bEl) bEl.value = tpl.body;
        refreshTemplatePreview();
    };

    window.insertTemplateToken = function (token) {
        const area = document.getElementById('tplBodyInput');
        if (!area) return;
        const start = area.selectionStart ?? area.value.length;
        const end = area.selectionEnd ?? area.value.length;
        area.value = area.value.slice(0, start) + token + area.value.slice(end);
        area.focus();
        area.selectionStart = area.selectionEnd = start + token.length;
        refreshTemplatePreview();
    };

    window.saveCurrentTemplate = function () {
        const templates = loadTemplates();
        const idx = templates.findIndex(t => t.id === state.activeTemplateId);
        if (idx === -1) return;
        templates[idx].subject = String(document.getElementById('tplSubjectInput')?.value || '');
        templates[idx].body = String(document.getElementById('tplBodyInput')?.value || '');
        saveTemplates(templates);
        setStatus('tplStatusMsg', 'ok', '✅ Template save ho gaya (is tenant ke liye).');
    };

    let tplResetArmedUntil = 0;
    window.resetTemplatesToDefault = function () {
        if (Date.now() > tplResetArmedUntil) {
            tplResetArmedUntil = Date.now() + 6000;
            setStatus('tplStatusMsg', 'info', '⚠️ Reset confirm karne ke liye 6 seconds mein dobara Reset dabayein.');
            return;
        }
        tplResetArmedUntil = 0;
        localStorage.removeItem(TEMPLATE_STORAGE_PREFIX + getTenantKey());
        window.openMessageTemplatesModal(document.getElementById('tplLeadSelect')?.value || '');
        setStatus('tplStatusMsg', 'info', 'Templates default par reset ho gaye.');
    };

    window.copyTemplateMessage = async function () {
        const lead = getSelectedTemplateLead();
        const msg = renderTemplateText(document.getElementById('tplBodyInput')?.value || '', lead);
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(msg);
                setStatus('tplStatusMsg', 'ok', '📋 Message clipboard mein copy ho gaya!');
            } else {
                setStatus('tplStatusMsg', 'info', 'Preview box se message manually copy karein.');
            }
        } catch (_) {
            setStatus('tplStatusMsg', 'err', 'Clipboard permission denied. Preview box se copy karein.');
        }
    };

    window.sendTemplateWhatsApp = function () {
        const lead = getSelectedTemplateLead();
        const msg = renderTemplateText(document.getElementById('tplBodyInput')?.value || '', lead);
        if (!lead || !lead.mobile) {
            setStatus('tplStatusMsg', 'err', 'WhatsApp bhejne ke liye valid mobile number wala customer select karein.');
            return;
        }
        const url = normalizeWhatsAppUrl(lead.mobile, msg);
        if (!url) {
            setStatus('tplStatusMsg', 'err', 'Valid 10-digit Indian mobile number nahi mila.');
            return;
        }
        const link = el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', style: 'display:none;' });
        document.body.appendChild(link);
        link.click();
        link.remove();
    };

    window.sendTemplateEmail = function () {
        const lead = getSelectedTemplateLead();
        const subject = renderTemplateText(document.getElementById('tplSubjectInput')?.value || '', lead);
        const body = renderTemplateText(document.getElementById('tplBodyInput')?.value || '', lead);
        const email = lead && lead.email ? String(lead.email).trim() : '';
        const href = 'mailto:' + encodeURIComponent(email) + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
        const link = el('a', { href, style: 'display:none;' });
        document.body.appendChild(link);
        link.click();
        link.remove();
    };

    window.refreshTemplatePreview = refreshTemplatePreview;

    // --- 4. EMI Calculator & Affordability Enhancements ---
    function buildAmortizationYearly(principal, annualRate, months) {
        const monthlyRate = annualRate / 1200;
        const emi = monthlyRate === 0
            ? principal / months
            : principal * monthlyRate * Math.pow(1 + monthlyRate, months) / (Math.pow(1 + monthlyRate, months) - 1);
        let balance = principal;
        const years = [];
        const totalYears = Math.ceil(months / 12);
        for (let y = 1; y <= totalYears; y++) {
            const monthsInYear = Math.min(12, months - (y - 1) * 12);
            let yPrincipal = 0;
            let yInterest = 0;
            for (let m = 0; m < monthsInYear; m++) {
                const interest = balance * monthlyRate;
                let prin = emi - interest;
                if (prin > balance) prin = balance;
                balance = Math.max(0, balance - prin);
                yPrincipal += prin;
                yInterest += interest;
            }
            years.push({ year: y, principal: yPrincipal, interest: yInterest, balance });
        }
        return { emi, years };
    }

    function enhanceEmiOutput() {
        const amount = parseNum(document.getElementById('emiLoanAmount')?.value);
        const annualRate = parseNum(document.getElementById('emiInterestRate')?.value);
        const months = parseInt(document.getElementById('emiTenureMonths')?.value || '0', 10);
        const wrap = document.getElementById('emiEnhancedWrap');
        if (!wrap || amount <= 0 || !Number.isInteger(months) || months < 1 || months > 600 || annualRate < 0 || annualRate > 100) {
            if (wrap) wrap.style.display = 'none';
            return;
        }
        const { emi, years } = buildAmortizationYearly(amount, annualRate, months);
        const totalPayment = emi * months;
        const totalInterest = Math.max(0, totalPayment - amount);
        const prinPct = totalPayment > 0 ? Math.round((amount / totalPayment) * 100) : 100;
        const intPct = Math.max(0, 100 - prinPct);

        state.lastEmiCalc = { amount, annualRate, months, emi, totalInterest, totalPayment };

        wrap.style.display = 'block';
        const pSeg = document.getElementById('emiPrincipalSeg');
        const iSeg = document.getElementById('emiInterestSeg');
        const pLbl = document.getElementById('emiPrincipalPctLbl');
        const iLbl = document.getElementById('emiInterestPctLbl');
        if (pSeg) pSeg.style.width = prinPct + '%';
        if (iSeg) iSeg.style.width = intPct + '%';
        if (pLbl) pLbl.textContent = 'Principal: ' + prinPct + '% (' + formatINR(amount) + ')';
        if (iLbl) iLbl.textContent = 'Interest: ' + intPct + '% (' + formatINR(totalInterest) + ')';

        const tbody = document.getElementById('emiAmortTableBody');
        if (tbody) {
            tbody.textContent = '';
            years.forEach(yr => {
                const tr = el('tr');
                tr.appendChild(el('td', null, 'Year ' + yr.year));
                tr.appendChild(el('td', { style: 'color:#34d399;' }, formatINR(yr.principal)));
                tr.appendChild(el('td', { style: 'color:#f5d061;' }, formatINR(yr.interest)));
                tr.appendChild(el('td', null, formatINR(yr.balance)));
                tbody.appendChild(tr);
            });
        }
    }

    window.toggleEmiAmortization = function () {
        const tableWrap = document.getElementById('emiAmortTableWrap');
        const btn = document.getElementById('btnToggleAmort');
        if (!tableWrap) return;
        state.amortOpen = !state.amortOpen;
        tableWrap.style.display = state.amortOpen ? 'block' : 'none';
        if (btn) btn.textContent = state.amortOpen ? '▲ Hide Yearly Schedule' : '📅 View Yearly Schedule';
    };

    window.shareEmiQuoteWhatsApp = function () {
        const q = state.lastEmiCalc;
        if (!q) { showToast('Pehle Calculate EMI dabayein.'); return; }
        const text = [
            '🚗 *Vehicle Loan EMI Quote* (' + getAgencyName() + ')',
            'Loan Amount: ' + formatINR(q.amount),
            'Interest Rate: ' + q.annualRate + '% p.a.',
            'Tenure: ' + q.months + ' months',
            'Estimated EMI: *' + formatINR(q.emi) + '/month*',
            'Total Interest: ' + formatINR(q.totalInterest),
            'Total Payable: ' + formatINR(q.totalPayment),
            '_Estimate only. Subject to lender approval._'
        ].join('\n');
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).catch(() => {});
        }
        const url = 'https://wa.me/?text=' + encodeURIComponent(text);
        const a = el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', style: 'display:none;' });
        document.body.appendChild(a);
        a.click();
        a.remove();
        showToast('EMI quote copy karke WhatsApp share open kiya gaya.');
    };

    // --- 5. Existing Module 100% Upgrades ---
    // 5a. Data Health CSV Export + Direct Edit/Fix button
    function collectDataHealthIssues() {
        const records = getScopedLeads();
        const issues = [];
        const mobileGroups = new Map();
        const vehicleGroups = new Map();
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const normalize = v => String(v || '').replace(/[^a-z0-9]/gi, '').toUpperCase();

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
            if (missing.length) issues.push({ type: 'Missing details', lead: l, detail: missing.join(', ') });

            const status = String(l.status || '');
            const follow = String(l.followDate || '').slice(0, 10);
            if (follow && status !== 'Disbursed' && status !== 'Rejected' && status !== 'Cancelled') {
                const d = new Date(follow + 'T00:00:00');
                if (!Number.isNaN(d.getTime()) && d < today) {
                    issues.push({ type: 'Overdue follow-up', lead: l, detail: 'Follow-up date: ' + follow });
                }
            }
        });

        const addDup = (groups, label) => {
            groups.forEach((group, key) => {
                if (group.length > 1) {
                    group.forEach(l => issues.push({
                        type: 'Possible duplicate',
                        lead: l,
                        detail: label + ': ' + key + ' (' + group.length + ' records)'
                    }));
                }
            });
        };
        addDup(mobileGroups, 'Mobile');
        addDup(vehicleGroups, 'Vehicle');
        return issues;
    }

    function enhanceDataHealthRows() {
        const body = document.getElementById('dataHealthTableBody');
        if (!body) return;
        const issues = collectDataHealthIssues();
        const rows = Array.from(body.querySelectorAll('tr'));
        if (!issues.length) {
            if (rows[0] && rows[0].cells.length === 1) rows[0].cells[0].colSpan = 7;
            return;
        }
        rows.forEach((tr, idx) => {
            if (tr.dataset.hafEnhanced === '1') return;
            tr.dataset.hafEnhanced = '1';
            const issue = issues[idx];
            const td = el('td');
            if (issue && issue.lead && issue.lead.docId) {
                const btnWrap = el('div', { style: 'display:flex;gap:4px;flex-wrap:wrap;' });
                const editBtn = el('button', {
                    type: 'button',
                    className: 'btn-quick btn-edit',
                    onClick: () => {
                        if (issue.type === 'Overdue follow-up' && typeof window.openFollowupEditModal === 'function') {
                            window.openFollowupEditModal(issue.lead.docId);
                        } else if (typeof window.editLead === 'function') {
                            window.switchView?.('pipeline');
                            window.editLead(issue.lead.docId);
                        }
                    }
                }, issue.type === 'Overdue follow-up' ? '🔔 Update' : '✏️ Fix');
                btnWrap.appendChild(editBtn);
                td.appendChild(btnWrap);
            } else {
                td.textContent = '—';
            }
            tr.appendChild(td);
        });
    }

    window.exportDataHealthCSV = function () {
        const issues = collectDataHealthIssues();
        if (!issues.length) { showToast('Export ke liye koi Data Health issue nahi hai.'); return; }
        const rows = [
            ['Issue Type', 'Customer', 'Mobile', 'Vehicle No', 'Status', 'Details'],
            ...issues.map(i => [i.type, i.lead.name || '', i.lead.mobile || '', i.lead.vehRegNo || '', i.lead.status || '', i.detail])
        ];
        downloadCsv('heritage-data-health-' + getTodayStr() + '.csv', rows);
        showToast('Data Health CSV download ho gayi.');
    };

    // 5b. Smart Workflow Filter Chips + Quick Call/WA buttons
    window.setWorkflowFilter = function (filterKey) {
        state.workflowFilter = filterKey || 'all';
        document.querySelectorAll('#workflowFilterChips .haf-chip').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.wfFilter === state.workflowFilter);
        });
        applyWorkflowEnhancements();
    };

    function applyWorkflowEnhancements() {
        const body = document.getElementById('smartWorkflowBody');
        if (!body) return;
        const filterMap = {
            all: null,
            overdue: 'Overdue',
            today: 'Today',
            docs: 'Documents',
            schedule: 'Schedule'
        };
        const target = filterMap[state.workflowFilter];
        const scoped = getScopedLeads();
        const rows = Array.from(body.querySelectorAll('tr'));
        rows.forEach(tr => {
            if (tr.cells.length < 7) return;
            const priorityText = (tr.cells[0]?.textContent || '').trim();
            const visible = !target || priorityText === target;
            tr.style.display = visible ? '' : 'none';

            if (tr.dataset.hafWfEnhanced === '1') return;
            tr.dataset.hafWfEnhanced = '1';
            const mobile = (tr.cells[3]?.textContent || '').trim();
            const name = (tr.cells[2]?.textContent || '').trim();
            const actionTd = tr.cells[6];
            if (!actionTd) return;
            const digits = mobile.replace(/\D/g, '');
            if (digits.length >= 10) {
                const call = el('a', {
                    className: 'btn-quick btn-call',
                    href: 'tel:' + digits,
                    style: 'margin-left:4px;',
                    title: 'Call'
                }, '📞');
                actionTd.appendChild(call);
            }
            const waUrl = normalizeWhatsAppUrl(mobile);
            if (waUrl) {
                const matchLead = scoped.find(l => (l.name || '').trim() === name && String(l.mobile || '').trim() === mobile);
                const tplBtn = el('button', {
                    type: 'button',
                    className: 'btn-quick btn-wa',
                    style: 'margin-left:4px;',
                    title: 'Send Template Message',
                    onClick: () => window.openMessageTemplatesModal(matchLead ? matchLead.docId : '')
                }, '💬');
                actionTd.appendChild(tplBtn);
            }
        });
    }

    // 5c. Disbursed Hub Hold/RTO Filter + CSV Export
    window.setDisbursedHoldFilter = function (filterKey) {
        state.disbursedFilter = filterKey || 'all';
        document.querySelectorAll('#disbursedFilterChips .haf-chip').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.disbFilter === state.disbursedFilter);
        });
        applyDisbursedFilter();
    };

    function applyDisbursedFilter() {
        const body = document.getElementById('disbursedHubTableBody');
        if (!body) return;
        const rows = Array.from(body.querySelectorAll('tr'));
        rows.forEach(tr => {
            if (tr.cells.length < 11) {
                tr.dataset.hafHideHold = '0';
                tr.style.display = '';
                return;
            }
            const holdStatus = (tr.cells[8]?.textContent || '').trim();
            const rtoStatus = (tr.cells[10]?.textContent || '').trim();
            let show = true;
            if (state.disbursedFilter === 'hold_kept') show = holdStatus === 'Hold Kept';
            else if (state.disbursedFilter === 'released') show = holdStatus === 'Released';
            else if (state.disbursedFilter === 'rto_pending') show = rtoStatus !== 'Completed';
            else if (state.disbursedFilter === 'rto_completed') show = rtoStatus === 'Completed';
            tr.dataset.hafHideHold = show ? '0' : '1';
            const hiddenByProd = tr.dataset.hafHideProd === '1';
            tr.style.display = (show && !hiddenByProd) ? '' : 'none';
        });
    }

    window.exportDisbursedCSV = function () {
        const monthEl = document.getElementById('disbursedMonthFilter');
        const monthVal = monthEl ? monthEl.value : '';
        const prodFilter = document.getElementById('disbursedProductFilter')?.value || 'All';
        const hlApi = window.hafHomeLoan;
        let list = getScopedLeads().filter(l => String(l.status || '').trim().toLowerCase() === 'disbursed');
        if (monthVal) {
            list = list.filter(l => String(l.disbursedDate || '').startsWith(monthVal) || (!l.disbursedDate && getLeadMonth(l) === monthVal));
        }
        if (prodFilter !== 'All' && hlApi && typeof hlApi.inferFinanceProduct === 'function') {
            list = list.filter(l => hlApi.inferFinanceProduct(l) === prodFilter);
        }
        if (state.disbursedFilter === 'hold_kept') list = list.filter(l => l.holdStatus === 'Hold Kept');
        else if (state.disbursedFilter === 'released') list = list.filter(l => l.holdStatus === 'Released');
        else if (state.disbursedFilter === 'rto_pending') list = list.filter(l => l.rtoStatus !== 'Completed');
        else if (state.disbursedFilter === 'rto_completed') list = list.filter(l => l.rtoStatus === 'Completed');

        const rows = [
            ['Product', 'Customer', 'City', 'Vehicle / Property', 'Bank/NBFC', 'Disbursed Date', 'Approved Amt', 'Disbursed Amt', 'Hold Amt', 'Hold Reason', 'Hold Remarks', 'Hold Status', 'RTO Charges', 'RTO Status'],
            ...list.map(l => {
                const prod = hlApi && typeof hlApi.inferFinanceProduct === 'function' ? hlApi.inferFinanceProduct(l) : (l.financeProduct || l.vehType || 'New Car Finance');
                return [
                    prod, l.name || '', l.city || '', l.vehModel || l.propertyLocation || '', l.bankNbfc || '', l.disbursedDate || '',
                    parseNum(l.approvedAmount || l.loanAmount), parseNum(l.disbursedAmount || l.loanAmount),
                    parseNum(l.holdAmount), l.holdReason || '', l.holdRemarks || '', l.holdStatus || 'None',
                    parseNum(l.rtoCharges), l.rtoStatus || 'Pending'
                ];
            })
        ];
        downloadCsv('heritage-disbursed-clearance-' + (monthVal || 'all') + '.csv', rows);
        showToast('Disbursed Hub CSV download ho gayi.');
    };

    // 5d. Dealer Ledger Summary Strip + CSV Export
    function updateDealerSummaryStrip() {
        const strip = document.getElementById('dealerSummaryStrip');
        if (!strip) return;
        const activeMonth = getSelectedMonth();
        const scoped = getScopedLeads().filter(l => getLeadMonth(l) === activeMonth);
        const byDealer = new Map();
        let totalVol = 0;
        let totalCut = 0;
        scoped.forEach(l => {
            const name = String(l.dealerName || 'Direct Customer').trim() || 'Direct Customer';
            const prev = byDealer.get(name) || { count: 0, vol: 0, cut: 0 };
            prev.count += 1;
            const dAmt = String(l.status || '').trim().toLowerCase() === 'disbursed' ? parseNum(l.disbursedAmount || l.loanAmount) : 0;
            prev.vol += dAmt;
            prev.cut += parseNum(l.dealerCut);
            byDealer.set(name, prev);
            totalVol += dAmt;
            totalCut += parseNum(l.dealerCut);
        });
        const top = Array.from(byDealer.entries()).sort((a, b) => (b[1].vol - a[1].vol) || (b[1].count - a[1].count))[0];
        const setTxt = (id, v) => { const n = document.getElementById(id); if (n) n.textContent = v; };
        setTxt('dl-top-partner', top ? top[0] : '—');
        setTxt('dl-total-files', String(scoped.length));
        setTxt('dl-total-volume', formatINR(totalVol));
        setTxt('dl-avg-cut', formatINR(scoped.length ? totalCut / scoped.length : 0));
    }

    window.exportDealerLedgerCSV = function () {
        const activeMonth = getSelectedMonth();
        const sel = document.getElementById('dealerSelectFilter')?.value || 'All';
        let list = getScopedLeads().filter(l => getLeadMonth(l) === activeMonth);
        if (sel !== 'All') list = list.filter(l => (l.dealerName || 'Direct Customer').trim() === sel);
        const rows = [
            ['Dealer / Partner', 'Customer', 'Mobile', 'Vehicle Model', 'Status', 'Approved Loan', 'Disbursed Loan', 'Dealer Cut'],
            ...list.map(l => [
                (l.dealerName || 'Direct Customer').trim(), l.name || '', l.mobile || '', l.vehModel || '',
                l.status || '', parseNum(l.approvedAmount || l.loanAmount),
                String(l.status || '').trim().toLowerCase() === 'disbursed' ? parseNum(l.disbursedAmount || l.loanAmount) : 0,
                parseNum(l.dealerCut)
            ])
        ];
        downloadCsv('heritage-dealer-ledger-' + activeMonth + '.csv', rows);
        showToast('Dealer Ledger CSV download ho gayi.');
    };

    // 5e. Payout Desk Margin % + CSV Export
    function updatePayoutMarginCard() {
        const gross = parseNum(document.getElementById('sec-gross-comm')?.textContent);
        const net = parseNum(document.getElementById('sec-net-comm')?.textContent);
        const marginEl = document.getElementById('sec-margin-pct');
        if (marginEl) {
            const pct = gross > 0 ? ((net / gross) * 100).toFixed(1) : '0.0';
            marginEl.textContent = pct + '%';
        }
    }

    window.exportPayoutsCSV = function () {
        const monthVal = document.getElementById('payoutMonthFilter')?.value || '';
        const prodFilter = document.getElementById('payoutProductFilter')?.value || 'All';
        const hlApi = window.hafHomeLoan;
        let list = getScopedLeads().filter(l => String(l.status || '').trim().toLowerCase() === 'disbursed');
        if (monthVal) list = list.filter(l => String(l.disbursedDate || '').startsWith(monthVal));
        if (prodFilter !== 'All' && hlApi && typeof hlApi.inferFinanceProduct === 'function') {
            list = list.filter(l => hlApi.inferFinanceProduct(l) === prodFilter);
        }
        const rows = [
            ['Product', 'Customer', 'Financier', 'Dealer/Partner', 'Disbursed Date', 'Base Amount', 'Comm Rate %', 'Flat Comm', 'Gross Payout', 'Dealer/DSA Share', 'Employee Share', 'Other Deductions', 'Net Earning', 'Paid Amount', 'Pending Payout', 'Payout Status'],
            ...list.map(l => {
                const isHl = hlApi && typeof hlApi.isHomeLoanLead === 'function' ? hlApi.isHomeLoanLead(l) : false;
                const prod = hlApi && typeof hlApi.inferFinanceProduct === 'function' ? hlApi.inferFinanceProduct(l) : (l.financeProduct || l.vehType || 'New Car Finance');
                if (isHl && typeof hlApi.calculateHomeLoanPayout === 'function') {
                    const p = hlApi.calculateHomeLoanPayout(l);
                    return [prod, l.name || '', l.bankNbfc || '', l.dealerName || 'Direct', l.disbursedDate || '', p.baseDisbursedAmount, p.commissionPct, p.commissionPerDisbursement, p.grossCommission, p.dealerDsaShare, p.employeeShare, p.otherDeductions, p.netHeritageCommission, p.paidAmount, p.pendingPayout, l.payoutStatus || 'Pending'];
                }
                const base = parseNum(l.approvedAmount || l.loanAmount);
                const rate = l.commRate !== undefined && l.commRate !== '' ? parseNum(l.commRate) : 1.5;
                const gross = Math.round((base * rate) / 100);
                const cutRaw = parseNum(l.dealerCutRaw !== undefined ? l.dealerCutRaw : l.dealerCut);
                const cut = l.dealerCutType === 'percent' ? Math.round((base * cutRaw) / 100) : cutRaw;
                const net = Math.max(0, gross - cut);
                const pStatus = String(l.payoutStatus || 'Pending');
                const paid = (pStatus === 'Received' || pStatus === 'Cleared') ? net : 0;
                return [prod, l.name || '', l.bankNbfc || '', l.dealerName || 'Direct', l.disbursedDate || '', base, rate, 0, gross, cut, 0, 0, net, paid, Math.max(0, net - paid), pStatus];
            })
        ];
        downloadCsv('heritage-dsa-payouts-' + (monthVal || 'all') + '.csv', rows);
        showToast('DSA Payouts CSV download ho gayi.');
    };

    // --- Hook into existing app functions cleanly ---
    function wrapGlobal(name, afterFn) {
        const orig = window[name];
        if (typeof orig !== 'function' || orig._hafWrapped) return;
        const wrapped = function () {
            const res = orig.apply(this, arguments);
            try { afterFn.apply(this, arguments); } catch (e) { console.warn('hafUpgrades hook error (' + name + '):', e); }
            return res;
        };
        wrapped._hafWrapped = true;
        window[name] = wrapped;
    }

    function installHooks() {
        wrapGlobal('calculateLoanEMI', enhanceEmiOutput);
        wrapGlobal('renderDataHealth', enhanceDataHealthRows);
        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape') {
                window.closeBackupRestoreModal();
                window.closeMessageTemplatesModal();
            }
        });
        document.addEventListener('click', function (event) {
            const brModal = document.getElementById('backupRestoreModal');
            if (brModal && event.target === brModal) window.closeBackupRestoreModal();
            const tplModal = document.getElementById('messageTemplatesModal');
            if (tplModal && event.target === tplModal) window.closeMessageTemplatesModal();
        });
    }

    function onDataUpdated() {
        applyWorkflowEnhancements();
        applyDisbursedFilter();
        updateDealerSummaryStrip();
        updatePayoutMarginCard();
        const anTab = document.getElementById('tabAnalytics');
        if (anTab && anTab.classList.contains('active')) {
            window.renderAnalyticsDashboard();
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', installHooks);
    } else {
        installHooks();
    }

    window.hafUpgrades = {
        onDataUpdated,
        renderAnalyticsDashboard: window.renderAnalyticsDashboard,
        openBackupRestoreModal: window.openBackupRestoreModal,
        openMessageTemplatesModal: window.openMessageTemplatesModal,
        crypto: { encryptBackupPayload, decryptBackupPayload },
        helpers: { normalizeWhatsAppUrl, buildAmortizationYearly, formatShortINR, renderTemplateText }
    };
})();
