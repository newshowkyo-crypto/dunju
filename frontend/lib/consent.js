// L45：推广隐私同意唯一口径（前端）。
//
// 用途划分：
// - necessary：站点运行必需，不可关闭；
// - analytics：分析/归因事件，默认按地区规则决定；
// - ads：第三方广告 SDK 与请求，任何地区都必须显式同意后开启。
//
// 偏好以版本化记录保存在浏览器本地（匿名访客同样可读写），并附带最小事件字段
// （type/version/purposes/ts/source），不含邮箱、账户 ID、IP、设备或令牌。
// 旧版布尔键 LumeDrama_adConsent=granted 只迁移「广告」用途，分析保持保守关闭。

export const CONSENT_VERSION = '2026-12-10.1';
export const CONSENT_STORAGE_KEY = 'LumeDrama_consent_v1';
export const LEGACY_AD_CONSENT_KEY = 'LumeDrama_adConsent';
export const PURPOSES = ['necessary', 'analytics', 'ads'];

// 需要明确选择加入（opt-in）分析用途的地区：欧盟/欧洲经济区 + 英国 + 瑞士。
// 待负责人确认首发市场清单后调整本表；未列出的地区采用一般默认。
export const OPT_IN_ANALYTICS_REGIONS = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR',
  'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK',
  'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'CH', 'GB',
]);

// ISO 3166-1 alpha-2 官方国家/地区码。只有可确认的码才允许“一般地区”默认；
// 缺失或无法确认（如 zz）一律按未知处理，分析用途失败关闭。
export const KNOWN_REGIONS = new Set([
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AQ', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX', 'AZ',
  'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR', 'BS',
  'BT', 'BV', 'BW', 'BY', 'BZ',
  'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM', 'CN', 'CO', 'CR', 'CU', 'CV', 'CW',
  'CX', 'CY', 'CZ',
  'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ',
  'EC', 'EE', 'EG', 'EH', 'ER', 'ES', 'ET',
  'FI', 'FJ', 'FK', 'FM', 'FO', 'FR',
  'GA', 'GB', 'GD', 'GE', 'GF', 'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT',
  'GU', 'GW', 'GY',
  'HK', 'HM', 'HN', 'HR', 'HT', 'HU',
  'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR', 'IS', 'IT',
  'JE', 'JM', 'JO', 'JP',
  'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KP', 'KR', 'KW', 'KY', 'KZ',
  'LA', 'LB', 'LC', 'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY',
  'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MK', 'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS',
  'MT', 'MU', 'MV', 'MW', 'MX', 'MY', 'MZ',
  'NA', 'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR', 'NU', 'NZ',
  'OM',
  'PA', 'PE', 'PF', 'PG', 'PH', 'PK', 'PL', 'PM', 'PN', 'PR', 'PS', 'PT', 'PW', 'PY',
  'QA',
  'RE', 'RO', 'RS', 'RU', 'RW',
  'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM', 'SN', 'SO', 'SR', 'SS',
  'ST', 'SV', 'SX', 'SY', 'SZ',
  'TC', 'TD', 'TF', 'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO', 'TR', 'TT', 'TV', 'TW', 'TZ',
  'UA', 'UG', 'UM', 'US', 'UY', 'UZ',
  'VA', 'VC', 'VE', 'VG', 'VI', 'VN', 'VU',
  'WF', 'WS',
  'YE', 'YT',
  'ZA', 'ZM', 'ZW',
]);

const MAX_EVENTS = 50;

// L83：同意状态变化通知（如撤回后清队列）。调用方在模块初始化时注册，失败静默。
let consentChangeHandler = null;
export function setConsentChangeHandler(handler) {
  consentChangeHandler = typeof handler === 'function' ? handler : null;
}

function notifyConsentChange(record) {
  try {
    if (consentChangeHandler) consentChangeHandler(record);
  } catch (e) {
    // 监听者异常不得影响同意记录写入
  }
}

function getStorage() {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage || null;
  } catch (e) {
    return null;
  }
}

/** 从标准区域标签（de-DE）或国家码（DE/de）提取两位国家码。 */
export function normalizeRegion(input) {
  const text = String(input || '').trim().toUpperCase().replace(/_/g, '-');
  if (!text) return '';
  const parts = text.split('-');
  const candidate = parts.length > 1 ? parts[parts.length - 1] : parts[0];
  if (!/^[A-Z]{2}$/.test(candidate)) return '';
  return candidate === 'UK' ? 'GB' : candidate;
}

/** 地区分档：opt-in（严格地区默认关）、default（可确认的一般地区默认开）、unknown（缺失/无法确认，保守关闭）。 */
export function regionRule(regionInput = '') {
  const region = normalizeRegion(regionInput);
  if (!region) return 'unknown';
  if (OPT_IN_ANALYTICS_REGIONS.has(region)) return 'opt-in';
  if (KNOWN_REGIONS.has(region)) return 'default';
  return 'unknown';
}

/** 无记录时的地区默认值：必要恒开；广告一律关；分析仅在可确认的一般地区默认开。 */
export function defaultPurposes(regionInput = '') {
  return {
    necessary: true,
    analytics: regionRule(regionInput) === 'default',
    ads: false,
  };
}

function isValidPurposes(value) {
  if (!value || typeof value !== 'object') return false;
  return PURPOSES.every((p) => typeof value[p] === 'boolean');
}

function parseRecord(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const obj = JSON.parse(raw);
    if (!obj || obj.version !== CONSENT_VERSION) return null;
    if (!isValidPurposes(obj.purposes)) return null;
    const safe = {
      necessary: true,
      analytics: !!obj.purposes.analytics,
      ads: !!obj.purposes.ads,
    };
    const events = Array.isArray(obj.events)
      ? obj.events.filter((e) => e && typeof e.type === 'string' && typeof e.ts === 'string').slice(-MAX_EVENTS)
      : [];
    return {
      version: obj.version,
      policyVersion: typeof obj.policyVersion === 'string' ? obj.policyVersion : '',
      purposes: safe,
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
      events,
    };
  } catch (e) {
    return null;
  }
}

function buildEvent(type, version, purposes, source) {
  // 最小事件字段：仅记录用途快照与版本，不采集任何个人标识
  return {
    type,
    version,
    purposes: {
      necessary: true,
      analytics: !!purposes.analytics,
      ads: !!purposes.ads,
    },
    ts: new Date().toISOString(),
    source: String(source || 'settings'),
  };
}

function writeRecord(storage, purposes, { type, source, region, policyVersion }) {
  const previous = parseRecord(safeGet(storage, CONSENT_STORAGE_KEY));
  const record = {
    version: CONSENT_VERSION,
    policyVersion: String(policyVersion || previous?.policyVersion || ''),
    purposes: {
      necessary: true,
      analytics: !!purposes.analytics,
      ads: !!purposes.ads,
    },
    updatedAt: new Date().toISOString(),
    events: [...(previous?.events || []), buildEvent(type, CONSENT_VERSION, purposes, source)].slice(-MAX_EVENTS),
  };
  try {
    storage.setItem(CONSENT_STORAGE_KEY, JSON.stringify(record));
  } catch (e) {
    return null;
  }
  void region;
  notifyConsentChange(record);
  return record;
}

function safeGet(storage, key) {
  try {
    return storage.getItem(key);
  } catch (e) {
    return null;
  }
}

/** 读取当前有效记录；损坏/版本不符返回 null（调用方回退地区默认，fail-closed）。 */
export function readConsentRecord() {
  const storage = getStorage();
  if (!storage) return null;
  const existing = parseRecord(safeGet(storage, CONSENT_STORAGE_KEY));
  if (existing) return existing;
  // 旧布尔同意仅迁移广告用途；分析保持关闭，避免扩大旧授权范围
  const legacy = safeGet(storage, LEGACY_AD_CONSENT_KEY);
  if (legacy === 'granted') {
    const migrated = writeRecord(
      storage,
      { necessary: true, analytics: false, ads: true },
      { type: 'migrated', source: 'legacy-ad-consent' }
    );
    return migrated || existing;
  }
  return null;
}

/** 当前生效用途（有记录用记录，否则用地区默认）。 */
export function resolvePurposes(regionInput = '') {
  const record = readConsentRecord();
  return record ? { ...record.purposes } : defaultPurposes(regionInput);
}

export function isPurposeGranted(purpose, regionInput = '') {
  if (purpose === 'necessary') return true;
  if (!PURPOSES.includes(purpose)) return false;
  return resolvePurposes(regionInput)[purpose] === true;
}

/**
 * 保存用途偏好。partial 未提供的用途保留现值；necessary 恒为 true。
 * 每次变更追加一条最小事件（updated / withdrawn / migrated）。
 */
export function setConsentPurposes(partial = {}, options = {}) {
  const storage = getStorage();
  if (!storage) return null;
  const previous = resolvePurposes(options.region);
  const purposes = {
    necessary: true,
    analytics: partial.analytics === undefined ? !!previous.analytics : !!partial.analytics,
    ads: partial.ads === undefined ? !!previous.ads : !!partial.ads,
  };
  return writeRecord(storage, purposes, {
    type: 'updated',
    source: options.source || 'settings',
    region: options.region,
    policyVersion: options.policyVersion,
  });
}

/** 撤回全部非必要用途（分析/广告），必要用途保留；记录 withdrawn 事件。 */
export function withdrawConsent(options = {}) {
  const storage = getStorage();
  if (!storage) return null;
  return writeRecord(
    storage,
    { necessary: true, analytics: false, ads: false },
    { type: 'withdrawn', source: options.source || 'settings', region: options.region, policyVersion: options.policyVersion }
  );
}

export function getConsentEvents() {
  const record = readConsentRecord();
  return record ? record.events.map((e) => ({ ...e, purposes: { ...e.purposes } })) : [];
}

/** 广告适配器门：供 lib/ad.js 与未来 SDK 统一调用。 */
export function hasAdConsent(regionInput = '') {
  return isPurposeGranted('ads', regionInput);
}

/** 兼容旧调用点的一键开关（保留其他用途不变）。 */
export function setAdConsent(granted, options = {}) {
  return setConsentPurposes({ ads: !!granted }, { ...options, source: options.source || 'ad-dialog' });
}
