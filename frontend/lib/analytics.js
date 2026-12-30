// L46/L83：广告归因与转化事件（前端唯一出口）。
//
// 口径：
// - 只在「分析」用途已授权时采集、入队与上报；EU/UK/CH 等 opt-in 地区默认关闭；
// - 渠道只保存最小字段 source/medium/campaign（来自 UTM），不采集邮箱/IP/设备；
// - 每个逻辑事件生成一次 eventId，重试复用同一 ID，服务端按该 ID 幂等去重；
// - 载荷统一为 {eventId,type,channel,orderId?}；ts 由服务端写入，客户端不产生时间来源；
// - 未授权/撤回：立即清除队列与标记等非必要状态，且零非必要请求；
// - 队列按账号分桶（登录用户/游客隔离），带 TTL 与尝试上限，过期不复活、不跨账号归属；
// - 失败按错误分类：4xx/非法载荷丢弃，网络/429/5xx 留队补发。

import { apiBaseUrl, getHeaders, resolveRegionFromWindow } from './api';
import { isPurposeGranted, setConsentChangeHandler, CONSENT_STORAGE_KEY } from './consent';
// L95：凭证页识别与 next.config 安全头共用同一口径（locale.js，CJS 默认导入）
import locale from './locale';

export const ANALYTICS_EVENT_TYPES = ['landing', 'retention', 'detail', 'play', 'paywall', 'unlock', 'order'];

const QUEUE_PREFIX = 'LumeDrama_analytics_queue_v1';
const CHANNEL_KEY = 'LumeDrama_attribution_channel_v1';
const LANDING_KEY = 'LumeDrama_landing_reported_v1';
const SEEN_BEFORE_KEY = 'LumeDrama_seen_before_v1';
const MAX_QUEUE = 100;
// 过期队列不复活：超过 7 天的待上报事件直接丢弃
const MAX_QUEUE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;

function safeStorage(kind) {
  if (typeof window === 'undefined') return null;
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch (e) {
    return null;
  }
}

function text(value, max = 64) {
  return String(value || '').trim().slice(0, max);
}

// L97：偏好/队列不可持久化时（隐私模式、存储被禁用、写入失败）按安全口径处理，
// 采集侧整体失败关闭——既不发送事件，也不假装已保存同意。
let persistProbe;
function canPersistState() {
  if (persistProbe !== undefined) return persistProbe;
  let ok = false;
  try {
    const local = safeStorage('local');
    const session = safeStorage('session');
    if (local && session) {
      const probeKey = '__lume_storage_probe__';
      local.setItem(probeKey, '1');
      local.removeItem(probeKey);
      ok = true;
    }
  } catch (e) {
    ok = false;
  }
  persistProbe = ok;
  return ok;
}

function granted(regionInput) {
  if (!canPersistState()) return false;
  return isPurposeGranted('analytics', regionInput);
}

/** 队列按账号分桶，避免 A 的待上报事件在切换/登录 B 后被归属到 B。 */
function accountBucket() {
  const local = safeStorage('local');
  try {
    const id = local?.getItem('userId') || '';
    return id ? `u_${text(id, 64)}` : 'guest';
  } catch (e) {
    return 'guest';
  }
}

function queueKey(bucket = accountBucket()) {
  return `${QUEUE_PREFIX}:${bucket}`;
}

function readQueueRaw() {
  const local = safeStorage('local');
  if (!local) return [];
  try {
    const raw = local.getItem(queueKey());
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

/** 读取当前账号桶内有效事件：剔除过期与超尝试次数的条目（过期不复活）。 */
function readQueue() {
  const now = Date.now();
  return readQueueRaw()
    .filter((item) => item && typeof item.eventId === 'string')
    .map((item) => ({ ...item, attempts: Number(item.attempts || 0) }))
    .filter((item) => {
      const age = now - Number(item.enqueuedAt || now);
      return age <= MAX_QUEUE_AGE_MS && item.attempts < MAX_ATTEMPTS;
    })
    .slice(-MAX_QUEUE);
}

function writeQueue(events) {
  const local = safeStorage('local');
  if (!local) return;
  try {
    local.setItem(queueKey(), JSON.stringify(events.slice(-MAX_QUEUE)));
  } catch (e) {
    // 存储不可用时不阻断页面
  }
}

function newEventId() {
  const cryptoObj = typeof window !== 'undefined' ? window.crypto : null;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return `evt_${cryptoObj.randomUUID()}`;
  }
  return `evt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

// L96：补发循环代数与取消控制器。撤销/跨标签页撤回时自增代数并尽量 abort 在途请求，
// 迟到响应因代数不符一律丢弃，绝不把已清队列写回。
let flushEpoch = 0;
let flushAbortController = null;

function currentAbortController() {
  if (typeof AbortController === 'undefined') return null;
  if (!flushAbortController) flushAbortController = new AbortController();
  return flushAbortController;
}

function revokeFlush() {
  flushEpoch += 1;
  if (flushAbortController) {
    try {
      flushAbortController.abort();
    } catch (e) {
      // 已释放的控制器无需处理
    }
    flushAbortController = null;
  }
}

/** 统一载荷：只保留服务端白名单字段，忽略调用方传入的其它 props（如 videoId）。 */
function toPayload(item) {
  const payload = {
    eventId: item.eventId,
    type: item.type,
    channel: {
      source: text(item.channel?.source),
      medium: text(item.channel?.medium),
      campaign: text(item.channel?.campaign),
    },
  };
  if (item.orderId) payload.orderId = text(item.orderId);
  return payload;
}

function enqueue(event) {
  const queue = readQueue();
  const ownerBucket = accountBucket();
  if (!queue.some((item) => item && item.eventId === event.eventId)) {
    queue.push({
      ...event,
      ownerBucket,
      enqueuedAt: Date.now(),
      attempts: Number(event.attempts || 0),
    });
  }
  writeQueue(queue);
  return ownerBucket;
}

/**
 * 上报单条事件并按 HTTP 结果分类。
 * L96：状态优先于响应体（无 JSON 的 4xx/5xx 仍按状态归类）；支持撤销信号与账号桶绑定。
 * @returns {'sent'|'dropped'|'retry'|'held'|'aborted'}
 */
async function postEvent(payload, options = {}) {
  const { signal = null, ownerBucket = '' } = options;
  if (ownerBucket && ownerBucket !== accountBucket()) return 'held';
  if (signal && signal.aborted) return 'aborted';
  let res = null;
  try {
    res = await fetch(`${apiBaseUrl()}/api/client/attribution/event`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    });
  } catch (e) {
    return signal && signal.aborted ? 'aborted' : 'retry';
  }
  if (signal && signal.aborted) return 'aborted';
  // 明确的可恢复状态：限流与服务端故障（即使响应体不是 JSON）
  if (res.status === 429 || res.status >= 500) return 'retry';
  // 其余非 2xx（400/401/403/404/422 等）：不可恢复，直接丢弃避免重放垃圾
  if (res.status < 200 || res.status >= 300) return 'dropped';
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    return 'dropped';
  }
  if (data && data.status === true) return 'sent';
  return 'dropped';
}

// 同一 eventId 只允许一个在途请求：避免会话事件与补发循环并发时重复发送。
const inflightPosts = new Set();

async function postGuarded(payload, options = {}) {
  const id = payload && payload.eventId;
  if (!id) return postEvent(payload, options);
  if (inflightPosts.has(id)) return 'held';
  inflightPosts.add(id);
  try {
    return await postEvent(payload, options);
  } finally {
    inflightPosts.delete(id);
  }
}

function applyOutcome(queue, eventId, outcome) {
  if (outcome === 'held') return queue; // 账号已切换：保留条目等切回，不计尝试
  if (outcome === 'retry') {
    return queue.map((item) =>
      item.eventId === eventId ? { ...item, attempts: Number(item.attempts || 0) + 1 } : item
    );
  }
  // sent / dropped / aborted：移除条目
  return queue.filter((item) => item.eventId !== eventId);
}

/** 补发当前账号桶队列；未授权分析用途时直接跳过（零非必要请求）。返回成功条数。 */
export async function flushAnalyticsQueue() {
  const runId = flushEpoch;
  if (!granted(resolveRegionFromWindow())) return 0;
  const raw = readQueueRaw();
  const queue = readQueue();
  // 过期/超次数条目：写回清理后的队列，确保不复活且库内无残留
  if (raw.length !== queue.length) writeQueue(queue);
  if (!queue.length) return 0;
  const signal = currentAbortController()?.signal || null;
  let sent = 0;
  for (const item of queue) {
    if (runId !== flushEpoch) return sent; // 撤回/跨标签页同步：立即停止
    if (!granted(resolveRegionFromWindow())) return sent;
    if (item.ownerBucket && item.ownerBucket !== accountBucket()) continue; // 账号隔离
    if (inflightPosts.has(item.eventId)) continue; // 已在途（如会话事件），不得重复发送
    const outcome = await postGuarded(toPayload(item), {
      signal,
      ownerBucket: item.ownerBucket || '',
    });
    if (runId !== flushEpoch) return sent; // 迟到响应不得恢复已清队列
    // 响应期间账号可能已切换：不得把原桶结果写进新桶，保留原桶由其本人补发（服务端幂等兜底）
    if (item.ownerBucket && item.ownerBucket !== accountBucket()) continue;
    if (outcome === 'sent') sent += 1;
    // 合并当前记录，避免把其他页面新入队的数据覆盖为旧快照。
    writeQueue(applyOutcome(readQueue(), item.eventId, outcome));
  }
  return sent;
}

/**
 * 上报一条归因事件。未授权/类型非法时直接忽略并返回 null。
 * @returns {string|null} eventId（可用于后续关联）
 */
export async function trackAnalytics(type, props = {}) {
  if (!ANALYTICS_EVENT_TYPES.includes(type)) return null;
  const region = resolveRegionFromWindow();
  if (!granted(region)) return null;

  const event = {
    eventId: newEventId(),
    type,
    channel: captureChannel(),
    ...(props.orderId ? { orderId: text(props.orderId, 64) } : {}),
  };
  const ownerBucket = enqueue(event);
  const runId = flushEpoch;
  const signal = currentAbortController()?.signal || null;
  if (!granted(resolveRegionFromWindow())) return event.eventId; // 竞态窗口：撤回/切换后由清理与 flush 兜底
  if (inflightPosts.has(event.eventId)) return event.eventId; // 同 id 已在途，不重复发送
  const outcome = await postGuarded(toPayload(event), { signal, ownerBucket });
  if (runId !== flushEpoch) return event.eventId; // 迟到响应不得恢复已清队列
  if (ownerBucket !== accountBucket()) return event.eventId; // 响应期间切换：禁止用新身份写队列
  const queue = applyOutcome(readQueue(), event.eventId, outcome);
  writeQueue(queue);
  return event.eventId;
}

/** 下单事件（订单号由下单响应给出）。 */
export function trackOrderEvent(orderId) {
  if (!orderId) return Promise.resolve(null);
  return trackAnalytics('order', { orderId });
}

let booted = false;
// L97：本会话是否已按授权启动采集。同页首次授权后无需刷新即可恢复；
// 重新授权只产生新事件，绝不恢复已清理的旧队列。
let sessionStarted = false;

function isCredentialPath() {
  return locale.isCredentialPathname(window.location.pathname);
}

/** 会话级事件：每会话一次落地 + 老访客留存；仅在已授权时调用。串行等待，避免与补发循环并发。 */
async function trackSessionEvents() {
  const session = safeStorage('session');
  const local = safeStorage('local');
  try {
    if (!session || session.getItem(LANDING_KEY)) return;
    const returning = Boolean(local?.getItem(SEEN_BEFORE_KEY));
    // 刷新同一标签页不构成回访。标记在首次请求前写入，撤回后不会因迟到响应而恢复。
    session.setItem(LANDING_KEY, '1');
    local?.setItem(SEEN_BEFORE_KEY, new Date().toISOString());
    const ownerBucket = accountBucket();
    const runId = flushEpoch;
    await trackAnalytics('landing');
    // 撤回后再授权会重建会话标记，旧落地请求不能沿用新授权或新账号。
    if (runId !== flushEpoch || ownerBucket !== accountBucket()) return;
    if (returning && session.getItem(LANDING_KEY)) await trackAnalytics('retention');
  } catch (e) {
    // 忽略存储异常
  }
}

/** 同页授权后恢复本会话采集（L97）：仅在新授权且本会话尚未启动时执行。 */
export async function resumeAnalyticsAfterConsent() {
  if (typeof window === 'undefined') return;
  if (isCredentialPath()) return; // 凭证页始终零归因
  if (!granted(resolveRegionFromWindow())) return;
  if (sessionStarted) return;
  sessionStarted = true;
  await trackSessionEvents();
  void flushAnalyticsQueue();
}

/** 清除非必要状态：全部账号桶队列 + 渠道/留存标记。用于撤回或未授权时的收敛。 */
export function clearAnalyticsState() {
  sessionStarted = false;
  revokeFlush();
  const local = safeStorage('local');
  const session = safeStorage('session');
  try {
    if (local) {
      Object.keys(local)
        .filter((key) => key.startsWith(QUEUE_PREFIX))
        .forEach((key) => local.removeItem(key));
    }
  } catch (e) {
    // 忽略
  }
  try {
    session?.removeItem(CHANNEL_KEY);
    local?.removeItem(SEEN_BEFORE_KEY);
    session?.removeItem(LANDING_KEY);
  } catch (e) {
    // 忽略
  }
}

/** 捕获一次 UTM 渠道（会话级），无 UTM 记为 direct。仅在分析授权时落标记。 */
export function captureChannel() {
  const session = safeStorage('session');
  if (!session) return { source: '', medium: '', campaign: '' };
  if (!granted(resolveRegionFromWindow())) return { source: '', medium: '', campaign: '' };
  try {
    const cached = session.getItem(CHANNEL_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      return {
        source: text(parsed.source),
        medium: text(parsed.medium),
        campaign: text(parsed.campaign),
      };
    }
    const params = new URLSearchParams(window.location.search);
    const channel = {
      source: text(params.get('utm_source')) || 'direct',
      medium: text(params.get('utm_medium')),
      campaign: text(params.get('utm_campaign')),
    };
    session.setItem(CHANNEL_KEY, JSON.stringify(channel));
    return channel;
  } catch (e) {
    return { source: '', medium: '', campaign: '' };
  }
}

export function currentChannel() {
  return captureChannel();
}

/** 应用启动时调用：仅授权后补发队列 + 每会话落地事件 + 老访客留存事件。 */
export async function initAnalytics() {
  if (booted || typeof window === 'undefined') return;
  booted = true;
  // L81/L97：邮件凭证页（含语言前缀路径）不追踪、不补发队列，避免凭证路径进入分析链路
  if (isCredentialPath()) return;

  const region = resolveRegionFromWindow();
  if (!granted(region)) {
    // 未授权：不放行任何非必要请求，并清理历史残留
    clearAnalyticsState();
    return;
  }

  if (!sessionStarted) {
    sessionStarted = true;
    await trackSessionEvents();
  }
  void flushAnalyticsQueue();
}

// L83/L97：同意变为未授权立即清除；新授权在同页恢复本会话采集（无需刷新）。
setConsentChangeHandler((record) => {
  if (!record || !record.purposes || record.purposes.analytics !== true) {
    clearAnalyticsState();
    return;
  }
  resumeAnalyticsAfterConsent();
});

// L96：跨标签页同步——其它标签页撤回/清理时，本标签页立即作废旧补发并清空本地状态。
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    // 另一标签页正常写队列并非撤回。只有清空存储、删除同意或撤回分析授权才取消。
    if (event.key == null || (event.key === CONSENT_STORAGE_KEY &&
      (!event.newValue || !granted(resolveRegionFromWindow())))) clearAnalyticsState();
  });
}
