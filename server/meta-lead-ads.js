'use strict';

const crypto = require('crypto');
const {
  normalizeGraphVersion,
  verifyMetaWebhookSignature,
  verifyMetaWebhookChallenge,
  buildEventIdempotencyKey,
  sanitizeDocId
} = require('./whatsapp-coexistence');

const DEFAULT_META_LEAD_GRAPH_VERSION = 'v25.0';
const ALLOWED_LEAD_OBJECTS = new Set(['page', 'instagram']);
const ALLOWED_LEAD_PLATFORMS = new Set(['facebook', 'instagram']);

function normalizeLeadGraphVersion(raw) {
  const clean = String(raw || DEFAULT_META_LEAD_GRAPH_VERSION).trim();
  return /^v\d+\.\d+$/.test(clean) ? clean : DEFAULT_META_LEAD_GRAPH_VERSION;
}

function getMetaLeadAdsConfig() {
  const appId = String(process.env.META_APP_ID || '').trim();
  const appSecret = String(process.env.META_APP_SECRET || '').trim();
  const verifyToken = String(
    process.env.META_LEAD_ADS_VERIFY_TOKEN || process.env.META_WEBHOOK_VERIFY_TOKEN || ''
  ).trim();
  const pageAccessToken = String(process.env.META_LEAD_ADS_PAGE_ACCESS_TOKEN || '').trim();
  const defaultPageId = String(process.env.META_LEAD_ADS_PAGE_ID || '').replace(/\D/g, '').trim();
  const defaultInstagramAccountId = String(process.env.META_LEAD_ADS_INSTAGRAM_ACCOUNT_ID || '')
    .replace(/\D/g, '')
    .trim();
  const defaultTenantId = String(process.env.META_LEAD_ADS_DEFAULT_TENANT_ID || 'heritage auto finance')
    .trim()
    .toLowerCase();
  const tokenEncryptionKey = String(process.env.META_TOKEN_ENCRYPTION_KEY || '').trim();
  const graphVersion = normalizeLeadGraphVersion(
    process.env.META_LEAD_ADS_GRAPH_VERSION || process.env.META_GRAPH_API_VERSION || DEFAULT_META_LEAD_GRAPH_VERSION
  );
  const webhookConfigured = Boolean(verifyToken && appSecret);
  const tokenEncryptionConfigured = Boolean(tokenEncryptionKey.length >= 16);
  const envTokenConfigured = Boolean(pageAccessToken);

  return {
    appId,
    appSecret,
    verifyToken,
    pageAccessToken,
    defaultPageId,
    defaultInstagramAccountId,
    defaultTenantId,
    tokenEncryptionKey,
    graphVersion,
    webhookConfigured,
    tokenEncryptionConfigured,
    envTokenConfigured,
    configured: Boolean(webhookConfigured && (envTokenConfigured || tokenEncryptionConfigured))
  };
}

function safeErrorMessage(err) {
  let msg = String((err && err.message) || err || 'Unknown Meta Lead Ads error');
  // Redact any accidental token patterns before logging or persisting.
  msg = msg.replace(/access_token=[^&\s"']+/gi, 'access_token=[REDACTED]');
  msg = msg.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  msg = msg.replace(/EAA[A-Za-z0-9]{20,}/g, '[REDACTED_TOKEN]');
  return msg.slice(0, 300);
}

function digitsOnly(raw, maxLen = 40) {
  return String(raw || '').replace(/\D/g, '').slice(0, maxLen);
}

function normalizeLeadMobile(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return digits;
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  if (digits.length > 10 && digits.length <= 15) return digits;
  return digits.slice(0, 15);
}

function mobileCompareKey(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 7) return '';
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

function normalizePlatform(rawPlatform, objectType) {
  const clean = String(rawPlatform || '').trim().toLowerCase();
  if (clean === 'ig' || clean === 'instagram') return 'instagram';
  if (clean === 'fb' || clean === 'facebook') return 'facebook';
  if (String(objectType || '').trim().toLowerCase() === 'instagram') return 'instagram';
  return 'facebook';
}

function formatLeadSourceLabel(platform) {
  return String(platform || '').toLowerCase() === 'instagram' ? 'Instagram' : 'Facebook';
}

function unixToIso(raw) {
  if (!raw) return new Date().toISOString();
  if (typeof raw === 'string' && /[T:-]/.test(raw)) {
    const dt = new Date(raw);
    if (!Number.isNaN(dt.getTime())) return dt.toISOString();
  }
  const num = Number(raw);
  if (Number.isFinite(num) && num > 0) {
    const ms = num > 1e12 ? num : num * 1000;
    return new Date(ms).toISOString();
  }
  return new Date().toISOString();
}

function extractLeadgenEvents(payload) {
  const events = [];
  const ignoredFields = [];
  if (!payload || typeof payload !== 'object') {
    return { validObject: false, objectType: '', events, ignoredFields };
  }
  const objectType = String(payload.object || '').trim().toLowerCase();
  if (!ALLOWED_LEAD_OBJECTS.has(objectType)) {
    return { validObject: false, objectType, events, ignoredFields };
  }
  const entries = Array.isArray(payload.entry) ? payload.entry : [];
  for (const entry of entries) {
    const entryId = digitsOnly(entry?.id);
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const field = String(change?.field || '').trim().toLowerCase();
      if (field !== 'leadgen') {
        if (field) ignoredFields.push(field);
        continue;
      }
      const val = change?.value && typeof change.value === 'object' ? change.value : {};
      const leadgenId = digitsOnly(val.leadgen_id || val.id);
      if (!leadgenId) continue;
      const pageId = digitsOnly(val.page_id || entryId);
      const formId = digitsOnly(val.form_id);
      const adId = digitsOnly(val.ad_id);
      const adgroupId = digitsOnly(val.adgroup_id || val.adset_id);
      const campaignId = digitsOnly(val.campaign_id);
      const platform = normalizePlatform(val.platform, objectType);
      const createdTimeIso = unixToIso(val.created_time);
      const idempotencyKey = buildEventIdempotencyKey(`meta_lead:${platform}:${pageId}:${leadgenId}`);

      events.push({
        idempotencyKey,
        objectType,
        platform,
        source: formatLeadSourceLabel(platform),
        leadgenId,
        formId,
        pageId,
        adId,
        adgroupId,
        campaignId,
        createdTimeIso
      });
    }
  }
  return { validObject: true, objectType, events, ignoredFields };
}

function parseFieldDataArray(fieldData) {
  const map = {};
  if (!Array.isArray(fieldData)) return map;
  for (const item of fieldData) {
    if (!item || typeof item !== 'object') continue;
    const key = String(item.name || '').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').slice(0, 64);
    if (!key) continue;
    const rawVals = Array.isArray(item.values) ? item.values : (item.value !== undefined ? [item.value] : []);
    const joined = rawVals
      .map((v) => String(v === null || v === undefined ? '' : v).trim())
      .filter(Boolean)
      .join(', ')
      .slice(0, 300);
    if (joined) map[key] = joined;
  }
  return map;
}

function pickField(map, candidates, opts = {}) {
  const excludeSet = new Set(Array.isArray(opts.exclude) ? opts.exclude : []);
  for (const key of candidates) {
    if (map[key]) return String(map[key]).trim();
  }
  if (opts.exactOnly) return '';
  // Substring fallback for custom localized Meta form question names
  for (const candidate of candidates) {
    for (const [k, v] of Object.entries(map)) {
      if (excludeSet.has(k)) continue;
      if (v && k.includes(candidate)) return String(v).trim();
    }
  }
  return '';
}

function parseLoanAmount(raw) {
  const text = String(raw || '').trim();
  if (!text) return 0;
  const lower = text.toLowerCase();
  const numMatch = lower.replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
  if (!numMatch) return 0;
  let num = Number(numMatch[1]);
  if (!Number.isFinite(num) || num < 0) return 0;
  if (lower.includes('cr') || lower.includes('crore')) num *= 10000000;
  else if (lower.includes('lac') || lower.includes('lakh') || /\d\s*l\b/.test(lower)) num *= 100000;
  else if (/\d\s*k\b/.test(lower)) num *= 1000;
  return Math.min(500000000, Math.round(num));
}

function mapMetaLeadToCrmLead(graphLead, eventMeta = {}, tenantId = '') {
  const cleanTenant = String(tenantId || '').trim().toLowerCase();
  if (!cleanTenant) {
    const err = new Error('Target CRM tenantId is required to map Meta lead.');
    err.status = 400;
    throw err;
  }
  const fields = parseFieldDataArray(graphLead?.field_data || eventMeta?.field_data || []);
  const fullName = pickField(fields, ['full_name', 'name', 'customer_name', 'applicant_name'], {
    exclude: ['first_name', 'last_name', 'middle_name', 'company_name', 'business_name', 'dealer_name', 'username']
  });
  const firstName = pickField(fields, ['first_name'], { exactOnly: true });
  const lastName = pickField(fields, ['last_name'], { exactOnly: true });
  const name = (fullName || `${firstName} ${lastName}`.trim() || 'Meta Lead').slice(0, 120);

  const mobileRaw = pickField(fields, ['phone_number', 'mobile_number', 'mobile', 'phone', 'contact_number', 'whatsapp_number', 'whatsapp']);
  const mobile = normalizeLeadMobile(mobileRaw);
  const email = pickField(fields, ['email', 'email_address', 'work_email']).slice(0, 160);
  const city = pickField(fields, ['city', 'town', 'location', 'branch_city', 'district']).slice(0, 80);
  const state = pickField(fields, ['state', 'region', 'province']).slice(0, 80);
  const vehModel = pickField(fields, ['vehicle_model', 'car_model', 'model', 'vehicle', 'car']).slice(0, 120);
  const vehTypeRaw = pickField(fields, ['vehicle_type', 'product_type', 'loan_type', 'product', 'finance_type']);
  const vehRegNo = pickField(fields, ['vehicle_number', 'registration_number', 'reg_no', 'rc_number'])
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 20);
  const loanRaw = pickField(fields, ['loan_amount', 'required_loan', 'amount', 'budget']);
  const loanAmount = parseLoanAmount(loanRaw);
  const enquiryNotes = pickField(fields, ['remarks', 'message', 'enquiry', 'notes', 'comment', 'requirement']);

  const platform = normalizePlatform(graphLead?.platform || eventMeta?.platform, eventMeta?.objectType);
  const sourceLabel = formatLeadSourceLabel(platform);
  const metaLeadId = digitsOnly(graphLead?.id || eventMeta?.leadgenId);
  const metaFormId = digitsOnly(graphLead?.form_id || eventMeta?.formId);
  const metaPageId = digitsOnly(eventMeta?.pageId);
  const metaAdId = digitsOnly(graphLead?.ad_id || eventMeta?.adId);
  const metaAdName = String(graphLead?.ad_name || '').trim().slice(0, 120);
  const metaCampaignId = digitsOnly(graphLead?.campaign_id || eventMeta?.campaignId);
  const metaCampaignName = String(graphLead?.campaign_name || '').trim().slice(0, 120);
  const createdIso = unixToIso(graphLead?.created_time || eventMeta?.createdTimeIso);
  const leadDate = createdIso.slice(0, 10);

  const summaryParts = [`Lead received from ${sourceLabel} Lead Ads.`];
  if (metaCampaignName) summaryParts.push(`Campaign: ${metaCampaignName}.`);
  if (metaAdName) summaryParts.push(`Ad: ${metaAdName}.`);
  if (vehTypeRaw) summaryParts.push(`Enquiry: ${vehTypeRaw}.`);
  if (state) summaryParts.push(`State: ${state}.`);
  if (enquiryNotes) summaryParts.push(`Note: ${enquiryNotes}`);

  // Matches existing Heritage CRM `leads` collection structure + Meta attribution fields
  return {
    name,
    mobile,
    email,
    city,
    state,
    vehRegNo,
    vehType: vehTypeRaw ? vehTypeRaw.slice(0, 60) : 'Car',
    vehModel,
    dealerName: `${sourceLabel} Lead Ads`,
    loanAmount,
    approvedAmount: 0,
    disbursedAmount: 0,
    disbursedDate: '',
    bankNbfc: '',
    status: 'New',
    followDate: leadDate,
    lastConv: summaryParts.join(' ').slice(0, 500),
    tenantId: cleanTenant,
    createdBy: cleanTenant,
    leadDate,
    createdAt: createdIso,
    updatedAt: new Date().toISOString(),
    updatedBy: 'meta-lead-ads',
    createdByUser: `${sourceLabel} Lead Ads`,
    createdByUserId: '',
    createdByUserRole: 'Integration',
    branchId: '',
    branchName: '',
    updatedByUserId: '',
    updatedByUserName: `${sourceLabel} Lead Ads`,
    updatedByUserRole: 'Integration',
    commRate: 1.5,
    commAmount: 0,
    dealerCut: 0,
    netComm: 0,
    payoutStatus: 'Pending',
    holdAmount: 0,
    holdReason: 'None',
    holdRemarks: '',
    holdStatus: 'None',
    rtoCharges: 0,
    rtoStatus: 'Pending',
    source: sourceLabel,
    leadSource: sourceLabel,
    metaLeadId,
    metaFormId,
    metaPageId,
    metaAdId,
    metaAdName,
    metaCampaignId,
    metaCampaignName,
    metaPlatform: platform,
    metaIsOrganic: Boolean(graphLead?.is_organic),
    metaFieldData: fields
  };
}

function findDuplicateCrmLead(existingLeads, incomingLead) {
  const list = Array.isArray(existingLeads) ? existingLeads : [];
  const incomingMetaId = digitsOnly(incomingLead?.metaLeadId);
  const incomingMobileKey = mobileCompareKey(incomingLead?.mobile);

  if (incomingMetaId) {
    const byMeta = list.find(
      (row) => row && !row.deleted && digitsOnly(row.metaLeadId) === incomingMetaId
    );
    if (byMeta) {
      return { duplicate: true, matchedOn: 'metaLeadId', existingLead: byMeta };
    }
  }
  if (incomingMobileKey) {
    const byMobile = list.find(
      (row) => row && !row.deleted && mobileCompareKey(row.mobile) === incomingMobileKey
    );
    if (byMobile) {
      return { duplicate: true, matchedOn: 'mobile', existingLead: byMobile };
    }
  }
  return { duplicate: false, matchedOn: null, existingLead: null };
}

function sanitizeFormRecord(form) {
  return {
    id: digitsOnly(form?.id),
    name: String(form?.name || 'Untitled Lead Form').trim().slice(0, 160),
    status: String(form?.status || 'UNKNOWN').trim().slice(0, 40),
    leadsCount: Number.isFinite(Number(form?.leads_count)) ? Number(form.leads_count) : null,
    locale: String(form?.locale || '').trim().slice(0, 20),
    createdTime: form?.created_time ? unixToIso(form.created_time) : null
  };
}

function assertGraphFetchArgs({ accessToken, id, label }) {
  if (!accessToken || typeof accessToken !== 'string') {
    const err = new Error(`Meta Page Access Token is required to ${label}.`);
    err.status = 400;
    throw err;
  }
  const cleanId = digitsOnly(id);
  if (!cleanId) {
    const err = new Error(`Valid numeric Meta ID is required to ${label}.`);
    err.status = 400;
    throw err;
  }
  return cleanId;
}

async function metaGraphGet(pathWithQuery, accessToken, graphVersion) {
  const version = normalizeLeadGraphVersion(graphVersion);
  const url = `https://graph.facebook.com/${encodeURIComponent(version)}/${pathWithQuery}`;
  const resp = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`
    }
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(safeErrorMessage(data?.error?.message || `Meta Graph API returned ${resp.status}.`));
    err.status = resp.status === 401 || resp.status === 403 ? 502 : (resp.status >= 400 && resp.status < 600 ? 502 : 502);
    err.metaCode = data?.error?.code || null;
    throw err;
  }
  return data;
}

async function fetchMetaLeadDetails({ leadgenId, accessToken, graphVersion }) {
  const id = assertGraphFetchArgs({ accessToken, id: leadgenId, label: 'fetch lead details' });
  const fields = 'id,created_time,ad_id,ad_name,adset_id,campaign_id,campaign_name,form_id,platform,field_data,is_organic';
  return metaGraphGet(`${encodeURIComponent(id)}?fields=${encodeURIComponent(fields)}`, accessToken, graphVersion);
}

async function fetchMetaPageInfo({ pageId, accessToken, graphVersion }) {
  const id = assertGraphFetchArgs({ accessToken, id: pageId, label: 'verify Facebook Page' });
  const fields = 'id,name,instagram_business_account{id,username}';
  const data = await metaGraphGet(`${encodeURIComponent(id)}?fields=${encodeURIComponent(fields)}`, accessToken, graphVersion);
  return {
    pageId: digitsOnly(data?.id || id),
    pageName: String(data?.name || '').trim().slice(0, 140),
    instagramAccountId: digitsOnly(data?.instagram_business_account?.id),
    instagramUsername: String(data?.instagram_business_account?.username || '').trim().slice(0, 100)
  };
}

async function fetchMetaPageLeadForms({ pageId, accessToken, graphVersion }) {
  const id = assertGraphFetchArgs({ accessToken, id: pageId, label: 'fetch Page lead forms' });
  const fields = 'id,name,status,leads_count,locale,created_time';
  const data = await metaGraphGet(
    `${encodeURIComponent(id)}/leadgen_forms?fields=${encodeURIComponent(fields)}&limit=50`,
    accessToken,
    graphVersion
  );
  const rows = Array.isArray(data?.data) ? data.data : [];
  return rows.map(sanitizeFormRecord).filter((f) => Boolean(f.id));
}

async function fetchMetaFormLeads({ formId, accessToken, graphVersion, limit = 25 }) {
  const id = assertGraphFetchArgs({ accessToken, id: formId, label: 'sync form leads' });
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));
  const fields = 'id,created_time,ad_id,ad_name,adset_id,campaign_id,campaign_name,form_id,platform,field_data,is_organic';
  const data = await metaGraphGet(
    `${encodeURIComponent(id)}/leads?fields=${encodeURIComponent(fields)}&limit=${safeLimit}`,
    accessToken,
    graphVersion
  );
  return Array.isArray(data?.data) ? data.data : [];
}

function buildLeadDocId(tenantSlug, metaLeadId) {
  const seed = `${tenantSlug}:${metaLeadId || crypto.randomUUID()}`;
  return sanitizeDocId(`meta_${crypto.createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 28)}`);
}

module.exports = {
  DEFAULT_META_LEAD_GRAPH_VERSION,
  ALLOWED_LEAD_OBJECTS,
  ALLOWED_LEAD_PLATFORMS,
  normalizeGraphVersion,
  normalizeLeadGraphVersion,
  getMetaLeadAdsConfig,
  verifyMetaLeadSignature: verifyMetaWebhookSignature,
  verifyMetaLeadChallenge: verifyMetaWebhookChallenge,
  safeErrorMessage,
  digitsOnly,
  normalizeLeadMobile,
  mobileCompareKey,
  normalizePlatform,
  formatLeadSourceLabel,
  extractLeadgenEvents,
  parseFieldDataArray,
  parseLoanAmount,
  mapMetaLeadToCrmLead,
  findDuplicateCrmLead,
  sanitizeFormRecord,
  fetchMetaLeadDetails,
  fetchMetaPageInfo,
  fetchMetaPageLeadForms,
  fetchMetaFormLeads,
  buildLeadDocId
};
