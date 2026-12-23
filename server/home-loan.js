'use strict';

const crypto = require('crypto');

const HOME_LOAN_PRODUCT = 'HOME LOAN';

const FINANCE_PRODUCTS = Object.freeze([
  'New Car Finance',
  'Used Car Finance',
  'Commercial Vehicle Finance',
  'Car Refinance',
  HOME_LOAN_PRODUCT
]);

const EMPLOYMENT_TYPES = Object.freeze([
  'Salaried',
  'Self-employed',
  'Business'
]);

const PROPERTY_STATUSES = Object.freeze([
  'Ready to Move',
  'Under Construction',
  'Resale'
]);

const LOAN_PURPOSES = Object.freeze([
  'Purchase',
  'Construction',
  'Plot + Construction',
  'Balance Transfer',
  'Home Loan Top-up'
]);

const HOME_LOAN_STATUSES = Object.freeze([
  'New Lead',
  'Documents Pending',
  'Login Pending',
  'Login Done',
  'Under Process',
  'Property Verification',
  'Legal Verification',
  'Technical Verification',
  'Sanctioned',
  'Rejected',
  'Disbursed',
  'Cancelled'
]);

const PAYOUT_STATUSES = Object.freeze([
  'Pending',
  'Approved',
  'Paid',
  'On Hold'
]);

const HOME_LOAN_DOCUMENT_CATALOG = Object.freeze([
  { key: 'pan_card', name: 'PAN Card', group: 'KYC' },
  { key: 'aadhaar_card', name: 'Aadhaar Card', group: 'KYC' },
  { key: 'photograph', name: 'Photograph', group: 'KYC' },
  { key: 'address_proof', name: 'Address Proof', group: 'KYC' },
  { key: 'salary_slips', name: 'Salary Slips', group: 'Income' },
  { key: 'bank_statements', name: 'Bank Statements', group: 'Income' },
  { key: 'form_16', name: 'Form 16', group: 'Income' },
  { key: 'itr', name: 'ITR', group: 'Income' },
  { key: 'business_proof', name: 'Business Proof', group: 'Income' },
  { key: 'property_agreement', name: 'Property Agreement', group: 'Property' },
  { key: 'sale_deed', name: 'Sale Deed', group: 'Property' },
  { key: 'property_documents', name: 'Property Documents', group: 'Property' },
  { key: 'approved_building_plan', name: 'Approved Building Plan', group: 'Property' },
  { key: 'property_tax_receipt', name: 'Property Tax Receipt', group: 'Property' },
  { key: 'other_supporting_documents', name: 'Other Supporting Documents', group: 'Other' }
]);

// Matches existing CRM customer eligibility rule:
// A HOME LOAN lead MUST NOT automatically become a Customer until approved/disbursed.
const CUSTOMER_ELIGIBLE_STATUSES = new Set(['Sanctioned', 'Disbursed']);

const STATUS_LOGIN_SET = new Set([
  'Login Done',
  'Under Process',
  'Property Verification',
  'Legal Verification',
  'Technical Verification',
  'Sanctioned',
  'Disbursed'
]);

const STATUS_UNDER_PROCESS_SET = new Set([
  'Under Process',
  'Property Verification',
  'Legal Verification',
  'Technical Verification'
]);

const STATUS_CLOSED_SET = new Set(['Disbursed', 'Rejected', 'Cancelled']);

function toNum(value, fallback = 0) {
  const n = Number(String(value ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : fallback;
}

function cleanStr(value, maxLen = 200) {
  return String(value ?? '').trim().slice(0, maxLen);
}

function cleanMobile(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length === 10) return digits;
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length > 10) return digits.slice(-10);
  return digits;
}

function toTenantSlug(val) {
  return String(val || 'unknown').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 100) || 'unknown';
}

function inferFinanceProduct(record) {
  if (!record || typeof record !== 'object') return 'New Car Finance';
  const explicit = cleanStr(record.financeProduct || record.product || record.productType || '', 60);
  if (explicit) {
    const lower = explicit.toLowerCase();
    if (lower === 'home loan' || lower === 'homeloan') return HOME_LOAN_PRODUCT;
    const match = FINANCE_PRODUCTS.find((p) => p.toLowerCase() === lower);
    if (match) return match;
  }
  const vt = cleanStr(record.vehType || record.vehicleType || '', 40).toLowerCase();
  if (vt === 'used' || vt.includes('used car')) return 'Used Car Finance';
  if (vt === 'commercial' || vt.includes('commercial')) return 'Commercial Vehicle Finance';
  if (vt.includes('refinance')) return 'Car Refinance';
  if (vt.includes('home')) return HOME_LOAN_PRODUCT;
  return 'New Car Finance';
}

function isHomeLoanCustomerEligible(status) {
  return CUSTOMER_ELIGIBLE_STATUSES.has(cleanStr(status, 60));
}

function getRequiredHomeLoanDocuments(employmentType, loanPurpose) {
  const emp = EMPLOYMENT_TYPES.includes(employmentType) ? employmentType : 'Salaried';
  const purpose = LOAN_PURPOSES.includes(loanPurpose) ? loanPurpose : 'Purchase';

  const required = new Set(['pan_card', 'aadhaar_card', 'photograph', 'address_proof', 'bank_statements', 'property_documents']);

  if (emp === 'Salaried') {
    required.add('salary_slips');
    required.add('form_16');
  } else {
    required.add('itr');
    required.add('business_proof');
  }

  if (purpose === 'Purchase') {
    required.add('property_agreement');
    required.add('sale_deed');
  } else if (purpose === 'Construction' || purpose === 'Plot + Construction') {
    required.add('sale_deed');
    required.add('approved_building_plan');
  } else if (purpose === 'Balance Transfer') {
    required.add('sale_deed');
    required.add('property_agreement');
    required.add('property_tax_receipt');
  } else if (purpose === 'Home Loan Top-up') {
    required.add('property_tax_receipt');
  }

  return HOME_LOAN_DOCUMENT_CATALOG.map((doc) => ({
    key: doc.key,
    name: doc.name,
    group: doc.group,
    required: required.has(doc.key),
    status: 'Pending'
  }));
}

function calculateHomeLoanCommission(input = {}) {
  const baseDisbursedAmount = Math.max(
    0,
    toNum(input.disbursedAmount || input.approvedAmount || input.loanAmountApproved || input.baseAmount || 0)
  );
  const commissionPct = Math.max(0, Math.min(100, toNum(input.commissionPct, 0)));
  const commissionPerDisbursement = Math.max(0, toNum(input.commissionPerDisbursement, 0));

  const pctAmount = Math.round((baseDisbursedAmount * commissionPct) / 100);
  const computedGross = Math.round(pctAmount + commissionPerDisbursement);
  const explicitGross = input.grossCommission !== undefined && input.grossCommission !== '' && input.grossCommission !== null
    ? Math.max(0, Math.round(toNum(input.grossCommission, computedGross)))
    : computedGross;

  const grossCommission = explicitGross;
  const dealerDsaShare = Math.max(0, Math.round(toNum(input.dealerDsaShare, 0)));
  const employeeShare = Math.max(0, Math.round(toNum(input.employeeShare, 0)));
  const otherDeductions = Math.max(0, Math.round(toNum(input.otherDeductions, 0)));
  const totalDeductions = dealerDsaShare + employeeShare + otherDeductions;
  const netHeritageCommission = Math.max(0, grossCommission - totalDeductions);
  const payoutStatus = PAYOUT_STATUSES.includes(input.payoutStatus) ? input.payoutStatus : 'Pending';
  const payoutDate = /^\d{4}-\d{2}-\d{2}$/.test(cleanStr(input.payoutDate, 10)) ? cleanStr(input.payoutDate, 10) : '';

  return {
    product: HOME_LOAN_PRODUCT,
    bankNbfc: cleanStr(input.bankNbfc || input.bankName, 120),
    baseDisbursedAmount,
    commissionPct: Number(commissionPct.toFixed(3)),
    commissionPerDisbursement: Math.round(commissionPerDisbursement),
    pctAmount,
    grossCommission,
    dealerDsaShare,
    employeeShare,
    otherDeductions,
    totalDeductions,
    netHeritageCommission,
    payoutStatus,
    payoutDate
  };
}

function generateApplicationNumber(dateStr) {
  const ym = /^\d{4}-\d{2}/.test(String(dateStr || '')) ? String(dateStr).slice(0, 7).replace('-', '') : new Date().toISOString().slice(0, 7).replace('-', '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `HL-${ym}-${rand}`;
}

function normalizeHomeLoanLead(raw = {}, actor = {}) {
  const applicantName = cleanStr(raw.applicantName || raw.name, 140);
  const mobile = cleanMobile(raw.mobile || raw.mobileNumber);
  if (!applicantName) {
    const err = new Error('Applicant Name is required.');
    err.status = 400;
    throw err;
  }
  if (!/^[6-9]\d{9}$/.test(mobile)) {
    const err = new Error('Valid 10-digit Indian mobile number is required.');
    err.status = 400;
    throw err;
  }

  const alternateMobileRaw = cleanMobile(raw.alternateMobile || raw.alternateMobileNumber);
  const alternateMobile = /^[6-9]\d{9}$/.test(alternateMobileRaw) ? alternateMobileRaw : '';
  const employmentType = EMPLOYMENT_TYPES.includes(raw.employmentType) ? raw.employmentType : 'Salaried';
  const propertyStatus = PROPERTY_STATUSES.includes(raw.propertyStatus) ? raw.propertyStatus : 'Ready to Move';
  const loanPurpose = LOAN_PURPOSES.includes(raw.loanPurpose) ? raw.loanPurpose : 'Purchase';
  const status = HOME_LOAN_STATUSES.includes(raw.status) ? raw.status : 'New Lead';

  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);
  const applicationDate = /^\d{4}-\d{2}-\d{2}$/.test(cleanStr(raw.applicationDate, 10)) ? cleanStr(raw.applicationDate, 10) : today;
  const followUpDate = /^\d{4}-\d{2}-\d{2}$/.test(cleanStr(raw.followUpDate || raw.followDate, 10)) ? cleanStr(raw.followUpDate || raw.followDate, 10) : '';
  const loginDate = /^\d{4}-\d{2}-\d{2}$/.test(cleanStr(raw.loginDate, 10)) ? cleanStr(raw.loginDate, 10) : '';
  const sanctionDate = /^\d{4}-\d{2}-\d{2}$/.test(cleanStr(raw.sanctionDate, 10)) ? cleanStr(raw.sanctionDate, 10) : '';
  const disbursementDate = /^\d{4}-\d{2}-\d{2}$/.test(cleanStr(raw.disbursementDate || raw.disbursedDate, 10)) ? cleanStr(raw.disbursementDate || raw.disbursedDate, 10) : '';

  const requiredLoanAmount = Math.max(0, Math.round(toNum(raw.requiredLoanAmount || raw.loanAmountRequested || raw.loanAmount, 0)));
  const approvedLoanAmount = Math.max(0, Math.round(toNum(raw.approvedLoanAmount || raw.loanAmountApproved || raw.approvedAmount, 0)));
  const disbursedAmount = Math.max(0, Math.round(toNum(raw.disbursedAmount, 0)));
  const propertyValue = Math.max(0, Math.round(toNum(raw.propertyValue, 0)));
  const monthlyIncome = Math.max(0, Math.round(toNum(raw.monthlyIncome, 0)));
  const existingEmi = Math.max(0, Math.round(toNum(raw.existingEmi, 0)));
  const interestRate = Math.max(0, Math.min(40, toNum(raw.interestRate, 0)));
  const loanTenureMonths = Math.max(0, Math.min(480, Math.round(toNum(raw.loanTenureMonths || raw.loanTenure, 0))));
  const processingFee = Math.max(0, Math.round(toNum(raw.processingFee, 0)));

  const tenantId = cleanStr(actor.tenantId || raw.tenantId || '', 120).toLowerCase();
  const tenantSlug = toTenantSlug(tenantId || 'default');
  const eligibleCustomer = isHomeLoanCustomerEligible(status);

  const checklistBase = getRequiredHomeLoanDocuments(employmentType, loanPurpose);
  const incomingDocs = Array.isArray(raw.documents) ? raw.documents : [];
  const documents = checklistBase.map((baseDoc) => {
    const existing = incomingDocs.find((d) => d && (d.key === baseDoc.key || d.name === baseDoc.name));
    if (!existing) return { ...baseDoc, attachmentsCount: 0, remarks: '' };
    const allowedDocStatuses = new Set(['Pending', 'Received', 'Verified', 'Waived', 'Rejected']);
    return {
      ...baseDoc,
      required: typeof existing.required === 'boolean' ? existing.required : baseDoc.required,
      status: allowedDocStatuses.has(existing.status) ? existing.status : 'Pending',
      attachmentsCount: Math.max(0, Math.round(toNum(existing.attachmentsCount || (Array.isArray(existing.attachments) ? existing.attachments.length : 0), 0))),
      remarks: cleanStr(existing.remarks, 240),
      updatedAt: cleanStr(existing.updatedAt, 40)
    };
  });

  const commission = calculateHomeLoanCommission({
    bankNbfc: raw.commission?.bankNbfc || raw.bankNbfc || raw.preferredBank,
    disbursedAmount: disbursedAmount || approvedLoanAmount,
    commissionPct: raw.commission?.commissionPct ?? raw.commissionPct ?? 0,
    commissionPerDisbursement: raw.commission?.commissionPerDisbursement ?? raw.commissionPerDisbursement ?? 0,
    grossCommission: raw.commission?.grossCommission,
    dealerDsaShare: raw.commission?.dealerDsaShare ?? raw.dealerDsaShare ?? 0,
    employeeShare: raw.commission?.employeeShare ?? raw.employeeShare ?? 0,
    otherDeductions: raw.commission?.otherDeductions ?? raw.otherDeductions ?? 0,
    payoutStatus: raw.commission?.payoutStatus || raw.payoutStatus || 'Pending',
    payoutDate: raw.commission?.payoutDate || raw.payoutDate || ''
  });

  return {
    product: HOME_LOAN_PRODUCT,
    financeProduct: HOME_LOAN_PRODUCT,
    applicationNumber: cleanStr(raw.applicationNumber, 60) || generateApplicationNumber(applicationDate),
    tenantId,
    tenantSlug,

    // Lead Details (20 dedicated fields)
    applicantName,
    mobile,
    alternateMobile,
    email: cleanStr(raw.email, 140).toLowerCase(),
    city: cleanStr(raw.city, 80),
    state: cleanStr(raw.state, 80),
    fullAddress: cleanStr(raw.fullAddress, 400),
    employmentType,
    monthlyIncome,
    existingEmi,
    requiredLoanAmount,
    propertyValue,
    propertyLocation: cleanStr(raw.propertyLocation, 200),
    propertyType: cleanStr(raw.propertyType, 100),
    propertyStatus,
    loanPurpose,
    preferredBank: cleanStr(raw.preferredBank || raw.bankNbfc, 120),
    leadSource: cleanStr(raw.leadSource, 80),
    assignedEmployeeId: cleanStr(raw.assignedEmployeeId, 120),
    assignedEmployeeName: cleanStr(raw.assignedEmployeeName || raw.assignedEmployee, 120),
    followUpDate,
    remarks: cleanStr(raw.remarks, 800),

    // Case Management Details
    bankNbfc: cleanStr(raw.bankNbfc || raw.preferredBank, 120),
    loanAmountRequested: requiredLoanAmount,
    loanAmountApproved: approvedLoanAmount,
    disbursedAmount,
    interestRate,
    loanTenureMonths,
    processingFee,
    applicationDate,
    loginDate,
    sanctionDate,
    disbursementDate,
    reportingMonth: (disbursementDate || applicationDate).slice(0, 7),
    status,

    // Strict customer conversion gate
    isCustomer: eligibleCustomer,
    customerStatus: eligibleCustomer ? 'Eligible / Customer' : 'Lead Only',
    customerConvertedAt: eligibleCustomer ? (cleanStr(raw.customerConvertedAt, 40) || nowIso) : null,

    documents,
    commission,
    statusHistory: [
      {
        fromStatus: null,
        toStatus: status,
        changedAt: nowIso,
        actorRole: cleanStr(actor.role || 'staff', 40),
        actorId: cleanStr(actor.staffId || actor.tenantId || '', 120),
        remarks: cleanStr(raw.remarks || 'Home Loan lead created.', 300)
      }
    ],
    createdAt: nowIso,
    updatedAt: nowIso
  };
}

function applyHomeLoanStatusTransition(existingCase, nextStatus, actor = {}, remarks = '', extraDates = {}) {
  if (!existingCase || typeof existingCase !== 'object') {
    const err = new Error('Existing Home Loan case is required.');
    err.status = 404;
    throw err;
  }
  const cleanNext = cleanStr(nextStatus, 60);
  if (!HOME_LOAN_STATUSES.includes(cleanNext)) {
    const err = new Error(`Unsupported Home Loan status: ${cleanNext}`);
    err.status = 400;
    throw err;
  }
  const nowIso = new Date().toISOString();
  const prevStatus = cleanStr(existingCase.status, 60) || 'New Lead';
  const eligible = isHomeLoanCustomerEligible(cleanNext);

  const history = Array.isArray(existingCase.statusHistory) ? existingCase.statusHistory.slice() : [];
  history.push({
    fromStatus: prevStatus,
    toStatus: cleanNext,
    changedAt: nowIso,
    actorRole: cleanStr(actor.role || 'staff', 40),
    actorId: cleanStr(actor.staffId || actor.tenantId || '', 120),
    remarks: cleanStr(remarks || `Status changed from ${prevStatus} to ${cleanNext}`, 300)
  });

  const nextLoginDate = extraDates.loginDate || existingCase.loginDate || (cleanNext === 'Login Done' ? nowIso.slice(0, 10) : '');
  const nextSanctionDate = extraDates.sanctionDate || existingCase.sanctionDate || (cleanNext === 'Sanctioned' ? nowIso.slice(0, 10) : '');
  const nextDisbDate = extraDates.disbursementDate || existingCase.disbursementDate || (cleanNext === 'Disbursed' ? nowIso.slice(0, 10) : '');

  const updated = {
    ...existingCase,
    status: cleanNext,
    loginDate: nextLoginDate,
    sanctionDate: nextSanctionDate,
    disbursementDate: nextDisbDate,
    reportingMonth: (nextDisbDate || existingCase.applicationDate || nowIso.slice(0, 10)).slice(0, 7),
    isCustomer: existingCase.isCustomer === true && !['Rejected', 'Cancelled'].includes(cleanNext) ? true : eligible,
    customerStatus: eligible ? 'Eligible / Customer' : 'Lead Only',
    customerConvertedAt: eligible ? (existingCase.customerConvertedAt || nowIso) : existingCase.customerConvertedAt || null,
    statusHistory: history,
    updatedAt: nowIso
  };
  return updated;
}

function canAccessHomeLoanRecord(session, record) {
  if (!session || !record) return false;
  const role = String(session.role || '').toLowerCase();
  if (role === 'superadmin') return true;
  const sTenant = String(session.tenantId || '').trim().toLowerCase();
  const sSlug = toTenantSlug(session.tenantSlug || sTenant);
  const rTenant = String(record.tenantId || '').trim().toLowerCase();
  const rSlug = toTenantSlug(record.tenantSlug || rTenant);
  if (!sTenant || (!rTenant && !rSlug)) return false;
  const sameTenant = sTenant === rTenant || sSlug === rSlug;
  if (!sameTenant) return false;
  if (role === 'tenant_owner' || role === 'tenant_admin') return true;
  if (role === 'staff') {
    // Staff can access records assigned to them or unassigned leads inside their tenant
    const assigned = cleanStr(record.assignedEmployeeId, 120);
    if (!assigned) return true;
    return assigned === cleanStr(session.staffId, 120) || assigned === cleanStr(session.staffAccountDocId, 120);
  }
  return false;
}

function canManageHomeLoanCommissions(session) {
  const role = String(session?.role || '').toLowerCase();
  return role === 'superadmin' || role === 'tenant_owner' || role === 'tenant_admin';
}

function buildHomeLoanDashboardSummary(homeLoanCases = [], legacyLeads = [], filters = {}) {
  const filterMonth = /^\d{4}-\d{2}$/.test(cleanStr(filters.month, 7)) ? cleanStr(filters.month, 7) : '';
  const filterYear = /^\d{4}$/.test(cleanStr(filters.year, 4)) ? cleanStr(filters.year, 4) : '';
  const filterProduct = cleanStr(filters.product, 60);

  const matchesPeriod = (dateStr) => {
    const clean = String(dateStr || '').slice(0, 10);
    if (filterMonth) return clean.startsWith(filterMonth);
    if (filterYear) return clean.startsWith(filterYear);
    return true;
  };

  const hlScoped = (Array.isArray(homeLoanCases) ? homeLoanCases : []).filter((c) => {
    if (!c) return false;
    const refDate = c.disbursementDate || c.applicationDate || c.reportingMonth || c.createdAt || '';
    return matchesPeriod(refDate);
  });

  const kpis = {
    totalLeads: hlScoped.length,
    loginCases: 0,
    underProcess: 0,
    sanctionedCases: 0,
    disbursedCases: 0,
    rejectedCases: 0,
    totalRequestedLoanAmount: 0,
    totalApprovedLoanAmount: 0,
    totalDisbursedAmount: 0,
    grossCommission: 0,
    netCommission: 0
  };

  const employeeMap = new Map();
  const today = cleanStr(filters.today, 10) || new Date().toISOString().slice(0, 10);
  const reminders = { overdue: [], dueToday: [] };

  for (const c of hlScoped) {
    const st = cleanStr(c.status, 60);
    if (STATUS_LOGIN_SET.has(st)) kpis.loginCases++;
    if (STATUS_UNDER_PROCESS_SET.has(st)) kpis.underProcess++;
    if (st === 'Sanctioned') kpis.sanctionedCases++;
    if (st === 'Disbursed') kpis.disbursedCases++;
    if (st === 'Rejected') kpis.rejectedCases++;

    kpis.totalRequestedLoanAmount += Math.max(0, toNum(c.loanAmountRequested || c.requiredLoanAmount, 0));
    kpis.totalApprovedLoanAmount += Math.max(0, toNum(c.loanAmountApproved, 0));
    if (st === 'Disbursed') {
      kpis.totalDisbursedAmount += Math.max(0, toNum(c.disbursedAmount || c.loanAmountApproved, 0));
    }
    const comm = c.commission && typeof c.commission === 'object' ? c.commission : calculateHomeLoanCommission(c);
    kpis.grossCommission += Math.max(0, toNum(comm.grossCommission, 0));
    kpis.netCommission += Math.max(0, toNum(comm.netHeritageCommission, 0));

    const empKey = cleanStr(c.assignedEmployeeName || 'Unassigned', 120) || 'Unassigned';
    const empRow = employeeMap.get(empKey) || { employee: empKey, leads: 0, logins: 0, sanctioned: 0, disbursed: 0, disbursedAmount: 0, netCommission: 0 };
    empRow.leads++;
    if (STATUS_LOGIN_SET.has(st)) empRow.logins++;
    if (st === 'Sanctioned' || st === 'Disbursed') empRow.sanctioned++;
    if (st === 'Disbursed') {
      empRow.disbursed++;
      empRow.disbursedAmount += Math.max(0, toNum(c.disbursedAmount || c.loanAmountApproved, 0));
    }
    empRow.netCommission += Math.max(0, toNum(comm.netHeritageCommission, 0));
    employeeMap.set(empKey, empRow);

    if (!STATUS_CLOSED_SET.has(st) && /^\d{4}-\d{2}-\d{2}$/.test(cleanStr(c.followUpDate, 10))) {
      const fd = cleanStr(c.followUpDate, 10);
      if (fd < today) reminders.overdue.push({ applicationNumber: c.applicationNumber, applicantName: c.applicantName, mobile: c.mobile, followUpDate: fd, status: st });
      else if (fd === today) reminders.dueToday.push({ applicationNumber: c.applicationNumber, applicantName: c.applicantName, mobile: c.mobile, followUpDate: fd, status: st });
    }
  }

  const productStats = {};
  for (const prod of FINANCE_PRODUCTS) {
    productStats[prod] = { product: prod, leads: 0, sanctioned: 0, disbursed: 0, requestedAmount: 0, disbursedAmount: 0 };
  }

  for (const l of (Array.isArray(legacyLeads) ? legacyLeads : [])) {
    if (!l) continue;
    const refDate = l.disbursedDate || l.leadDate || l.activeReportingMonth || '';
    if (!matchesPeriod(refDate)) continue;
    const prod = inferFinanceProduct(l);
    const bucket = productStats[prod] || productStats['New Car Finance'];
    bucket.leads++;
    bucket.requestedAmount += Math.max(0, toNum(l.loanAmount, 0));
    const st = cleanStr(l.status, 40).toLowerCase();
    if (st === 'sanctioned' || st === 'disbursed') bucket.sanctioned++;
    if (st === 'disbursed') {
      bucket.disbursed++;
      bucket.disbursedAmount += Math.max(0, toNum(l.disbursedAmount || l.approvedAmount || l.loanAmount, 0));
    }
  }

  // Merge Home Loan cases into productStats['HOME LOAN']
  const hlBucket = productStats[HOME_LOAN_PRODUCT];
  hlBucket.leads += kpis.totalLeads;
  hlBucket.sanctioned += kpis.sanctionedCases + kpis.disbursedCases;
  hlBucket.disbursed += kpis.disbursedCases;
  hlBucket.requestedAmount += kpis.totalRequestedLoanAmount;
  hlBucket.disbursedAmount += kpis.totalDisbursedAmount;

  const productBreakdown = FINANCE_PRODUCTS
    .filter((p) => !filterProduct || filterProduct === 'All' || p === filterProduct)
    .map((p) => productStats[p]);

  return {
    product: HOME_LOAN_PRODUCT,
    filters: { month: filterMonth, year: filterYear, product: filterProduct || 'All' },
    kpis,
    productBreakdown,
    employeePerformance: Array.from(employeeMap.values()).sort((a, b) => b.disbursedAmount - a.disbursedAmount || b.leads - a.leads),
    reminders
  };
}

function buildHomeLoanWhatsAppMessage(record = {}, templateKey = 'enquiry', agencyName = 'Heritage Auto Finance') {
  const name = cleanStr(record.applicantName || record.name || 'Customer', 120);
  const amount = Math.max(0, toNum(record.loanAmountApproved || record.requiredLoanAmount || record.loanAmountRequested, 0));
  const amtText = '₹' + Math.round(amount).toLocaleString('en-IN');
  const bank = cleanStr(record.bankNbfc || record.preferredBank || 'our partner Bank/NBFC', 100);
  const appNo = cleanStr(record.applicationNumber || '', 60);
  const followDate = cleanStr(record.followUpDate || 'TBD', 20);
  const pendingDocs = (Array.isArray(record.documents) ? record.documents : [])
    .filter((d) => d && d.required && !['Received', 'Verified', 'Waived'].includes(d.status))
    .map((d) => `• ${d.name}`)
    .join('\n');

  switch (templateKey) {
    case 'docs_pending':
      return `Namaste ${name} ji,\n\nAapke HOME LOAN application (${appNo || amtText}) ko process karne ke liye ye documents pending hain:\n${pendingDocs || '• KYC & Income documents'}\n\nKripya safe channel par share karein.\n— ${agencyName}`;
    case 'followup':
      return `Namaste ${name} ji,\n\n${agencyName} se aapke HOME LOAN (${amtText}${appNo ? ', App: ' + appNo : ''}) ke follow-up ke liye sampark kar rahe hain. Next update: ${followDate}.`;
    case 'sanctioned':
      return `Badhai ho ${name} ji! 🎉\n\nAapka HOME LOAN ${bank} se ${amtText} ke liye SANCTION ho gaya hai.${appNo ? ' Application No: ' + appNo + '.' : ''}\nDisbursement formalities ke liye hamari team jald sampark karegi.\n— ${agencyName}`;
    case 'disbursed':
      return `Namaste ${name} ji,\n\nAapka HOME LOAN (${amtText}) ${bank} se successfully DISBURSE ho gaya hai.\n— ${agencyName}`;
    default:
      return `Namaste ${name} ji,\n\nDhanyawad ${agencyName} mein HOME LOAN enquiry ke liye. Requested Amount: ${amtText}. Hamare advisor jald aapse sampark karenge.`;
  }
}

function buildHomeLoanWhatsAppUrl(mobile, message) {
  const clean = cleanMobile(mobile);
  if (!/^[6-9]\d{9}$/.test(clean)) return '';
  return `https://wa.me/91${clean}?text=${encodeURIComponent(String(message || ''))}`;
}

function isHomeLoanProduct(record) {
  return inferFinanceProduct(record) === HOME_LOAN_PRODUCT;
}

function matchBankCommissionRule(bankName, rules = []) {
  const target = cleanStr(bankName, 120).toLowerCase();
  if (!target || !Array.isArray(rules)) return null;
  return rules.find((r) => cleanStr(r && r.bankNbfc, 120).toLowerCase() === target) || null;
}

function calculateLeadHomeLoanPayout(lead, rules = []) {
  const approvedBase = Math.max(0, toNum(lead.disbursedAmount || lead.approvedAmount || lead.loanAmountApproved || lead.loanAmount || 0));
  const bankName = cleanStr(lead.bankNbfc || lead.preferredBank || '', 120);
  const rule = matchBankCommissionRule(bankName, rules);
  const pct = lead.hlCommissionPct !== undefined && lead.hlCommissionPct !== null && lead.hlCommissionPct !== ''
    ? Math.max(0, Math.min(100, toNum(lead.hlCommissionPct, 0)))
    : (rule ? Math.max(0, Math.min(100, toNum(rule.commissionPct, 0))) : 0);
  const flat = lead.hlCommissionFlat !== undefined && lead.hlCommissionFlat !== null && lead.hlCommissionFlat !== ''
    ? Math.max(0, Math.round(toNum(lead.hlCommissionFlat, 0)))
    : (rule ? Math.max(0, Math.round(toNum(rule.commissionPerDisbursement, 0))) : 0);
  const dealerShare = lead.hlDealerDsaShare !== undefined && lead.hlDealerDsaShare !== null && lead.hlDealerDsaShare !== ''
    ? Math.max(0, Math.round(toNum(lead.hlDealerDsaShare, 0)))
    : (rule ? Math.max(0, Math.round(toNum(rule.dealerDsaShare, 0))) : 0);
  const employeeShare = lead.hlEmployeeShare !== undefined && lead.hlEmployeeShare !== null && lead.hlEmployeeShare !== ''
    ? Math.max(0, Math.round(toNum(lead.hlEmployeeShare, 0)))
    : (rule ? Math.max(0, Math.round(toNum(rule.employeeShare, 0))) : 0);
  const otherDeductions = lead.hlOtherDeductions !== undefined && lead.hlOtherDeductions !== null && lead.hlOtherDeductions !== ''
    ? Math.max(0, Math.round(toNum(lead.hlOtherDeductions, 0)))
    : (rule ? Math.max(0, Math.round(toNum(rule.otherDeductions, 0))) : 0);

  const calc = calculateHomeLoanCommission({
    bankNbfc: bankName,
    disbursedAmount: approvedBase,
    commissionPct: pct,
    commissionPerDisbursement: flat,
    grossCommission: toNum(lead.hlGrossCommission, 0) > 0 ? lead.hlGrossCommission : undefined,
    dealerDsaShare: dealerShare,
    employeeShare,
    otherDeductions,
    payoutStatus: lead.payoutStatus || 'Pending'
  });

  const pStatus = cleanStr(lead.payoutStatus || 'Pending', 40);
  const defaultPaid = (pStatus === 'Received' || pStatus === 'Cleared' || pStatus === 'Paid') ? calc.netHeritageCommission : 0;
  const paidAmount = lead.hlPaidAmount !== undefined && lead.hlPaidAmount !== null && lead.hlPaidAmount !== ''
    ? Math.max(0, Math.min(calc.netHeritageCommission, Math.round(toNum(lead.hlPaidAmount, 0))))
    : defaultPaid;
  const pendingPayout = Math.max(0, calc.netHeritageCommission - paidAmount);

  return {
    ...calc,
    paidAmount,
    pendingPayout
  };
}

function buildHomeLoanPayoutSummary(allLeads = [], bankRules = [], filters = {}) {
  const filterMonth = /^\d{4}-\d{2}$/.test(cleanStr(filters.month, 7)) ? cleanStr(filters.month, 7) : '';
  const filterYear = /^\d{4}$/.test(cleanStr(filters.year, 4)) ? cleanStr(filters.year, 4) : '';
  const matchesDate = (dateStr) => {
    const clean = String(dateStr || '').slice(0, 10);
    if (filterMonth) return clean.startsWith(filterMonth);
    if (filterYear) return clean.startsWith(filterYear);
    return true;
  };

  const disbursed = (Array.isArray(allLeads) ? allLeads : []).filter((l) => {
    if (!l || String(l.status || '').trim().toLowerCase() !== 'disbursed') return false;
    return matchesDate(l.disbursedDate || l.disbursementDate || '');
  });

  const homeLoan = {
    count: 0,
    totalDisbursements: 0,
    grossCommission: 0,
    dealerDsaShare: 0,
    employeeShare: 0,
    otherDeductions: 0,
    netHeritageCommission: 0,
    paidAmount: 0,
    pendingPayout: 0
  };
  const carFinance = {
    count: 0,
    totalDisbursements: 0,
    grossCommission: 0,
    dealerCuts: 0,
    netEarning: 0,
    receivedAmount: 0
  };

  for (const l of disbursed) {
    if (isHomeLoanProduct(l)) {
      const p = calculateLeadHomeLoanPayout(l, bankRules);
      homeLoan.count++;
      homeLoan.totalDisbursements += p.baseDisbursedAmount;
      homeLoan.grossCommission += p.grossCommission;
      homeLoan.dealerDsaShare += p.dealerDsaShare;
      homeLoan.employeeShare += p.employeeShare;
      homeLoan.otherDeductions += p.otherDeductions;
      homeLoan.netHeritageCommission += p.netHeritageCommission;
      homeLoan.paidAmount += p.paidAmount;
      homeLoan.pendingPayout += p.pendingPayout;
    } else {
      const approvedBase = Math.max(0, toNum(l.approvedAmount || l.loanAmount || 0));
      const rate = Math.max(0, toNum(l.commRate !== undefined ? l.commRate : 1.5, 1.5));
      const gross = Math.round((approvedBase * rate) / 100);
      const cutType = l.dealerCutType || 'amount';
      const cutRaw = Math.max(0, toNum(l.dealerCutRaw !== undefined ? l.dealerCutRaw : (l.dealerCut || 0), 0));
      const cut = cutType === 'percent' ? Math.round((approvedBase * cutRaw) / 100) : Math.round(cutRaw);
      const net = Math.max(0, gross - cut);
      const pStatus = cleanStr(l.payoutStatus || 'Pending', 40);
      carFinance.count++;
      carFinance.totalDisbursements += approvedBase;
      carFinance.grossCommission += gross;
      carFinance.dealerCuts += cut;
      carFinance.netEarning += net;
      if (pStatus === 'Received' || pStatus === 'Cleared') carFinance.receivedAmount += net;
    }
  }

  return { homeLoan, carFinance };
}

module.exports = {
  HOME_LOAN_PRODUCT,
  FINANCE_PRODUCTS,
  EMPLOYMENT_TYPES,
  PROPERTY_STATUSES,
  LOAN_PURPOSES,
  HOME_LOAN_STATUSES,
  PAYOUT_STATUSES,
  HOME_LOAN_DOCUMENT_CATALOG,
  CUSTOMER_ELIGIBLE_STATUSES,
  inferFinanceProduct,
  isHomeLoanProduct,
  isHomeLoanCustomerEligible,
  getRequiredHomeLoanDocuments,
  calculateHomeLoanCommission,
  matchBankCommissionRule,
  calculateLeadHomeLoanPayout,
  buildHomeLoanPayoutSummary,
  normalizeHomeLoanLead,
  applyHomeLoanStatusTransition,
  canAccessHomeLoanRecord,
  canManageHomeLoanCommissions,
  buildHomeLoanDashboardSummary,
  buildHomeLoanWhatsAppMessage,
  buildHomeLoanWhatsAppUrl
};
