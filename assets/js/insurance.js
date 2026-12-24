/* Heritage Auto Finance CRM — Independent Insurance Management Module
 * Completely isolated from Finance Leads, Home Loan, and Car Finance Commissions.
 * Preserves existing auth, roles, tenant isolation, and preview safety.
 *
 * Security & UI conventions:
 * - Zero modifications to protected files (app.js, runtime-config.js, login-page.js, render.yaml).
 * - Safe DOM construction via createElement/textContent (no untrusted innerHTML).
 * - Iframe-safe in-app modals (never uses browser alert/confirm/prompt dialogs).
 * - Tenant-scoped Firestore collections + local preview cache fallback.
 */
(function () {
    'use strict';

    var DEFAULT_PRODUCTS = [
        'Car Insurance',
        'Two Wheeler Insurance',
        'Commercial Vehicle Insurance',
        'Health Insurance',
        'Life Insurance',
        'Term Insurance',
        'Travel Insurance',
        'Home Insurance',
        'Personal Accident Insurance',
        'Other Insurance'
    ];

    var LEAD_STATUSES = [
        'New',
        'Contacted',
        'Interested',
        'Quotation Pending',
        'Quotation Shared',
        'Negotiation',
        'Payment Pending',
        'Policy Issued',
        'Rejected',
        'Not Interested'
    ];

    var LEAD_SOURCES = [
        'Website',
        'Walk-in',
        'Referral',
        'WhatsApp',
        'Phone Call',
        'Existing Customer',
        'Dealer Partner',
        'Social Media',
        'Other'
    ];

    var PAYMENT_STATUSES = ['Pending', 'Partial', 'Paid', 'Refunded', 'Cancelled'];
    var POLICY_STATUSES = ['Active', 'Expiring Soon', 'Expired', 'Renewed', 'Cancelled'];
    var PAYOUT_STATUSES = ['Pending', 'Approved', 'Paid', 'On Hold'];

    var DYNAMIC_SCHEMA = {
        'Car Insurance': [
            { key: 'regNo', label: 'Vehicle Reg No.', type: 'text', placeholder: 'GJ-01-AB-1234' },
            { key: 'makeModel', label: 'Make & Model', type: 'text', placeholder: 'Hyundai Creta SX' },
            { key: 'mfgYear', label: 'Mfg. Year', type: 'number', placeholder: '2023' },
            { key: 'idv', label: 'IDV (₹)', type: 'number', placeholder: '850000' },
            { key: 'ncbPct', label: 'NCB %', type: 'number', placeholder: '20' },
            { key: 'planType', label: 'Cover Type', type: 'select', options: ['Comprehensive', 'Third Party', 'Own Damage', 'Zero Dep'] }
        ],
        'Two Wheeler Insurance': [
            { key: 'regNo', label: 'Vehicle Reg No.', type: 'text', placeholder: 'GJ-01-CD-5678' },
            { key: 'makeModel', label: 'Bike/Scooter Model', type: 'text', placeholder: 'Honda Activa 6G' },
            { key: 'mfgYear', label: 'Mfg. Year', type: 'number', placeholder: '2024' },
            { key: 'idv', label: 'IDV (₹)', type: 'number', placeholder: '65000' },
            { key: 'ncbPct', label: 'NCB %', type: 'number', placeholder: '0' },
            { key: 'planType', label: 'Cover Type', type: 'select', options: ['Comprehensive', 'Third Party', 'Own Damage'] }
        ],
        'Commercial Vehicle Insurance': [
            { key: 'regNo', label: 'Vehicle Reg No.', type: 'text', placeholder: 'GJ-03-XX-9012' },
            { key: 'makeModel', label: 'Make & Model', type: 'text', placeholder: 'Tata Ace Gold' },
            { key: 'vehicleCategory', label: 'CV Category', type: 'select', options: ['Goods Carrying', 'Passenger Carrying', 'Misc/Special'] },
            { key: 'gvw', label: 'GVW / Seating', type: 'text', placeholder: '1550 kg / 4 Seater' },
            { key: 'idv', label: 'IDV (₹)', type: 'number', placeholder: '550000' },
            { key: 'mfgYear', label: 'Mfg. Year', type: 'number', placeholder: '2022' }
        ],
        'Health Insurance': [
            { key: 'planMode', label: 'Plan Type', type: 'select', options: ['Individual', 'Family Floater', 'Senior Citizen', 'Top-up / Super Top-up'] },
            { key: 'membersCount', label: 'Members Covered', type: 'number', placeholder: '4' },
            { key: 'eldestAge', label: 'Eldest Member Age', type: 'number', placeholder: '42' },
            { key: 'preExisting', label: 'Pre-Existing Disease', type: 'select', options: ['No', 'Yes', 'Not Disclosed'] },
            { key: 'cityTier', label: 'City / Pincode', type: 'text', placeholder: 'Ahmedabad - 380015' }
        ],
        'Life Insurance': [
            { key: 'lifePlanType', label: 'Plan Category', type: 'select', options: ['Endowment', 'ULIP', 'Whole Life', 'Child Plan', 'Retirement/Pension'] },
            { key: 'applicantAge', label: 'Age', type: 'number', placeholder: '34' },
            { key: 'policyTermYears', label: 'Policy Term (Yrs)', type: 'number', placeholder: '20' },
            { key: 'annualIncome', label: 'Annual Income (₹)', type: 'number', placeholder: '900000' },
            { key: 'nomineeName', label: 'Nominee Name', type: 'text', placeholder: 'Spouse / Parent' }
        ],
        'Term Insurance': [
            { key: 'applicantAge', label: 'Age', type: 'number', placeholder: '32' },
            { key: 'smokerStatus', label: 'Tobacco/Smoker', type: 'select', options: ['Non-Smoker', 'Smoker'] },
            { key: 'policyTermYears', label: 'Policy Term (Yrs)', type: 'number', placeholder: '30' },
            { key: 'annualIncome', label: 'Annual Income (₹)', type: 'number', placeholder: '1200000' },
            { key: 'riders', label: 'Riders Needed', type: 'text', placeholder: 'Critical Illness / Accidental' }
        ],
        'Travel Insurance': [
            { key: 'destination', label: 'Destination', type: 'text', placeholder: 'Europe / USA / Domestic' },
            { key: 'travelType', label: 'Trip Type', type: 'select', options: ['Single Trip', 'Multi-Trip Annual', 'Student'] },
            { key: 'travelStartDate', label: 'Travel Start Date', type: 'date', placeholder: '' },
            { key: 'travelEndDate', label: 'Travel End Date', type: 'date', placeholder: '' },
            { key: 'travelersCount', label: 'Travelers Count', type: 'number', placeholder: '2' }
        ],
        'Home Insurance': [
            { key: 'propertyType', label: 'Property Type', type: 'select', options: ['Flat / Apartment', 'Independent House', 'Bungalow', 'Shop / Office'] },
            { key: 'propertyLocation', label: 'Property Location', type: 'text', placeholder: 'City / Area' },
            { key: 'occupancyType', label: 'Occupancy', type: 'select', options: ['Owner Occupied', 'Rented'] },
            { key: 'coverScope', label: 'Cover Scope', type: 'select', options: ['Structure + Contents', 'Structure Only', 'Contents Only'] },
            { key: 'buildingValue', label: 'Property Value (₹)', type: 'number', placeholder: '4500000' }
        ],
        'Personal Accident Insurance': [
            { key: 'occupation', label: 'Occupation', type: 'text', placeholder: 'Business / Engineer / Driver' },
            { key: 'applicantAge', label: 'Age', type: 'number', placeholder: '36' },
            { key: 'coverScope', label: 'Plan Scope', type: 'select', options: ['Individual', 'Family', 'Group'] },
            { key: 'riskClass', label: 'Risk Class', type: 'select', options: ['Class 1 (Desk/Office)', 'Class 2 (Field/Sales)', 'Class 3 (Heavy/Driver)'] }
        ],
        'Other Insurance': [
            { key: 'subCategory', label: 'Sub-Category', type: 'text', placeholder: 'Fire / Marine / Cyber / Pet' },
            { key: 'assetDetails', label: 'Asset / Risk Details', type: 'text', placeholder: 'Describe insured asset or risk' },
            { key: 'cityLocation', label: 'Location / City', type: 'text', placeholder: 'Ahmedabad' }
        ]
    };

    var REPORT_TYPES = [
        { key: 'leads', label: 'Insurance Lead Report' },
        { key: 'policies', label: 'Policy Issued Report' },
        { key: 'company', label: 'Insurance Company Wise Report' },
        { key: 'product', label: 'Product Wise Report' },
        { key: 'employee', label: 'Employee Performance Report' },
        { key: 'commission', label: 'Commission Report' },
        { key: 'renewals', label: 'Renewal Due Report' }
    ];

    var OTHER_VIEW_IDS = [
        'view-pipeline', 'view-disbursedhub', 'view-dealers', 'view-payoutdesk',
        'view-followups', 'view-datahealth', 'view-workflow', 'view-analytics', 'view-automation'
    ];

    var STORAGE_PREFIX = 'haf_ins_v1_';
    var PAGE_SIZE = 12;

    var state = {
        activeTenantSlug: '',
        activeSubTab: 'leads',
        leads: [],
        policies: [],
        rules: [],
        customProducts: [],
        retryQueue: [],
        syncBanner: '',
        storageMode: 'local',
        lastAuthReady: false,
        leadsPage: 1,
        leadsSort: 'date_desc',
        leadsSearch: '',
        leadsStatusFilter: 'All',
        leadsSourceFilter: 'All',
        policiesPage: 1,
        policiesSort: 'expiry_asc',
        policiesSearch: '',
        policiesStatusFilter: 'All',
        policiesRenewalFilter: 'All',
        reportType: 'leads',
        filters: {
            fromDate: '',
            toDate: '',
            month: '',
            year: '',
            employee: 'All',
            product: 'All'
        }
    };

    function core() { return window.hafCore || {}; }

    function el(tag, attrs, text) {
        var node = document.createElement(tag);
        if (attrs && typeof attrs === 'object') {
            Object.keys(attrs).forEach(function (k) {
                var v = attrs[k];
                if (v === null || v === undefined) return;
                if (k === 'className') node.className = String(v);
                else if (k === 'style') node.style.cssText = String(v);
                else if (k === 'value') node.value = String(v);
                else if (k === 'checked') node.checked = Boolean(v);
                else if (k === 'disabled') node.disabled = Boolean(v);
                else if (k === 'selected') node.selected = Boolean(v);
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

    function toNum(v) {
        var n = Number(String(v === null || v === undefined ? 0 : v).replace(/[^0-9.-]/g, ''));
        return Number.isFinite(n) ? n : 0;
    }

    function cleanStr(v, max) {
        return String(v === null || v === undefined ? '' : v).trim().slice(0, max || 200);
    }

    function cleanMobile(v) {
        var d = String(v || '').replace(/\D/g, '');
        if (d.length === 10) return d;
        if (d.length === 12 && d.indexOf('91') === 0) return d.slice(2);
        return d.length > 10 ? d.slice(-10) : d;
    }

    function normPolicyNo(v) {
        return cleanStr(v, 80).toUpperCase().replace(/[^A-Z0-9/-]/g, '');
    }

    function normRegNo(v) {
        return cleanStr(v, 30).toUpperCase().replace(/[^A-Z0-9]/g, '');
    }

    function formatINR(v) {
        var c = core();
        if (typeof c.formatINR === 'function') return c.formatINR(v);
        return '₹' + Math.round(toNum(v)).toLocaleString('en-IN');
    }

    function todayStr() {
        var c = core();
        if (typeof c.todayStr === 'function' && c.todayStr()) return c.todayStr();
        return new Date().toISOString().slice(0, 10);
    }

    function uid(prefix) {
        return prefix + '-' + Date.now().toString(36).toUpperCase() + '-' + Math.random().toString(36).slice(2, 7).toUpperCase();
    }

    function toast(msg, type) {
        var existing = document.getElementById('hafInsToast');
        if (existing) existing.remove();
        var bg = type === 'error' ? '#991b1b' : (type === 'warn' ? '#92400e' : '#0f766e');
        var t = el('div', {
            id: 'hafInsToast',
            role: 'status',
            style: 'position:fixed;bottom:18px;right:18px;z-index:1000010;padding:10px 16px;border-radius:8px;color:#fff;font-size:0.84rem;font-weight:700;box-shadow:0 10px 28px rgba(0,0,0,0.45);background:' + bg + ';border:1px solid rgba(255,255,255,0.2);max-width:360px;'
        }, msg);
        document.body.appendChild(t);
        setTimeout(function () { if (t.parentNode) t.remove(); }, 3800);
    }

    function getUser() {
        var c = core();
        return typeof c.getCurrentSessionUser === 'function' ? c.getCurrentSessionUser() : null;
    }

    function getTenantId() {
        var c = core();
        var insp = typeof c.getInspectingTenantId === 'function' ? c.getInspectingTenantId() : '';
        var u = getUser();
        return String(insp || (u && u.tenantId) || (u && u.role === 'superadmin' ? 'heritage auto finance' : 'default')).trim().toLowerCase();
    }

    function toTenantSlug(val) {
        return String(val || 'default').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 100) || 'default';
    }

    function isMasterAdminWithoutTenant() {
        var u = getUser();
        var c = core();
        var insp = typeof c.getInspectingTenantId === 'function' ? c.getInspectingTenantId() : '';
        return Boolean(u && String(u.role || '').toLowerCase() === 'superadmin' && !insp);
    }

    function canManageAdmin() {
        var u = getUser();
        var r = String((u && u.role) || '').toLowerCase();
        return r === 'superadmin' || r === 'tenant_owner' || r === 'tenant_admin';
    }

    function canCreateEdit() {
        var u = getUser();
        if (!u) return false;
        var r = String(u.role || '').toLowerCase();
        if (r !== 'staff') return true;
        var sr = String(u.staffRole || u.roleName || u.designation || '').trim();
        var matrix = u.rolePermissions && typeof u.rolePermissions === 'object' ? u.rolePermissions : {};
        if (Array.isArray(matrix[sr]) && matrix[sr].indexOf('Leads · Create/Edit') !== -1) return true;
        return ['Administrator', 'Manager', 'Branch Manager', 'Sales Executive'].indexOf(sr) !== -1;
    }

    function canDelete() {
        if (canManageAdmin()) return true;
        var u = getUser();
        if (!u || String(u.role || '').toLowerCase() !== 'staff') return false;
        var sr = String(u.staffRole || u.roleName || u.designation || '').trim();
        var matrix = u.rolePermissions && typeof u.rolePermissions === 'object' ? u.rolePermissions : {};
        if (Array.isArray(matrix[sr]) && matrix[sr].indexOf('Leads · Delete') !== -1) return true;
        return sr === 'Administrator';
    }

    function allProducts() {
        var list = DEFAULT_PRODUCTS.slice();
        state.customProducts.forEach(function (cp) {
            var name = typeof cp === 'string' ? cp : (cp && cp.name);
            if (name && list.indexOf(name) === -1) list.push(name);
        });
        return list;
    }

    function storageKey(kind) {
        return STORAGE_PREFIX + toTenantSlug(getTenantId()) + '_' + kind;
    }

    function readLocal(kind, fallback) {
        try {
            var raw = localStorage.getItem(storageKey(kind));
            var parsed = raw ? JSON.parse(raw) : fallback;
            return parsed !== null && parsed !== undefined ? parsed : fallback;
        } catch (_) {
            return fallback;
        }
    }

    function writeLocal(kind, val) {
        try { localStorage.setItem(storageKey(kind), JSON.stringify(val)); } catch (_) {}
    }

    function firestoreDb() {
        if (window.firebase && firebase.firestore && firebase.auth && firebase.auth().currentUser) {
            try { return firebase.firestore(); } catch (_) { return null; }
        }
        return null;
    }

    function getServerAuthToken() {
        var c = core();
        var adminTok = typeof c.getAdminAuthToken === 'function' ? c.getAdminAuthToken() : '';
        var userTok = window.hafAuthToken && typeof window.hafAuthToken.get === 'function' ? window.hafAuthToken.get() : '';
        return adminTok || userTok || '';
    }

    function insApiFetch(path, options) {
        var opts = Object.assign({}, options || {});
        var headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
        var token = getServerAuthToken();
        if (token && !headers.Authorization && !headers.authorization) {
            headers.Authorization = 'Bearer ' + token;
        }
        opts.headers = headers;
        if (typeof window.hafApiFetch === 'function') {
            return window.hafApiFetch(path, opts);
        }
        return fetch(path, opts);
    }

    function isSuperAdminUser() {
        var u = getUser();
        return Boolean(u && String(u.role || '').toLowerCase() === 'superadmin');
    }

    function tenantQuerySuffix() {
        return isSuperAdminUser() ? ('?tenantId=' + encodeURIComponent(getTenantId())) : '';
    }

    function isInsuranceTabActive() {
        var tab = document.getElementById('tabInsurance');
        return Boolean(tab && tab.classList.contains('active'));
    }

    /* ---------------- Classification, Duplicate, Commission & Status Helpers ---------------- */
    function resolveInsuranceType(rawType, extraText) {
        var cand = cleanStr(rawType, 100);
        var low = cand.toLowerCase();
        var products = allProducts();
        if (low) {
            for (var i = 0; i < products.length; i++) {
                if (products[i].toLowerCase() === low) return products[i];
            }
            if (low.indexOf('two') !== -1 || low.indexOf('bike') !== -1 || low.indexOf('scooter') !== -1) return 'Two Wheeler Insurance';
            if (low.indexOf('commercial') !== -1 || low.indexOf('truck') !== -1) return 'Commercial Vehicle Insurance';
            if (low.indexOf('car') !== -1 || low.indexOf('motor') !== -1) return 'Car Insurance';
            if (low.indexOf('health') !== -1 || low.indexOf('mediclaim') !== -1) return 'Health Insurance';
            if (low.indexOf('term') !== -1) return 'Term Insurance';
            if (low.indexOf('life') !== -1 || low.indexOf('ulip') !== -1) return 'Life Insurance';
            if (low.indexOf('travel') !== -1) return 'Travel Insurance';
            if (low.indexOf('home') !== -1) return 'Home Insurance';
            if (low.indexOf('accident') !== -1) return 'Personal Accident Insurance';
            return cand;
        }
        var extra = cleanStr(extraText, 300).toLowerCase();
        if (extra.indexOf('health') !== -1 || extra.indexOf('mediclaim') !== -1) return 'Health Insurance';
        if (extra.indexOf('bike') !== -1 || extra.indexOf('two wheeler') !== -1) return 'Two Wheeler Insurance';
        if (extra.indexOf('car') !== -1) return 'Car Insurance';
        if (extra.indexOf('term') !== -1) return 'Term Insurance';
        if (extra.indexOf('life') !== -1) return 'Life Insurance';
        if (extra.indexOf('travel') !== -1) return 'Travel Insurance';
        if (extra.indexOf('home') !== -1) return 'Home Insurance';
        return 'Other Insurance';
    }

    function classifyEnquiry(payload) {
        var ft = cleanStr(payload.formType || payload.enquiryType || payload.category, 80).toLowerCase();
        var prod = cleanStr(payload.insuranceType || payload.product || payload.service, 100).toLowerCase();
        var msg = cleanStr(payload.remarks || payload.message, 400).toLowerCase();
        if (ft.indexOf('insurance') !== -1 || payload.insuranceType || payload.existingPolicyNumber || payload.previousInsuranceCompany) {
            return { isInsurance: true, insuranceType: resolveInsuranceType(payload.insuranceType || payload.product || payload.service, msg) };
        }
        if (ft === 'finance' || ft === 'loan' || ft === 'home loan' || ft === 'home_loan') {
            return { isInsurance: false, route: 'finance' };
        }
        var insKw = ['insurance', 'policy', 'mediclaim', 'premium', 'term plan', 'renewal', 'third party', 'comprehensive'];
        for (var i = 0; i < insKw.length; i++) {
            if ((prod + ' ' + msg).indexOf(insKw[i]) !== -1) {
                return { isInsurance: true, insuranceType: resolveInsuranceType(prod, msg) };
            }
        }
        return { isInsurance: false, route: 'finance' };
    }

    function findDuplicateLead(incoming, excludeId) {
        var incMob = cleanMobile(incoming.mobile);
        var incEmail = cleanStr(incoming.email, 160).toLowerCase();
        var incPol = normPolicyNo(incoming.existingPolicyNumber);
        var incReg = normRegNo(incoming.policyDetails && incoming.policyDetails.regNo);
        var incType = cleanStr(incoming.insuranceType, 80).toLowerCase();
        var slug = toTenantSlug(getTenantId());

        for (var i = 0; i < state.leads.length; i++) {
            var l = state.leads[i];
            if (!l || l.deleted) continue;
            if (excludeId && l.docId === excludeId) continue;
            if (l.tenantSlug && l.tenantSlug !== slug) continue;
            var matched = [];
            if (incPol && normPolicyNo(l.existingPolicyNumber) === incPol) matched.push('policy_number');
            if (incReg && normRegNo(l.policyDetails && l.policyDetails.regNo) === incReg) matched.push('vehicle_reg_no');
            if (incMob && cleanMobile(l.mobile) === incMob) matched.push('mobile');
            if (incEmail && cleanStr(l.email, 160).toLowerCase() === incEmail) matched.push('email');
            if (matched.length && incType && cleanStr(l.insuranceType, 80).toLowerCase() === incType) matched.push('insurance_type');

            var strong = matched.indexOf('policy_number') !== -1 ||
                (matched.indexOf('mobile') !== -1 && (matched.indexOf('insurance_type') !== -1 || matched.indexOf('email') !== -1 || matched.indexOf('vehicle_reg_no') !== -1)) ||
                (matched.indexOf('email') !== -1 && matched.indexOf('insurance_type') !== -1) ||
                (matched.indexOf('vehicle_reg_no') !== -1 && matched.indexOf('insurance_type') !== -1);
            if (strong) return { match: l, matchedOn: matched };
        }
        return null;
    }

    function findDuplicatePolicyLocal(policyNumber, company, excludeId) {
        var pol = normPolicyNo(policyNumber);
        var comp = cleanStr(company, 120).toLowerCase();
        if (!pol) return null;
        return state.policies.find(function (p) {
            if (!p || p.deleted) return false;
            if (excludeId && p.docId === excludeId) return false;
            if (normPolicyNo(p.policyNumber) !== pol) return false;
            if (!comp || !p.insuranceCompany) return true;
            return cleanStr(p.insuranceCompany, 120).toLowerCase() === comp;
        }) || null;
    }

    function daysUntil(dateStr) {
        if (!dateStr || !/^\d{4}-\d{2}-\d{2}/.test(dateStr)) return null;
        var target = new Date(dateStr.slice(0, 10) + 'T00:00:00Z');
        var now = new Date(todayStr() + 'T00:00:00Z');
        return Math.floor((target - now) / (24 * 60 * 60 * 1000));
    }

    function computePolicyStatus(p) {
        if (!p) return 'Active';
        if (p.policyStatus === 'Cancelled' || p.policyStatus === 'Renewed') return p.policyStatus;
        var diff = daysUntil(p.policyExpiryDate);
        if (diff === null) return p.policyStatus || 'Active';
        if (diff < 0) return 'Expired';
        if (diff <= 30) return 'Expiring Soon';
        return 'Active';
    }

    function findRule(company, product) {
        var c = cleanStr(company, 120).toLowerCase();
        var pr = cleanStr(product, 80).toLowerCase();
        if (c && pr) {
            var exact = state.rules.find(function (r) {
                return cleanStr(r.insuranceCompany, 120).toLowerCase() === c &&
                    cleanStr(r.insuranceProduct, 80).toLowerCase() === pr;
            });
            if (exact) return exact;
        }
        if (c) {
            var compOnly = state.rules.find(function (r) {
                return cleanStr(r.insuranceCompany, 120).toLowerCase() === c &&
                    (!r.insuranceProduct || cleanStr(r.insuranceProduct, 80).toLowerCase() === 'all');
            });
            if (compOnly) return compOnly;
        }
        if (pr) {
            var prodOnly = state.rules.find(function (r) {
                return (!r.insuranceCompany || cleanStr(r.insuranceCompany, 120).toLowerCase() === 'all') &&
                    cleanStr(r.insuranceProduct, 80).toLowerCase() === pr;
            });
            if (prodOnly) return prodOnly;
        }
        return null;
    }

    function calcCommission(p) {
        var premium = Math.max(0, Math.round(toNum(p.premiumAmount)));
        var rule = findRule(p.insuranceCompany, p.insuranceProduct);
        var has = function (v) { return v !== undefined && v !== null && String(v).trim() !== ''; };
        var pct = has(p.commissionPct) ? Math.max(0, Math.min(100, toNum(p.commissionPct))) : (rule ? toNum(rule.commissionPct) : 0);
        var flat = has(p.flatCommission) ? Math.max(0, Math.round(toNum(p.flatCommission))) : (rule ? Math.round(toNum(rule.flatCommission)) : 0);
        var gross = Math.round((premium * pct) / 100) + flat;
        if (has(p.commissionAmount) && toNum(p.commissionAmount) > 0) gross = Math.round(toNum(p.commissionAmount));
        var dealer = has(p.dealerAgentShare) ? Math.max(0, Math.round(toNum(p.dealerAgentShare))) : (rule ? Math.round(toNum(rule.dealerAgentShare)) : 0);
        var emp = has(p.employeeShare) ? Math.max(0, Math.round(toNum(p.employeeShare))) : (rule ? Math.round(toNum(rule.employeeShare)) : 0);
        var other = has(p.otherDeductions) ? Math.max(0, Math.round(toNum(p.otherDeductions))) : (rule ? Math.round(toNum(rule.otherDeductions)) : 0);
        var net = Math.max(0, gross - (dealer + emp + other));
        var ps = PAYOUT_STATUSES.indexOf(p.payoutStatus) !== -1 ? p.payoutStatus : 'Pending';
        var defaultPaid = ps === 'Paid' ? net : 0;
        var paid = has(p.paidAmount) ? Math.max(0, Math.min(net, Math.round(toNum(p.paidAmount)))) : defaultPaid;
        return {
            premiumAmount: premium,
            commissionPct: pct,
            flatCommission: flat,
            grossCommission: gross,
            dealerAgentShare: dealer,
            employeeShare: emp,
            otherDeductions: other,
            netHeritageCommission: net,
            paidAmount: paid,
            pendingPayout: Math.max(0, net - paid),
            payoutStatus: ps
        };
    }

    function matchesFilters(dateStr, employeeName, productName) {
        var f = state.filters;
        var d = cleanStr(dateStr, 10);
        if (f.fromDate && (!d || d < f.fromDate)) return false;
        if (f.toDate && (!d || d > f.toDate)) return false;
        if (f.month && (!d || d.indexOf(f.month) !== 0)) return false;
        if (f.year && (!d || d.indexOf(f.year) !== 0)) return false;
        if (f.employee && f.employee !== 'All' && cleanStr(employeeName || 'Unassigned', 120) !== f.employee) return false;
        if (f.product && f.product !== 'All' && cleanStr(productName, 80) !== f.product) return false;
        return true;
    }

    function getEmployeesList() {
        var set = {};
        state.leads.forEach(function (l) { if (l.assignedEmployeeName) set[l.assignedEmployeeName] = 1; });
        state.policies.forEach(function (p) { if (p.assignedEmployeeName) set[p.assignedEmployeeName] = 1; });
        return Object.keys(set).sort();
    }

    function badgeClassForStatus(st) {
        if (st === 'New' || st === 'Active' || st === 'Quotation Shared') return 'haf-ins-badge new';
        if (st === 'Policy Issued' || st === 'Paid' || st === 'Renewed') return 'haf-ins-badge good';
        if (st === 'Payment Pending' || st === 'Expiring Soon' || st === 'Quotation Pending' || st === 'Negotiation' || st === 'Partial') return 'haf-ins-badge warn';
        if (st === 'Rejected' || st === 'Not Interested' || st === 'Expired' || st === 'Cancelled' || st === 'Refunded') return 'haf-ins-badge bad';
        return 'haf-ins-badge';
    }

    function waUrl(mobile, text) {
        var m = cleanMobile(mobile);
        if (!/^[6-9]\d{9}$/.test(m)) return '';
        return 'https://wa.me/91' + m + (text ? '?text=' + encodeURIComponent(text) : '');
    }

    /* ---------------- Persistence Layer (Firestore + Tenant Local Cache) ---------------- */
    function loadAllLocal() {
        var slug = toTenantSlug(getTenantId());
        state.activeTenantSlug = slug;
        state.leads = readLocal('leads', []).filter(function (x) { return x && !x.deleted; });
        state.policies = readLocal('policies', []).filter(function (x) { return x && !x.deleted; });
        state.rules = readLocal('rules', []);
        state.customProducts = readLocal('products', []);
        state.retryQueue = readLocal('retry_queue', []);
    }

    function persistLocal() {
        writeLocal('leads', state.leads);
        writeLocal('policies', state.policies);
        writeLocal('rules', state.rules);
        writeLocal('products', state.customProducts);
        writeLocal('retry_queue', state.retryQueue);
    }

    async function syncFromServerApi() {
        var q = tenantQuerySuffix();
        var reqs = [
            insApiFetch('/api/insurance/leads' + q),
            insApiFetch('/api/insurance/policies' + q)
        ];
        if (canManageAdmin()) {
            reqs.push(insApiFetch('/api/insurance/rules' + q));
        }
        var resps = await Promise.all(reqs);
        var payloads = await Promise.all(resps.map(async function (r) {
            var data = await r.json().catch(function () { return {}; });
            return { ok: r.ok, status: r.status, data: data };
        }));
        var leadRes = payloads[0];
        var polRes = payloads[1];
        var ruleRes = payloads[2];
        if (!leadRes.ok || !polRes.ok) {
            var msg = (leadRes.data && leadRes.data.error) || (polRes.data && polRes.data.error) || ('HTTP ' + leadRes.status);
            throw new Error(msg);
        }
        if (leadRes.data && leadRes.data.serverStorageReady === false) {
            return { serverStorageReady: false };
        }
        state.leads = (Array.isArray(leadRes.data.leads) ? leadRes.data.leads : []).filter(function (x) { return x && !x.deleted; });
        state.policies = (Array.isArray(polRes.data.policies) ? polRes.data.policies : []).filter(function (x) { return x && !x.deleted; });
        if (ruleRes && ruleRes.ok && Array.isArray(ruleRes.data.rules)) {
            state.rules = ruleRes.data.rules;
        }
        state.storageMode = 'api';
        state.syncBanner = '';
        persistLocal();
        return { serverStorageReady: true };
    }

    async function syncFromFirestore() {
        var slug = toTenantSlug(getTenantId());
        if (state.activeTenantSlug !== slug) loadAllLocal();
        var db = firestoreDb();
        var hasToken = Boolean(getServerAuthToken());
        state.lastAuthReady = Boolean(db || hasToken);

        if (db) {
            try {
                var qLeads = db.collection('insuranceLeads').where('tenantSlug', '==', slug).get();
                var qPols = db.collection('insurancePolicies').where('tenantSlug', '==', slug).get();
                var qProds = db.collection('insuranceProducts').where('tenantSlug', '==', slug).get();
                var promises = [qLeads, qPols, qProds];
                if (canManageAdmin()) {
                    promises.push(db.collection('insuranceCommissionRules').where('tenantSlug', '==', slug).get());
                }
                var res = await Promise.all(promises);
                state.leads = res[0].docs.map(function (d) { return Object.assign({}, d.data(), { docId: d.id }); }).filter(function (x) { return !x.deleted; });
                state.policies = res[1].docs.map(function (d) { return Object.assign({}, d.data(), { docId: d.id }); }).filter(function (x) { return !x.deleted; });
                state.customProducts = res[2].docs.map(function (d) { return Object.assign({}, d.data(), { docId: d.id }); });
                if (res[3]) {
                    state.rules = res[3].docs.map(function (d) { return Object.assign({}, d.data(), { docId: d.id }); });
                }
                state.storageMode = 'firestore';
                state.syncBanner = '';
                persistLocal();
                updateBadgesAndPayout();
                if (isInsuranceTabActive()) renderModule();
                return;
            } catch (err) {
                if (hasToken) {
                    try {
                        var apiFallback = await syncFromServerApi();
                        if (apiFallback.serverStorageReady) {
                            updateBadgesAndPayout();
                            if (isInsuranceTabActive()) renderModule();
                            return;
                        }
                    } catch (_) {}
                }
                state.storageMode = 'local';
                state.syncBanner = 'Cloud sync warning (' + (err && err.code || 'offline') + '). Showing cached tenant records.';
                updateBadgesAndPayout();
                if (isInsuranceTabActive()) renderModule();
                return;
            }
        }

        if (hasToken) {
            try {
                var apiRes = await syncFromServerApi();
                if (apiRes.serverStorageReady) {
                    updateBadgesAndPayout();
                    if (isInsuranceTabActive()) renderModule();
                    return;
                }
            } catch (apiErr) {
                state.storageMode = 'local';
                state.syncBanner = 'Server sync warning (' + String((apiErr && apiErr.message) || 'offline') + '). Showing cached tenant records.';
                updateBadgesAndPayout();
                if (isInsuranceTabActive()) renderModule();
                return;
            }
        }

        state.storageMode = 'local';
        state.syncBanner = 'Preview / Local Mode: Records are cached in this browser only (not synced to live cloud).';
        updateBadgesAndPayout();
        if (isInsuranceTabActive()) renderModule();
    }

    async function saveDocViaApi(collectionName, docId, payload, opts) {
        var isEdit = Boolean(opts && opts.isEdit);
        var body = Object.assign({}, payload || {});
        if (isSuperAdminUser() && !body.tenantId) body.tenantId = getTenantId();

        var endpoint = '';
        var method = 'POST';
        var fallbackPost = '';
        if (collectionName === 'insuranceLeads') {
            fallbackPost = '/api/insurance/leads';
            endpoint = isEdit && docId ? ('/api/insurance/leads/' + encodeURIComponent(docId)) : fallbackPost;
            method = isEdit && docId ? 'PUT' : 'POST';
        } else if (collectionName === 'insurancePolicies') {
            fallbackPost = '/api/insurance/policies';
            endpoint = isEdit && docId ? ('/api/insurance/policies/' + encodeURIComponent(docId)) : fallbackPost;
            method = isEdit && docId ? 'PUT' : 'POST';
        } else if (collectionName === 'insuranceCommissionRules') {
            endpoint = '/api/insurance/rules';
            method = 'POST';
        } else {
            return { ok: false, noApi: true, error: 'This item requires active Firebase Auth.' };
        }

        try {
            var resp = await insApiFetch(endpoint, { method: method, body: JSON.stringify(body) });
            if (resp.status === 404 && method === 'PUT' && fallbackPost) {
                resp = await insApiFetch(fallbackPost, { method: 'POST', body: JSON.stringify(body) });
            }
            var data = await resp.json().catch(function () { return {}; });
            if (resp.status === 503 && data && data.serverStorageReady === false) {
                return { ok: true, mode: 'local' };
            }
            if (!resp.ok) {
                return { ok: false, error: (data && data.error) || ('HTTP ' + resp.status) };
            }
            return {
                ok: true,
                mode: 'api',
                docId: data.leadId || data.policyId || data.ruleId || docId,
                record: data.record || data.rule || null,
                deduplicated: Boolean(data.deduplicated),
                matchedOn: data.matchedOn || null
            };
        } catch (err) {
            return { ok: false, error: String((err && err.message) || err) };
        }
    }

    async function saveDoc(collectionName, docId, payload, opts) {
        var db = firestoreDb();
        var hasToken = Boolean(getServerAuthToken());
        if (db) {
            try {
                await db.collection(collectionName).doc(docId).set(payload, { merge: true });
                return { ok: true, mode: 'firestore', docId: docId };
            } catch (err) {
                if (hasToken && collectionName !== 'insuranceProducts') {
                    var apiFb = await saveDocViaApi(collectionName, docId, payload, opts);
                    if (apiFb.ok) return apiFb;
                }
                return { ok: false, error: err && err.code ? (err.code + ': ' + err.message) : String(err) };
            }
        }
        if (hasToken && collectionName !== 'insuranceProducts') {
            return saveDocViaApi(collectionName, docId, payload, opts);
        }
        return { ok: true, mode: 'local', docId: docId };
    }

    async function deleteDocViaApi(collectionName, docId) {
        var endpoint = '';
        if (collectionName === 'insuranceLeads') endpoint = '/api/insurance/leads/' + encodeURIComponent(docId);
        else if (collectionName === 'insurancePolicies') endpoint = '/api/insurance/policies/' + encodeURIComponent(docId);
        else return { ok: false, noApi: true, error: 'This item requires active Firebase Auth.' };
        try {
            var resp = await insApiFetch(endpoint, { method: 'DELETE' });
            var data = await resp.json().catch(function () { return {}; });
            if (resp.status === 503 && data && data.serverStorageReady === false) {
                return { ok: true, mode: 'local' };
            }
            if (!resp.ok) {
                return { ok: false, error: (data && data.error) || ('HTTP ' + resp.status) };
            }
            return { ok: true, mode: 'api' };
        } catch (err) {
            return { ok: false, error: String((err && err.message) || err) };
        }
    }

    async function deleteDocHardOrSoft(collectionName, docId) {
        var db = firestoreDb();
        var hasToken = Boolean(getServerAuthToken());
        if (db) {
            try {
                await db.collection(collectionName).doc(docId).delete();
                return { ok: true, mode: 'firestore' };
            } catch (err) {
                if (hasToken && (collectionName === 'insuranceLeads' || collectionName === 'insurancePolicies')) {
                    var apiFb = await deleteDocViaApi(collectionName, docId);
                    if (apiFb.ok) return apiFb;
                }
                return { ok: false, error: err && err.code ? (err.code + ': ' + err.message) : String(err) };
            }
        }
        if (hasToken && (collectionName === 'insuranceLeads' || collectionName === 'insurancePolicies')) {
            return deleteDocViaApi(collectionName, docId);
        }
        return { ok: true, mode: 'local' };
    }

    /* ---------------- CSV Export (Excel UTF-8 BOM) ---------------- */
    function exportCsv(filename, headers, rows) {
        var esc = function (v) {
            var s = String(v === null || v === undefined ? '' : v);
            if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
            return '"' + s.replace(/"/g, '""') + '"';
        };
        var lines = [headers.map(esc).join(',')];
        rows.forEach(function (r) { lines.push(r.map(esc).join(',')); });
        var blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
        toast('Excel CSV exported: ' + filename);
    }

    /* ---------------- Modal Helpers (Iframe-safe, no prompt/confirm/alert) ---------------- */
    function closeModalById(id) {
        var m = document.getElementById(id);
        if (m) m.remove();
    }

    function openModal(id, title, bodyNode, footerButtons, widthPx) {
        closeModalById(id);
        var overlay = el('div', {
            id: id,
            className: 'modal-overlay',
            style: 'display:flex;z-index:1000008;',
            onclick: function (e) { if (e.target === overlay) closeModalById(id); }
        });
        var box = el('div', {
            className: 'modal-content',
            style: 'max-width:' + (widthPx || 680) + 'px;width:95%;max-height:90vh;overflow-y:auto;'
        });
        var header = el('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;border-bottom:1px solid var(--card-border);padding-bottom:8px;' }, null);
        header.appendChild(el('h3', { style: 'margin:0;color:#38bdf8;font-size:1.02rem;' }, title));
        header.appendChild(el('button', {
            type: 'button',
            className: 'btn-action',
            style: 'padding:4px 10px;',
            onclick: function () { closeModalById(id); }
        }, '✕'));
        box.appendChild(header);
        box.appendChild(bodyNode);
        if (footerButtons && footerButtons.length) {
            var footer = el('div', { style: 'display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:14px;padding-top:10px;border-top:1px solid var(--card-border);' });
            footerButtons.forEach(function (b) { footer.appendChild(b); });
            box.appendChild(footer);
        }
        overlay.appendChild(box);
        document.body.appendChild(overlay);
    }

    function makeField(labelText, inputNode) {
        var wrap = el('div', { style: 'display:flex;flex-direction:column;gap:3px;' });
        wrap.appendChild(el('label', { className: 'haf-field-label' }, labelText));
        wrap.appendChild(inputNode);
        return wrap;
    }

    function renderDynamicFieldsInto(container, product, existingValues) {
        container.textContent = '';
        var schema = DYNAMIC_SCHEMA[product] || DYNAMIC_SCHEMA['Other Insurance'];
        var grid = el('div', { className: 'haf-ins-form-grid' });
        schema.forEach(function (field) {
            var val = existingValues && existingValues[field.key] !== undefined ? existingValues[field.key] : '';
            var input;
            if (field.type === 'select') {
                input = el('select', { className: 'haf-input', 'data-dyn-key': field.key });
                input.appendChild(el('option', { value: '' }, '— Select —'));
                (field.options || []).forEach(function (opt) {
                    input.appendChild(el('option', { value: opt, selected: String(val) === opt }, opt));
                });
            } else {
                input = el('input', {
                    className: 'haf-input',
                    type: field.type || 'text',
                    placeholder: field.placeholder || '',
                    value: val,
                    'data-dyn-key': field.key
                });
            }
            grid.appendChild(makeField(field.label, input));
        });
        container.appendChild(el('div', { style: 'font-size:0.75rem;color:#7dd3fc;font-weight:700;margin-bottom:6px;' }, 'Product-Specific Details (' + product + ')'));
        container.appendChild(grid);
    }

    function readDynamicFieldsFrom(container) {
        var obj = {};
        container.querySelectorAll('[data-dyn-key]').forEach(function (inp) {
            var k = inp.getAttribute('data-dyn-key');
            var v = cleanStr(inp.value, 200);
            if (k && v !== '') obj[k] = v;
        });
        return obj;
    }

    /* ---------------- Lead Form Modal ---------------- */
    function openLeadModal(existingLead) {
        if (!canCreateEdit()) { toast('Aapke role ko Insurance Lead create/edit permission nahi hai.', 'error'); return; }
        var isEdit = Boolean(existingLead && existingLead.docId);
        var l = existingLead || {};
        var body = el('div');
        var errBox = el('div', { style: 'display:none;color:#fca5a5;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.4);padding:8px 10px;border-radius:6px;font-size:0.8rem;margin-bottom:10px;' });
        body.appendChild(errBox);

        var grid = el('div', { className: 'haf-ins-form-grid' });
        var fName = el('input', { className: 'haf-input', type: 'text', value: l.customerName || '', placeholder: 'Full Customer Name' });
        var fMobile = el('input', { className: 'haf-input', type: 'tel', value: l.mobile || '', placeholder: '10-digit Mobile' });
        var fAlt = el('input', { className: 'haf-input', type: 'tel', value: l.alternateNumber || '', placeholder: 'Alternate Number (Optional)' });
        var fEmail = el('input', { className: 'haf-input', type: 'email', value: l.email || '', placeholder: 'customer@example.com' });

        var fProd = el('select', { className: 'haf-input' });
        allProducts().forEach(function (p) { fProd.appendChild(el('option', { value: p, selected: (l.insuranceType || 'Car Insurance') === p }, p)); });

        var fStatus = el('select', { className: 'haf-input' });
        LEAD_STATUSES.forEach(function (s) { fStatus.appendChild(el('option', { value: s, selected: (l.status || 'New') === s }, s)); });

        var fPrevPol = el('input', { className: 'haf-input', type: 'text', value: l.existingPolicyNumber || '', placeholder: 'Previous Policy No.' });
        var fPrevComp = el('input', { className: 'haf-input', type: 'text', value: l.previousInsuranceCompany || '', placeholder: 'e.g. HDFC ERGO / Star Health' });
        var fExpiry = el('input', { className: 'haf-input', type: 'date', value: l.policyExpiryDate || '' });
        var fCoverage = el('input', { className: 'haf-input', type: 'number', min: '0', value: l.requiredCoverage || '', placeholder: 'Sum Insured (₹)' });
        var fPremium = el('input', { className: 'haf-input', type: 'number', min: '0', value: l.estimatedPremium || '', placeholder: 'Estimated Premium (₹)' });

        var fSource = el('select', { className: 'haf-input' });
        LEAD_SOURCES.forEach(function (src) { fSource.appendChild(el('option', { value: src, selected: (l.leadSource || 'Manual') === src }, src)); });

        var fEmp = el('input', { className: 'haf-input', type: 'text', value: l.assignedEmployeeName || '', placeholder: 'Assigned Employee / Agent' });
        var fFollow = el('input', { className: 'haf-input', type: 'date', value: l.followUpDate || '' });

        grid.appendChild(makeField('Customer Name *', fName));
        grid.appendChild(makeField('Mobile Number *', fMobile));
        grid.appendChild(makeField('Alternate Number', fAlt));
        grid.appendChild(makeField('Email', fEmail));
        grid.appendChild(makeField('Insurance Type *', fProd));
        grid.appendChild(makeField('Lead Status', fStatus));
        grid.appendChild(makeField('Existing Policy Number', fPrevPol));
        grid.appendChild(makeField('Previous Insurance Company', fPrevComp));
        grid.appendChild(makeField('Policy Expiry Date', fExpiry));
        grid.appendChild(makeField('Required Coverage (₹)', fCoverage));
        grid.appendChild(makeField('Estimated Premium (₹)', fPremium));
        grid.appendChild(makeField('Lead Source', fSource));
        grid.appendChild(makeField('Assigned Employee', fEmp));
        grid.appendChild(makeField('Follow-up Date', fFollow));
        body.appendChild(grid);

        var dynBox = el('div', { className: 'haf-ins-dynamic-box' });
        renderDynamicFieldsInto(dynBox, fProd.value, l.policyDetails || {});
        fProd.addEventListener('change', function () {
            renderDynamicFieldsInto(dynBox, fProd.value, {});
        });
        body.appendChild(dynBox);

        var fRemarks = el('textarea', { className: 'haf-textarea', rows: '2', placeholder: 'Remarks / Follow-up Notes' }, l.remarks || '');
        fRemarks.value = l.remarks || '';
        body.appendChild(el('div', { style: 'margin-top:10px;' }, null));
        body.lastChild.appendChild(makeField('Remarks', fRemarks));

        var saveBtn = el('button', {
            type: 'button',
            className: 'btn-action',
            style: 'background:#38bdf8;color:#082f49;font-weight:800;',
            onclick: async function () {
                errBox.style.display = 'none';
                var name = cleanStr(fName.value, 140);
                var mobile = cleanMobile(fMobile.value);
                if (!name) { errBox.textContent = 'Customer Name is required.'; errBox.style.display = 'block'; return; }
                if (!/^[6-9]\d{9}$/.test(mobile)) { errBox.textContent = 'Valid 10-digit Indian mobile number is required.'; errBox.style.display = 'block'; return; }

                var nowIso = new Date().toISOString();
                var tenantId = getTenantId();
                var tenantSlug = toTenantSlug(tenantId);
                var record = {
                    docId: isEdit ? l.docId : (tenantSlug + '_' + uid('INSL')),
                    module: 'insurance',
                    recordType: 'insurance_lead',
                    tenantId: tenantId,
                    tenantSlug: tenantSlug,
                    customerName: name,
                    mobile: mobile,
                    alternateNumber: /^[6-9]\d{9}$/.test(cleanMobile(fAlt.value)) ? cleanMobile(fAlt.value) : '',
                    email: cleanStr(fEmail.value, 160).toLowerCase(),
                    insuranceType: fProd.value,
                    policyDetails: readDynamicFieldsFrom(dynBox),
                    existingPolicyNumber: normPolicyNo(fPrevPol.value),
                    previousInsuranceCompany: cleanStr(fPrevComp.value, 120),
                    policyExpiryDate: cleanStr(fExpiry.value, 10),
                    requiredCoverage: Math.max(0, Math.round(toNum(fCoverage.value))),
                    estimatedPremium: Math.max(0, Math.round(toNum(fPremium.value))),
                    leadSource: fSource.value,
                    assignedEmployeeName: cleanStr(fEmp.value, 120),
                    followUpDate: cleanStr(fFollow.value, 10),
                    remarks: cleanStr(fRemarks.value, 1000),
                    status: fStatus.value,
                    enquiryDate: l.enquiryDate || nowIso.slice(0, 10),
                    enquiryAt: l.enquiryAt || nowIso,
                    lastEnquiryAt: isEdit ? (l.lastEnquiryAt || nowIso) : nowIso,
                    enquiryCount: isEdit ? (l.enquiryCount || 1) : 1,
                    hasReEnquiry: Boolean(l.hasReEnquiry),
                    enquiryHistory: Array.isArray(l.enquiryHistory) ? l.enquiryHistory.slice() : [],
                    statusHistory: Array.isArray(l.statusHistory) ? l.statusHistory.slice() : [],
                    deleted: false,
                    createdAt: l.createdAt || nowIso,
                    updatedAt: nowIso
                };

                if (!isEdit) {
                    var dup = findDuplicateLead(record);
                    if (dup && dup.match) {
                        var merged = Object.assign({}, dup.match, {
                            alternateNumber: dup.match.alternateNumber || record.alternateNumber,
                            email: dup.match.email || record.email,
                            existingPolicyNumber: dup.match.existingPolicyNumber || record.existingPolicyNumber,
                            previousInsuranceCompany: dup.match.previousInsuranceCompany || record.previousInsuranceCompany,
                            policyExpiryDate: dup.match.policyExpiryDate || record.policyExpiryDate,
                            requiredCoverage: dup.match.requiredCoverage || record.requiredCoverage,
                            estimatedPremium: dup.match.estimatedPremium || record.estimatedPremium,
                            enquiryCount: (dup.match.enquiryCount || 1) + 1,
                            hasReEnquiry: true,
                            lastEnquiryAt: nowIso,
                            updatedAt: nowIso,
                            enquiryHistory: (dup.match.enquiryHistory || []).concat([{
                                receivedAt: nowIso,
                                source: record.leadSource,
                                insuranceType: record.insuranceType,
                                matchedOn: dup.matchedOn,
                                remarks: record.remarks || 'Duplicate enquiry merged.'
                            }])
                        });
                        var mRes = await saveDoc('insuranceLeads', merged.docId, merged, { isEdit: true });
                        if (!mRes.ok) { errBox.textContent = 'Save error: ' + mRes.error; errBox.style.display = 'block'; return; }
                        var savedMerged = mRes.record ? Object.assign({}, merged, mRes.record, { docId: mRes.docId || merged.docId }) : merged;
                        var idx = state.leads.findIndex(function (x) { return x.docId === savedMerged.docId || x.docId === merged.docId; });
                        if (idx !== -1) state.leads[idx] = savedMerged;
                        persistLocal();
                        closeModalById('insLeadModal');
                        toast('Duplicate detected (' + dup.matchedOn.join(', ') + ') — existing lead history updated!', 'warn');
                        renderModule();
                        updateBadgesAndPayout();
                        return;
                    }
                    record.statusHistory.push({ fromStatus: null, toStatus: record.status, changedAt: nowIso, remarks: 'Lead created.' });
                } else if (l.status !== record.status) {
                    record.statusHistory.push({ fromStatus: l.status, toStatus: record.status, changedAt: nowIso, remarks: 'Lead updated.' });
                }

                saveBtn.disabled = true;
                var res = await saveDoc('insuranceLeads', record.docId, record, { isEdit: isEdit });
                saveBtn.disabled = false;
                if (!res.ok) { errBox.textContent = 'Save error: ' + res.error; errBox.style.display = 'block'; return; }
                var savedLead = res.record ? Object.assign({}, record, res.record, { docId: res.docId || record.docId }) : record;
                if (isEdit) {
                    var pos = state.leads.findIndex(function (x) { return x.docId === record.docId || x.docId === savedLead.docId; });
                    if (pos !== -1) state.leads[pos] = savedLead;
                } else if (res.deduplicated) {
                    var dPos = state.leads.findIndex(function (x) { return x.docId === savedLead.docId; });
                    if (dPos !== -1) state.leads[dPos] = savedLead;
                    else state.leads.unshift(savedLead);
                } else {
                    state.leads.unshift(savedLead);
                }
                persistLocal();
                closeModalById('insLeadModal');
                toast(isEdit ? 'Insurance lead updated.' : (res.deduplicated ? 'Duplicate lead merged in cloud!' : 'Insurance lead created.'));
                renderModule();
                updateBadgesAndPayout();
            }
        }, isEdit ? '💾 Update Lead' : '➕ Create Lead');

        openModal(
            'insLeadModal',
            isEdit ? 'Edit Insurance Lead — ' + (l.customerName || '') : 'New Insurance Lead',
            body,
            [
                el('button', { type: 'button', className: 'btn-action', onclick: function () { closeModalById('insLeadModal'); } }, 'Cancel'),
                saveBtn
            ],
            740
        );
    }

    function openDeleteConfirm(title, desc, onConfirm) {
        var body = el('div');
        var errBox = el('div', { style: 'display:none;color:#fca5a5;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.4);padding:8px 10px;border-radius:6px;font-size:0.8rem;margin-top:8px;' });
        body.appendChild(el('p', { style: 'margin:0;font-size:0.88rem;color:#e5e7eb;' }, desc));
        body.appendChild(errBox);
        var confirmBtn = el('button', {
            type: 'button',
            className: 'btn-action',
            style: 'background:#ef4444;color:#fff;font-weight:800;',
            onclick: async function () {
                confirmBtn.disabled = true;
                var err = await onConfirm();
                confirmBtn.disabled = false;
                if (err) { errBox.textContent = err; errBox.style.display = 'block'; return; }
                closeModalById('insDeleteModal');
            }
        }, '🗑️ Delete Permanently');
        openModal('insDeleteModal', title, body, [
            el('button', { type: 'button', className: 'btn-action', onclick: function () { closeModalById('insDeleteModal'); } }, 'Cancel'),
            confirmBtn
        ], 460);
    }

    function openLeadHistoryModal(lead) {
        var body = el('div');
        body.appendChild(el('div', { style: 'font-size:0.82rem;color:#cbd5e1;margin-bottom:8px;' },
            (lead.customerName || '') + ' • ' + (lead.mobile || '') + ' • Total Enquiries: ' + (lead.enquiryCount || 1)));
        var list = el('div', { style: 'display:flex;flex-direction:column;gap:8px;' });
        var hist = Array.isArray(lead.enquiryHistory) ? lead.enquiryHistory : [];
        if (!hist.length) {
            list.appendChild(el('div', { className: 'haf-empty-state' }, 'Original enquiry on ' + (lead.enquiryAt || lead.enquiryDate || '—') + ' (Source: ' + (lead.leadSource || 'Manual') + '). No duplicate re-enquiries recorded.'));
        } else {
            hist.slice().reverse().forEach(function (h) {
                var card = el('div', { style: 'background:#101624;border:1px solid var(--card-border);border-radius:8px;padding:8px 10px;font-size:0.78rem;' });
                card.appendChild(el('div', { style: 'color:#7dd3fc;font-weight:700;' }, (h.source || 'Website') + ' • ' + String(h.receivedAt || '').slice(0, 19).replace('T', ' ')));
                if (h.matchedOn && h.matchedOn.length) card.appendChild(el('div', { style: 'color:#c084fc;font-size:0.72rem;' }, 'Matched on: ' + h.matchedOn.join(', ')));
                if (h.remarks) card.appendChild(el('div', { style: 'color:#e2e8f0;margin-top:3px;' }, h.remarks));
                list.appendChild(card);
            });
        }
        body.appendChild(list);
        openModal('insHistoryModal', 'Enquiry History — ' + (lead.customerName || ''), body, [
            el('button', { type: 'button', className: 'btn-action', onclick: function () { closeModalById('insHistoryModal'); } }, 'Close')
        ], 560);
    }

    /* ---------------- Policy Modal (with Auto Commission & Document Upload) ---------------- */
    function openPolicyModal(opts) {
        opts = opts || {};
        if (!canCreateEdit()) { toast('Aapke role ko Policy create/edit permission nahi hai.', 'error'); return; }
        var p = opts.policy || {};
        var fromLead = opts.fromLead || null;
        var isRenew = Boolean(opts.isRenew);
        var isEdit = Boolean(p.docId && !isRenew);

        var baseStart = isRenew ? todayStr() : (p.policyStartDate || todayStr());
        var nextYear = (function () {
            var dt = new Date(baseStart + 'T00:00:00Z');
            dt.setUTCFullYear(dt.getUTCFullYear() + 1);
            dt.setUTCDate(dt.getUTCDate() - 1);
            return dt.toISOString().slice(0, 10);
        })();

        var body = el('div');
        var errBox = el('div', { style: 'display:none;color:#fca5a5;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.4);padding:8px 10px;border-radius:6px;font-size:0.8rem;margin-bottom:10px;' });
        body.appendChild(errBox);

        var grid = el('div', { className: 'haf-ins-form-grid' });
        var fCust = el('input', { className: 'haf-input', type: 'text', value: p.customerName || (fromLead && fromLead.customerName) || '', placeholder: 'Customer Name' });
        var fMob = el('input', { className: 'haf-input', type: 'tel', value: p.mobile || (fromLead && fromLead.mobile) || '', placeholder: '10-digit Mobile' });
        var fEmail = el('input', { className: 'haf-input', type: 'email', value: p.email || (fromLead && fromLead.email) || '', placeholder: 'Email (optional)' });
        var fComp = el('input', { className: 'haf-input', type: 'text', value: p.insuranceCompany || (fromLead && fromLead.previousInsuranceCompany) || '', placeholder: 'e.g. HDFC ERGO / ICICI Lombard' });
        var fProd = el('select', { className: 'haf-input' });
        var initProd = p.insuranceProduct || (fromLead && fromLead.insuranceType) || 'Car Insurance';
        allProducts().forEach(function (pr) { fProd.appendChild(el('option', { value: pr, selected: pr === initProd }, pr)); });

        var fPolNo = el('input', { className: 'haf-input', type: 'text', value: isRenew ? '' : (p.policyNumber || ''), placeholder: isRenew ? 'New Renewal Policy Number' : 'Policy Number *' });
        var fStart = el('input', { className: 'haf-input', type: 'date', value: baseStart });
        var fEnd = el('input', { className: 'haf-input', type: 'date', value: isRenew ? nextYear : (p.policyExpiryDate || nextYear) });
        var fSum = el('input', { className: 'haf-input', type: 'number', min: '0', value: p.sumInsured || (fromLead && fromLead.requiredCoverage) || '', placeholder: 'Sum Insured / IDV (₹)' });
        var fPrem = el('input', { className: 'haf-input', type: 'number', min: '0', value: p.premiumAmount || (fromLead && fromLead.estimatedPremium) || '', placeholder: 'Premium Amount (₹)' });
        var fCommPct = el('input', { className: 'haf-input', type: 'number', step: '0.01', min: '0', max: '100', value: p.commissionPct !== undefined ? p.commissionPct : '', placeholder: 'Auto from rule if blank' });
        var fCommAmt = el('input', { className: 'haf-input', type: 'number', min: '0', value: p.commissionAmount !== undefined && !isRenew ? p.commissionAmount : '', placeholder: 'Auto-calculated' });
        var fDealerSh = el('input', { className: 'haf-input', type: 'number', min: '0', value: p.dealerAgentShare !== undefined && !isRenew ? p.dealerAgentShare : '', placeholder: 'Dealer/Agent Share (₹)' });
        var fEmpSh = el('input', { className: 'haf-input', type: 'number', min: '0', value: p.employeeShare !== undefined && !isRenew ? p.employeeShare : '', placeholder: 'Employee Share (₹)' });
        var fOtherDed = el('input', { className: 'haf-input', type: 'number', min: '0', value: p.otherDeductions !== undefined && !isRenew ? p.otherDeductions : '', placeholder: 'Other Deductions (₹)' });
        var fPaidAmt = el('input', { className: 'haf-input', type: 'number', min: '0', value: p.paidAmount !== undefined && !isRenew ? p.paidAmount : '', placeholder: 'Paid Amount (₹)' });
        var fEmp = el('input', { className: 'haf-input', type: 'text', value: p.assignedEmployeeName || (fromLead && fromLead.assignedEmployeeName) || '', placeholder: 'Employee / Agent Name' });
        var fPayStat = el('select', { className: 'haf-input' });
        PAYMENT_STATUSES.forEach(function (s) { fPayStat.appendChild(el('option', { value: s, selected: (isRenew ? 'Pending' : (p.paymentStatus || 'Paid')) === s }, s)); });
        var fPolStat = el('select', { className: 'haf-input' });
        POLICY_STATUSES.forEach(function (s) { fPolStat.appendChild(el('option', { value: s, selected: (isRenew ? 'Active' : (p.policyStatus || 'Active')) === s }, s)); });
        var fPayoutStat = el('select', { className: 'haf-input' });
        PAYOUT_STATUSES.forEach(function (s) { fPayoutStat.appendChild(el('option', { value: s, selected: (isRenew ? 'Pending' : (p.payoutStatus || 'Pending')) === s }, s)); });

        if (!canManageAdmin()) {
            [fDealerSh, fEmpSh, fOtherDed, fPaidAmt, fPayoutStat].forEach(function (inp) { inp.disabled = true; });
        }

        grid.appendChild(makeField('Customer Name *', fCust));
        grid.appendChild(makeField('Mobile Number *', fMob));
        grid.appendChild(makeField('Email', fEmail));
        grid.appendChild(makeField('Insurance Company *', fComp));
        grid.appendChild(makeField('Insurance Product *', fProd));
        grid.appendChild(makeField('Policy Number *', fPolNo));
        grid.appendChild(makeField('Policy Start Date', fStart));
        grid.appendChild(makeField('Policy Expiry Date', fEnd));
        grid.appendChild(makeField('Sum Insured / IDV (₹)', fSum));
        grid.appendChild(makeField('Premium Amount (₹) *', fPrem));
        grid.appendChild(makeField('Commission %', fCommPct));
        grid.appendChild(makeField('Commission Amount (₹)', fCommAmt));
        grid.appendChild(makeField('Dealer / Agent Share (₹)', fDealerSh));
        grid.appendChild(makeField('Employee Share (₹)', fEmpSh));
        grid.appendChild(makeField('Other Deductions (₹)', fOtherDed));
        grid.appendChild(makeField('Paid Amount (₹)', fPaidAmt));
        grid.appendChild(makeField('Employee / Agent', fEmp));
        grid.appendChild(makeField('Payment Status', fPayStat));
        grid.appendChild(makeField('Policy Status', fPolStat));
        grid.appendChild(makeField('Commission Payout Status', fPayoutStat));
        body.appendChild(grid);

        var previewBox = el('div', { className: 'haf-hl-comm-preview', style: 'border-color:rgba(56,189,248,0.45);background:rgba(56,189,248,0.08);color:#7dd3fc;' });
        function refreshPreview() {
            var calc = calcCommission({
                insuranceCompany: fComp.value,
                insuranceProduct: fProd.value,
                premiumAmount: fPrem.value,
                commissionPct: fCommPct.value,
                commissionAmount: fCommAmt.value,
                dealerAgentShare: fDealerSh.value,
                employeeShare: fEmpSh.value,
                otherDeductions: fOtherDed.value,
                paidAmount: fPaidAmt.value,
                payoutStatus: fPayoutStat.value
            });
            previewBox.textContent = 'Commission Preview: Gross ' + formatINR(calc.grossCommission) +
                ' (' + calc.commissionPct + '%)  |  Deductions ' + formatINR(calc.dealerAgentShare + calc.employeeShare + calc.otherDeductions) +
                '  |  Net Heritage ' + formatINR(calc.netHeritageCommission) +
                '  |  Pending ' + formatINR(calc.pendingPayout);
        }
        [fComp, fProd, fPrem, fCommPct, fCommAmt, fDealerSh, fEmpSh, fOtherDed, fPaidAmt, fPayoutStat].forEach(function (inp) {
            inp.addEventListener('input', refreshPreview);
            inp.addEventListener('change', refreshPreview);
        });
        refreshPreview();
        body.appendChild(previewBox);

        // Policy Document Upload (Firebase Storage matching existing rules + local metadata fallback)
        var existingDocs = isRenew ? [] : (Array.isArray(p.documents) ? p.documents.slice() : []);
        var docBox = el('div', { style: 'margin-top:10px;padding:10px;border:1px dashed rgba(56,189,248,0.4);border-radius:8px;' });
        docBox.appendChild(el('div', { style: 'font-size:0.78rem;color:#7dd3fc;font-weight:700;margin-bottom:6px;' }, '📄 Policy Document Upload (PDF / JPG / PNG, max 15 MB)'));
        var fileInput = el('input', { type: 'file', accept: '.pdf,.jpg,.jpeg,.png,.webp', style: 'font-size:0.78rem;color:#e2e8f0;' });
        var docStatus = el('div', { style: 'font-size:0.74rem;color:var(--text-muted);margin-top:4px;' },
            existingDocs.length ? existingDocs.length + ' document(s) attached: ' + existingDocs.map(function (d) { return d.name; }).join(', ') : 'No policy PDF uploaded yet.');
        docBox.appendChild(fileInput);
        docBox.appendChild(docStatus);
        body.appendChild(docBox);

        var saveBtn = el('button', {
            type: 'button',
            className: 'btn-action',
            style: 'background:#38bdf8;color:#082f49;font-weight:800;',
            onclick: async function () {
                errBox.style.display = 'none';
                var cust = cleanStr(fCust.value, 140);
                var mob = cleanMobile(fMob.value);
                var comp = cleanStr(fComp.value, 120);
                var polNo = normPolicyNo(fPolNo.value);
                if (!cust || !/^[6-9]\d{9}$/.test(mob) || !comp || !polNo) {
                    errBox.textContent = 'Customer Name, valid 10-digit Mobile, Insurance Company, and Policy Number are required.';
                    errBox.style.display = 'block';
                    return;
                }
                var dup = findDuplicatePolicyLocal(polNo, comp, isEdit ? p.docId : '');
                if (dup) {
                    errBox.textContent = 'Duplicate policy prevented: Policy ' + polNo + ' (' + comp + ') already exists for ' + (dup.customerName || 'customer') + '.';
                    errBox.style.display = 'block';
                    return;
                }

                var nowIso = new Date().toISOString();
                var tenantId = getTenantId();
                var tenantSlug = toTenantSlug(tenantId);
                var policyDocId = isEdit ? p.docId : (tenantSlug + '_' + polNo.replace(/[^A-Z0-9_-]/g, '_'));

                // Handle optional document upload
                var docs = existingDocs.slice();
                if (fileInput.files && fileInput.files[0]) {
                    var file = fileInput.files[0];
                    if (file.size > 15 * 1024 * 1024) {
                        errBox.textContent = 'Policy document must be 15 MB or smaller.';
                        errBox.style.display = 'block';
                        return;
                    }
                    var safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
                    var docEntry = {
                        name: file.name,
                        contentType: file.type || 'application/octet-stream',
                        size: file.size,
                        uploadedAt: nowIso,
                        storageType: 'local-meta'
                    };
                    if (window.firebase && firebase.storage && firebase.auth && firebase.auth().currentUser) {
                        try {
                            docStatus.textContent = 'Uploading to Firebase Storage...';
                            var path = 'customer-documents/' + tenantSlug + '/insurance_' + policyDocId + '/' + Date.now() + '_' + safeName;
                            var ref = firebase.storage().ref().child(path);
                            await ref.put(file, { contentType: file.type || 'application/pdf' });
                            docEntry.url = await ref.getDownloadURL();
                            docEntry.path = path;
                            docEntry.storageType = 'cloud';
                        } catch (upErr) {
                            docEntry.note = 'Local reference only (' + (upErr.code || 'storage-unavailable') + ')';
                        }
                    }
                    docs.push(docEntry);
                }

                var calc = calcCommission({
                    insuranceCompany: comp,
                    insuranceProduct: fProd.value,
                    premiumAmount: fPrem.value,
                    commissionPct: fCommPct.value,
                    commissionAmount: fCommAmt.value,
                    dealerAgentShare: fDealerSh.value,
                    employeeShare: fEmpSh.value,
                    otherDeductions: fOtherDed.value,
                    paidAmount: fPaidAmt.value,
                    payoutStatus: fPayoutStat.value
                });

                var policyRecord = {
                    docId: policyDocId,
                    module: 'insurance',
                    recordType: 'insurance_policy',
                    tenantId: tenantId,
                    tenantSlug: tenantSlug,
                    leadId: p.leadId || (fromLead && fromLead.docId) || '',
                    customerName: cust,
                    mobile: mob,
                    email: cleanStr(fEmail.value, 160).toLowerCase(),
                    insuranceCompany: comp,
                    insuranceProduct: fProd.value,
                    policyNumber: polNo,
                    policyStartDate: cleanStr(fStart.value, 10) || todayStr(),
                    policyExpiryDate: cleanStr(fEnd.value, 10),
                    sumInsured: Math.max(0, Math.round(toNum(fSum.value))),
                    premiumAmount: calc.premiumAmount,
                    commissionPct: calc.commissionPct,
                    flatCommission: calc.flatCommission,
                    commissionAmount: calc.grossCommission,
                    dealerAgentShare: calc.dealerAgentShare,
                    employeeShare: calc.employeeShare,
                    otherDeductions: calc.otherDeductions,
                    netHeritageCommission: calc.netHeritageCommission,
                    paidAmount: calc.paidAmount,
                    pendingPayout: calc.pendingPayout,
                    payoutStatus: calc.payoutStatus,
                    assignedEmployeeName: cleanStr(fEmp.value, 120),
                    documents: docs,
                    paymentStatus: fPayStat.value,
                    policyStatus: fPolStat.value,
                    renewedFromPolicyId: isRenew ? (p.docId || '') : (p.renewedFromPolicyId || ''),
                    deleted: false,
                    createdAt: isEdit ? (p.createdAt || nowIso) : nowIso,
                    updatedAt: nowIso
                };
                policyRecord.policyStatus = computePolicyStatus(policyRecord);

                saveBtn.disabled = true;
                var res = await saveDoc('insurancePolicies', policyDocId, policyRecord, { isEdit: isEdit });
                saveBtn.disabled = false;
                if (!res.ok) { errBox.textContent = 'Save error: ' + res.error; errBox.style.display = 'block'; return; }
                var savedPolicy = res.record ? Object.assign({}, policyRecord, res.record, { docId: res.docId || policyDocId }) : policyRecord;

                if (isEdit) {
                    var idx = state.policies.findIndex(function (x) { return x.docId === policyDocId || x.docId === savedPolicy.docId; });
                    if (idx !== -1) state.policies[idx] = savedPolicy;
                } else {
                    state.policies.unshift(savedPolicy);
                }

                // Mark old policy as Renewed
                if (isRenew && p.docId) {
                    var oldIdx = state.policies.findIndex(function (x) { return x.docId === p.docId; });
                    if (oldIdx !== -1) {
                        state.policies[oldIdx] = Object.assign({}, state.policies[oldIdx], { policyStatus: 'Renewed', updatedAt: nowIso });
                        saveDoc('insurancePolicies', p.docId, state.policies[oldIdx], { isEdit: true });
                    }
                }
                // Update source lead status to Policy Issued
                if (fromLead && fromLead.docId) {
                    var lIdx = state.leads.findIndex(function (x) { return x.docId === fromLead.docId; });
                    if (lIdx !== -1) {
                        state.leads[lIdx] = Object.assign({}, state.leads[lIdx], { status: 'Policy Issued', linkedPolicyId: savedPolicy.docId || policyDocId, updatedAt: nowIso });
                        saveDoc('insuranceLeads', fromLead.docId, state.leads[lIdx], { isEdit: true });
                    }
                }
                persistLocal();
                closeModalById('insPolicyModal');
                toast(isRenew ? 'Policy renewed successfully!' : (isEdit ? 'Policy updated.' : 'Insurance policy issued!'));
                renderModule();
                updateBadgesAndPayout();
            }
        }, isRenew ? '🔄 Save Renewal' : (isEdit ? '💾 Update Policy' : '🛡️ Issue Policy'));

        openModal(
            'insPolicyModal',
            isRenew ? 'Renew Policy — ' + (p.policyNumber || '') : (isEdit ? 'Edit Policy — ' + (p.policyNumber || '') : 'Issue New Insurance Policy'),
            body,
            [
                el('button', { type: 'button', className: 'btn-action', onclick: function () { closeModalById('insPolicyModal'); } }, 'Cancel'),
                saveBtn
            ],
            760
        );
    }

    /* ---------------- Reports Engine (All 7 Reports) ---------------- */
    function buildReportData(reportType) {
        var today = todayStr();
        var sLeads = state.leads.filter(function (l) {
            return !l.deleted && matchesFilters(l.enquiryDate || l.createdAt, l.assignedEmployeeName, l.insuranceType);
        });
        var sPols = state.policies.filter(function (p) {
            return !p.deleted && matchesFilters(p.policyStartDate || p.createdAt, p.assignedEmployeeName, p.insuranceProduct);
        });

        if (reportType === 'leads') {
            return {
                title: 'Insurance Lead Report',
                headers: ['Enquiry Date', 'Customer', 'Mobile', 'Email', 'Insurance Type', 'Prev. Policy', 'Expiry', 'Est. Premium', 'Source', 'Employee', 'Follow-up', 'Status'],
                rows: sLeads.map(function (l) { return [l.enquiryDate || '', l.customerName || '', l.mobile || '', l.email || '', l.insuranceType || '', l.existingPolicyNumber || '', l.policyExpiryDate || '', l.estimatedPremium || 0, l.leadSource || '', l.assignedEmployeeName || 'Unassigned', l.followUpDate || '', l.status || 'New']; })
            };
        }
        if (reportType === 'policies') {
            return {
                title: 'Policy Issued Report',
                headers: ['Policy No.', 'Customer', 'Mobile', 'Company', 'Product', 'Start Date', 'Expiry Date', 'Premium', 'Comm %', 'Comm Amt', 'Employee', 'Payment', 'Status'],
                rows: sPols.map(function (p) {
                    var c = calcCommission(p);
                    return [p.policyNumber || '', p.customerName || '', p.mobile || '', p.insuranceCompany || '', p.insuranceProduct || '', p.policyStartDate || '', p.policyExpiryDate || '', c.premiumAmount, c.commissionPct, c.grossCommission, p.assignedEmployeeName || 'Unassigned', p.paymentStatus || 'Pending', computePolicyStatus(p)];
                })
            };
        }
        if (reportType === 'company') {
            var cmap = {};
            sPols.forEach(function (p) {
                if (p.policyStatus === 'Cancelled') return;
                var c = calcCommission(p);
                var k = p.insuranceCompany || 'Unknown';
                var r = cmap[k] || { company: k, policies: 0, premium: 0, gross: 0, net: 0, paid: 0, pending: 0 };
                r.policies++; r.premium += c.premiumAmount; r.gross += c.grossCommission; r.net += c.netHeritageCommission; r.paid += c.paidAmount; r.pending += c.pendingPayout;
                cmap[k] = r;
            });
            return {
                title: 'Insurance Company Wise Report',
                headers: ['Insurance Company', 'Policies', 'Total Premium', 'Gross Comm', 'Net Comm', 'Paid', 'Pending'],
                rows: Object.keys(cmap).map(function (k) { var r = cmap[k]; return [r.company, r.policies, r.premium, r.gross, r.net, r.paid, r.pending]; })
            };
        }
        if (reportType === 'product') {
            var pmap = {};
            sLeads.forEach(function (l) {
                var k = l.insuranceType || 'Other Insurance';
                pmap[k] = pmap[k] || { product: k, leads: 0, policies: 0, premium: 0, gross: 0 };
                pmap[k].leads++;
            });
            sPols.forEach(function (p) {
                if (p.policyStatus === 'Cancelled') return;
                var c = calcCommission(p);
                var k = p.insuranceProduct || 'Other Insurance';
                pmap[k] = pmap[k] || { product: k, leads: 0, policies: 0, premium: 0, gross: 0 };
                pmap[k].policies++; pmap[k].premium += c.premiumAmount; pmap[k].gross += c.grossCommission;
            });
            return {
                title: 'Product Wise Report',
                headers: ['Insurance Product', 'Total Leads', 'Policies Issued', 'Total Premium', 'Gross Commission'],
                rows: Object.keys(pmap).map(function (k) { var r = pmap[k]; return [r.product, r.leads, r.policies, r.premium, r.gross]; })
            };
        }
        if (reportType === 'employee') {
            var emap = {};
            sLeads.forEach(function (l) {
                var k = l.assignedEmployeeName || 'Unassigned';
                emap[k] = emap[k] || { emp: k, leads: 0, policies: 0, premium: 0, comm: 0 };
                emap[k].leads++;
            });
            sPols.forEach(function (p) {
                if (p.policyStatus === 'Cancelled') return;
                var c = calcCommission(p);
                var k = p.assignedEmployeeName || 'Unassigned';
                emap[k] = emap[k] || { emp: k, leads: 0, policies: 0, premium: 0, comm: 0 };
                emap[k].policies++; emap[k].premium += c.premiumAmount; emap[k].comm += c.grossCommission;
            });
            return {
                title: 'Employee Performance Report',
                headers: ['Employee / Agent', 'Leads', 'Policies', 'Conversion %', 'Total Premium', 'Gross Commission'],
                rows: Object.keys(emap).map(function (k) {
                    var r = emap[k];
                    return [r.emp, r.leads, r.policies, r.leads > 0 ? ((r.policies / r.leads) * 100).toFixed(1) + '%' : '0%', r.premium, r.comm];
                })
            };
        }
        if (reportType === 'commission') {
            return {
                title: 'Commission Report',
                headers: ['Policy No.', 'Customer', 'Company', 'Product', 'Premium', 'Comm %', 'Gross Comm', 'Dealer/Agent', 'Employee', 'Other Ded.', 'Net Heritage', 'Paid', 'Pending', 'Payout Status'],
                rows: sPols.filter(function (p) { return p.policyStatus !== 'Cancelled'; }).map(function (p) {
                    var c = calcCommission(p);
                    return [p.policyNumber || '', p.customerName || '', p.insuranceCompany || '', p.insuranceProduct || '', c.premiumAmount, c.commissionPct, c.grossCommission, c.dealerAgentShare, c.employeeShare, c.otherDeductions, c.netHeritageCommission, c.paidAmount, c.pendingPayout, c.payoutStatus];
                })
            };
        }
        // renewals
        var renewals = state.policies.filter(function (p) {
            if (!p || p.deleted || p.policyStatus === 'Cancelled' || p.policyStatus === 'Renewed') return false;
            var d = daysUntil(p.policyExpiryDate);
            return d !== null && d <= 60;
        }).sort(function (a, b) { return String(a.policyExpiryDate || '').localeCompare(String(b.policyExpiryDate || '')); });
        return {
            title: 'Renewal Due Report (60 Days & Overdue)',
            headers: ['Expiry Date', 'Days Left', 'Policy No.', 'Customer', 'Mobile', 'Company', 'Product', 'Last Premium', 'Employee', 'Status'],
            rows: renewals.map(function (p) {
                return [p.policyExpiryDate || '', daysUntil(p.policyExpiryDate), p.policyNumber || '', p.customerName || '', p.mobile || '', p.insuranceCompany || '', p.insuranceProduct || '', p.premiumAmount || 0, p.assignedEmployeeName || 'Unassigned', computePolicyStatus(p)];
            })
        };
    }

    /* ---------------- Website Enquiry Submission Helper (with Retry Queue) ---------------- */
    async function submitWebsiteEnquiry(payload) {
        var classification = classifyEnquiry(payload || {});
        if (!classification.isInsurance) {
            return { ok: false, route: 'finance', error: 'Finance enquiry stays on existing finance workflow.' };
        }
        var apiUrl = typeof core().apiUrl === 'function' ? core().apiUrl('/api/webhooks/website-insurance-enquiry') : '/api/webhooks/website-insurance-enquiry';
        var idemKey = payload.idempotencyKey || uid('WEB');
        var body = Object.assign({}, payload, {
            formType: 'insurance',
            insuranceType: classification.insuranceType,
            leadSource: 'Website',
            tenantId: payload.tenantId || getTenantId(),
            idempotencyKey: idemKey,
            enquiryAt: payload.enquiryAt || new Date().toISOString()
        });

        var maxAttempts = 2;
        var lastErr = '';
        for (var attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                var resp = await fetch(apiUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': idemKey },
                    body: JSON.stringify(body)
                });
                var data = await resp.json().catch(function () { return {}; });
                if (resp.ok || resp.status === 202) {
                    // Sync into current view when in preview mode without service account
                    if (data.previewMode && data.lead) {
                        var dup = findDuplicateLead(data.lead);
                        if (dup && dup.match) {
                            var nowIso = new Date().toISOString();
                            var merged = Object.assign({}, dup.match, {
                                enquiryCount: (dup.match.enquiryCount || 1) + 1,
                                hasReEnquiry: true,
                                lastEnquiryAt: nowIso,
                                updatedAt: nowIso,
                                enquiryHistory: (dup.match.enquiryHistory || []).concat([{
                                    receivedAt: nowIso,
                                    source: 'Website',
                                    insuranceType: data.lead.insuranceType,
                                    matchedOn: dup.matchedOn,
                                    remarks: data.lead.remarks || 'Website repeat enquiry'
                                }])
                            });
                            var idx = state.leads.findIndex(function (x) { return x.docId === merged.docId; });
                            if (idx !== -1) state.leads[idx] = merged;
                            await saveDoc('insuranceLeads', merged.docId, merged);
                            persistLocal();
                            updateBadgesAndPayout();
                            if (isInsuranceTabActive()) renderModule();
                            return { ok: true, deduplicated: true, matchedOn: dup.matchedOn, leadId: merged.docId, previewMode: true };
                        }
                        var newLead = Object.assign({}, data.lead, { docId: data.leadId || (toTenantSlug(getTenantId()) + '_' + uid('INSL')) });
                        state.leads.unshift(newLead);
                        await saveDoc('insuranceLeads', newLead.docId, newLead);
                        persistLocal();
                        updateBadgesAndPayout();
                        if (isInsuranceTabActive()) renderModule();
                        return { ok: true, deduplicated: false, leadId: newLead.docId, previewMode: true };
                    }
                    await syncFromFirestore();
                    return data;
                }
                if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
                    return { ok: false, status: resp.status, error: data.error || 'Request rejected' };
                }
                lastErr = data.error || ('HTTP ' + resp.status);
            } catch (err) {
                lastErr = err && err.message ? err.message : 'Network error';
            }
            if (attempt < maxAttempts) {
                await new Promise(function (r) { setTimeout(r, 400 * attempt); });
            }
        }
        state.retryQueue.push({ queueId: uid('RQ'), payload: body, error: lastErr, attempts: maxAttempts, queuedAt: new Date().toISOString() });
        persistLocal();
        return { ok: false, queued: true, error: lastErr };
    }

    async function flushLocalRetryQueue() {
        if (!state.retryQueue.length) { toast('Retry queue is empty.'); return; }
        var remaining = [];
        var sent = 0;
        for (var i = 0; i < state.retryQueue.length; i++) {
            var item = state.retryQueue[i];
            var res = await submitWebsiteEnquiry(item.payload);
            if (res && res.ok) sent++;
            else remaining.push(Object.assign({}, item, { attempts: (item.attempts || 1) + 1 }));
        }
        state.retryQueue = remaining;
        persistLocal();
        toast('Retried: ' + sent + ' sent, ' + remaining.length + ' remaining.');
        if (isInsuranceTabActive()) renderModule();
    }

    /* ---------------- Render Insurance Payout Breakdown inside #view-payoutdesk ---------------- */
    function populateRuleProductSelect() {
        var sel = document.getElementById('insRuleProduct');
        if (!sel) return;
        var prev = sel.value;
        sel.textContent = '';
        sel.appendChild(el('option', { value: 'All' }, 'All Insurance Products'));
        allProducts().forEach(function (p) { sel.appendChild(el('option', { value: p }, p)); });
        if (prev) sel.value = prev;
    }

    function renderInsurancePayoutBreakdown() {
        var sec = document.getElementById('insPayoutBreakdownSection');
        if (!sec) return;
        populateRuleProductSelect();

        var monthVal = (document.getElementById('payoutMonthFilter') && document.getElementById('payoutMonthFilter').value) || '';
        var scopedPolicies = state.policies.filter(function (p) {
            if (!p || p.deleted || p.policyStatus === 'Cancelled') return false;
            if (monthVal && String(p.policyStartDate || p.createdAt || '').indexOf(monthVal) !== 0) return false;
            return true;
        });

        var totals = { premium: 0, gross: 0, dealer: 0, emp: 0, other: 0, net: 0, paid: 0, pending: 0 };
        scopedPolicies.forEach(function (p) {
            var c = calcCommission(p);
            totals.premium += c.premiumAmount;
            totals.gross += c.grossCommission;
            totals.dealer += c.dealerAgentShare;
            totals.emp += c.employeeShare;
            totals.other += c.otherDeductions;
            totals.net += c.netHeritageCommission;
            totals.paid += c.paidAmount;
            totals.pending += c.pendingPayout;
        });

        var setTxt = function (id, v) { var n = document.getElementById(id); if (n) n.textContent = formatINR(v); };
        setTxt('ins-pay-premium', totals.premium);
        setTxt('ins-pay-gross', totals.gross);
        setTxt('ins-pay-dealer', totals.dealer);
        setTxt('ins-pay-emp', totals.emp);
        setTxt('ins-pay-other', totals.other);
        setTxt('ins-pay-net', totals.net);
        setTxt('ins-pay-paid', totals.paid);
        setTxt('ins-pay-pending', totals.pending);

        // Policies Payout sub-table
        var wrap = document.getElementById('insPayoutPoliciesWrap');
        if (wrap) {
            wrap.textContent = '';
            if (scopedPolicies.length) {
                var tbl = el('table');
                var thead = el('thead');
                var htr = el('tr');
                ['Policy No.', 'Customer', 'Company', 'Product', 'Premium', 'Gross Comm', 'Net Heritage', 'Paid', 'Pending', 'Status', 'Action'].forEach(function (h) {
                    htr.appendChild(el('th', null, h));
                });
                thead.appendChild(htr);
                tbl.appendChild(thead);
                var tbody = el('tbody');
                scopedPolicies.forEach(function (p) {
                    var c = calcCommission(p);
                    var tr = el('tr');
                    tr.appendChild(el('td', null, p.policyNumber || ''));
                    tr.appendChild(el('td', null, p.customerName || ''));
                    tr.appendChild(el('td', null, p.insuranceCompany || ''));
                    tr.appendChild(el('td', null, p.insuranceProduct || ''));
                    tr.appendChild(el('td', null, formatINR(c.premiumAmount)));
                    tr.appendChild(el('td', { style: 'color:var(--primary);font-weight:700;' }, formatINR(c.grossCommission)));
                    tr.appendChild(el('td', { style: 'color:#4ade80;font-weight:700;' }, formatINR(c.netHeritageCommission)));
                    tr.appendChild(el('td', { style: 'color:#38bdf8;' }, formatINR(c.paidAmount)));
                    tr.appendChild(el('td', { style: 'color:#c084fc;' }, formatINR(c.pendingPayout)));
                    tr.appendChild(el('td', null, c.payoutStatus));
                    var actTd = el('td');
                    if (canManageAdmin()) {
                        actTd.appendChild(el('button', {
                            type: 'button',
                            className: 'btn-quick',
                            onclick: function () { openPolicyModal({ policy: p }); }
                        }, 'Edit Payout'));
                    } else {
                        actTd.textContent = 'View Only';
                    }
                    tr.appendChild(actTd);
                    tbody.appendChild(tr);
                });
                tbl.appendChild(tbody);
                wrap.appendChild(tbl);
            }
        }

        // Commission Rules table
        var rForm = document.getElementById('insCommissionRulesForm');
        if (rForm) rForm.style.display = canManageAdmin() ? 'grid' : 'none';
        var rBody = document.getElementById('insCommissionRulesBody');
        if (rBody) {
            rBody.textContent = '';
            if (!state.rules.length) {
                var emptyTr = el('tr');
                emptyTr.appendChild(el('td', { colspan: '8', style: 'text-align:center;color:var(--text-muted);padding:10px;' }, 'No Insurance commission rules configured yet.'));
                rBody.appendChild(emptyTr);
            } else {
                state.rules.forEach(function (r) {
                    var tr = el('tr');
                    tr.appendChild(el('td', null, r.insuranceCompany || 'All'));
                    tr.appendChild(el('td', null, r.insuranceProduct || 'All'));
                    tr.appendChild(el('td', null, (r.commissionPct || 0) + '%'));
                    tr.appendChild(el('td', null, formatINR(r.flatCommission || 0)));
                    tr.appendChild(el('td', null, formatINR(r.dealerAgentShare || 0)));
                    tr.appendChild(el('td', null, formatINR(r.employeeShare || 0)));
                    tr.appendChild(el('td', null, formatINR(r.otherDeductions || 0)));
                    var tdAct = el('td');
                    if (canManageAdmin()) {
                        tdAct.appendChild(el('button', {
                            type: 'button',
                            className: 'btn-quick',
                            style: 'background:rgba(239,68,68,0.18);color:#fca5a5;',
                            onclick: async function () {
                                var delRes = await deleteDocHardOrSoft('insuranceCommissionRules', r.docId);
                                if (!delRes.ok) { toast('Rule delete failed: ' + delRes.error, 'error'); return; }
                                state.rules = state.rules.filter(function (x) { return x.docId !== r.docId; });
                                persistLocal();
                                renderInsurancePayoutBreakdown();
                                toast('Commission rule removed.');
                            }
                        }, 'Delete'));
                    }
                    tr.appendChild(tdAct);
                    rBody.appendChild(tr);
                });
            }
        }
    }

    function wireRuleSaveButton() {
        var btn = document.getElementById('insRuleSaveBtn');
        if (!btn || btn._hafWired) return;
        btn._hafWired = true;
        btn.addEventListener('click', async function () {
            if (!canManageAdmin()) { toast('Only Admin/Owner can edit commission rules.', 'error'); return; }
            var company = cleanStr(document.getElementById('insRuleCompany').value, 120);
            var product = cleanStr(document.getElementById('insRuleProduct').value, 80) || 'All';
            if (!company) { toast('Enter Insurance Company name.', 'warn'); return; }
            var tenantId = getTenantId();
            var tenantSlug = toTenantSlug(tenantId);
            var docId = (tenantSlug + '_' + company + '_' + product).toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 120);
            var rule = {
                docId: docId,
                module: 'insurance',
                tenantId: tenantId,
                tenantSlug: tenantSlug,
                insuranceCompany: company,
                insuranceProduct: product,
                commissionPct: Math.max(0, Math.min(100, toNum(document.getElementById('insRulePct').value))),
                flatCommission: Math.max(0, Math.round(toNum(document.getElementById('insRuleFlat').value))),
                dealerAgentShare: Math.max(0, Math.round(toNum(document.getElementById('insRuleDealer').value))),
                employeeShare: Math.max(0, Math.round(toNum(document.getElementById('insRuleEmployee').value))),
                otherDeductions: Math.max(0, Math.round(toNum(document.getElementById('insRuleOther').value))),
                updatedAt: new Date().toISOString()
            };
            var res = await saveDoc('insuranceCommissionRules', docId, rule);
            if (!res.ok) { toast('Rule save failed: ' + res.error, 'error'); return; }
            var idx = state.rules.findIndex(function (x) { return x.docId === docId; });
            if (idx !== -1) state.rules[idx] = rule;
            else state.rules.push(rule);
            persistLocal();
            ['insRuleCompany', 'insRulePct', 'insRuleFlat', 'insRuleDealer', 'insRuleEmployee', 'insRuleOther'].forEach(function (id) {
                var i = document.getElementById(id); if (i) i.value = '';
            });
            renderInsurancePayoutBreakdown();
            toast('Insurance commission rule saved for ' + company + ' (' + product + ').');
        });
    }

    function updateBadgesAndPayout() {
        var badge = document.getElementById('badge-insurance-count');
        if (badge) badge.textContent = String(state.leads.filter(function (l) { return !l.deleted; }).length);
        renderInsurancePayoutBreakdown();
        var tab = document.getElementById('tabInsurance');
        if (tab) {
            var hide = isMasterAdminWithoutTenant();
            tab.style.display = hide ? 'none' : '';
            if (hide) {
                var v = document.getElementById('view-insurance');
                if (v) v.style.setProperty('display', 'none', 'important');
            }
        }
    }

    /* ---------------- Main Insurance Tab Renderer ---------------- */
    function renderModule() {
        var root = document.getElementById('insuranceModuleRoot');
        if (!root) return;
        root.textContent = '';

        var shell = el('div', { className: 'haf-ins-shell' });

        // Header
        var header = el('div', { className: 'haf-ins-header' });
        var titleWrap = el('div');
        titleWrap.appendChild(el('div', { className: 'panel-title', style: 'color:#38bdf8;' }, '🛡️ Insurance Management Module'));
        titleWrap.appendChild(el('div', { style: 'color:var(--text-muted);font-size:0.78rem;margin-top:3px;' },
            'Independent Insurance workspace — isolated from Car Finance & Home Loan leads and payouts.'));
        header.appendChild(titleWrap);

        var actions = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' });
        if (canCreateEdit()) {
            actions.appendChild(el('button', {
                type: 'button', className: 'btn-action', style: 'background:#38bdf8;color:#082f49;font-weight:800;',
                onclick: function () { openLeadModal(null); }
            }, '➕ New Insurance Lead'));
            actions.appendChild(el('button', {
                type: 'button', className: 'btn-action', style: 'background:var(--primary);color:#111;font-weight:800;',
                onclick: function () { openPolicyModal({}); }
            }, '🛡️ Issue Policy'));
        }
        actions.appendChild(el('button', {
            type: 'button', className: 'btn-action',
            onclick: function () { syncFromFirestore(); toast('Insurance records refreshed.'); }
        }, '↻ Refresh'));
        header.appendChild(actions);
        shell.appendChild(header);

        if (state.syncBanner) {
            shell.appendChild(el('div', {
                style: 'padding:8px 12px;border-radius:8px;font-size:0.76rem;color:#fde68a;background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.35);'
            }, state.syncBanner));
        }

        // Shared Dashboard Filters
        var filterBar = el('div', { className: 'haf-ins-filter-bar' });
        var addFilter = function (label, input) {
            var wrap = el('div', { className: 'haf-ins-filter-field' });
            wrap.appendChild(el('label', null, label));
            wrap.appendChild(input);
            filterBar.appendChild(wrap);
        };
        var fFrom = el('input', { type: 'date', value: state.filters.fromDate });
        var fTo = el('input', { type: 'date', value: state.filters.toDate });
        var fMonth = el('input', { type: 'month', value: state.filters.month });
        var fYear = el('select');
        fYear.appendChild(el('option', { value: '' }, 'All Years'));
        ['2024', '2025', '2026', '2027'].forEach(function (y) { fYear.appendChild(el('option', { value: y, selected: state.filters.year === y }, y)); });
        var fEmp = el('select');
        fEmp.appendChild(el('option', { value: 'All' }, 'All Employees'));
        getEmployeesList().forEach(function (em) { fEmp.appendChild(el('option', { value: em, selected: state.filters.employee === em }, em)); });
        var fProd = el('select');
        fProd.appendChild(el('option', { value: 'All' }, 'All Products'));
        allProducts().forEach(function (pr) { fProd.appendChild(el('option', { value: pr, selected: state.filters.product === pr }, pr)); });

        var bindF = function (node, key) {
            node.addEventListener('change', function () { state.filters[key] = node.value; state.leadsPage = 1; state.policiesPage = 1; renderModule(); });
        };
        bindF(fFrom, 'fromDate'); bindF(fTo, 'toDate'); bindF(fMonth, 'month'); bindF(fYear, 'year'); bindF(fEmp, 'employee'); bindF(fProd, 'product');

        addFilter('From Date', fFrom);
        addFilter('To Date', fTo);
        addFilter('Month', fMonth);
        addFilter('Year', fYear);
        addFilter('Employee', fEmp);
        addFilter('Product', fProd);
        filterBar.appendChild(el('button', {
            type: 'button', className: 'btn-action', style: 'padding:6px 12px;',
            onclick: function () {
                state.filters = { fromDate: '', toDate: '', month: '', year: '', employee: 'All', product: 'All' };
                state.leadsSearch = ''; state.leadsStatusFilter = 'All'; state.leadsSourceFilter = 'All';
                state.policiesSearch = ''; state.policiesStatusFilter = 'All'; state.policiesRenewalFilter = 'All';
                state.leadsPage = 1; state.policiesPage = 1;
                renderModule();
            }
        }, 'Reset'));
        shell.appendChild(filterBar);

        // 9 Dashboard Metric Cards
        var today = todayStr();
        var sLeads = state.leads.filter(function (l) { return !l.deleted && matchesFilters(l.enquiryDate || l.createdAt, l.assignedEmployeeName, l.insuranceType); });
        var sPols = state.policies.filter(function (p) { return !p.deleted && p.policyStatus !== 'Cancelled' && matchesFilters(p.policyStartDate || p.createdAt, p.assignedEmployeeName, p.insuranceProduct); });
        var closedSet = { 'Policy Issued': 1, 'Rejected': 1, 'Not Interested': 1 };
        var kpis = {
            totalLeads: sLeads.length,
            newLeads: sLeads.filter(function (l) { return l.status === 'New'; }).length,
            followupsDue: sLeads.filter(function (l) { return !closedSet[l.status] && l.followUpDate && l.followUpDate <= today; }).length,
            quotationsShared: sLeads.filter(function (l) { return l.status === 'Quotation Shared'; }).length,
            paymentPending: sLeads.filter(function (l) { return l.status === 'Payment Pending'; }).length,
            policiesIssued: sPols.length || sLeads.filter(function (l) { return l.status === 'Policy Issued'; }).length,
            rejectedLeads: sLeads.filter(function (l) { return l.status === 'Rejected'; }).length,
            totalPremium: sPols.reduce(function (s, p) { return s + calcCommission(p).premiumAmount; }, 0),
            totalComm: sPols.reduce(function (s, p) { return s + calcCommission(p).grossCommission; }, 0)
        };
        var kpiGrid = el('div', { className: 'haf-ins-kpi-grid' });
        [
            ['Total Insurance Leads', kpis.totalLeads, 'blue'],
            ['New Leads', kpis.newLeads, 'blue'],
            ['Follow-ups Due', kpis.followupsDue, 'amber'],
            ['Quotations Shared', kpis.quotationsShared, 'purple'],
            ['Payment Pending', kpis.paymentPending, 'amber'],
            ['Policies Issued', kpis.policiesIssued, 'green'],
            ['Rejected Leads', kpis.rejectedLeads, 'red'],
            ['Total Premium Amount', formatINR(kpis.totalPremium), 'gold'],
            ['Total Insurance Commission', formatINR(kpis.totalComm), 'green']
        ].forEach(function (item) {
            var card = el('div', { className: 'haf-ins-kpi-card' });
            card.appendChild(el('div', { className: 'lbl' }, item[0]));
            card.appendChild(el('div', { className: 'val ' + item[2] }, String(item[1])));
            kpiGrid.appendChild(card);
        });
        shell.appendChild(kpiGrid);

        // Sub-navigation inside Insurance tab
        var subTabs = el('div', { className: 'haf-ins-subtabs' });
        [
            ['leads', '📋 Insurance Leads (' + state.leads.length + ')'],
            ['policies', '📑 Policies & Renewals (' + state.policies.length + ')'],
            ['reports', '📊 Reports & Excel Export'],
            ['website', '🌐 Website Integration & Products']
        ].forEach(function (t) {
            subTabs.appendChild(el('button', {
                type: 'button',
                className: 'haf-ins-subtab' + (state.activeSubTab === t[0] ? ' active' : ''),
                onclick: function () { state.activeSubTab = t[0]; renderModule(); }
            }, t[1]));
        });
        shell.appendChild(subTabs);

        var content = el('div');
        if (state.activeSubTab === 'leads') renderLeadsSubTab(content, sLeads);
        else if (state.activeSubTab === 'policies') renderPoliciesSubTab(content, sPols);
        else if (state.activeSubTab === 'reports') renderReportsSubTab(content);
        else renderWebsiteAndProductsSubTab(content);
        shell.appendChild(content);

        root.appendChild(shell);
    }

    function renderLeadsSubTab(container, baseLeads) {
        var tools = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px;' });
        var q = el('input', { type: 'text', className: 'haf-input', style: 'max-width:240px;', placeholder: 'Search name, mobile, email, policy...', value: state.leadsSearch });
        q.addEventListener('change', function () { state.leadsSearch = q.value; state.leadsPage = 1; renderModule(); });
        var stSel = el('select', { className: 'haf-input', style: 'max-width:170px;' });
        stSel.appendChild(el('option', { value: 'All' }, 'All Statuses'));
        LEAD_STATUSES.forEach(function (s) { stSel.appendChild(el('option', { value: s, selected: state.leadsStatusFilter === s }, s)); });
        stSel.addEventListener('change', function () { state.leadsStatusFilter = stSel.value; state.leadsPage = 1; renderModule(); });

        var srcSel = el('select', { className: 'haf-input', style: 'max-width:150px;' });
        srcSel.appendChild(el('option', { value: 'All' }, 'All Sources'));
        LEAD_SOURCES.forEach(function (s) { srcSel.appendChild(el('option', { value: s, selected: state.leadsSourceFilter === s }, s)); });
        srcSel.addEventListener('change', function () { state.leadsSourceFilter = srcSel.value; state.leadsPage = 1; renderModule(); });

        var sortSel = el('select', { className: 'haf-input', style: 'max-width:170px;' });
        [['date_desc', 'Newest First'], ['date_asc', 'Oldest First'], ['followup_asc', 'Follow-up Soonest'], ['premium_desc', 'Premium High → Low']].forEach(function (o) {
            sortSel.appendChild(el('option', { value: o[0], selected: state.leadsSort === o[0] }, o[1]));
        });
        sortSel.addEventListener('change', function () { state.leadsSort = sortSel.value; renderModule(); });

        tools.appendChild(q); tools.appendChild(stSel); tools.appendChild(srcSel); tools.appendChild(sortSel);
        tools.appendChild(el('button', { type: 'button', className: 'btn-action', onclick: function () { state.leadsSearch = q.value; state.leadsPage = 1; renderModule(); } }, 'Search'));
        container.appendChild(tools);

        var needle = cleanStr(state.leadsSearch, 100).toLowerCase();
        var filtered = baseLeads.filter(function (l) {
            if (state.leadsStatusFilter !== 'All' && l.status !== state.leadsStatusFilter) return false;
            if (state.leadsSourceFilter !== 'All' && l.leadSource !== state.leadsSourceFilter) return false;
            if (needle) {
                var hay = [l.customerName, l.mobile, l.email, l.insuranceType, l.existingPolicyNumber, l.assignedEmployeeName, (l.policyDetails && l.policyDetails.regNo) || ''].join(' ').toLowerCase();
                if (hay.indexOf(needle) === -1) return false;
            }
            return true;
        });

        filtered.sort(function (a, b) {
            if (state.leadsSort === 'date_asc') return String(a.enquiryDate || '').localeCompare(String(b.enquiryDate || ''));
            if (state.leadsSort === 'followup_asc') return String(a.followUpDate || '9999').localeCompare(String(b.followUpDate || '9999'));
            if (state.leadsSort === 'premium_desc') return toNum(b.estimatedPremium) - toNum(a.estimatedPremium);
            return String(b.updatedAt || b.enquiryAt || '').localeCompare(String(a.updatedAt || a.enquiryAt || ''));
        });

        var totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
        if (state.leadsPage > totalPages) state.leadsPage = totalPages;
        var pageRows = filtered.slice((state.leadsPage - 1) * PAGE_SIZE, state.leadsPage * PAGE_SIZE);

        var wrap = el('div', { className: 'haf-hl-table-wrap' });
        var tbl = el('table');
        var thead = el('thead');
        var htr = el('tr');
        ['Date', 'Customer', 'Product & Details', 'Prev Policy / Expiry', 'Est. Premium', 'Source / Emp', 'Follow-up', 'Status', 'Actions'].forEach(function (h) { htr.appendChild(el('th', null, h)); });
        thead.appendChild(htr); tbl.appendChild(thead);
        var tbody = el('tbody');

        if (!pageRows.length) {
            var eTr = el('tr');
            eTr.appendChild(el('td', { colspan: '9', style: 'text-align:center;color:var(--text-muted);padding:20px;' }, 'No insurance leads match current filters. Click "New Insurance Lead" or test the Website Enquiry webhook.'));
            tbody.appendChild(eTr);
        } else {
            pageRows.forEach(function (l) {
                var tr = el('tr');
                tr.appendChild(el('td', { style: 'white-space:nowrap;' }, l.enquiryDate || ''));
                var cTd = el('td');
                cTd.appendChild(el('div', { style: 'font-weight:700;color:#f3f4f6;' }, l.customerName || ''));
                cTd.appendChild(el('div', { style: 'font-size:0.74rem;color:var(--text-muted);' }, (l.mobile || '') + (l.email ? ' • ' + l.email : '')));
                if (l.hasReEnquiry || (l.enquiryCount && l.enquiryCount > 1)) {
                    cTd.appendChild(el('span', { className: 'haf-ins-badge dup', style: 'margin-top:3px;cursor:pointer;', onclick: function () { openLeadHistoryModal(l); } }, 'Re-enquiry ×' + (l.enquiryCount || 2)));
                }
                tr.appendChild(cTd);

                var pTd = el('td');
                pTd.appendChild(el('div', { style: 'font-weight:600;color:#7dd3fc;' }, l.insuranceType || ''));
                var detText = l.policyDetails ? Object.keys(l.policyDetails).slice(0, 2).map(function (k) { return l.policyDetails[k]; }).join(' · ') : '';
                if (detText) pTd.appendChild(el('div', { style: 'font-size:0.72rem;color:var(--text-muted);' }, detText));
                tr.appendChild(pTd);

                var polTd = el('td', { style: 'font-size:0.76rem;' });
                polTd.appendChild(el('div', null, l.existingPolicyNumber || '—'));
                if (l.policyExpiryDate) polTd.appendChild(el('div', { style: 'font-size:0.7rem;color:var(--text-muted);' }, 'Exp: ' + l.policyExpiryDate));
                tr.appendChild(polTd);
                tr.appendChild(el('td', { style: 'font-weight:700;color:var(--primary);' }, l.estimatedPremium ? formatINR(l.estimatedPremium) : '—'));
                tr.appendChild(el('td', { style: 'font-size:0.75rem;' }, (l.leadSource || 'Manual') + ' / ' + (l.assignedEmployeeName || 'Unassigned')));
                tr.appendChild(el('td', { style: 'white-space:nowrap;font-size:0.76rem;' }, l.followUpDate || '—'));

                var stTd = el('td');
                if (canCreateEdit()) {
                    var inlineSt = el('select', { className: 'haf-input', style: 'padding:3px 6px;font-size:0.72rem;min-width:130px;' });
                    LEAD_STATUSES.forEach(function (s) { inlineSt.appendChild(el('option', { value: s, selected: l.status === s }, s)); });
                    inlineSt.addEventListener('change', async function () {
                        var nowIso = new Date().toISOString();
                        var updated = Object.assign({}, l, {
                            status: inlineSt.value,
                            updatedAt: nowIso,
                            statusHistory: (l.statusHistory || []).concat([{ fromStatus: l.status, toStatus: inlineSt.value, changedAt: nowIso }])
                        });
                        var res = await saveDoc('insuranceLeads', l.docId, updated, { isEdit: true });
                        if (!res.ok) { toast('Status update failed: ' + res.error, 'error'); inlineSt.value = l.status; return; }
                        var idx = state.leads.findIndex(function (x) { return x.docId === l.docId; });
                        if (idx !== -1) state.leads[idx] = updated;
                        persistLocal();
                        toast('Status updated to ' + inlineSt.value);
                        renderModule();
                    });
                    stTd.appendChild(inlineSt);
                } else {
                    stTd.appendChild(el('span', { className: badgeClassForStatus(l.status) }, l.status || 'New'));
                }
                tr.appendChild(stTd);

                var actTd = el('td', { style: 'white-space:nowrap;' });
                var actWrap = el('div', { style: 'display:flex;gap:4px;flex-wrap:wrap;' });
                if (canCreateEdit()) {
                    actWrap.appendChild(el('button', { type: 'button', className: 'btn-quick', title: 'Edit Lead', onclick: function () { openLeadModal(l); } }, '✏️'));
                    actWrap.appendChild(el('button', { type: 'button', className: 'btn-quick', title: 'Issue Policy', style: 'background:rgba(16,185,129,0.2);color:#6ee7b7;', onclick: function () { openPolicyModal({ fromLead: l }); } }, '🛡️ Policy'));
                }
                actWrap.appendChild(el('button', { type: 'button', className: 'btn-quick', title: 'Enquiry History', onclick: function () { openLeadHistoryModal(l); } }, '🕘'));
                var w = waUrl(l.mobile, 'Namaste ' + (l.customerName || '') + ' ji, Heritage Auto Finance se aapke ' + (l.insuranceType || 'Insurance') + ' enquiry ke baare me sampark kar rahe hain.');
                if (w) actWrap.appendChild(el('a', { href: w, target: '_blank', rel: 'noopener noreferrer', className: 'btn-quick', title: 'WhatsApp', style: 'text-decoration:none;background:rgba(22,163,74,0.25);color:#86efac;' }, '💬'));
                if (canDelete()) {
                    actWrap.appendChild(el('button', {
                        type: 'button', className: 'btn-quick', title: 'Delete Lead', style: 'background:rgba(239,68,68,0.2);color:#fca5a5;',
                        onclick: function () {
                            openDeleteConfirm('Delete Insurance Lead?', 'Permanently delete lead for ' + (l.customerName || '') + ' (' + (l.insuranceType || '') + ')?', async function () {
                                var dr = await deleteDocHardOrSoft('insuranceLeads', l.docId);
                                if (!dr.ok) return 'Firestore error: ' + dr.error;
                                state.leads = state.leads.filter(function (x) { return x.docId !== l.docId; });
                                persistLocal();
                                toast('Insurance lead deleted.');
                                renderModule();
                                updateBadgesAndPayout();
                                return '';
                            });
                        }
                    }, '🗑️'));
                }
                actTd.appendChild(actWrap);
                tr.appendChild(actTd);
                tbody.appendChild(tr);
            });
        }
        tbl.appendChild(tbody); wrap.appendChild(tbl);
        container.appendChild(wrap);

        container.appendChild(buildPaginationBar(filtered.length, state.leadsPage, totalPages, function (next) { state.leadsPage = next; renderModule(); }));
    }

    function renderPoliciesSubTab(container, basePolicies) {
        // Renewal Reminder Strip
        var allActivePols = state.policies.filter(function (p) { return !p.deleted && p.policyStatus !== 'Cancelled' && p.policyStatus !== 'Renewed'; });
        var counts = {
            expired: allActivePols.filter(function (p) { var d = daysUntil(p.policyExpiryDate); return d !== null && d < 0; }).length,
            d7: allActivePols.filter(function (p) { var d = daysUntil(p.policyExpiryDate); return d !== null && d >= 0 && d <= 7; }).length,
            d30: allActivePols.filter(function (p) { var d = daysUntil(p.policyExpiryDate); return d !== null && d >= 0 && d <= 30; }).length,
            d60: allActivePols.filter(function (p) { var d = daysUntil(p.policyExpiryDate); return d !== null && d >= 0 && d <= 60; }).length
        };
        var strip = el('div', { className: 'haf-ins-renewal-strip' });
        [
            ['expired', 'Expired Policies', counts.expired, 'danger'],
            ['d7', 'Expiring in 7 Days', counts.d7, 'warn'],
            ['d30', 'Expiring in 30 Days', counts.d30, 'info'],
            ['d60', 'Upcoming 60 Days', counts.d60, 'ok']
        ].forEach(function (item) {
            var active = state.policiesRenewalFilter === item[0];
            var pill = el('div', {
                className: 'haf-ins-renewal-pill ' + item[3],
                style: active ? 'box-shadow:0 0 0 2px currentColor;' : '',
                onclick: function () { state.policiesRenewalFilter = active ? 'All' : item[0]; state.policiesPage = 1; renderModule(); }
            });
            pill.appendChild(el('span', null, item[1]));
            pill.appendChild(el('strong', null, String(item[2])));
            strip.appendChild(pill);
        });
        container.appendChild(strip);

        var tools = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px;' });
        var q = el('input', { type: 'text', className: 'haf-input', style: 'max-width:240px;', placeholder: 'Search policy no., customer, insurer...', value: state.policiesSearch });
        q.addEventListener('change', function () { state.policiesSearch = q.value; state.policiesPage = 1; renderModule(); });
        var psSel = el('select', { className: 'haf-input', style: 'max-width:160px;' });
        psSel.appendChild(el('option', { value: 'All' }, 'All Policy Statuses'));
        POLICY_STATUSES.forEach(function (s) { psSel.appendChild(el('option', { value: s, selected: state.policiesStatusFilter === s }, s)); });
        psSel.addEventListener('change', function () { state.policiesStatusFilter = psSel.value; state.policiesPage = 1; renderModule(); });

        var sortSel = el('select', { className: 'haf-input', style: 'max-width:170px;' });
        [['expiry_asc', 'Expiry Soonest'], ['start_desc', 'Newest Issued'], ['premium_desc', 'Premium High → Low']].forEach(function (o) {
            sortSel.appendChild(el('option', { value: o[0], selected: state.policiesSort === o[0] }, o[1]));
        });
        sortSel.addEventListener('change', function () { state.policiesSort = sortSel.value; renderModule(); });

        tools.appendChild(q); tools.appendChild(psSel); tools.appendChild(sortSel);
        tools.appendChild(el('button', { type: 'button', className: 'btn-action', onclick: function () { state.policiesSearch = q.value; state.policiesPage = 1; renderModule(); } }, 'Search'));
        container.appendChild(tools);

        var sourceList = state.policiesRenewalFilter !== 'All' ? allActivePols : basePolicies;
        var needle = cleanStr(state.policiesSearch, 100).toLowerCase();
        var filtered = sourceList.filter(function (p) {
            var st = computePolicyStatus(p);
            if (state.policiesStatusFilter !== 'All' && st !== state.policiesStatusFilter) return false;
            var d = daysUntil(p.policyExpiryDate);
            if (state.policiesRenewalFilter === 'expired' && !(d !== null && d < 0)) return false;
            if (state.policiesRenewalFilter === 'd7' && !(d !== null && d >= 0 && d <= 7)) return false;
            if (state.policiesRenewalFilter === 'd30' && !(d !== null && d >= 0 && d <= 30)) return false;
            if (state.policiesRenewalFilter === 'd60' && !(d !== null && d >= 0 && d <= 60)) return false;
            if (needle) {
                var hay = [p.policyNumber, p.customerName, p.mobile, p.insuranceCompany, p.insuranceProduct, p.assignedEmployeeName].join(' ').toLowerCase();
                if (hay.indexOf(needle) === -1) return false;
            }
            return true;
        });

        filtered.sort(function (a, b) {
            if (state.policiesSort === 'start_desc') return String(b.policyStartDate || '').localeCompare(String(a.policyStartDate || ''));
            if (state.policiesSort === 'premium_desc') return toNum(b.premiumAmount) - toNum(a.premiumAmount);
            return String(a.policyExpiryDate || '9999').localeCompare(String(b.policyExpiryDate || '9999'));
        });

        var totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
        if (state.policiesPage > totalPages) state.policiesPage = totalPages;
        var pageRows = filtered.slice((state.policiesPage - 1) * PAGE_SIZE, state.policiesPage * PAGE_SIZE);

        var wrap = el('div', { className: 'haf-hl-table-wrap' });
        var tbl = el('table');
        var thead = el('thead');
        var htr = el('tr');
        ['Policy No.', 'Customer', 'Company / Product', 'Start → Expiry', 'Premium', 'Comm % / Amt', 'Employee', 'Payment / Status', 'Docs', 'Actions'].forEach(function (h) { htr.appendChild(el('th', null, h)); });
        thead.appendChild(htr); tbl.appendChild(thead);
        var tbody = el('tbody');

        if (!pageRows.length) {
            var eTr = el('tr');
            eTr.appendChild(el('td', { colspan: '10', style: 'text-align:center;color:var(--text-muted);padding:20px;' }, 'No insurance policies found. Issue a policy from a lead or click "Issue Policy".'));
            tbody.appendChild(eTr);
        } else {
            pageRows.forEach(function (p) {
                var c = calcCommission(p);
                var st = computePolicyStatus(p);
                var d = daysUntil(p.policyExpiryDate);
                var tr = el('tr');
                tr.appendChild(el('td', { style: 'font-weight:700;color:#f3f4f6;' }, p.policyNumber || ''));
                var cuTd = el('td');
                cuTd.appendChild(el('div', { style: 'font-weight:600;' }, p.customerName || ''));
                cuTd.appendChild(el('div', { style: 'font-size:0.72rem;color:var(--text-muted);' }, p.mobile || ''));
                tr.appendChild(cuTd);

                var cpTd = el('td');
                cpTd.appendChild(el('div', { style: 'color:#7dd3fc;font-weight:600;' }, p.insuranceCompany || ''));
                cpTd.appendChild(el('div', { style: 'font-size:0.72rem;color:var(--text-muted);' }, p.insuranceProduct || ''));
                tr.appendChild(cpTd);

                var exTd = el('td', { style: 'white-space:nowrap;font-size:0.76rem;' });
                exTd.appendChild(el('div', null, (p.policyStartDate || '—') + ' → ' + (p.policyExpiryDate || '—')));
                if (d !== null && st !== 'Renewed' && st !== 'Cancelled') {
                    exTd.appendChild(el('div', { style: 'font-size:0.7rem;color:' + (d < 0 ? '#f87171' : d <= 30 ? '#fbbf24' : '#6ee7b7') },
                        d < 0 ? ('Expired ' + Math.abs(d) + 'd ago') : (d + ' days left')));
                }
                tr.appendChild(exTd);
                tr.appendChild(el('td', { style: 'font-weight:700;color:var(--primary);' }, formatINR(c.premiumAmount)));
                tr.appendChild(el('td', null, c.commissionPct + '% / ' + formatINR(c.grossCommission)));
                tr.appendChild(el('td', { style: 'font-size:0.76rem;' }, p.assignedEmployeeName || 'Unassigned'));

                var stTd = el('td');
                stTd.appendChild(el('span', { className: badgeClassForStatus(p.paymentStatus), style: 'margin-right:4px;' }, p.paymentStatus || 'Pending'));
                stTd.appendChild(el('span', { className: badgeClassForStatus(st) }, st));
                tr.appendChild(stTd);

                var dTd = el('td');
                var docs = Array.isArray(p.documents) ? p.documents : [];
                if (docs.length && docs[0].url && /^https?:\/\//i.test(docs[0].url)) {
                    dTd.appendChild(el('a', { href: docs[0].url, target: '_blank', rel: 'noopener noreferrer', style: 'color:#7dd3fc;font-size:0.75rem;' }, '📄 ' + docs.length));
                } else {
                    dTd.textContent = docs.length ? ('📎 ' + docs.length) : '—';
                }
                tr.appendChild(dTd);

                var aTd = el('td', { style: 'white-space:nowrap;' });
                var aw = el('div', { style: 'display:flex;gap:4px;' });
                if (canCreateEdit()) {
                    aw.appendChild(el('button', { type: 'button', className: 'btn-quick', title: 'Edit Policy', onclick: function () { openPolicyModal({ policy: p }); } }, '✏️'));
                    aw.appendChild(el('button', { type: 'button', className: 'btn-quick', title: 'Renew Policy', style: 'background:rgba(56,189,248,0.2);color:#7dd3fc;', onclick: function () { openPolicyModal({ policy: p, isRenew: true }); } }, '🔄'));
                }
                var rw = waUrl(p.mobile, 'Namaste ' + (p.customerName || '') + ' ji, aapki ' + (p.insuranceProduct || 'Insurance') + ' policy (' + (p.policyNumber || '') + ') ' + (p.policyExpiryDate || '') + ' ko expire ho rahi hai. Renewal quote ke liye reply karein.');
                if (rw) aw.appendChild(el('a', { href: rw, target: '_blank', rel: 'noopener noreferrer', className: 'btn-quick', title: 'Renewal Reminder', style: 'text-decoration:none;background:rgba(22,163,74,0.25);color:#86efac;' }, '💬'));
                if (canDelete()) {
                    aw.appendChild(el('button', {
                        type: 'button', className: 'btn-quick', style: 'background:rgba(239,68,68,0.2);color:#fca5a5;', title: 'Delete Policy',
                        onclick: function () {
                            openDeleteConfirm('Delete Policy?', 'Permanently delete policy ' + (p.policyNumber || '') + ' (' + (p.customerName || '') + ')?', async function () {
                                var dr = await deleteDocHardOrSoft('insurancePolicies', p.docId);
                                if (!dr.ok) return 'Firestore error: ' + dr.error;
                                state.policies = state.policies.filter(function (x) { return x.docId !== p.docId; });
                                persistLocal();
                                toast('Policy deleted.');
                                renderModule();
                                updateBadgesAndPayout();
                                return '';
                            });
                        }
                    }, '🗑️'));
                }
                aTd.appendChild(aw);
                tr.appendChild(aTd);
                tbody.appendChild(tr);
            });
        }
        tbl.appendChild(tbody); wrap.appendChild(tbl);
        container.appendChild(wrap);
        container.appendChild(buildPaginationBar(filtered.length, state.policiesPage, totalPages, function (next) { state.policiesPage = next; renderModule(); }));
    }

    function renderReportsSubTab(container) {
        var bar = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px;' });
        var sel = el('select', { className: 'haf-input', style: 'max-width:280px;' });
        REPORT_TYPES.forEach(function (r) { sel.appendChild(el('option', { value: r.key, selected: state.reportType === r.key }, r.label)); });
        sel.addEventListener('change', function () { state.reportType = sel.value; renderModule(); });
        bar.appendChild(sel);
        var rep = buildReportData(state.reportType);
        bar.appendChild(el('button', {
            type: 'button', className: 'btn-action', style: 'background:#0f766e;color:#fff;font-weight:700;',
            onclick: function () { exportCsv('heritage-insurance-' + state.reportType + '-' + todayStr() + '.csv', rep.headers, rep.rows); }
        }, '📥 Export Excel (CSV)'));
        container.appendChild(bar);

        container.appendChild(el('div', { style: 'font-weight:700;color:#f3f4f6;margin-bottom:8px;font-size:0.9rem;' }, rep.title + ' (' + rep.rows.length + ' rows)'));
        var wrap = el('div', { className: 'haf-hl-table-wrap' });
        var tbl = el('table');
        var thead = el('thead');
        var htr = el('tr');
        rep.headers.forEach(function (h) { htr.appendChild(el('th', null, h)); });
        thead.appendChild(htr); tbl.appendChild(thead);
        var tbody = el('tbody');
        if (!rep.rows.length) {
            var eTr = el('tr');
            eTr.appendChild(el('td', { colspan: String(rep.headers.length || 1), style: 'text-align:center;color:var(--text-muted);padding:18px;' }, 'No records available for this report with current filters.'));
            tbody.appendChild(eTr);
        } else {
            rep.rows.forEach(function (r) {
                var tr = el('tr');
                r.forEach(function (cell) { tr.appendChild(el('td', null, String(cell))); });
                tbody.appendChild(tr);
            });
        }
        tbl.appendChild(tbody); wrap.appendChild(tbl);
        container.appendChild(wrap);
    }

    function renderWebsiteAndProductsSubTab(container) {
        var grid = el('div', { className: 'haf-charts-grid' });

        // Card 1: Website Enquiry Webhook Integration
        var webCard = el('div', { className: 'haf-chart-card' });
        webCard.appendChild(el('div', { className: 'haf-chart-title' }, '🌐 Website Insurance Enquiry Integration'));
        webCard.appendChild(el('div', { className: 'haf-chart-sub' }, 'Website forms automatically classify insurance enquiries, deduplicate by mobile/email/policy, keep finance forms separate, and retry safely on network failure.'));
        var endpoint = typeof core().apiUrl === 'function' ? core().apiUrl('/api/webhooks/website-insurance-enquiry') : '/api/webhooks/website-insurance-enquiry';
        webCard.appendChild(el('div', { className: 'haf-ins-code-box' },
            'POST ' + endpoint + '\n' +
            'Headers: Content-Type: application/json\n' +
            'Optional: X-Insurance-Webhook-Secret or X-Webhook-Signature\n' +
            'Optional: X-Idempotency-Key: <unique-submission-id>\n\n' +
            JSON.stringify({
                formType: 'insurance',
                customerName: 'Amit Shah',
                mobile: '9876543210',
                email: 'amit@example.com',
                insuranceType: 'Car Insurance',
                existingPolicyNumber: 'POL-2026-1001',
                previousInsuranceCompany: 'HDFC ERGO',
                policyExpiryDate: '2027-01-15',
                estimatedPremium: 14500,
                regNo: 'GJ01AB1234',
                remarks: 'Need Zero Dep renewal quote'
            }, null, 2)
        ));

        var simRow = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;' });
        simRow.appendChild(el('button', {
            type: 'button', className: 'btn-action', style: 'background:#38bdf8;color:#082f49;font-weight:800;',
            onclick: async function () {
                var r = await submitWebsiteEnquiry({
                    formType: 'insurance',
                    customerName: 'Website Test Customer',
                    mobile: '9898989898',
                    email: 'webtest@heritage.example',
                    insuranceType: 'Car Insurance',
                    existingPolicyNumber: 'WEB-POL-101',
                    previousInsuranceCompany: 'ICICI Lombard',
                    estimatedPremium: 12500,
                    regNo: 'GJ01WT1010',
                    remarks: 'Test enquiry from CRM integration panel'
                });
                if (r && r.ok) {
                    toast(r.deduplicated ? 'Duplicate website enquiry merged into existing lead!' : 'Test website enquiry added to Insurance Leads!');
                } else {
                    toast('Webhook error: ' + (r && r.error || 'failed'), 'error');
                }
            }
        }, '⚡ Simulate Website Enquiry'));
        simRow.appendChild(el('button', {
            type: 'button', className: 'btn-action',
            onclick: flushLocalRetryQueue
        }, '↻ Retry Queue (' + state.retryQueue.length + ')'));
        webCard.appendChild(simRow);
        grid.appendChild(webCard);

        // Card 2: Insurance Product Catalog (Add New Future Products)
        var prodCard = el('div', { className: 'haf-chart-card' });
        prodCard.appendChild(el('div', { className: 'haf-chart-title' }, '📦 Insurance Product Catalog'));
        prodCard.appendChild(el('div', { className: 'haf-chart-sub' }, 'All 10 core insurance categories are active. Add new custom insurance products anytime for future expansion.'));

        var listWrap = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;' });
        DEFAULT_PRODUCTS.forEach(function (p) { listWrap.appendChild(el('span', { className: 'haf-ins-badge new' }, p)); });
        state.customProducts.forEach(function (cp) {
            var name = typeof cp === 'string' ? cp : (cp && cp.name);
            var chip = el('span', { className: 'haf-ins-badge dup', style: 'display:inline-flex;align-items:center;gap:5px;' }, name);
            if (canManageAdmin() && cp && cp.docId) {
                chip.appendChild(el('button', {
                    type: 'button',
                    style: 'background:none;border:none;color:#fca5a5;cursor:pointer;padding:0;font-weight:800;',
                    onclick: async function () {
                        var dr = await deleteDocHardOrSoft('insuranceProducts', cp.docId);
                        if (!dr.ok) { toast('Product delete failed: ' + dr.error, 'error'); return; }
                        state.customProducts = state.customProducts.filter(function (x) { return x.docId !== cp.docId; });
                        persistLocal();
                        renderModule();
                        toast('Removed custom product: ' + name);
                    }
                }, '×'));
            }
            listWrap.appendChild(chip);
        });
        prodCard.appendChild(listWrap);

        if (canManageAdmin()) {
            var addRow = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' });
            var newProdInput = el('input', { type: 'text', className: 'haf-input', style: 'flex:1;min-width:180px;', placeholder: 'e.g. Cyber Insurance / Marine Insurance' });
            addRow.appendChild(newProdInput);
            addRow.appendChild(el('button', {
                type: 'button', className: 'btn-action', style: 'background:var(--primary);color:#111;font-weight:800;',
                onclick: async function () {
                    var name = cleanStr(newProdInput.value, 80);
                    if (!name) { toast('Enter a product name.', 'warn'); return; }
                    if (allProducts().some(function (x) { return x.toLowerCase() === name.toLowerCase(); })) {
                        toast('Product already exists.', 'warn'); return;
                    }
                    var tenantId = getTenantId();
                    var tenantSlug = toTenantSlug(tenantId);
                    var docId = (tenantSlug + '_' + name).toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 120);
                    var item = { docId: docId, module: 'insurance', tenantId: tenantId, tenantSlug: tenantSlug, name: name, createdAt: new Date().toISOString() };
                    var res = await saveDoc('insuranceProducts', docId, item);
                    if (!res.ok) { toast('Save error: ' + res.error, 'error'); return; }
                    state.customProducts.push(item);
                    persistLocal();
                    toast('Added insurance product: ' + name);
                    renderModule();
                }
            }, '➕ Add Product'));
            prodCard.appendChild(addRow);
        }
        grid.appendChild(prodCard);
        container.appendChild(grid);
    }

    function buildPaginationBar(totalCount, currentPage, totalPages, onPage) {
        var bar = el('div', { className: 'haf-ins-pagination' });
        bar.appendChild(el('span', null, 'Showing page ' + currentPage + ' of ' + totalPages + ' (' + totalCount + ' total records)'));
        var btns = el('div', { style: 'display:flex;gap:6px;' });
        btns.appendChild(el('button', { type: 'button', className: 'btn-action', disabled: currentPage <= 1, onclick: function () { onPage(currentPage - 1); } }, '← Prev'));
        btns.appendChild(el('button', { type: 'button', className: 'btn-action', disabled: currentPage >= totalPages, onclick: function () { onPage(currentPage + 1); } }, 'Next →'));
        bar.appendChild(btns);
        return bar;
    }

    /* ---------------- Intercept switchView Cleanly (No Edit to app.js) ---------------- */
    function installSwitchViewHook() {
        var orig = window.switchView;
        if (typeof orig !== 'function' || orig._hafInsWrapped) return;
        var wrapped = function (viewKey) {
            var insView = document.getElementById('view-insurance');
            var insTab = document.getElementById('tabInsurance');
            if (viewKey === 'insurance') {
                var activeUser = getUser();
                var authOverlay = document.getElementById('authOverlay');
                if (!activeUser || (authOverlay && authOverlay.style.display !== 'none')) return;
                if (isMasterAdminWithoutTenant()) return;
                document.querySelectorAll('.tab-link').forEach(function (b) { b.classList.remove('active'); });
                if (insTab) insTab.classList.add('active');
                OTHER_VIEW_IDS.forEach(function (id) {
                    var v = document.getElementById(id);
                    if (!v) return;
                    v.style.setProperty('display', 'none', 'important');
                    v.toggleAttribute('hidden', true);
                    v.setAttribute('aria-hidden', 'true');
                });
                if (insView) {
                    insView.style.setProperty('display', 'block', 'important');
                    insView.toggleAttribute('hidden', false);
                    insView.setAttribute('aria-hidden', 'false');
                }
                loadAllLocal();
                renderModule();
                syncFromFirestore();
                return;
            }
            if (insView) {
                insView.style.setProperty('display', 'none', 'important');
                insView.toggleAttribute('hidden', true);
                insView.setAttribute('aria-hidden', 'true');
            }
            if (insTab) insTab.classList.remove('active');
            var out = orig.apply(this, arguments);
            if (viewKey === 'payoutdesk') {
                wireRuleSaveButton();
                renderInsurancePayoutBreakdown();
            }
            return out;
        };
        wrapped._hafInsWrapped = true;
        window.switchView = wrapped;
    }

    function hookPayoutRefresh() {
        var monthEl = document.getElementById('payoutMonthFilter');
        if (monthEl && !monthEl._hafInsBound) {
            monthEl._hafInsBound = true;
            monthEl.addEventListener('change', function () { renderInsurancePayoutBreakdown(); });
        }
        var payoutTbody = document.getElementById('payoutDeskTableBody');
        if (payoutTbody && !payoutTbody._hafInsObserved && typeof MutationObserver === 'function') {
            payoutTbody._hafInsObserved = true;
            var obs = new MutationObserver(function () { renderInsurancePayoutBreakdown(); });
            obs.observe(payoutTbody, { childList: true });
        }
    }

    function init() {
        loadAllLocal();
        installSwitchViewHook();
        wireRuleSaveButton();
        hookPayoutRefresh();
        updateBadgesAndPayout();
        document.addEventListener('keydown', function (ev) {
            if (ev.key === 'Escape') {
                ['insLeadModal', 'insPolicyModal', 'insDeleteModal', 'insHistoryModal'].forEach(closeModalById);
            }
        });
        setInterval(function () {
            var u = getUser();
            if (!u) return;
            var curSlug = toTenantSlug(getTenantId());
            var authReady = Boolean(firestoreDb() || getServerAuthToken());
            if (curSlug !== state.activeTenantSlug) {
                loadAllLocal();
                updateBadgesAndPayout();
                if (isInsuranceTabActive()) renderModule();
                syncFromFirestore();
            } else if (authReady && !state.lastAuthReady) {
                syncFromFirestore();
            } else {
                var tab = document.getElementById('tabInsurance');
                if (tab) tab.style.display = isMasterAdminWithoutTenant() ? 'none' : '';
            }
        }, 1200);
        if (getUser() && (firestoreDb() || getServerAuthToken())) {
            syncFromFirestore();
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    window.hafInsurance = {
        DEFAULT_PRODUCTS: DEFAULT_PRODUCTS,
        LEAD_STATUSES: LEAD_STATUSES,
        classifyEnquiry: classifyEnquiry,
        resolveInsuranceType: resolveInsuranceType,
        calcCommission: calcCommission,
        computePolicyStatus: computePolicyStatus,
        submitWebsiteEnquiry: submitWebsiteEnquiry,
        buildReportData: buildReportData,
        refresh: syncFromFirestore,
        renderPayoutBreakdown: renderInsurancePayoutBreakdown
    };
})();
