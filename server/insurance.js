'use strict';

const crypto = require('crypto');

const DEFAULT_INSURANCE_PRODUCTS = Object.freeze([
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
]);

const INSURANCE_LEAD_STATUSES = Object.freeze([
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
]);

const INSURANCE_LEAD_SOURCES = Object.freeze([
  'Website',
  'Walk-in',
  'Referral',
  'WhatsApp',
  'Phone Call',
  'Existing Customer',
  'Dealer Partner',
  'Social Media',
  'Other'
]);

const POLICY_PAYMENT_STATUSES = Object.freeze([
  'Pending',
  'Partial',
  'Paid',
  'Refunded',
  'Cancelled'
]);

const POLICY_STATUSES = Object.freeze([
  'Active',
  'Expiring Soon',
  'Expired',
  'Renewed',
  'Cancelled'
]);

const PAYOUT_STATUSES = Object.freeze([
  'Pending',
  'Approved',
  'Paid',
  'On Hold'
]);

const INSURANCE_DYNAMIC_FIELD_SCHEMA = Object.freeze({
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
});

const INSURANCE_KEYWORDS = [
  'insurance', 'policy', 'premium', 'mediclaim', 'health cover', 'term plan',
  'life cover', 'third party', 'comprehensive', 'zero dep', 'ncb', 'idv',
  'renewal', 'motor insurance', 'car insurance', 'bike insurance', 'two wheeler insurance',
  'travel insurance', 'home insurance', 'accident insurance', 'personal accident'
];

const FINANCE_ONLY_KEYWORDS = [
  'car loan', 'auto loan', 'home loan', 'vehicle finance', 'refinance',
  'used car finance', 'new car finance', 'commercial vehicle finance', 'emi loan'
];

function cleanStr(value, maxLen = 200) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, maxLen);
}

function toNum(value, fallback = 0) {
  if (value === null || value === undefined || String(value).trim() === '') return fallback;
  const n = Number(String(value).replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : fallback;
}

function cleanMobile(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length === 10) return digits;
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length > 10) return digits.slice(-10);
  return digits;
}

function cleanEmail(value) {
  const e = cleanStr(value, 160).toLowerCase();
  if (!e) return '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}

function cleanDate(value) {
  const s = cleanStr(value, 32);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return '';
}

function toTenantSlug(val) {
  return String(val || 'unknown').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 100) || 'unknown';
}

function normalizePolicyNo(val) {
  return cleanStr(val, 80).toUpperCase().replace(/[^A-Z0-9/-]/g, '');
}

function normalizeRegNo(val) {
  return cleanStr(val, 30).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function generateId(prefix) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function sanitizeDynamicDetails(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return {};
  const out = {};
  const keys = Object.keys(details).slice(0, 25);
  for (const k of keys) {
    const safeKey = String(k).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 40);
    if (!safeKey) continue;
    const raw = details[k];
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      out[safeKey] = raw;
    } else if (typeof raw === 'boolean') {
      out[safeKey] = raw;
    } else if (raw !== null && raw !== undefined) {
      out[safeKey] = cleanStr(raw, 200);
    }
  }
  return out;
}

function getDynamicFieldSchema(insuranceType) {
  const t = cleanStr(insuranceType, 80);
  return INSURANCE_DYNAMIC_FIELD_SCHEMA[t] || INSURANCE_DYNAMIC_FIELD_SCHEMA['Other Insurance'];
}

function resolveInsuranceType(rawType, extraText = '') {
  const candidate = cleanStr(rawType, 100);
  const low = candidate.toLowerCase();
  if (low) {
    const exact = DEFAULT_INSURANCE_PRODUCTS.find((p) => p.toLowerCase() === low);
    if (exact) return exact;
    if (low.includes('two') || low.includes('bike') || low.includes('scooter') || low.includes('2w')) return 'Two Wheeler Insurance';
    if (low.includes('commercial') || low.includes('truck') || low.includes('goods') || low.includes('cv') || low.includes('taxi')) return 'Commercial Vehicle Insurance';
    if (low.includes('car') || low.includes('four wheeler') || low.includes('motor') || low.includes('auto')) return 'Car Insurance';
    if (low.includes('health') || low.includes('mediclaim') || low.includes('medical') || low.includes('floater')) return 'Health Insurance';
    if (low.includes('term')) return 'Term Insurance';
    if (low.includes('life') || low.includes('ulip') || low.includes('endowment')) return 'Life Insurance';
    if (low.includes('travel') || low.includes('trip')) return 'Travel Insurance';
    if (low.includes('home') || low.includes('house') || low.includes('property')) return 'Home Insurance';
    if (low.includes('accident') || low.includes('pa ')) return 'Personal Accident Insurance';
    // Preserve custom user-added product name
    if (candidate.length >= 2 && candidate.length <= 80) return candidate;
  }
  const combined = cleanStr(extraText, 500).toLowerCase();
  if (combined.includes('two wheeler') || combined.includes('bike')) return 'Two Wheeler Insurance';
  if (combined.includes('commercial')) return 'Commercial Vehicle Insurance';
  if (combined.includes('health') || combined.includes('mediclaim')) return 'Health Insurance';
  if (combined.includes('term')) return 'Term Insurance';
  if (combined.includes('life')) return 'Life Insurance';
  if (combined.includes('travel')) return 'Travel Insurance';
  if (combined.includes('home insurance') || combined.includes('house insurance')) return 'Home Insurance';
  if (combined.includes('accident')) return 'Personal Accident Insurance';
  if (combined.includes('car') || combined.includes('motor')) return 'Car Insurance';
  return 'Other Insurance';
}

function classifyWebsiteEnquiry(payload = {}) {
  const formType = cleanStr(payload.formType || payload.enquiryType || payload.category || payload.module || '', 80).toLowerCase();
  const productField = cleanStr(payload.insuranceType || payload.insuranceProduct || payload.product || payload.service || '', 120).toLowerCase();
  const remarks = cleanStr(payload.remarks || payload.message || payload.notes || '', 500).toLowerCase();
  const combined = `${formType} ${productField} ${remarks}`;

  if (formType === 'insurance' || formType.includes('insurance') || formType.includes('policy')) {
    return { isInsurance: true, reason: 'explicit_insurance_form', insuranceType: resolveInsuranceType(payload.insuranceType || payload.insuranceProduct || payload.product || payload.service, remarks) };
  }
  if (payload.insuranceType || payload.existingPolicyNumber || payload.previousInsuranceCompany || payload.policyExpiryDate || payload.requiredCoverage) {
    return { isInsurance: true, reason: 'insurance_fields_present', insuranceType: resolveInsuranceType(payload.insuranceType || payload.insuranceProduct || payload.product, remarks) };
  }
  if (formType === 'finance' || formType === 'loan' || formType === 'home_loan' || formType === 'home loan') {
    return { isInsurance: false, reason: 'explicit_finance_form', route: 'finance' };
  }
  const hasInsuranceKw = INSURANCE_KEYWORDS.some((kw) => combined.includes(kw));
  const hasFinanceKw = FINANCE_ONLY_KEYWORDS.some((kw) => combined.includes(kw));
  if (hasInsuranceKw) {
    return { isInsurance: true, reason: 'insurance_keyword_match', insuranceType: resolveInsuranceType(productField, remarks) };
  }
  if (hasFinanceKw) {
    return { isInsurance: false, reason: 'finance_keyword_match', route: 'finance' };
  }
  return { isInsurance: false, reason: 'unclassified_non_insurance', route: 'finance' };
}

function normalizeInsuranceLead(raw = {}, actor = {}) {
  const customerName = cleanStr(raw.customerName || raw.name || raw.fullName, 140);
  const mobile = cleanMobile(raw.mobile || raw.mobileNumber || raw.phone);
  if (!customerName) {
    const err = new Error('Customer Name is required.');
    err.status = 400;
    throw err;
  }
  if (!/^[6-9]\d{9}$/.test(mobile)) {
    const err = new Error('Valid 10-digit Indian mobile number is required.');
    err.status = 400;
    throw err;
  }

  const alternateRaw = cleanMobile(raw.alternateNumber || raw.alternateMobile || raw.altPhone);
  const alternateNumber = /^[6-9]\d{9}$/.test(alternateRaw) ? alternateRaw : '';
  const email = cleanEmail(raw.email);
  const insuranceType = resolveInsuranceType(raw.insuranceType || raw.insuranceProduct || raw.product, raw.remarks || raw.message || '');
  const status = INSURANCE_LEAD_STATUSES.includes(raw.status) ? raw.status : 'New';
  const source = cleanStr(raw.leadSource || raw.source || (actor.isWebsite ? 'Website' : 'Manual'), 60) || 'Manual';

  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);
  const enquiryDate = cleanDate(raw.enquiryDate || raw.createdDate) || today;
  const enquiryAt = cleanStr(raw.enquiryAt || raw.createdAt, 40) || nowIso;

  const tenantId = cleanStr(actor.tenantId || raw.tenantId || '', 120).toLowerCase();
  const tenantSlug = toTenantSlug(tenantId || 'default');

  const detailsObj = sanitizeDynamicDetails(raw.policyDetails || raw.vehicleDetails || raw.details || {});
  if (raw.regNo && !detailsObj.regNo) detailsObj.regNo = normalizeRegNo(raw.regNo);
  if (raw.makeModel && !detailsObj.makeModel) detailsObj.makeModel = cleanStr(raw.makeModel, 120);

  const history = Array.isArray(raw.enquiryHistory)
    ? raw.enquiryHistory.slice(-50)
    : [];

  return {
    module: 'insurance',
    recordType: 'insurance_lead',
    tenantId,
    tenantSlug,
    customerName,
    mobile,
    alternateNumber,
    email,
    insuranceType,
    policyDetails: detailsObj,
    existingPolicyNumber: normalizePolicyNo(raw.existingPolicyNumber || raw.policyNumber || ''),
    previousInsuranceCompany: cleanStr(raw.previousInsuranceCompany || raw.previousInsurer || '', 120),
    policyExpiryDate: cleanDate(raw.policyExpiryDate || raw.expiryDate),
    requiredCoverage: Math.max(0, Math.round(toNum(raw.requiredCoverage || raw.sumInsured || raw.coverageAmount, 0))),
    estimatedPremium: Math.max(0, Math.round(toNum(raw.estimatedPremium || raw.premiumAmount || raw.premium, 0))),
    leadSource: source,
    assignedEmployeeId: cleanStr(raw.assignedEmployeeId || '', 120),
    assignedEmployeeName: cleanStr(raw.assignedEmployeeName || raw.assignedEmployee || '', 120),
    followUpDate: cleanDate(raw.followUpDate || raw.followDate),
    remarks: cleanStr(raw.remarks || raw.message || '', 1000),
    status,
    enquiryDate,
    enquiryAt,
    lastEnquiryAt: cleanStr(raw.lastEnquiryAt, 40) || enquiryAt,
    enquiryCount: Math.max(1, Math.round(toNum(raw.enquiryCount, 1))),
    hasReEnquiry: Boolean(raw.hasReEnquiry),
    linkedPolicyId: cleanStr(raw.linkedPolicyId || '', 120),
    enquiryHistory: history,
    statusHistory: Array.isArray(raw.statusHistory) ? raw.statusHistory.slice(-50) : [
      {
        fromStatus: null,
        toStatus: status,
        changedAt: nowIso,
        actorRole: cleanStr(actor.role || (actor.isWebsite ? 'website' : 'staff'), 40),
        actorId: cleanStr(actor.staffId || actor.tenantId || '', 120),
        remarks: source === 'Website' ? 'Website insurance enquiry received.' : 'Insurance lead created.'
      }
    ],
    deleted: Boolean(raw.deleted),
    createdAt: cleanStr(raw.createdAt, 40) || nowIso,
    updatedAt: nowIso
  };
}

function findDuplicateInsuranceLead(existingLeads = [], incomingLead = {}) {
  const incTenant = toTenantSlug(incomingLead.tenantSlug || incomingLead.tenantId);
  const incMobile = cleanMobile(incomingLead.mobile);
  const incEmail = cleanEmail(incomingLead.email);
  const incPolicy = normalizePolicyNo(incomingLead.existingPolicyNumber);
  const incReg = normalizeRegNo(incomingLead.policyDetails && incomingLead.policyDetails.regNo);
  const incType = cleanStr(incomingLead.insuranceType, 80).toLowerCase();

  let best = null;
  for (const lead of (Array.isArray(existingLeads) ? existingLeads : [])) {
    if (!lead || lead.deleted === true) continue;
    if (toTenantSlug(lead.tenantSlug || lead.tenantId) !== incTenant) continue;

    const lMobile = cleanMobile(lead.mobile);
    const lEmail = cleanEmail(lead.email);
    const lPolicy = normalizePolicyNo(lead.existingPolicyNumber);
    const lReg = normalizeRegNo(lead.policyDetails && lead.policyDetails.regNo);
    const lType = cleanStr(lead.insuranceType, 80).toLowerCase();

    const matchedOn = [];
    let score = 0;

    if (incPolicy && lPolicy && incPolicy === lPolicy) {
      matchedOn.push('policy_number');
      score += 60;
    }
    if (incReg && lReg && incReg === lReg) {
      matchedOn.push('vehicle_reg_no');
      score += 45;
    }
    if (incMobile && lMobile && incMobile === lMobile) {
      matchedOn.push('mobile');
      score += 40;
    }
    if (incEmail && lEmail && incEmail === lEmail) {
      matchedOn.push('email');
      score += 30;
    }
    if (matchedOn.length > 0 && incType && lType && incType === lType) {
      matchedOn.push('insurance_type');
      score += 15;
    }

    // Require strong match: exact policy number, or same mobile + (email/type/reg), or same email + type, or same mobile on same open product
    const isStrongMatch =
      matchedOn.includes('policy_number') ||
      (matchedOn.includes('mobile') && (matchedOn.includes('insurance_type') || matchedOn.includes('email') || matchedOn.includes('vehicle_reg_no'))) ||
      (matchedOn.includes('email') && matchedOn.includes('insurance_type')) ||
      (matchedOn.includes('vehicle_reg_no') && matchedOn.includes('insurance_type'));

    if (isStrongMatch && (!best || score > best.score)) {
      best = { match: lead, matchedOn, score };
    }
  }
  return best;
}

function mergeDuplicateEnquiry(existingLead, incomingLead, matchedOn = []) {
  const nowIso = new Date().toISOString();
  const prevHistory = Array.isArray(existingLead.enquiryHistory) ? existingLead.enquiryHistory.slice(-49) : [];
  const nextEntry = {
    receivedAt: incomingLead.enquiryAt || nowIso,
    source: incomingLead.leadSource || 'Website',
    insuranceType: incomingLead.insuranceType || existingLead.insuranceType,
    matchedOn,
    estimatedPremium: incomingLead.estimatedPremium || 0,
    requiredCoverage: incomingLead.requiredCoverage || 0,
    existingPolicyNumber: incomingLead.existingPolicyNumber || '',
    previousInsuranceCompany: incomingLead.previousInsuranceCompany || '',
    policyExpiryDate: incomingLead.policyExpiryDate || '',
    remarks: cleanStr(incomingLead.remarks || 'Repeat enquiry received.', 400)
  };
  prevHistory.push(nextEntry);

  const existingDetails = sanitizeDynamicDetails(existingLead.policyDetails || {});
  const incomingDetails = sanitizeDynamicDetails(incomingLead.policyDetails || {});
  const mergedDetails = { ...existingDetails };
  for (const [k, v] of Object.entries(incomingDetails)) {
    if (v !== '' && v !== 0 && v !== null && v !== undefined && (!mergedDetails[k] || mergedDetails[k] === '')) {
      mergedDetails[k] = v;
    }
  }

  const prevRemarks = cleanStr(existingLead.remarks || '', 1000);
  const incRemarks = cleanStr(incomingLead.remarks || '', 400);
  let mergedRemarks = prevRemarks;
  if (incRemarks && !prevRemarks.includes(incRemarks)) {
    mergedRemarks = prevRemarks ? `${prevRemarks}\n[Re-enquiry ${nowIso.slice(0, 10)}] ${incRemarks}`.slice(0, 1000) : incRemarks;
  }

  return {
    ...existingLead,
    alternateNumber: existingLead.alternateNumber || incomingLead.alternateNumber || '',
    email: existingLead.email || incomingLead.email || '',
    policyDetails: mergedDetails,
    existingPolicyNumber: existingLead.existingPolicyNumber || incomingLead.existingPolicyNumber || '',
    previousInsuranceCompany: existingLead.previousInsuranceCompany || incomingLead.previousInsuranceCompany || '',
    policyExpiryDate: existingLead.policyExpiryDate || incomingLead.policyExpiryDate || '',
    requiredCoverage: existingLead.requiredCoverage > 0 ? existingLead.requiredCoverage : (incomingLead.requiredCoverage || 0),
    estimatedPremium: existingLead.estimatedPremium > 0 ? existingLead.estimatedPremium : (incomingLead.estimatedPremium || 0),
    remarks: mergedRemarks,
    enquiryCount: Math.max(1, toNum(existingLead.enquiryCount, 1)) + 1,
    hasReEnquiry: true,
    lastEnquiryAt: nowIso,
    enquiryHistory: prevHistory,
    updatedAt: nowIso
  };
}

function computePolicyStatus(policy = {}, todayStr = '') {
  const explicit = cleanStr(policy.policyStatus, 40);
  if (explicit === 'Cancelled' || explicit === 'Renewed') return explicit;
  const expiry = cleanDate(policy.policyExpiryDate);
  if (!expiry) return explicit && POLICY_STATUSES.includes(explicit) ? explicit : 'Active';
  const today = cleanDate(todayStr) || new Date().toISOString().slice(0, 10);
  const diffDays = Math.floor((new Date(`${expiry}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / (24 * 60 * 60 * 1000));
  if (diffDays < 0) return 'Expired';
  if (diffDays <= 30) return 'Expiring Soon';
  return 'Active';
}

function matchInsuranceCommissionRule(company, product, rules = []) {
  const compTarget = cleanStr(company, 120).toLowerCase();
  const prodTarget = cleanStr(product, 80).toLowerCase();
  const list = Array.isArray(rules) ? rules : [];
  if (compTarget && prodTarget) {
    const exact = list.find((r) =>
      r &&
      cleanStr(r.insuranceCompany, 120).toLowerCase() === compTarget &&
      cleanStr(r.insuranceProduct, 80).toLowerCase() === prodTarget
    );
    if (exact) return exact;
  }
  if (compTarget) {
    const compOnly = list.find((r) =>
      r &&
      cleanStr(r.insuranceCompany, 120).toLowerCase() === compTarget &&
      (!r.insuranceProduct || cleanStr(r.insuranceProduct, 80).toLowerCase() === 'all')
    );
    if (compOnly) return compOnly;
  }
  if (prodTarget) {
    const prodOnly = list.find((r) =>
      r &&
      (!r.insuranceCompany || cleanStr(r.insuranceCompany, 120).toLowerCase() === 'all') &&
      cleanStr(r.insuranceProduct, 80).toLowerCase() === prodTarget
    );
    if (prodOnly) return prodOnly;
  }
  return null;
}

function calculateInsuranceCommission(policy = {}, rules = []) {
  const premium = Math.max(0, Math.round(toNum(policy.premiumAmount || policy.premium || 0)));
  const company = cleanStr(policy.insuranceCompany || policy.insurer || '', 120);
  const product = cleanStr(policy.insuranceProduct || policy.insuranceType || '', 80);
  const rule = matchInsuranceCommissionRule(company, product, rules);

  const hasVal = (v) => v !== undefined && v !== null && String(v).trim() !== '';
  const commPct = hasVal(policy.commissionPct)
    ? Math.max(0, Math.min(100, toNum(policy.commissionPct, 0)))
    : (rule ? Math.max(0, Math.min(100, toNum(rule.commissionPct, 0))) : 0);

  const flatComm = hasVal(policy.flatCommission)
    ? Math.max(0, Math.round(toNum(policy.flatCommission, 0)))
    : (rule ? Math.max(0, Math.round(toNum(rule.flatCommission, 0))) : 0);

  const computedGross = Math.round((premium * commPct) / 100) + flatComm;
  const grossCommission = hasVal(policy.commissionAmount) && toNum(policy.commissionAmount, 0) > 0
    ? Math.max(0, Math.round(toNum(policy.commissionAmount, computedGross)))
    : computedGross;

  const dealerAgentShare = hasVal(policy.dealerAgentShare)
    ? Math.max(0, Math.round(toNum(policy.dealerAgentShare, 0)))
    : (rule ? Math.max(0, Math.round(toNum(rule.dealerAgentShare, 0))) : 0);

  const employeeShare = hasVal(policy.employeeShare)
    ? Math.max(0, Math.round(toNum(policy.employeeShare, 0)))
    : (rule ? Math.max(0, Math.round(toNum(rule.employeeShare, 0))) : 0);

  const otherDeductions = hasVal(policy.otherDeductions)
    ? Math.max(0, Math.round(toNum(policy.otherDeductions, 0)))
    : (rule ? Math.max(0, Math.round(toNum(rule.otherDeductions, 0))) : 0);

  const totalDeductions = dealerAgentShare + employeeShare + otherDeductions;
  const netHeritageCommission = Math.max(0, grossCommission - totalDeductions);
  const payoutStatus = PAYOUT_STATUSES.includes(policy.payoutStatus) ? policy.payoutStatus : 'Pending';
  const defaultPaid = payoutStatus === 'Paid' ? netHeritageCommission : 0;
  const paidAmount = hasVal(policy.paidAmount)
    ? Math.max(0, Math.min(netHeritageCommission, Math.round(toNum(policy.paidAmount, 0))))
    : defaultPaid;
  const pendingPayout = Math.max(0, netHeritageCommission - paidAmount);

  return {
    insuranceCompany: company,
    insuranceProduct: product,
    premiumAmount: premium,
    commissionPct: Number(commPct.toFixed(3)),
    flatCommission: flatComm,
    grossCommission,
    dealerAgentShare,
    employeeShare,
    otherDeductions,
    totalDeductions,
    netHeritageCommission,
    paidAmount,
    pendingPayout,
    payoutStatus
  };
}

function normalizeInsurancePolicy(raw = {}, actor = {}, rules = []) {
  const customerName = cleanStr(raw.customerName || raw.name, 140);
  const mobile = cleanMobile(raw.mobile || raw.mobileNumber);
  const insuranceCompany = cleanStr(raw.insuranceCompany || raw.insurer, 120);
  const policyNumber = normalizePolicyNo(raw.policyNumber);
  const policyStartDate = cleanDate(raw.policyStartDate || raw.startDate);
  const policyExpiryDate = cleanDate(raw.policyExpiryDate || raw.expiryDate);

  if (!customerName) {
    const err = new Error('Customer Name is required.');
    err.status = 400;
    throw err;
  }
  if (!/^[6-9]\d{9}$/.test(mobile)) {
    const err = new Error('Valid 10-digit Indian mobile number is required.');
    err.status = 400;
    throw err;
  }
  if (!insuranceCompany) {
    const err = new Error('Insurance Company is required.');
    err.status = 400;
    throw err;
  }
  if (!policyNumber) {
    const err = new Error('Policy Number is required.');
    err.status = 400;
    throw err;
  }

  const nowIso = new Date().toISOString();
  const tenantId = cleanStr(actor.tenantId || raw.tenantId || '', 120).toLowerCase();
  const tenantSlug = toTenantSlug(tenantId || 'default');
  const insuranceProduct = resolveInsuranceType(raw.insuranceProduct || raw.insuranceType || raw.product);
  const premiumAmount = Math.max(0, Math.round(toNum(raw.premiumAmount || raw.premium, 0)));
  const comm = calculateInsuranceCommission({
    ...raw,
    insuranceCompany,
    insuranceProduct,
    premiumAmount
  }, rules);

  const paymentStatus = POLICY_PAYMENT_STATUSES.includes(raw.paymentStatus) ? raw.paymentStatus : 'Pending';
  const policyStatus = computePolicyStatus({ policyStatus: raw.policyStatus, policyExpiryDate });

  const attachments = Array.isArray(raw.documents)
    ? raw.documents.slice(0, 10).map((d) => ({
        name: cleanStr(d && d.name, 140),
        url: cleanStr(d && d.url, 600),
        path: cleanStr(d && d.path, 400),
        localKey: cleanStr(d && d.localKey, 200),
        contentType: cleanStr(d && d.contentType, 80),
        size: Math.max(0, Math.round(toNum(d && d.size, 0))),
        storageType: cleanStr(d && d.storageType, 30) || 'local-device',
        uploadedAt: cleanStr(d && d.uploadedAt, 40) || nowIso
      }))
    : [];

  return {
    module: 'insurance',
    recordType: 'insurance_policy',
    tenantId,
    tenantSlug,
    leadId: cleanStr(raw.leadId || '', 120),
    customerName,
    mobile,
    email: cleanEmail(raw.email),
    insuranceCompany,
    insuranceProduct,
    policyNumber,
    policyStartDate: policyStartDate || nowIso.slice(0, 10),
    policyExpiryDate,
    sumInsured: Math.max(0, Math.round(toNum(raw.sumInsured || raw.requiredCoverage, 0))),
    premiumAmount,
    commissionPct: comm.commissionPct,
    flatCommission: comm.flatCommission,
    commissionAmount: comm.grossCommission,
    dealerAgentShare: comm.dealerAgentShare,
    employeeShare: comm.employeeShare,
    otherDeductions: comm.otherDeductions,
    netHeritageCommission: comm.netHeritageCommission,
    paidAmount: comm.paidAmount,
    pendingPayout: comm.pendingPayout,
    payoutStatus: comm.payoutStatus,
    payoutDate: cleanDate(raw.payoutDate),
    assignedEmployeeId: cleanStr(raw.assignedEmployeeId || '', 120),
    assignedEmployeeName: cleanStr(raw.assignedEmployeeName || raw.employee || raw.agent || '', 120),
    dealerAgentName: cleanStr(raw.dealerAgentName || raw.dealerName || '', 120),
    policyDetails: sanitizeDynamicDetails(raw.policyDetails || {}),
    documents: attachments,
    paymentStatus,
    policyStatus,
    renewedFromPolicyId: cleanStr(raw.renewedFromPolicyId || '', 120),
    remarks: cleanStr(raw.remarks || '', 600),
    deleted: Boolean(raw.deleted),
    createdAt: cleanStr(raw.createdAt, 40) || nowIso,
    updatedAt: nowIso
  };
}

function findDuplicatePolicy(existingPolicies = [], candidate = {}, excludeDocId = '') {
  const tenantSlug = toTenantSlug(candidate.tenantSlug || candidate.tenantId);
  const targetPol = normalizePolicyNo(candidate.policyNumber);
  const targetComp = cleanStr(candidate.insuranceCompany, 120).toLowerCase();
  if (!targetPol) return null;

  return (Array.isArray(existingPolicies) ? existingPolicies : []).find((p) => {
    if (!p || p.deleted === true) return false;
    if (excludeDocId && p.docId === excludeDocId) return false;
    if (toTenantSlug(p.tenantSlug || p.tenantId) !== tenantSlug) return false;
    if (normalizePolicyNo(p.policyNumber) !== targetPol) return false;
    if (!targetComp || !p.insuranceCompany) return true;
    return cleanStr(p.insuranceCompany, 120).toLowerCase() === targetComp;
  }) || null;
}

function matchesInsuranceFilters(dateStr, employeeName, productName, statusVal, filters = {}) {
  const cleanD = cleanDate(dateStr);
  const from = cleanDate(filters.fromDate || filters.startDate);
  const to = cleanDate(filters.toDate || filters.endDate);
  const month = /^\d{4}-\d{2}$/.test(cleanStr(filters.month, 7)) ? cleanStr(filters.month, 7) : '';
  const year = /^\d{4}$/.test(cleanStr(filters.year, 4)) ? cleanStr(filters.year, 4) : '';
  const emp = cleanStr(filters.employee, 120).toLowerCase();
  const prod = cleanStr(filters.product, 80).toLowerCase();
  const st = cleanStr(filters.status, 60).toLowerCase();

  if (from && (!cleanD || cleanD < from)) return false;
  if (to && (!cleanD || cleanD > to)) return false;
  if (month && (!cleanD || !cleanD.startsWith(month))) return false;
  if (year && (!cleanD || !cleanD.startsWith(year))) return false;
  if (emp && emp !== 'all' && cleanStr(employeeName || 'Unassigned', 120).toLowerCase() !== emp) return false;
  if (prod && prod !== 'all' && cleanStr(productName, 80).toLowerCase() !== prod) return false;
  if (st && st !== 'all' && cleanStr(statusVal, 60).toLowerCase() !== st) return false;
  return true;
}

function buildInsuranceDashboardSummary(leads = [], policies = [], rules = [], filters = {}) {
  const today = cleanDate(filters.today) || new Date().toISOString().slice(0, 10);

  const scopedLeads = (Array.isArray(leads) ? leads : []).filter((l) => {
    if (!l || l.deleted === true) return false;
    return matchesInsuranceFilters(
      l.enquiryDate || l.createdAt,
      l.assignedEmployeeName,
      l.insuranceType,
      l.status,
      filters
    );
  });

  const scopedPolicies = (Array.isArray(policies) ? policies : []).filter((p) => {
    if (!p || p.deleted === true) return false;
    return matchesInsuranceFilters(
      p.policyStartDate || p.createdAt,
      p.assignedEmployeeName,
      p.insuranceProduct,
      filters.policyStatus || '',
      { ...filters, status: filters.policyStatus || '' }
    );
  });

  const closedLeadStatuses = new Set(['Policy Issued', 'Rejected', 'Not Interested']);
  let newLeads = 0;
  let followupsDue = 0;
  let quotationsShared = 0;
  let paymentPending = 0;
  let rejectedLeads = 0;
  let leadsIssued = 0;

  for (const l of scopedLeads) {
    const st = cleanStr(l.status, 60);
    if (st === 'New') newLeads++;
    if (st === 'Quotation Shared') quotationsShared++;
    if (st === 'Payment Pending') paymentPending++;
    if (st === 'Rejected') rejectedLeads++;
    if (st === 'Policy Issued') leadsIssued++;
    if (!closedLeadStatuses.has(st) && l.followUpDate && cleanDate(l.followUpDate) <= today) {
      followupsDue++;
    }
  }

  let totalPremiumAmount = 0;
  let totalInsuranceCommission = 0;
  let expiringIn30Days = 0;
  let expiredPolicies = 0;

  for (const p of scopedPolicies) {
    if (p.policyStatus === 'Cancelled') continue;
    const comm = calculateInsuranceCommission(p, rules);
    totalPremiumAmount += comm.premiumAmount;
    totalInsuranceCommission += comm.grossCommission;
    const status = computePolicyStatus(p, today);
    if (status === 'Expiring Soon') expiringIn30Days++;
    if (status === 'Expired') expiredPolicies++;
  }

  return {
    totalLeads: scopedLeads.length,
    newLeads,
    followupsDue,
    quotationsShared,
    paymentPending,
    policiesIssued: scopedPolicies.filter((p) => p.policyStatus !== 'Cancelled').length || leadsIssued,
    rejectedLeads,
    totalPremiumAmount,
    totalInsuranceCommission,
    expiringIn30Days,
    expiredPolicies
  };
}

function buildInsurancePayoutSummary(policies = [], rules = [], filters = {}) {
  const month = /^\d{4}-\d{2}$/.test(cleanStr(filters.month, 7)) ? cleanStr(filters.month, 7) : '';
  const year = /^\d{4}$/.test(cleanStr(filters.year, 4)) ? cleanStr(filters.year, 4) : '';
  const companyFilter = cleanStr(filters.company, 120).toLowerCase();
  const productFilter = cleanStr(filters.product, 80).toLowerCase();

  const summary = {
    count: 0,
    totalPremium: 0,
    grossCommission: 0,
    dealerAgentShare: 0,
    employeeShare: 0,
    otherDeductions: 0,
    netHeritageCommission: 0,
    paidAmount: 0,
    pendingPayout: 0,
    byProduct: {},
    byCompany: {}
  };

  for (const p of (Array.isArray(policies) ? policies : [])) {
    if (!p || p.deleted === true || p.policyStatus === 'Cancelled') continue;
    const refDate = cleanDate(p.policyStartDate || p.createdAt);
    if (month && (!refDate || !refDate.startsWith(month))) continue;
    if (year && (!refDate || !refDate.startsWith(year))) continue;
    if (companyFilter && companyFilter !== 'all' && cleanStr(p.insuranceCompany, 120).toLowerCase() !== companyFilter) continue;
    if (productFilter && productFilter !== 'all' && cleanStr(p.insuranceProduct, 80).toLowerCase() !== productFilter) continue;

    const c = calculateInsuranceCommission(p, rules);
    summary.count++;
    summary.totalPremium += c.premiumAmount;
    summary.grossCommission += c.grossCommission;
    summary.dealerAgentShare += c.dealerAgentShare;
    summary.employeeShare += c.employeeShare;
    summary.otherDeductions += c.otherDeductions;
    summary.netHeritageCommission += c.netHeritageCommission;
    summary.paidAmount += c.paidAmount;
    summary.pendingPayout += c.pendingPayout;

    const pk = c.insuranceProduct || 'Other Insurance';
    const pBucket = summary.byProduct[pk] || { product: pk, count: 0, premium: 0, grossCommission: 0, netCommission: 0, paid: 0, pending: 0 };
    pBucket.count++;
    pBucket.premium += c.premiumAmount;
    pBucket.grossCommission += c.grossCommission;
    pBucket.netCommission += c.netHeritageCommission;
    pBucket.paid += c.paidAmount;
    pBucket.pending += c.pendingPayout;
    summary.byProduct[pk] = pBucket;

    const ck = c.insuranceCompany || 'Unknown';
    const cBucket = summary.byCompany[ck] || { company: ck, count: 0, premium: 0, grossCommission: 0, netCommission: 0, paid: 0, pending: 0 };
    cBucket.count++;
    cBucket.premium += c.premiumAmount;
    cBucket.grossCommission += c.grossCommission;
    cBucket.netCommission += c.netHeritageCommission;
    cBucket.paid += c.paidAmount;
    cBucket.pending += c.pendingPayout;
    summary.byCompany[ck] = cBucket;
  }

  return summary;
}

function buildInsuranceReportRows(reportType, leads = [], policies = [], rules = [], filters = {}) {
  const today = cleanDate(filters.today) || new Date().toISOString().slice(0, 10);
  const scopedLeads = (Array.isArray(leads) ? leads : []).filter((l) =>
    l && l.deleted !== true && matchesInsuranceFilters(l.enquiryDate || l.createdAt, l.assignedEmployeeName, l.insuranceType, l.status, filters)
  );
  const scopedPolicies = (Array.isArray(policies) ? policies : []).filter((p) =>
    p && p.deleted !== true && matchesInsuranceFilters(p.policyStartDate || p.createdAt, p.assignedEmployeeName, p.insuranceProduct, '', { ...filters, status: '' })
  );

  switch (reportType) {
    case 'leads':
      return {
        title: 'Insurance Lead Report',
        headers: ['Enquiry Date', 'Customer Name', 'Mobile', 'Email', 'Insurance Type', 'Prev. Policy No.', 'Expiry Date', 'Est. Premium', 'Source', 'Assigned Employee', 'Follow-up Date', 'Status'],
        rows: scopedLeads.map((l) => [l.enquiryDate || '', l.customerName || '', l.mobile || '', l.email || '', l.insuranceType || '', l.existingPolicyNumber || '', l.policyExpiryDate || '', l.estimatedPremium || 0, l.leadSource || '', l.assignedEmployeeName || 'Unassigned', l.followUpDate || '', l.status || 'New'])
      };
    case 'policies':
      return {
        title: 'Policy Issued Report',
        headers: ['Policy No.', 'Customer Name', 'Mobile', 'Insurance Company', 'Product', 'Start Date', 'Expiry Date', 'Premium (₹)', 'Comm %', 'Comm Amt (₹)', 'Employee/Agent', 'Payment Status', 'Policy Status'],
        rows: scopedPolicies.map((p) => {
          const c = calculateInsuranceCommission(p, rules);
          return [p.policyNumber || '', p.customerName || '', p.mobile || '', p.insuranceCompany || '', p.insuranceProduct || '', p.policyStartDate || '', p.policyExpiryDate || '', c.premiumAmount, c.commissionPct, c.grossCommission, p.assignedEmployeeName || 'Unassigned', p.paymentStatus || 'Pending', computePolicyStatus(p, today)];
        })
      };
    case 'company': {
      const map = new Map();
      for (const p of scopedPolicies) {
        if (p.policyStatus === 'Cancelled') continue;
        const c = calculateInsuranceCommission(p, rules);
        const k = c.insuranceCompany || 'Unknown';
        const row = map.get(k) || { company: k, policies: 0, premium: 0, gross: 0, net: 0, paid: 0, pending: 0 };
        row.policies++; row.premium += c.premiumAmount; row.gross += c.grossCommission; row.net += c.netHeritageCommission; row.paid += c.paidAmount; row.pending += c.pendingPayout;
        map.set(k, row);
      }
      return {
        title: 'Insurance Company Wise Report',
        headers: ['Insurance Company', 'Policies Issued', 'Total Premium (₹)', 'Gross Commission (₹)', 'Net Heritage Comm (₹)', 'Paid (₹)', 'Pending (₹)'],
        rows: Array.from(map.values()).map((r) => [r.company, r.policies, r.premium, r.gross, r.net, r.paid, r.pending])
      };
    }
    case 'product': {
      const map = new Map();
      for (const l of scopedLeads) {
        const k = l.insuranceType || 'Other Insurance';
        const row = map.get(k) || { product: k, leads: 0, policies: 0, premium: 0, gross: 0 };
        row.leads++;
        map.set(k, row);
      }
      for (const p of scopedPolicies) {
        if (p.policyStatus === 'Cancelled') continue;
        const c = calculateInsuranceCommission(p, rules);
        const k = c.insuranceProduct || 'Other Insurance';
        const row = map.get(k) || { product: k, leads: 0, policies: 0, premium: 0, gross: 0 };
        row.policies++; row.premium += c.premiumAmount; row.gross += c.grossCommission;
        map.set(k, row);
      }
      return {
        title: 'Product Wise Report',
        headers: ['Insurance Product', 'Total Leads', 'Policies Issued', 'Total Premium (₹)', 'Gross Commission (₹)'],
        rows: Array.from(map.values()).map((r) => [r.product, r.leads, r.policies, r.premium, r.gross])
      };
    }
    case 'employee': {
      const map = new Map();
      for (const l of scopedLeads) {
        const k = cleanStr(l.assignedEmployeeName || 'Unassigned', 120) || 'Unassigned';
        const row = map.get(k) || { employee: k, leads: 0, policies: 0, premium: 0, commission: 0 };
        row.leads++;
        map.set(k, row);
      }
      for (const p of scopedPolicies) {
        if (p.policyStatus === 'Cancelled') continue;
        const c = calculateInsuranceCommission(p, rules);
        const k = cleanStr(p.assignedEmployeeName || 'Unassigned', 120) || 'Unassigned';
        const row = map.get(k) || { employee: k, leads: 0, policies: 0, premium: 0, commission: 0 };
        row.policies++; row.premium += c.premiumAmount; row.commission += c.grossCommission;
        map.set(k, row);
      }
      return {
        title: 'Employee Performance Report',
        headers: ['Employee / Agent', 'Leads Handled', 'Policies Issued', 'Conversion %', 'Total Premium (₹)', 'Gross Commission (₹)'],
        rows: Array.from(map.values()).map((r) => [r.employee, r.leads, r.policies, r.leads > 0 ? ((r.policies / r.leads) * 100).toFixed(1) + '%' : '0%', r.premium, r.commission])
      };
    }
    case 'commission':
      return {
        title: 'Commission Report',
        headers: ['Policy No.', 'Customer', 'Company', 'Product', 'Premium (₹)', 'Comm %', 'Gross Comm (₹)', 'Dealer/Agent Share (₹)', 'Employee Share (₹)', 'Other Ded. (₹)', 'Net Heritage Comm (₹)', 'Paid (₹)', 'Pending (₹)', 'Payout Status'],
        rows: scopedPolicies.filter((p) => p.policyStatus !== 'Cancelled').map((p) => {
          const c = calculateInsuranceCommission(p, rules);
          return [p.policyNumber || '', p.customerName || '', c.insuranceCompany, c.insuranceProduct, c.premiumAmount, c.commissionPct, c.grossCommission, c.dealerAgentShare, c.employeeShare, c.otherDeductions, c.netHeritageCommission, c.paidAmount, c.pendingPayout, c.payoutStatus];
        })
      };
    case 'renewals': {
      const daysWindow = Math.max(0, Math.min(365, Math.round(toNum(filters.daysWindow, 60))));
      const list = (Array.isArray(policies) ? policies : []).filter((p) => {
        if (!p || p.deleted === true || p.policyStatus === 'Cancelled' || p.policyStatus === 'Renewed') return false;
        const exp = cleanDate(p.policyExpiryDate);
        if (!exp) return false;
        const diff = Math.floor((new Date(`${exp}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / (24 * 60 * 60 * 1000));
        return diff <= daysWindow;
      }).sort((a, b) => cleanDate(a.policyExpiryDate).localeCompare(cleanDate(b.policyExpiryDate)));
      return {
        title: 'Renewal Due Report',
        headers: ['Expiry Date', 'Days Left', 'Policy No.', 'Customer Name', 'Mobile', 'Company', 'Product', 'Last Premium (₹)', 'Employee', 'Status'],
        rows: list.map((p) => {
          const exp = cleanDate(p.policyExpiryDate);
          const diff = Math.floor((new Date(`${exp}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / (24 * 60 * 60 * 1000));
          return [exp, diff, p.policyNumber || '', p.customerName || '', p.mobile || '', p.insuranceCompany || '', p.insuranceProduct || '', p.premiumAmount || 0, p.assignedEmployeeName || 'Unassigned', computePolicyStatus(p, today)];
        })
      };
    }
    default:
      return { title: 'Insurance Lead Report', headers: [], rows: [] };
  }
}

function canAccessInsuranceRecord(session, record) {
  if (!session || !record) return false;
  const role = String(session.role || '').toLowerCase();
  if (role === 'superadmin') return true;
  const sTenant = String(session.tenantId || '').trim().toLowerCase();
  const sSlug = toTenantSlug(session.tenantSlug || sTenant);
  const rTenant = String(record.tenantId || '').trim().toLowerCase();
  const rSlug = toTenantSlug(record.tenantSlug || rTenant);
  if (!sTenant || (!rTenant && !rSlug)) return false;
  if (sTenant !== rTenant && sSlug !== rSlug) return false;
  if (role === 'tenant_owner' || role === 'tenant_admin') return true;
  if (role === 'staff') {
    const assigned = cleanStr(record.assignedEmployeeId, 120);
    if (!assigned) return true;
    return assigned === cleanStr(session.staffId, 120) || assigned === cleanStr(session.staffAccountDocId, 120);
  }
  return false;
}

function canManageInsuranceCommissions(session) {
  const role = String(session?.role || '').toLowerCase();
  return role === 'superadmin' || role === 'tenant_owner' || role === 'tenant_admin';
}

function canDeleteInsuranceRecord(session) {
  const role = String(session?.role || '').toLowerCase();
  return role === 'superadmin' || role === 'tenant_owner' || role === 'tenant_admin';
}

module.exports = {
  DEFAULT_INSURANCE_PRODUCTS,
  INSURANCE_LEAD_STATUSES,
  INSURANCE_LEAD_SOURCES,
  POLICY_PAYMENT_STATUSES,
  POLICY_STATUSES,
  PAYOUT_STATUSES,
  INSURANCE_DYNAMIC_FIELD_SCHEMA,
  getDynamicFieldSchema,
  resolveInsuranceType,
  classifyWebsiteEnquiry,
  normalizeInsuranceLead,
  findDuplicateInsuranceLead,
  mergeDuplicateEnquiry,
  computePolicyStatus,
  matchInsuranceCommissionRule,
  calculateInsuranceCommission,
  normalizeInsurancePolicy,
  findDuplicatePolicy,
  buildInsuranceDashboardSummary,
  buildInsurancePayoutSummary,
  buildInsuranceReportRows,
  canAccessInsuranceRecord,
  canManageInsuranceCommissions,
  canDeleteInsuranceRecord,
  generateId,
  toTenantSlug,
  cleanMobile,
  cleanEmail,
  normalizePolicyNo
};
