/* Heritage Auto Finance CRM — In-Place Home Loan Product Integration
 * Adds Home Loan as a Finance Product directly inside existing Lead Creation,
 * Edit Lead, Pipeline, Dashboard Metric Cards, Disbursed Hub, Payout Desk,
 * Payout Edit Modal, and Analytics — with NO separate tab, page, or module.
 *
 * Constraints respected:
 * - Zero modifications to assets/js/app.js, runtime-config.js, login-page.js, render.yaml.
 * - Preserves existing car finance commission calculations & historical records.
 * - Strictly isolates Home Loan commission rules & calculations by Bank/NBFC.
 * - Never auto-converts leads into customers.
 * - Uses safe DOM APIs (createElement / textContent) — zero HTML injection.
 */
(function () {
    'use strict';

    var HOME_LOAN_LABEL = 'Home Loan';
    var FINANCE_PRODUCTS = [
        'New Car Finance',
        'Used Car Finance',
        'Commercial Vehicle Finance',
        'Car Refinance',
        HOME_LOAN_LABEL
    ];
    var HL_EXTRA_STATUSES = [
        'Under Process',
        'Property Verification',
        'Legal Verification',
        'Technical Verification'
    ];
    var HL_LOGIN_STATUSES = {
        'Login Done': 1,
        'Under Process': 1,
        'Property Verification': 1,
        'Legal Verification': 1,
        'Technical Verification': 1,
        'Sanctioned': 1,
        'Disbursed': 1
    };
    var HL_UNDER_PROCESS_STATUSES = {
        'Under Process': 1,
        'Property Verification': 1,
        'Legal Verification': 1,
        'Technical Verification': 1
    };
    var RULES_STORAGE_PREFIX = 'haf_hl_bank_rules_v1_';
    var hlMutating = false;
    var state = {
        editingPayoutDocId: '',
        editingPayoutIsHl: false,
        bankRules: [],
        pipelineProductFilter: 'All',
        disbursedProductFilter: 'All',
        payoutProductFilter: 'All',
        analyticsProductFilter: 'All'
    };

    function core() {
        return window.hafCore || {};
    }

    function el(tag, attrs, text) {
        var node = document.createElement(tag);
        if (attrs && typeof attrs === 'object') {
            Object.keys(attrs).forEach(function (k) {
                var v = attrs[k];
                if (v === null || v === undefined) return;
                if (k === 'className') node.className = String(v);
                else if (k === 'style') node.style.cssText = String(v);
                else if (k === 'value') node.value = String(v);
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

    function canManageRules() {
        var u = getUser();
        var r = String((u && u.role) || '').toLowerCase();
        return r === 'superadmin' || r === 'tenant_owner' || r === 'tenant_admin';
    }

    function canCreateEditLead() {
        var u = getUser();
        if (!u) return false;
        if (String(u.role || '').toLowerCase() !== 'staff') return true;
        var staffRole = String(u.staffRole || u.roleName || u.designation || '').trim();
        var matrix = u.rolePermissions && typeof u.rolePermissions === 'object' ? u.rolePermissions : {};
        if (Array.isArray(matrix[staffRole]) && matrix[staffRole].indexOf('Leads · Create/Edit') !== -1) return true;
        return ['Administrator', 'Manager', 'Branch Manager', 'Sales Executive'].indexOf(staffRole) !== -1;
    }

    function getScopedLeads() {
        var c = core();
        if (typeof c.getLeadScopedList !== 'function') return [];
        try { return c.getLeadScopedList() || []; } catch (_) { return []; }
    }

    function inferFinanceProduct(lead) {
        if (!lead || typeof lead !== 'object') return 'New Car Finance';
        var explicit = String(lead.financeProduct || lead.product || lead.productType || '').trim();
        if (explicit) {
            var low = explicit.toLowerCase();
            if (low === 'home loan' || low === 'homeloan') return HOME_LOAN_LABEL;
            for (var i = 0; i < FINANCE_PRODUCTS.length; i++) {
                if (FINANCE_PRODUCTS[i].toLowerCase() === low) return FINANCE_PRODUCTS[i];
            }
        }
        var vt = String(lead.vehType || lead.vehicleType || '').trim().toLowerCase();
        if (vt === 'home loan' || vt === 'homeloan' || vt.indexOf('home') !== -1) return HOME_LOAN_LABEL;
        if (vt === 'used' || vt.indexOf('used car') !== -1) return 'Used Car Finance';
        if (vt === 'commercial' || vt.indexOf('commercial') !== -1) return 'Commercial Vehicle Finance';
        if (vt.indexOf('refinance') !== -1) return 'Car Refinance';
        return 'New Car Finance';
    }

    function isHomeLoanLead(lead) {
        return inferFinanceProduct(lead) === HOME_LOAN_LABEL;
    }

    function productToVehType(product) {
        if (product === HOME_LOAN_LABEL) return 'Home Loan';
        if (product === 'Used Car Finance') return 'Used';
        if (product === 'Commercial Vehicle Finance') return 'Commercial';
        if (product === 'Car Refinance') return 'Refinance';
        return 'New';
    }

    function isCustomerEligible(status) {
        return status === 'Sanctioned' || status === 'Disbursed';
    }

    /* ---------------- Bank/NBFC Home Loan Commission Rules ---------------- */
    function rulesStorageKey() {
        return RULES_STORAGE_PREFIX + toTenantSlug(getTenantId());
    }

    function loadRulesLocal() {
        try {
            var raw = localStorage.getItem(rulesStorageKey());
            var arr = raw ? JSON.parse(raw) : [];
            return Array.isArray(arr) ? arr : [];
        } catch (_) {
            return [];
        }
    }

    function saveRulesLocal(rules) {
        try { localStorage.setItem(rulesStorageKey(), JSON.stringify(rules)); } catch (_) {}
    }

    function findRuleForBank(bankName) {
        var target = String(bankName || '').trim().toLowerCase();
        if (!target) return null;
        return state.bankRules.find(function (r) {
            return String((r && r.bankNbfc) || '').trim().toLowerCase() === target;
        }) || null;
    }

    function calculateHomeLoanPayout(lead) {
        var base = Math.max(0, toNum(lead.disbursedAmount || lead.approvedAmount || lead.loanAmountApproved || lead.loanAmount));
        var bankName = String(lead.bankNbfc || lead.preferredBank || '').trim();
        var rule = findRuleForBank(bankName);

        var hasVal = function (v) { return v !== undefined && v !== null && String(v).trim() !== ''; };
        var pct = hasVal(lead.hlCommissionPct) ? Math.max(0, Math.min(100, toNum(lead.hlCommissionPct))) : (rule ? toNum(rule.commissionPct) : 0);
        var flat = hasVal(lead.hlCommissionFlat) ? Math.max(0, Math.round(toNum(lead.hlCommissionFlat))) : (rule ? Math.round(toNum(rule.commissionPerDisbursement)) : 0);
        var gross = Math.round((base * pct) / 100) + flat;
        if (hasVal(lead.hlGrossCommission) && toNum(lead.hlGrossCommission) > 0) {
            gross = Math.round(toNum(lead.hlGrossCommission));
        }
        var dealerShare = hasVal(lead.hlDealerDsaShare) ? Math.max(0, Math.round(toNum(lead.hlDealerDsaShare))) : (rule ? Math.round(toNum(rule.dealerDsaShare)) : 0);
        var empShare = hasVal(lead.hlEmployeeShare) ? Math.max(0, Math.round(toNum(lead.hlEmployeeShare))) : (rule ? Math.round(toNum(rule.employeeShare)) : 0);
        var otherDed = hasVal(lead.hlOtherDeductions) ? Math.max(0, Math.round(toNum(lead.hlOtherDeductions))) : (rule ? Math.round(toNum(rule.otherDeductions)) : 0);
        var net = Math.max(0, gross - (dealerShare + empShare + otherDed));

        var pStatus = String(lead.payoutStatus || 'Pending').trim();
        var defaultPaid = (pStatus === 'Received' || pStatus === 'Cleared' || pStatus === 'Paid') ? net : 0;
        var paid = hasVal(lead.hlPaidAmount) ? Math.max(0, Math.min(net, Math.round(toNum(lead.hlPaidAmount)))) : defaultPaid;
        var pending = Math.max(0, net - paid);

        return {
            bankNbfc: bankName,
            baseDisbursedAmount: base,
            commissionPct: pct,
            commissionPerDisbursement: flat,
            grossCommission: gross,
            dealerDsaShare: dealerShare,
            employeeShare: empShare,
            otherDeductions: otherDed,
            netHeritageCommission: net,
            paidAmount: paid,
            pendingPayout: pending
        };
    }

    async function syncRulesFromFirestore() {
        state.bankRules = loadRulesLocal();
        if (window.firebase && firebase.auth && firebase.auth().currentUser && firebase.firestore) {
            try {
                var snap = await firebase.firestore()
                    .collection('homeLoanCommissions')
                    .where('tenantSlug', '==', toTenantSlug(getTenantId()))
                    .get();
                if (!snap.empty) {
                    state.bankRules = snap.docs.map(function (d) {
                        var data = d.data() || {};
                        data.docId = d.id;
                        return data;
                    });
                    saveRulesLocal(state.bankRules);
                }
            } catch (_) {}
        }
        renderBankRulesTable();
    }

    function renderBankRulesTable() {
        var tbody = document.getElementById('hlBankRulesBody');
        var formWrap = document.getElementById('hlBankRulesForm');
        if (formWrap) formWrap.style.display = canManageRules() ? 'grid' : 'none';
        if (!tbody) return;
        tbody.textContent = '';
        if (!state.bankRules.length) {
            var emptyTr = el('tr');
            emptyTr.appendChild(el('td', { colSpan: '7', style: 'text-align:center;color:var(--text-muted);padding:10px;' }, 'No Bank/NBFC Home Loan commission rules configured yet.'));
            tbody.appendChild(emptyTr);
            return;
        }
        state.bankRules.forEach(function (rule) {
            var tr = el('tr');
            tr.appendChild(el('td', null, rule.bankNbfc || '-'));
            tr.appendChild(el('td', null, String(toNum(rule.commissionPct)) + '%'));
            tr.appendChild(el('td', null, formatINR(rule.commissionPerDisbursement)));
            tr.appendChild(el('td', null, formatINR(rule.dealerDsaShare)));
            tr.appendChild(el('td', null, formatINR(rule.employeeShare)));
            tr.appendChild(el('td', null, formatINR(rule.otherDeductions)));
            var actTd = el('td');
            if (canManageRules()) {
                actTd.appendChild(el('button', {
                    type: 'button',
                    className: 'btn-quick',
                    style: 'color:#fca5a5;',
                    onClick: function () { deleteBankRule(rule.bankNbfc, rule.docId); }
                }, 'Delete'));
            } else {
                actTd.textContent = 'View Only';
            }
            tr.appendChild(actTd);
            tbody.appendChild(tr);
        });
    }

    async function saveBankRule() {
        if (!canManageRules()) return;
        var bank = String((document.getElementById('hlRuleBank') || {}).value || '').trim();
        if (!bank) return;
        var slug = toTenantSlug(getTenantId());
        var ruleId = slug + '_' + bank.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 60);
        var record = {
            docId: ruleId,
            tenantId: getTenantId(),
            tenantSlug: slug,
            product: HOME_LOAN_LABEL,
            bankNbfc: bank,
            commissionPct: Math.max(0, Math.min(100, toNum((document.getElementById('hlRulePct') || {}).value))),
            commissionPerDisbursement: Math.max(0, Math.round(toNum((document.getElementById('hlRuleFlat') || {}).value))),
            dealerDsaShare: Math.max(0, Math.round(toNum((document.getElementById('hlRuleDealer') || {}).value))),
            employeeShare: Math.max(0, Math.round(toNum((document.getElementById('hlRuleEmployee') || {}).value))),
            otherDeductions: Math.max(0, Math.round(toNum((document.getElementById('hlRuleOther') || {}).value))),
            updatedAt: new Date().toISOString()
        };
        var cloudSaved = false;
        if (window.firebase && firebase.auth && firebase.auth().currentUser && firebase.firestore) {
            try {
                await firebase.firestore().collection('homeLoanCommissions').doc(ruleId).set(record, { merge: true });
                cloudSaved = true;
            } catch (err) {
                console.warn('Home Loan rule cloud save fallback to local:', err && err.message ? err.message : err);
                alert('⚠️ Rule locally save ho gaya, lekin cloud sync failed (Firestore rules/permission check karein).');
            }
        }
        var next = state.bankRules.filter(function (r) {
            return String((r && r.bankNbfc) || '').trim().toLowerCase() !== bank.toLowerCase();
        });
        next.push(record);
        state.bankRules = next;
        saveRulesLocal(next);
        ['hlRuleBank', 'hlRulePct', 'hlRuleFlat', 'hlRuleDealer', 'hlRuleEmployee', 'hlRuleOther'].forEach(function (id) {
            var n = document.getElementById(id);
            if (n) n.value = '';
        });
        renderBankRulesTable();
        syncPayoutDesk();
        return cloudSaved;
    }

    async function deleteBankRule(bankName, docId) {
        if (!canManageRules()) return;
        if (docId && window.firebase && firebase.auth && firebase.auth().currentUser && firebase.firestore) {
            try {
                await firebase.firestore().collection('homeLoanCommissions').doc(docId).delete();
            } catch (err) {
                console.warn('Home Loan rule cloud delete failed:', err && err.message ? err.message : err);
                alert('⚠️ Cloud rule delete failed (Firestore rules/permission check karein). Removing locally.');
            }
        }
        var next = state.bankRules.filter(function (r) {
            return String((r && r.bankNbfc) || '').trim().toLowerCase() !== String(bankName || '').trim().toLowerCase();
        });
        state.bankRules = next;
        saveRulesLocal(next);
        renderBankRulesTable();
        syncPayoutDesk();
    }

    /* ---------------- Conditional Existing Lead Form Logic ---------------- */
    function syncStatusDropdownOptions(isHl) {
        var sel = document.getElementById('status');
        if (!sel) return;
        var prev = sel.value;
        HL_EXTRA_STATUSES.forEach(function (st) {
            var existing = sel.querySelector('option[value="' + st + '"]');
            if (isHl && !existing) {
                var o = el('option', { value: st }, st);
                var loginOpt = sel.querySelector('option[value="Login Done"]');
                if (loginOpt && loginOpt.nextSibling) sel.insertBefore(o, loginOpt.nextSibling);
                else sel.appendChild(o);
            } else if (!isHl && existing && prev !== st) {
                existing.remove();
            }
        });
        if (prev && sel.querySelector('option[value="' + prev + '"]')) sel.value = prev;
    }

    function applyProductFormVisibility() {
        var prodSel = document.getElementById('financeProduct');
        var vehRow = document.getElementById('vehicleSpecificFields');
        var hlBox = document.getElementById('homeLoanFieldsSection');
        var vehTypeSel = document.getElementById('vehType');
        var loanLbl = document.getElementById('lblLoanAmount');
        var rcLabel = document.getElementById('chkRc') && document.getElementById('chkRc').parentNode;

        var product = prodSel ? prodSel.value : 'New Car Finance';
        var isHl = product === HOME_LOAN_LABEL;
        if (vehRow) vehRow.style.display = isHl ? 'none' : 'flex';
        if (hlBox) hlBox.style.display = isHl ? 'block' : 'none';
        if (loanLbl) loanLbl.textContent = isHl ? 'Required Loan Amount (₹) *' : 'Requested Loan (₹) *';
        if (vehTypeSel) vehTypeSel.value = productToVehType(product);
        if (rcLabel && rcLabel.lastChild && rcLabel.lastChild.nodeType === 3) {
            rcLabel.lastChild.textContent = isHl ? ' Property Papers / Agreement' : ' RC Book / Valuation';
        }
        syncStatusDropdownOptions(isHl);
    }

    function clearHomeLoanFormInputs() {
        ['hlPropertyValue', 'hlPropertyType', 'hlPropertyLocation', 'hlMonthlyIncome', 'hlExistingEmi', 'hlPreferredBank'].forEach(function (id) {
            var n = document.getElementById(id);
            if (n) n.value = '';
        });
        var p = document.getElementById('hlLoanPurpose'); if (p) p.value = 'Purchase';
        var ps = document.getElementById('hlPropertyStatus'); if (ps) ps.value = 'Ready to Move';
        var emp = document.getElementById('hlEmploymentType'); if (emp) emp.value = 'Salaried';
    }

    function populateHomeLoanFormInputs(lead) {
        var setVal = function (id, val) { var n = document.getElementById(id); if (n) n.value = val === undefined || val === null ? '' : String(val); };
        setVal('hlLoanPurpose', lead.loanPurpose || 'Purchase');
        setVal('hlPropertyStatus', lead.propertyStatus || 'Ready to Move');
        setVal('hlPropertyValue', lead.propertyValue || '');
        setVal('hlPropertyType', lead.propertyType || '');
        setVal('hlPropertyLocation', lead.propertyLocation || '');
        setVal('hlEmploymentType', lead.employmentType || 'Salaried');
        setVal('hlMonthlyIncome', lead.monthlyIncome || '');
        setVal('hlExistingEmi', lead.existingEmi || '');
        setVal('hlPreferredBank', lead.preferredBank || lead.bankNbfc || '');
    }

    async function handleHomeLoanLeadSubmit(e) {
        var prodSel = document.getElementById('financeProduct');
        if (!prodSel || prodSel.value !== HOME_LOAN_LABEL) return;

        // Intercept ONLY Home Loan so car finance submit stays 100% untouched in app.js
        e.preventDefault();
        e.stopImmediatePropagation();

        var c = core();
        var editDocId = String((document.getElementById('editDocId') || {}).value || '').trim();
        var sessionUser = getUser();
        if (!canCreateEditLead()) { alert('Aapko lead create/edit karne ki permission nahi hai.'); return; }
        var scoped = getScopedLeads();
        if (editDocId && !scoped.some(function (item) { return item.docId === editDocId; })) {
            alert('Ye lead aapke access mein nahi hai.');
            return;
        }
        var customerName = String((document.getElementById('custName') || {}).value || '').trim();
        var mobileRaw = String((document.getElementById('mobile') || {}).value || '').replace(/\D/g, '');
        var requestedLoan = Math.max(0, toNum((document.getElementById('loanAmount') || {}).value));
        var currentStatus = String((document.getElementById('status') || {}).value || 'New');
        var approvedLoan = Math.max(0, toNum((document.getElementById('approvedAmount') || {}).value)) || requestedLoan;
        var disbursedLoan = Math.max(0, toNum((document.getElementById('disbursedAmount') || {}).value)) || approvedLoan;
        var disbursedDateVal = String((document.getElementById('disbursedDate') || {}).value || '').trim() || (currentStatus === 'Disbursed' ? todayStr() : '');
        var followDateVal = String((document.getElementById('followDate') || {}).value || '').trim();
        var bankNbfc = String((document.getElementById('bankNbfc') || {}).value || '').trim();
        var preferredBank = String((document.getElementById('hlPreferredBank') || {}).value || '').trim() || bankNbfc;

        if (!customerName) { alert('Customer name required hai.'); return; }
        if (!/^\d{10}$/.test(mobileRaw)) { alert('Mobile number 10 digits ka hona chahiye.'); return; }
        if (requestedLoan <= 0) { alert('Required Loan amount valid hona chahiye.'); return; }
        if (followDateVal && followDateVal < todayStr()) { alert('Past follow-up date select nahi kar sakte. Aaj ya future date select karein.'); return; }

        var prior = editDocId ? (scoped.find(function (item) { return item.docId === editDocId; }) || {}) : {};
        var priorDisbDate = String(prior.disbursedDate || '').slice(0, 10);
        if (disbursedDateVal && disbursedDateVal < todayStr() && disbursedDateVal !== priorDisbDate) {
            alert('Past disbursement date select nahi kar sakte. Aaj ya future date select karein.');
            return;
        }

        var leadsCol = typeof c.getLeadsCollection === 'function' ? c.getLeadsCollection() : null;
        if (!leadsCol || !window.firebase || !firebase.firestore) {
            alert('Firebase connection ready nahi hai. Login karke dobara try karein.');
            return;
        }

        var tenantIdTag = getTenantId();
        var rule = findRuleForBank(bankNbfc || preferredBank);
        var leadData = {
            name: customerName,
            mobile: mobileRaw,
            city: String((document.getElementById('city') || {}).value || '').trim(),
            vehModel: '',
            vehRegNo: '',
            vehType: HOME_LOAN_LABEL,
            financeProduct: HOME_LOAN_LABEL,
            product: HOME_LOAN_LABEL,
            dealerName: String((document.getElementById('dealerNameSelect') || {}).value || 'Direct Customer'),
            loanAmount: requestedLoan,
            requiredLoanAmount: requestedLoan,
            approvedAmount: approvedLoan,
            disbursedAmount: disbursedLoan,
            disbursedDate: disbursedDateVal,
            bankNbfc: bankNbfc || preferredBank,
            preferredBank: preferredBank,
            loanPurpose: String((document.getElementById('hlLoanPurpose') || {}).value || 'Purchase'),
            propertyValue: Math.max(0, toNum((document.getElementById('hlPropertyValue') || {}).value)),
            propertyLocation: String((document.getElementById('hlPropertyLocation') || {}).value || '').trim(),
            propertyType: String((document.getElementById('hlPropertyType') || {}).value || '').trim(),
            propertyStatus: String((document.getElementById('hlPropertyStatus') || {}).value || 'Ready to Move'),
            employmentType: String((document.getElementById('hlEmploymentType') || {}).value || 'Salaried'),
            monthlyIncome: Math.max(0, toNum((document.getElementById('hlMonthlyIncome') || {}).value)),
            existingEmi: Math.max(0, toNum((document.getElementById('hlExistingEmi') || {}).value)),
            status: currentStatus,
            followDate: followDateVal,
            lastConv: String((document.getElementById('lastConv') || {}).value || '').trim(),
            // Preserve strict customer conversion gate (never auto-convert leads!)
            isCustomer: prior.isCustomer === true ? true : false,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            updatedBy: (sessionUser && sessionUser.tenantId) ? sessionUser.tenantId : 'system',
            updatedByUserId: sessionUser && sessionUser.role === 'staff' ? String(sessionUser.staffId || sessionUser.docId || '') : '',
            updatedByUserName: sessionUser ? (sessionUser.name || sessionUser.fullName || sessionUser.staffLoginId || sessionUser.tenantId || 'system') : 'system'
        };

        // Keep Home Loan commission fields strictly separate from car finance 1.5% default
        if (!editDocId) {
            leadData.tenantId = tenantIdTag;
            leadData.createdBy = tenantIdTag;
            leadData.leadDate = todayStr();
            leadData.createdAt = firebase.firestore.FieldValue.serverTimestamp();
            leadData.createdByUser = leadData.updatedByUserName;
            leadData.createdByUserId = leadData.updatedByUserId;
            leadData.branchId = sessionUser && sessionUser.role === 'staff' ? String(sessionUser.branchId || sessionUser.staffBranchId || '') : '';
            leadData.branchName = sessionUser && sessionUser.role === 'staff' ? String(sessionUser.branchName || '') : '';
            leadData.hlCommissionPct = rule ? toNum(rule.commissionPct) : 0;
            leadData.hlCommissionFlat = rule ? Math.round(toNum(rule.commissionPerDisbursement)) : 0;
            leadData.hlDealerDsaShare = rule ? Math.round(toNum(rule.dealerDsaShare)) : 0;
            leadData.hlEmployeeShare = rule ? Math.round(toNum(rule.employeeShare)) : 0;
            leadData.hlOtherDeductions = rule ? Math.round(toNum(rule.otherDeductions)) : 0;
            leadData.hlPaidAmount = 0;
            leadData.payoutStatus = 'Pending';
            leadData.holdAmount = 0;
            leadData.holdReason = 'None';
            leadData.holdRemarks = '';
            leadData.holdStatus = 'None';
            leadData.rtoCharges = 0;
            leadData.rtoStatus = 'Not Applicable';
            leadData.statusHistory = [{
                fromStatus: null,
                toStatus: currentStatus,
                changedAt: new Date().toISOString(),
                actorRole: (sessionUser && sessionUser.role) || 'staff'
            }];
        } else {
            var hist = Array.isArray(prior.statusHistory) ? prior.statusHistory.slice() : [];
            if (prior.status !== currentStatus) {
                hist.push({
                    fromStatus: prior.status || 'New',
                    toStatus: currentStatus,
                    changedAt: new Date().toISOString(),
                    actorRole: (sessionUser && sessionUser.role) || 'staff'
                });
            }
            leadData.statusHistory = hist;
        }

        var saveBtn = document.getElementById('submitBtn');
        var oldText = saveBtn ? saveBtn.textContent : '';
        if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving...'; }
        try {
            if (editDocId) {
                await leadsCol.doc(editDocId).update(leadData);
            } else {
                await leadsCol.doc().set(leadData);
            }
            if (typeof window.resetForm === 'function') window.resetForm();
        } catch (err) {
            console.error('Home Loan lead save error:', err);
            alert('❌ Home Loan lead save nahi hui. Internet/Firebase permission check karein.');
        } finally {
            if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = oldText || 'Save to Cloud'; }
        }
    }

    /* ---------------- Dashboard Home Loan Metric Card ---------------- */
    function renderDashboardHomeLoanCard() {
        var card = document.getElementById('homeLoanDashboardCard');
        if (!card) return;
        var c = core();
        var selectedMonth = typeof c.selectedReportingMonth === 'function' ? c.selectedReportingMonth() : '';
        var monthOf = typeof c.reportingMonthOfLead === 'function' ? c.reportingMonthOfLead : function (l) {
            return String(l.disbursedDate || l.leadDate || '').slice(0, 7);
        };
        var scoped = getScopedLeads().filter(function (l) {
            if (!isHomeLoanLead(l)) return false;
            return !selectedMonth || monthOf(l) === selectedMonth;
        });

        var m = { total: scoped.length, login: 0, process: 0, sanctioned: 0, disbursed: 0, disbAmt: 0, rejected: 0 };
        scoped.forEach(function (l) {
            var st = String(l.status || '').trim();
            if (HL_LOGIN_STATUSES[st]) m.login++;
            if (HL_UNDER_PROCESS_STATUSES[st]) m.process++;
            if (st === 'Sanctioned') m.sanctioned++;
            if (st === 'Disbursed') {
                m.disbursed++;
                m.disbAmt += Math.max(0, toNum(l.disbursedAmount || l.approvedAmount || l.loanAmount));
            }
            if (st === 'Rejected') m.rejected++;
        });

        var setTxt = function (id, val) { var n = document.getElementById(id); if (n) n.textContent = val; };
        setTxt('hl-m-total', String(m.total));
        setTxt('hl-m-login', String(m.login));
        setTxt('hl-m-process', String(m.process));
        setTxt('hl-m-sanctioned', String(m.sanctioned));
        setTxt('hl-m-disbursed', String(m.disbursed));
        setTxt('hl-m-disb-amt', formatINR(m.disbAmt));
        setTxt('hl-m-rejected', String(m.rejected));
    }

    /* ---------------- Payout Desk Product-Wise Separation ---------------- */
    function updateModalHlPreview() {
        var preview = document.getElementById('ep_hlNetPreview');
        if (!preview) return;
        var base = Math.max(0, toNum((document.getElementById('ep_approvedAmt') || {}).value));
        var pct = Math.max(0, Math.min(100, toNum((document.getElementById('ep_hlCommPct') || {}).value)));
        var flat = Math.max(0, Math.round(toNum((document.getElementById('ep_hlCommFlat') || {}).value)));
        var dealer = Math.max(0, Math.round(toNum((document.getElementById('ep_hlDealerShare') || {}).value)));
        var emp = Math.max(0, Math.round(toNum((document.getElementById('ep_hlEmployeeShare') || {}).value)));
        var other = Math.max(0, Math.round(toNum((document.getElementById('ep_hlOtherDeductions') || {}).value)));
        var gross = Math.round((base * pct) / 100) + flat;
        var net = Math.max(0, gross - (dealer + emp + other));
        var paid = Math.max(0, Math.min(net, Math.round(toNum((document.getElementById('ep_hlPaidAmount') || {}).value))));
        var pending = Math.max(0, net - paid);
        preview.textContent = 'Gross: ' + formatINR(gross) + ' · Deductions: ' + formatINR(dealer + emp + other) + ' · Net Heritage Comm: ' + formatINR(net) + ' · Paid: ' + formatINR(paid) + ' · Pending: ' + formatINR(pending);
    }

    function extractDocIdFromRow(tr) {
        if (!tr) return '';
        var btns = tr.querySelectorAll('button[onclick]');
        for (var i = 0; i < btns.length; i++) {
            var handler = btns[i].getAttribute('onclick') || '';
            var m = /\(\s*'([^']+)'\s*\)/.exec(handler);
            if (m && m[1]) return m[1];
        }
        return '';
    }

    function syncPayoutDesk() {
        var monthVal = String((document.getElementById('payoutMonthFilter') || {}).value || '').trim();
        var prodFilter = String((document.getElementById('payoutProductFilter') || {}).value || 'All');
        state.payoutProductFilter = prodFilter;

        var disbursed = getScopedLeads().filter(function (l) {
            if (String(l.status || '').trim().toLowerCase() !== 'disbursed') return false;
            if (monthVal && String(l.disbursedDate || '').indexOf(monthVal) !== 0) return false;
            return true;
        });
        var leadById = {};
        disbursed.forEach(function (l) { if (l.docId) leadById[l.docId] = l; });

        var carGross = 0, carCuts = 0, carNet = 0, carRec = 0;
        var hl = { disb: 0, gross: 0, dealer: 0, emp: 0, other: 0, net: 0, paid: 0, pending: 0 };

        disbursed.forEach(function (l) {
            if (isHomeLoanLead(l)) {
                var p = calculateHomeLoanPayout(l);
                hl.disb += p.baseDisbursedAmount;
                hl.gross += p.grossCommission;
                hl.dealer += p.dealerDsaShare;
                hl.emp += p.employeeShare;
                hl.other += p.otherDeductions;
                hl.net += p.netHeritageCommission;
                hl.paid += p.paidAmount;
                hl.pending += p.pendingPayout;
            } else {
                var approvedBase = Math.max(0, toNum(l.approvedAmount || l.loanAmount));
                var rate = Math.max(0, toNum(l.commRate !== undefined ? l.commRate : 1.5));
                var gross = Math.round((approvedBase * rate) / 100);
                var cutType = l.dealerCutType || 'amount';
                var cutRaw = Math.max(0, toNum(l.dealerCutRaw !== undefined ? l.dealerCutRaw : l.dealerCut));
                var cut = cutType === 'percent' ? Math.round((approvedBase * cutRaw) / 100) : Math.round(cutRaw);
                var net = Math.max(0, gross - cut);
                var pStatus = String(l.payoutStatus || 'Pending');
                carGross += gross;
                carCuts += cut;
                carNet += net;
                if (pStatus === 'Received' || pStatus === 'Cleared') carRec += net;
            }
        });

        // Keep existing Car Finance summary cards strictly uncontaminated by Home Loan
        var setTxt = function (id, val) { var n = document.getElementById(id); if (n) n.textContent = val; };
        if (document.getElementById('payoutDeskTableBody')) {
            setTxt('sec-gross-comm', formatINR(carGross));
            setTxt('sec-dealer-cuts', formatINR(carCuts));
            setTxt('sec-net-comm', formatINR(carNet));
            setTxt('sec-received-payout', formatINR(carRec));
            setTxt('sec-margin-pct', (carGross > 0 ? ((carNet / carGross) * 100).toFixed(1) : '0.0') + '%');
        }

        // Populate isolated 8-metric Home Loan Payout Breakdown
        setTxt('hl-pay-disb', formatINR(hl.disb));
        setTxt('hl-pay-gross', formatINR(hl.gross));
        setTxt('hl-pay-dealer', formatINR(hl.dealer));
        setTxt('hl-pay-emp', formatINR(hl.emp));
        setTxt('hl-pay-other', formatINR(hl.other));
        setTxt('hl-pay-net', formatINR(hl.net));
        setTxt('hl-pay-paid', formatINR(hl.paid));
        setTxt('hl-pay-pending', formatINR(hl.pending));

        // Update payout rows: show product badge, isolated HL math, and apply product filter
        var tbody = document.getElementById('payoutDeskTableBody');
        if (tbody) {
            hlMutating = true;
            try {
                var rows = tbody.querySelectorAll('tr');
                Array.prototype.forEach.call(rows, function (tr, idx) {
                    var cells = tr.querySelectorAll('td');
                    if (cells.length < 10) {
                        tr.style.display = '';
                        return;
                    }
                    var rowDocId = extractDocIdFromRow(tr);
                    var lead = (rowDocId && leadById[rowDocId]) || disbursed[idx];
                    if (!lead) return;
                    var prod = inferFinanceProduct(lead);
                    var visible = prodFilter === 'All' || prodFilter === prod;
                    tr.style.display = visible ? '' : 'none';
                    if (isHomeLoanLead(lead)) {
                        var p = calculateHomeLoanPayout(lead);
                        var rateText = p.commissionPct + '%' + (p.commissionPerDisbursement ? ' +' + formatINR(p.commissionPerDisbursement) : '');
                        if (cells[5].textContent !== rateText) cells[5].textContent = rateText;
                        var grossText = formatINR(p.grossCommission);
                        if (cells[6].textContent !== grossText) cells[6].textContent = grossText;
                        var dedText = formatINR(p.dealerDsaShare + p.employeeShare + p.otherDeductions);
                        if (cells[7].textContent !== dedText) cells[7].textContent = dedText;
                        var netText = formatINR(p.netHeritageCommission);
                        if (cells[8].textContent !== netText) cells[8].textContent = netText;
                        if (!cells[0].querySelector('.haf-hl-row-tag')) {
                            cells[0].appendChild(el('span', { className: 'haf-pill warn haf-hl-row-tag', style: 'margin-left:4px;font-size:0.6rem;' }, HOME_LOAN_LABEL));
                        }
                    }
                });
            } finally {
                hlMutating = false;
            }
        }
    }

    async function handleHomeLoanPayoutSubmit(e) {
        if (!state.editingPayoutIsHl || !state.editingPayoutDocId) return;
        e.preventDefault();
        e.stopImmediatePropagation();

        var leadsCol = typeof core().getLeadsCollection === 'function' ? core().getLeadsCollection() : null;
        if (!leadsCol) return;

        var base = Math.max(0, toNum((document.getElementById('ep_approvedAmt') || {}).value));
        var pct = Math.max(0, Math.min(100, toNum((document.getElementById('ep_hlCommPct') || {}).value)));
        var flat = Math.max(0, Math.round(toNum((document.getElementById('ep_hlCommFlat') || {}).value)));
        var dealer = Math.max(0, Math.round(toNum((document.getElementById('ep_hlDealerShare') || {}).value)));
        var emp = Math.max(0, Math.round(toNum((document.getElementById('ep_hlEmployeeShare') || {}).value)));
        var other = Math.max(0, Math.round(toNum((document.getElementById('ep_hlOtherDeductions') || {}).value)));
        var gross = Math.round((base * pct) / 100) + flat;
        var net = Math.max(0, gross - (dealer + emp + other));
        var paid = Math.max(0, Math.min(net, Math.round(toNum((document.getElementById('ep_hlPaidAmount') || {}).value))));
        var pStatus = String((document.getElementById('ep_status') || {}).value || 'Pending');

        try {
            await leadsCol.doc(state.editingPayoutDocId).update({
                approvedAmount: base,
                hlCommissionPct: pct,
                hlCommissionFlat: flat,
                hlGrossCommission: gross,
                hlDealerDsaShare: dealer,
                hlEmployeeShare: emp,
                hlOtherDeductions: other,
                hlNetCommission: net,
                hlPaidAmount: paid,
                hlPendingPayout: Math.max(0, net - paid),
                payoutStatus: pStatus,
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            var modal = document.getElementById('editPayoutModal');
            if (modal) modal.style.display = 'none';
            state.editingPayoutIsHl = false;
            state.editingPayoutDocId = '';
            if (typeof window.renderPayoutDeskTable === 'function') window.renderPayoutDeskTable();
            syncPayoutDesk();
        } catch (err) {
            console.error('Home Loan payout save error:', err);
            alert('❌ Home Loan payout save nahi hua.');
        }
    }

    /* ---------------- Product Filters & Analytics Breakdown ---------------- */
    function buildProductSelect(id, label) {
        var sel = el('select', { id: id, 'aria-label': label, style: 'width:170px;' });
        sel.appendChild(el('option', { value: 'All' }, 'All Products'));
        FINANCE_PRODUCTS.forEach(function (p) { sel.appendChild(el('option', { value: p }, p)); });
        return sel;
    }

    function filterTableByProduct(tbodyId, productVal) {
        var tbody = document.getElementById(tbodyId);
        if (!tbody) return;
        var leadById = {};
        getScopedLeads().forEach(function (l) { if (l && l.docId) leadById[l.docId] = l; });
        Array.prototype.forEach.call(tbody.querySelectorAll('tr'), function (tr) {
            var cells = tr.querySelectorAll('td');
            if (cells.length <= 2) {
                tr.dataset.hafHideProd = '0';
                tr.style.display = '';
                return;
            }
            var matched = true;
            if (productVal !== 'All') {
                var docId = extractDocIdFromRow(tr);
                var lead = docId ? leadById[docId] : null;
                if (lead) {
                    matched = inferFinanceProduct(lead) === productVal;
                } else {
                    // Fallback only if a row has zero action buttons carrying a docId
                    var txt = tr.textContent || '';
                    if (productVal === HOME_LOAN_LABEL) matched = /home loan/i.test(txt);
                    else if (productVal === 'Used Car Finance') matched = /\bused\b/i.test(txt);
                    else if (productVal === 'Commercial Vehicle Finance') matched = /\bcommercial\b/i.test(txt);
                    else if (productVal === 'Car Refinance') matched = /refinance/i.test(txt);
                    else matched = !/home loan/i.test(txt) && !/\bused\b|\bcommercial\b|refinance/i.test(txt);
                }
            }
            tr.dataset.hafHideProd = matched ? '0' : '1';
            var hiddenByHold = tbodyId === 'disbursedHubTableBody' && tr.dataset.hafHideHold === '1';
            tr.style.display = (matched && !hiddenByHold) ? '' : 'none';
        });
    }

    function renderAnalyticsProductBreakdown() {
        var box = document.getElementById('analyticsProductBreakdown');
        if (!box) return;
        box.textContent = '';
        var monthVal = String((document.getElementById('analyticsMonthFilter') || {}).value || '').trim();
        var filterProd = state.analyticsProductFilter;
        var buckets = {};
        FINANCE_PRODUCTS.forEach(function (p) { buckets[p] = { leads: 0, disbursed: 0, volume: 0 }; });

        getScopedLeads().forEach(function (l) {
            var ref = String(l.disbursedDate || l.leadDate || '').slice(0, 10);
            if (monthVal && ref.indexOf(monthVal) !== 0) return;
            var p = inferFinanceProduct(l);
            buckets[p].leads++;
            if (String(l.status || '').toLowerCase() === 'disbursed') {
                buckets[p].disbursed++;
                buckets[p].volume += Math.max(0, toNum(l.disbursedAmount || l.approvedAmount || l.loanAmount));
            }
        });

        FINANCE_PRODUCTS.forEach(function (p) {
            if (filterProd !== 'All' && filterProd !== p) return;
            var b = buckets[p];
            var card = el('div', { className: 'haf-kpi-card' });
            card.appendChild(el('span', { className: 'haf-kpi-label' }, p));
            card.appendChild(el('span', { className: 'haf-kpi-val ' + (p === HOME_LOAN_LABEL ? 'gold' : 'blue') }, String(b.leads)));
            card.appendChild(el('span', { className: 'haf-kpi-sub' }, 'Disbursed: ' + b.disbursed + ' · ' + formatINR(b.volume)));
            box.appendChild(card);
        });
    }

    function injectFiltersIntoExistingViews() {
        // 1. Existing Pipeline table product filter
        var filterStatus = document.getElementById('filterStatus');
        if (filterStatus && !document.getElementById('pipelineProductFilter')) {
            var pSel = buildProductSelect('pipelineProductFilter', 'Pipeline Product Filter');
            pSel.addEventListener('change', function () {
                state.pipelineProductFilter = pSel.value;
                filterTableByProduct('leadsTableBody', pSel.value);
            });
            filterStatus.parentNode.insertBefore(pSel, filterStatus);
        }

        // 2. Existing Disbursed Hub product filter
        var disbMonth = document.getElementById('disbursedMonthFilter');
        if (disbMonth && !document.getElementById('disbursedProductFilter')) {
            var dSel = buildProductSelect('disbursedProductFilter', 'Disbursed Product Filter');
            dSel.addEventListener('change', function () {
                state.disbursedProductFilter = dSel.value;
                filterTableByProduct('disbursedHubTableBody', dSel.value);
            });
            disbMonth.parentNode.parentNode.insertBefore(dSel, disbMonth.parentNode);
        }

        // 3. Existing Analytics product filter & breakdown card
        var anControls = document.querySelector('#view-analytics .haf-analytics-controls');
        if (anControls && !document.getElementById('analyticsProductFilter')) {
            var aSel = buildProductSelect('analyticsProductFilter', 'Analytics Product Filter');
            aSel.addEventListener('change', function () {
                state.analyticsProductFilter = aSel.value;
                renderAnalyticsProductBreakdown();
            });
            anControls.insertBefore(aSel, anControls.firstChild);
        }
        var anContent = document.getElementById('analyticsContentArea');
        if (anContent && !document.getElementById('analyticsProductBreakdownCard')) {
            var card = el('div', { id: 'analyticsProductBreakdownCard', className: 'haf-section-card', style: 'margin-top:16px;' });
            card.appendChild(el('h3', null, 'Product-Wise Finance Breakdown (incl. Home Loan)'));
            card.appendChild(el('div', { id: 'analyticsProductBreakdown', className: 'haf-kpi-grid', style: 'margin-bottom:0;' }));
            anContent.appendChild(card);
        }
    }

    /* ---------------- Non-Invasive Hooks into Existing app.js ---------------- */
    function installHooks() {
        var prodSel = document.getElementById('financeProduct');
        if (prodSel && !prodSel._hlBound) {
            prodSel._hlBound = true;
            prodSel.addEventListener('change', applyProductFormVisibility);
        }

        var leadForm = document.getElementById('leadForm');
        if (leadForm && !leadForm._hlCaptureBound) {
            leadForm._hlCaptureBound = true;
            leadForm.addEventListener('submit', handleHomeLoanLeadSubmit, true);
        }

        var payoutForm = document.querySelector('#editPayoutModal form');
        if (payoutForm && !payoutForm._hlCaptureBound) {
            payoutForm._hlCaptureBound = true;
            payoutForm.addEventListener('submit', handleHomeLoanPayoutSubmit, true);
        }

        var payoutFilter = document.getElementById('payoutProductFilter');
        if (payoutFilter && !payoutFilter._hlBound) {
            payoutFilter._hlBound = true;
            payoutFilter.addEventListener('change', syncPayoutDesk);
        }

        var ruleBtn = document.getElementById('hlRuleSaveBtn');
        if (ruleBtn && !ruleBtn._hlBound) {
            ruleBtn._hlBound = true;
            ruleBtn.addEventListener('click', saveBankRule);
        }

        ['ep_approvedAmt', 'ep_hlCommPct', 'ep_hlCommFlat', 'ep_hlDealerShare', 'ep_hlEmployeeShare', 'ep_hlOtherDeductions', 'ep_hlPaidAmount'].forEach(function (id) {
            var n = document.getElementById(id);
            if (n && !n._hlBound) {
                n._hlBound = true;
                n.addEventListener('input', updateModalHlPreview);
            }
        });

        ['liveMonthFilter', 'disbursedMonthFilter', 'payoutMonthFilter', 'analyticsMonthFilter'].forEach(function (id) {
            var n = document.getElementById(id);
            if (n && !n._hlBound) {
                n._hlBound = true;
                n.addEventListener('change', function () {
                    setTimeout(function () {
                        renderDashboardHomeLoanCard();
                        syncPayoutDesk();
                        renderAnalyticsProductBreakdown();
                    }, 30);
                });
            }
        });

        // Wrap window.editLead so editing any lead populates Finance Product & Home Loan fields
        if (typeof window.editLead === 'function' && !window.editLead._hlWrapped) {
            var origEdit = window.editLead;
            var wrappedEdit = function (docId) {
                var lead = getScopedLeads().find(function (item) { return item.docId === docId; });
                var res = origEdit.apply(this, arguments);
                if (lead && prodSel) {
                    prodSel.value = inferFinanceProduct(lead);
                    applyProductFormVisibility();
                    if (isHomeLoanLead(lead)) {
                        populateHomeLoanFormInputs(lead);
                        var stSel = document.getElementById('status');
                        if (stSel && lead.status) stSel.value = lead.status;
                    } else {
                        clearHomeLoanFormInputs();
                    }
                }
                return res;
            };
            wrappedEdit._hlWrapped = true;
            window.editLead = wrappedEdit;
        }

        // Wrap window.resetForm so resetting returns cleanly to default car finance state
        if (typeof window.resetForm === 'function' && !window.resetForm._hlWrapped) {
            var origReset = window.resetForm;
            var wrappedReset = function () {
                var res = origReset.apply(this, arguments);
                if (prodSel) prodSel.value = 'New Car Finance';
                clearHomeLoanFormInputs();
                applyProductFormVisibility();
                return res;
            };
            wrappedReset._hlWrapped = true;
            window.resetForm = wrappedReset;
        }

        // Wrap window.openPayoutModal so Home Loan rows use independent commission fields inside the existing modal
        if (typeof window.openPayoutModal === 'function' && !window.openPayoutModal._hlWrapped) {
            var origOpenPayout = window.openPayoutModal;
            var wrappedOpenPayout = function (docId) {
                var lead = getScopedLeads().find(function (item) { return item.docId === docId; });
                var res = origOpenPayout.apply(this, arguments);
                var hlWrap = document.getElementById('hlPayoutModalFields');
                var carRate = document.getElementById('ep_commRate');
                var carCut = document.getElementById('ep_dealerCutVal');
                var title = document.getElementById('ep_modalTitle');
                var isHl = lead && isHomeLoanLead(lead);

                state.editingPayoutDocId = docId || '';
                state.editingPayoutIsHl = Boolean(isHl);

                if (hlWrap) hlWrap.style.display = isHl ? 'block' : 'none';
                [carRate, carCut].forEach(function (inp) {
                    if (!inp) return;
                    inp.required = !isHl;
                    var row = inp.closest('.form-group');
                    if (row) row.style.display = isHl ? 'none' : 'flex';
                });
                var calcRow = document.getElementById('ep_calcCutAmt');
                if (calcRow && calcRow.closest('.form-group')) calcRow.closest('.form-group').style.display = isHl ? 'none' : 'flex';

                if (isHl && lead) {
                    var p = calculateHomeLoanPayout(lead);
                    if (title) title.textContent = '🏠 Edit Home Loan Payout (Isolated Ledger)';
                    var setVal = function (id, val) { var n = document.getElementById(id); if (n) n.value = String(val); };
                    setVal('ep_hlCommPct', p.commissionPct);
                    setVal('ep_hlCommFlat', p.commissionPerDisbursement);
                    setVal('ep_hlDealerShare', p.dealerDsaShare);
                    setVal('ep_hlEmployeeShare', p.employeeShare);
                    setVal('ep_hlOtherDeductions', p.otherDeductions);
                    setVal('ep_hlPaidAmount', p.paidAmount);
                    updateModalHlPreview();
                } else if (title) {
                    title.textContent = '💰 Edit Payout & Commission Calculator';
                }
                return res;
            };
            wrappedOpenPayout._hlWrapped = true;
            window.openPayoutModal = wrappedOpenPayout;
        }

        // Hook existing hafUpgrades.onDataUpdated() so dashboard card & payout breakdown stay always fresh
        if (window.hafUpgrades && typeof window.hafUpgrades.onDataUpdated === 'function' && !window.hafUpgrades.onDataUpdated._hlWrapped) {
            var origUpdated = window.hafUpgrades.onDataUpdated;
            var wrappedUpdated = function () {
                var r = origUpdated.apply(this, arguments);
                renderDashboardHomeLoanCard();
                syncPayoutDesk();
                renderAnalyticsProductBreakdown();
                filterTableByProduct('leadsTableBody', state.pipelineProductFilter);
                filterTableByProduct('disbursedHubTableBody', state.disbursedProductFilter);
                return r;
            };
            wrappedUpdated._hlWrapped = true;
            window.hafUpgrades.onDataUpdated = wrappedUpdated;
        }

        // Wrap window.clearPipelineFilters so clearing resets product filter too
        if (typeof window.clearPipelineFilters === 'function' && !window.clearPipelineFilters._hlWrapped) {
            var origClear = window.clearPipelineFilters;
            var wrappedClear = function () {
                state.pipelineProductFilter = 'All';
                var pSel = document.getElementById('pipelineProductFilter');
                if (pSel) pSel.value = 'All';
                var r = origClear.apply(this, arguments);
                filterTableByProduct('leadsTableBody', 'All');
                return r;
            };
            wrappedClear._hlWrapped = true;
            window.clearPipelineFilters = wrappedClear;
        }

        // Refresh on switchView without introducing any new tab
        if (typeof window.switchView === 'function' && !window.switchView._hlWrapped) {
            var origSwitch = window.switchView;
            var wrappedSwitch = function (viewKey) {
                var r = origSwitch.apply(this, arguments);
                setTimeout(function () {
                    renderDashboardHomeLoanCard();
                    if (viewKey === 'payoutdesk') {
                        syncRulesFromFirestore();
                        syncPayoutDesk();
                    }
                    if (viewKey === 'analytics') renderAnalyticsProductBreakdown();
                }, 40);
                return r;
            };
            wrappedSwitch._hlWrapped = true;
            window.switchView = wrappedSwitch;
        }

        // Observe closure-scoped table re-renders in app.js (search, status, All Months, zero-row months)
        if (typeof MutationObserver === 'function') {
            var observeTable = function (tbodyId, callback) {
                var node = document.getElementById(tbodyId);
                if (!node || node._hlObserved) return;
                node._hlObserved = true;
                var obs = new MutationObserver(function () {
                    if (hlMutating) return;
                    callback();
                });
                obs.observe(node, { childList: true });
            };
            observeTable('leadsTableBody', function () {
                renderDashboardHomeLoanCard();
                filterTableByProduct('leadsTableBody', state.pipelineProductFilter);
            });
            observeTable('disbursedHubTableBody', function () {
                filterTableByProduct('disbursedHubTableBody', state.disbursedProductFilter);
            });
            observeTable('payoutDeskTableBody', function () {
                syncPayoutDesk();
            });
        }

        // Replace prompt()-based window.revertToLive with an iframe-safe in-app modal
        // supporting both Home Loan and Car Finance statuses plus full audit trail.
        installRevertStatusModal();
    }

    function showToast(msg) {
        var wrap = document.getElementById('hafToastWrap');
        if (!wrap) {
            wrap = el('div', { id: 'hafToastWrap', className: 'haf-toast-wrap', 'aria-live': 'polite' });
            document.body.appendChild(wrap);
        }
        var toast = el('div', { className: 'haf-toast' }, msg);
        wrap.appendChild(toast);
        setTimeout(function () { if (toast.parentNode) toast.remove(); }, 3600);
    }

    function getRevertModalElements() {
        var modal = document.getElementById('revertStatusModal');
        if (modal) return modal;
        modal = el('div', {
            id: 'revertStatusModal',
            className: 'modal-overlay',
            style: 'display:none;z-index:1000005;',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': 'revertStatusModalTitle'
        });
        var box = el('div', { className: 'modal-content', style: 'max-width:460px;' });
        var hdr = el('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;' });
        hdr.appendChild(el('h3', { id: 'revertStatusModalTitle', style: 'margin:0;color:var(--primary);font-size:1.05rem;' }, '↩ Revert Disbursed Case to Live Pipeline'));
        hdr.appendChild(el('button', {
            type: 'button',
            className: 'btn-action',
            style: 'padding:4px 10px;',
            'aria-label': 'Close Revert Modal',
            onClick: closeRevertStatusModal
        }, '✕'));
        box.appendChild(hdr);

        box.appendChild(el('div', {
            id: 'hlRevertSummary',
            style: 'padding:10px 12px;border-radius:8px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.1);font-size:0.84rem;color:var(--text-main);margin-bottom:14px;'
        }));

        var statusGroup = el('div', { className: 'form-group', style: 'margin-bottom:12px;' });
        statusGroup.appendChild(el('label', { for: 'hlRevertTargetStatus', style: 'display:block;margin-bottom:5px;font-weight:600;' }, 'Select Target Live Status *'));
        statusGroup.appendChild(el('select', { id: 'hlRevertTargetStatus', style: 'width:100%;' }));
        box.appendChild(statusGroup);

        var reasonGroup = el('div', { className: 'form-group', style: 'margin-bottom:12px;' });
        reasonGroup.appendChild(el('label', { for: 'hlRevertReason', style: 'display:block;margin-bottom:5px;font-weight:600;' }, 'Revert Reason / Remarks (Optional)'));
        reasonGroup.appendChild(el('textarea', {
            id: 'hlRevertReason',
            rows: '2',
            placeholder: 'e.g. Pending bank verification / correction required',
            style: 'width:100%;resize:vertical;'
        }));
        box.appendChild(reasonGroup);

        box.appendChild(el('div', {
            id: 'hlRevertNote',
            style: 'font-size:0.76rem;color:var(--text-muted);margin-bottom:12px;'
        }, 'Original disbursed date & payout history safe rahegi; case turant Disbursed Files aur Payout Desk se hatkar Live Pipeline mein dikhega.'));

        box.appendChild(el('div', {
            id: 'hlRevertError',
            className: 'haf-status-msg',
            style: 'display:none;margin-bottom:12px;'
        }));

        var actions = el('div', { style: 'display:flex;justify-content:flex-end;gap:10px;margin-top:6px;' });
        actions.appendChild(el('button', {
            type: 'button',
            className: 'btn-action',
            onClick: closeRevertStatusModal
        }, 'Cancel'));
        actions.appendChild(el('button', {
            type: 'button',
            id: 'hlRevertConfirmBtn',
            className: 'btn-action',
            style: 'background:var(--primary);color:#111;font-weight:700;',
            onClick: submitRevertStatus
        }, '↩ Confirm Revert'));
        box.appendChild(actions);

        modal.appendChild(box);
        modal.addEventListener('click', function (ev) {
            if (ev.target === modal) closeRevertStatusModal();
        });
        document.body.appendChild(modal);
        return modal;
    }

    function setRevertError(msg) {
        var box = document.getElementById('hlRevertError');
        if (!box) return;
        if (!msg) {
            box.style.display = 'none';
            box.className = 'haf-status-msg';
            box.textContent = '';
            return;
        }
        box.style.display = 'block';
        box.className = 'haf-status-msg err';
        box.textContent = msg;
    }

    function closeRevertStatusModal() {
        var modal = document.getElementById('revertStatusModal');
        if (modal) modal.style.display = 'none';
        state.revertingDocId = '';
        setRevertError('');
    }

    function openRevertStatusModal(docId) {
        var scoped = getScopedLeads();
        var lead = scoped.find(function (item) { return item.docId === docId; });
        if (!lead) {
            showToast('❌ Ye case aapke access mein nahi mila.');
            return;
        }
        if (!canCreateEditLead()) {
            showToast('❌ Aapko case revert karne ki permission nahi hai.');
            return;
        }
        var modal = getRevertModalElements();
        state.revertingDocId = docId;
        setRevertError('');

        var isHl = isHomeLoanLead(lead);
        var prodLabel = inferFinanceProduct(lead);
        var summary = document.getElementById('hlRevertSummary');
        if (summary) {
            var amt = Math.max(0, toNum(lead.disbursedAmount || lead.approvedAmount || lead.loanAmount));
            summary.textContent = '';
            summary.appendChild(el('div', { style: 'font-weight:700;margin-bottom:4px;' }, (lead.name || 'Unnamed Customer') + ' · ' + prodLabel));
            summary.appendChild(el('div', { style: 'color:var(--text-muted);font-size:0.78rem;' },
                'Current Status: Disbursed · Amount: ' + formatINR(amt) + (lead.disbursedDate ? ' · Disbursed: ' + lead.disbursedDate : '')
            ));
        }

        var allowed = isHl
            ? ['Sanctioned', 'Technical Verification', 'Legal Verification', 'Property Verification', 'Under Process', 'Login Done', 'Documents Pending', 'Contacted', 'New']
            : ['Sanctioned', 'Login Done', 'Documents Pending', 'Contacted', 'New'];
        var sel = document.getElementById('hlRevertTargetStatus');
        if (sel) {
            sel.textContent = '';
            allowed.forEach(function (st) {
                sel.appendChild(el('option', { value: st }, st));
            });
            sel.value = 'Sanctioned';
        }
        var reasonEl = document.getElementById('hlRevertReason');
        if (reasonEl) reasonEl.value = '';

        var btn = document.getElementById('hlRevertConfirmBtn');
        if (btn) { btn.disabled = false; btn.textContent = '↩ Confirm Revert'; }
        modal.style.display = 'flex';
    }

    async function submitRevertStatus() {
        var docId = state.revertingDocId;
        if (!docId) return;
        if (!canCreateEditLead()) {
            setRevertError('Aapko is case ka status change karne ki permission nahi hai.');
            return;
        }
        var c = core();
        var leadsCol = typeof c.getLeadsCollection === 'function' ? c.getLeadsCollection() : null;
        if (!leadsCol || !window.firebase || !firebase.firestore) {
            setRevertError('Firebase connection ready nahi hai. Dobara login karke try karein.');
            return;
        }
        var lead = getScopedLeads().find(function (item) { return item.docId === docId; });
        if (!lead) {
            setRevertError('Case record nahi mila ya access denied hai.');
            return;
        }
        var targetStatus = String((document.getElementById('hlRevertTargetStatus') || {}).value || '').trim();
        var reason = String((document.getElementById('hlRevertReason') || {}).value || '').trim();
        var isHl = isHomeLoanLead(lead);
        var allowed = isHl
            ? ['Sanctioned', 'Technical Verification', 'Legal Verification', 'Property Verification', 'Under Process', 'Login Done', 'Documents Pending', 'Contacted', 'New']
            : ['Sanctioned', 'Login Done', 'Documents Pending', 'Contacted', 'New'];
        if (allowed.indexOf(targetStatus) === -1) {
            setRevertError('Invalid target status select hua hai.');
            return;
        }

        var sessionUser = getUser();
        var actorName = sessionUser ? (sessionUser.name || sessionUser.fullName || sessionUser.staffLoginId || sessionUser.tenantId || 'system') : 'system';
        var hist = Array.isArray(lead.statusHistory) ? lead.statusHistory.slice() : [];
        hist.push({
            fromStatus: lead.status || 'Disbursed',
            toStatus: targetStatus,
            changedAt: new Date().toISOString(),
            actorRole: (sessionUser && sessionUser.role) || 'staff',
            actorName: actorName,
            remarks: reason || 'Reverted from Disbursed Files'
        });

        var payload = {
            status: targetStatus,
            revertedFromStatus: lead.status || 'Disbursed',
            revertedAt: new Date().toISOString(),
            revertedByUserName: actorName,
            statusHistory: hist,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            updatedBy: (sessionUser && sessionUser.tenantId) ? sessionUser.tenantId : 'system',
            updatedByUserId: sessionUser && sessionUser.role === 'staff' ? String(sessionUser.staffId || sessionUser.docId || '') : '',
            updatedByUserName: actorName
        };
        if (reason) {
            payload.revertReason = reason;
            payload.lastConv = (lead.lastConv ? String(lead.lastConv) + ' | ' : '') + 'Reverted to ' + targetStatus + ': ' + reason;
        }

        var btn = document.getElementById('hlRevertConfirmBtn');
        if (btn) { btn.disabled = true; btn.textContent = 'Reverting...'; }
        setRevertError('');
        try {
            await leadsCol.doc(docId).update(payload);
            var leadMonth = typeof c.reportingMonthOfLead === 'function' ? c.reportingMonthOfLead(lead) : '';
            closeRevertStatusModal();

            // Sync Live Pipeline month selector so the reverted case is immediately visible
            var liveMonthEl = document.getElementById('liveMonthFilter');
            if (liveMonthEl && leadMonth && /^\d{4}-\d{2}$/.test(leadMonth) && liveMonthEl.value !== leadMonth) {
                liveMonthEl.value = leadMonth;
                try { liveMonthEl.dispatchEvent(new Event('change')); } catch (_) {}
            }
            if (typeof window.switchView === 'function') window.switchView('pipeline');
            renderDashboardHomeLoanCard();
            syncPayoutDesk();
            renderAnalyticsProductBreakdown();
            showToast('✅ ' + (lead.name || 'Case') + ' ko "' + targetStatus + '" par revert kar diya gaya.');
        } catch (err) {
            console.error('Revert status modal error:', err);
            var code = err && err.code ? ' (' + err.code + ')' : '';
            setRevertError('Revert save nahi hua' + code + '. Internet ya Firebase permission check karein.');
            if (btn) { btn.disabled = false; btn.textContent = '↩ Confirm Revert'; }
        }
    }

    function installRevertStatusModal() {
        if (!document._hlRevertEscBound) {
            document._hlRevertEscBound = true;
            document.addEventListener('keydown', function (ev) {
                if (ev.key === 'Escape') {
                    var modal = document.getElementById('revertStatusModal');
                    if (modal && modal.style.display === 'flex') closeRevertStatusModal();
                }
            });
        }
        if (typeof window.revertToLive !== 'function' || !window.revertToLive._hlModalWrapped) {
            var wrappedRevert = function (docId) {
                openRevertStatusModal(docId);
            };
            wrappedRevert._hlModalWrapped = true;
            window.revertToLive = wrappedRevert;
        }
        installSafeLeadActionModals();
    }

    function canDeleteLead() {
        var u = getUser();
        if (!u) return false;
        if (String(u.role || '').toLowerCase() !== 'staff') return true;
        var staffRole = String(u.staffRole || u.roleName || u.designation || '').trim();
        var matrix = u.rolePermissions && typeof u.rolePermissions === 'object' ? u.rolePermissions : {};
        if (Array.isArray(matrix[staffRole]) && matrix[staffRole].indexOf('Leads · Delete') !== -1) return true;
        return staffRole === 'Administrator';
    }

    function createActionModal(opts) {
        var existing = document.getElementById(opts.id);
        if (existing) return existing;
        var modal = el('div', {
            id: opts.id,
            className: 'modal-overlay',
            style: 'display:none;z-index:1000006;',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': opts.id + 'Title'
        });
        var box = el('div', { className: 'modal-content', style: 'max-width:440px;' });
        var hdr = el('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;' });
        hdr.appendChild(el('h3', { id: opts.id + 'Title', style: 'margin:0;color:' + (opts.titleColor || 'var(--primary)') + ';font-size:1.05rem;' }, opts.title));
        hdr.appendChild(el('button', {
            type: 'button',
            className: 'btn-action',
            style: 'padding:4px 10px;',
            'aria-label': 'Close Modal',
            onClick: opts.onClose
        }, '✕'));
        box.appendChild(hdr);

        box.appendChild(el('div', {
            id: opts.id + 'Summary',
            style: 'padding:10px 12px;border-radius:8px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.1);font-size:0.84rem;color:var(--text-main);margin-bottom:12px;'
        }));

        if (opts.extraNode) box.appendChild(opts.extraNode);

        if (opts.note) {
            box.appendChild(el('div', {
                style: 'font-size:0.78rem;color:var(--text-muted);margin-bottom:12px;'
            }, opts.note));
        }

        box.appendChild(el('div', {
            id: opts.id + 'Error',
            className: 'haf-status-msg',
            style: 'display:none;margin-bottom:12px;'
        }));

        var actions = el('div', { style: 'display:flex;justify-content:flex-end;gap:10px;margin-top:6px;' });
        actions.appendChild(el('button', { type: 'button', className: 'btn-action', onClick: opts.onClose }, 'Cancel'));
        actions.appendChild(el('button', {
            type: 'button',
            id: opts.id + 'ConfirmBtn',
            className: 'btn-action',
            style: opts.confirmStyle || 'background:var(--primary);color:#111;font-weight:700;',
            onClick: opts.onConfirm
        }, opts.confirmLabel || 'Confirm'));
        box.appendChild(actions);

        modal.appendChild(box);
        modal.addEventListener('click', function (ev) {
            if (ev.target === modal) opts.onClose();
        });
        document.body.appendChild(modal);
        return modal;
    }

    function setActionModalError(modalId, msg) {
        var box = document.getElementById(modalId + 'Error');
        if (!box) return;
        if (!msg) {
            box.style.display = 'none';
            box.className = 'haf-status-msg';
            box.textContent = '';
            return;
        }
        box.style.display = 'block';
        box.className = 'haf-status-msg err';
        box.textContent = msg;
    }

    function closeDeleteLeadModal() {
        var m = document.getElementById('deleteLeadModal');
        if (m) m.style.display = 'none';
        state.deletingDocId = '';
        setActionModalError('deleteLeadModal', '');
    }

    function openDeleteLeadModal(docId) {
        if (!canDeleteLead()) {
            showToast('❌ Aapko lead delete karne ki permission nahi hai.');
            return;
        }
        var lead = getScopedLeads().find(function (item) { return item.docId === docId; });
        if (!lead) {
            showToast('❌ Ye lead aapke access mein nahi hai.');
            return;
        }
        var modal = createActionModal({
            id: 'deleteLeadModal',
            title: '🗑️ Delete Lead Permanently',
            titleColor: '#f87171',
            note: 'Warning: Ye lead Cloud (Firestore) se permanently delete ho jayegi aur undo nahi ho sakti.',
            confirmLabel: '🗑️ Delete Permanently',
            confirmStyle: 'background:#dc2626;color:#fff;font-weight:700;',
            onClose: closeDeleteLeadModal,
            onConfirm: submitDeleteLead
        });
        state.deletingDocId = docId;
        setActionModalError('deleteLeadModal', '');
        var summary = document.getElementById('deleteLeadModalSummary');
        if (summary) {
            summary.textContent = '';
            summary.appendChild(el('div', { style: 'font-weight:700;margin-bottom:4px;' }, (lead.name || 'Unnamed Customer') + ' · ' + inferFinanceProduct(lead)));
            summary.appendChild(el('div', { style: 'color:var(--text-muted);font-size:0.78rem;' },
                'Mobile: ' + (lead.mobile || '-') + ' · Status: ' + (lead.status || 'New') +
                ' · Loan: ' + formatINR(toNum(lead.disbursedAmount || lead.approvedAmount || lead.loanAmount))
            ));
        }
        var btn = document.getElementById('deleteLeadModalConfirmBtn');
        if (btn) { btn.disabled = false; btn.textContent = '🗑️ Delete Permanently'; }
        modal.style.display = 'flex';
    }

    async function submitDeleteLead() {
        var docId = state.deletingDocId;
        if (!docId) return;
        if (!canDeleteLead()) {
            setActionModalError('deleteLeadModal', 'Aapko lead delete karne ki permission nahi hai.');
            return;
        }
        var c = core();
        var leadsCol = typeof c.getLeadsCollection === 'function' ? c.getLeadsCollection() : null;
        if (!leadsCol || !window.firebase || !firebase.firestore) {
            setActionModalError('deleteLeadModal', 'Firebase connection ready nahi hai. Dobara login karke try karein.');
            return;
        }
        var lead = getScopedLeads().find(function (item) { return item.docId === docId; });
        var leadName = (lead && lead.name) || 'Lead';
        var btn = document.getElementById('deleteLeadModalConfirmBtn');
        if (btn) { btn.disabled = true; btn.textContent = 'Deleting...'; }
        setActionModalError('deleteLeadModal', '');
        try {
            await leadsCol.doc(docId).delete();
            closeDeleteLeadModal();
            renderDashboardHomeLoanCard();
            syncPayoutDesk();
            renderAnalyticsProductBreakdown();
            showToast('✅ "' + leadName + '" Cloud se delete ho gayi.');
        } catch (err) {
            console.error('Lead delete failed:', err);
            var code = err && err.code ? ' (' + err.code + ')' : '';
            setActionModalError('deleteLeadModal', 'Lead delete nahi hui' + code + '. Permission ya internet check karein.');
            if (btn) { btn.disabled = false; btn.textContent = '🗑️ Delete Permanently'; }
        }
    }

    function closeReopenLeadModal() {
        var m = document.getElementById('reopenLeadModal');
        if (m) m.style.display = 'none';
        state.reopeningDocId = '';
        setActionModalError('reopenLeadModal', '');
    }

    function openReopenLeadModal(docId) {
        if (!canCreateEditLead()) {
            showToast('❌ Aapko lead reopen karne ki permission nahi hai.');
            return;
        }
        var lead = getScopedLeads().find(function (item) { return item.docId === docId; });
        if (!lead) {
            showToast('❌ Ye lead aapke access mein nahi hai.');
            return;
        }
        var modal = createActionModal({
            id: 'reopenLeadModal',
            title: '↩ Reopen Rejected Lead',
            note: 'Lead Rejected se Active Pipeline ("Contacted") mein move ho jayegi.',
            confirmLabel: '↩ Reopen Lead',
            onClose: closeReopenLeadModal,
            onConfirm: submitReopenLead
        });
        state.reopeningDocId = docId;
        setActionModalError('reopenLeadModal', '');
        var summary = document.getElementById('reopenLeadModalSummary');
        if (summary) {
            summary.textContent = '';
            summary.appendChild(el('div', { style: 'font-weight:700;margin-bottom:4px;' }, (lead.name || 'Unnamed Customer') + ' · ' + inferFinanceProduct(lead)));
            summary.appendChild(el('div', { style: 'color:var(--text-muted);font-size:0.78rem;' },
                'Current Status: ' + (lead.status || 'Rejected') + ' → Contacted'
            ));
        }
        var btn = document.getElementById('reopenLeadModalConfirmBtn');
        if (btn) { btn.disabled = false; btn.textContent = '↩ Reopen Lead'; }
        modal.style.display = 'flex';
    }

    async function submitReopenLead() {
        var docId = state.reopeningDocId;
        if (!docId) return;
        var c = core();
        var leadsCol = typeof c.getLeadsCollection === 'function' ? c.getLeadsCollection() : null;
        if (!leadsCol || !window.firebase || !firebase.firestore) {
            setActionModalError('reopenLeadModal', 'Firebase connection ready nahi hai.');
            return;
        }
        var lead = getScopedLeads().find(function (item) { return item.docId === docId; });
        var btn = document.getElementById('reopenLeadModalConfirmBtn');
        if (btn) { btn.disabled = true; btn.textContent = 'Reopening...'; }
        setActionModalError('reopenLeadModal', '');
        try {
            var hist = lead && Array.isArray(lead.statusHistory) ? lead.statusHistory.slice() : [];
            hist.push({
                fromStatus: (lead && lead.status) || 'Rejected',
                toStatus: 'Contacted',
                changedAt: new Date().toISOString(),
                remarks: 'Reopened from Rejected'
            });
            await leadsCol.doc(docId).update({
                status: 'Contacted',
                statusHistory: hist,
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            closeReopenLeadModal();
            if (typeof window.switchView === 'function') window.switchView('pipeline');
            renderDashboardHomeLoanCard();
            showToast('✅ Lead ko Active Pipeline ("Contacted") mein reopen kar diya gaya.');
        } catch (err) {
            console.error('Reopen lead failed:', err);
            var code = err && err.code ? ' (' + err.code + ')' : '';
            setActionModalError('reopenLeadModal', 'Lead reopen nahi hui' + code + '. Permission/network check karein.');
            if (btn) { btn.disabled = false; btn.textContent = '↩ Reopen Lead'; }
        }
    }

    function closeForwardLeadModal() {
        var m = document.getElementById('forwardLeadModal');
        if (m) m.style.display = 'none';
        state.forwardingDocId = '';
        state.forwardingFromMonth = '';
        state.forwardingToMonth = '';
        setActionModalError('forwardLeadModal', '');
    }

    function openForwardLeadModal(docId) {
        if (!canCreateEditLead()) {
            showToast('❌ Aapko lead forward karne ki permission nahi hai.');
            return;
        }
        var lead = getScopedLeads().find(function (item) { return item.docId === docId; });
        if (!lead) {
            showToast('❌ Ye lead aapke access mein nahi hai.');
            return;
        }
        if (['Disbursed', 'Rejected', 'Not Interested', 'Cancelled'].indexOf(String(lead.status || '')) !== -1) {
            showToast('⚠️ Disbursed ya closed lead ko forward nahi kar sakte.');
            return;
        }
        var c = core();
        var fromMonth = (typeof c.reportingMonthOfLead === 'function' ? c.reportingMonthOfLead(lead) : '') || todayStr().slice(0, 7);
        var parts = fromMonth.split('-').map(Number);
        var nextDate = new Date(parts[0], parts[1], 1);
        var toMonth = nextDate.getFullYear() + '-' + String(nextDate.getMonth() + 1).padStart(2, '0');

        var reasonWrap = el('div', { className: 'form-group', style: 'margin-bottom:12px;' });
        reasonWrap.appendChild(el('label', { for: 'hlForwardReasonInput', style: 'display:block;margin-bottom:5px;font-weight:600;' }, 'Forward Reason *'));
        reasonWrap.appendChild(el('input', {
            type: 'text',
            id: 'hlForwardReasonInput',
            placeholder: 'Bank Delay / Customer Delay / Disbursement Pending / Other',
            style: 'width:100%;'
        }));

        var modal = createActionModal({
            id: 'forwardLeadModal',
            title: '⏭️ Forward Lead to Next Month',
            extraNode: reasonWrap,
            note: 'Lead ki original date aur history safe rahegi; sirf active reporting month update hoga.',
            confirmLabel: '⏭️ Confirm Forward',
            onClose: closeForwardLeadModal,
            onConfirm: submitForwardLead
        });
        state.forwardingDocId = docId;
        state.forwardingFromMonth = fromMonth;
        state.forwardingToMonth = toMonth;
        setActionModalError('forwardLeadModal', '');

        var summary = document.getElementById('forwardLeadModalSummary');
        if (summary) {
            summary.textContent = '';
            summary.appendChild(el('div', { style: 'font-weight:700;margin-bottom:4px;' }, (lead.name || 'Unnamed Customer') + ' · ' + inferFinanceProduct(lead)));
            summary.appendChild(el('div', { style: 'color:var(--text-muted);font-size:0.78rem;' }, fromMonth + ' → ' + toMonth));
        }
        var inp = document.getElementById('hlForwardReasonInput');
        if (inp) inp.value = 'Disbursement Pending';
        var btn = document.getElementById('forwardLeadModalConfirmBtn');
        if (btn) { btn.disabled = false; btn.textContent = '⏭️ Confirm Forward'; }
        modal.style.display = 'flex';
    }

    async function submitForwardLead() {
        var docId = state.forwardingDocId;
        if (!docId) return;
        var cleanReason = String((document.getElementById('hlForwardReasonInput') || {}).value || '').trim();
        if (!cleanReason) {
            setActionModalError('forwardLeadModal', 'Forward reason zaroori hai.');
            return;
        }
        var c = core();
        var leadsCol = typeof c.getLeadsCollection === 'function' ? c.getLeadsCollection() : null;
        if (!leadsCol || !window.firebase || !firebase.firestore) {
            setActionModalError('forwardLeadModal', 'Firebase connection ready nahi hai.');
            return;
        }
        var user = getUser() || {};
        var forwardEvent = {
            fromMonth: state.forwardingFromMonth,
            toMonth: state.forwardingToMonth,
            reason: cleanReason,
            forwardedAt: new Date().toISOString(),
            forwardedBy: user.displayName || user.name || user.email || user.uid || 'Unknown'
        };
        var toMonth = state.forwardingToMonth;
        var btn = document.getElementById('forwardLeadModalConfirmBtn');
        if (btn) { btn.disabled = true; btn.textContent = 'Forwarding...'; }
        setActionModalError('forwardLeadModal', '');
        try {
            await leadsCol.doc(docId).update({
                activeReportingMonth: toMonth,
                forwardHistory: firebase.firestore.FieldValue.arrayUnion(forwardEvent),
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            closeForwardLeadModal();
            renderDashboardHomeLoanCard();
            renderAnalyticsProductBreakdown();
            showToast('✅ Lead "' + toMonth + '" mein forward ho gayi.');
        } catch (err) {
            console.error('Forward lead failed:', err);
            var code = err && err.code ? ' (' + err.code + ')' : '';
            setActionModalError('forwardLeadModal', 'Lead forward nahi ho saki' + code + '. Connection aur permission check karein.');
            if (btn) { btn.disabled = false; btn.textContent = '⏭️ Confirm Forward'; }
        }
    }

    function installSafeLeadActionModals() {
        if (!document._hlActionEscBound) {
            document._hlActionEscBound = true;
            document.addEventListener('keydown', function (ev) {
                if (ev.key === 'Escape') {
                    closeDeleteLeadModal();
                    closeReopenLeadModal();
                    closeForwardLeadModal();
                }
            });
        }
        if (typeof window.deleteLead !== 'function' || !window.deleteLead._hlModalWrapped) {
            var wrappedDel = function (docId) { openDeleteLeadModal(docId); };
            wrappedDel._hlModalWrapped = true;
            window.deleteLead = wrappedDel;
        }
        if (typeof window.reopenRejectedLead !== 'function' || !window.reopenRejectedLead._hlModalWrapped) {
            var wrappedReopen = function (docId) { openReopenLeadModal(docId); };
            wrappedReopen._hlModalWrapped = true;
            window.reopenRejectedLead = wrappedReopen;
        }
        if (typeof window.forwardLeadToNextMonth !== 'function' || !window.forwardLeadToNextMonth._hlModalWrapped) {
            var wrappedForward = function (docId) { openForwardLeadModal(docId); };
            wrappedForward._hlModalWrapped = true;
            window.forwardLeadToNextMonth = wrappedForward;
        }
    }

    function init() {
        injectFiltersIntoExistingViews();
        installHooks();
        applyProductFormVisibility();
        state.bankRules = loadRulesLocal();
        renderBankRulesTable();
        renderDashboardHomeLoanCard();
        syncPayoutDesk();
        renderAnalyticsProductBreakdown();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    window.hafHomeLoan = {
        HOME_LOAN_LABEL: HOME_LOAN_LABEL,
        FINANCE_PRODUCTS: FINANCE_PRODUCTS,
        inferFinanceProduct: inferFinanceProduct,
        isHomeLoanLead: isHomeLoanLead,
        isCustomerEligible: isCustomerEligible,
        calculateHomeLoanPayout: calculateHomeLoanPayout,
        refresh: function () {
            renderDashboardHomeLoanCard();
            syncPayoutDesk();
            renderAnalyticsProductBreakdown();
        }
    };
})();
