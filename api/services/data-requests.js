'use strict';

/**
 * L44 / L87 账号数据导出、删除与合规留存（服务端唯一口径）。
 *
 * 数据清单（DATA_INVENTORY）分三类处理：
 * - delete：个人内容数据，随请求物理删除（观看/搜索/解锁、收藏列表、站内通知、邮件凭证）；
 * - retain：财务、虚拟币、内容举报与归因事件，按组去标识化（断开 user 关联）但保留事实，
 *   并在 DataRequest.retention 记录目的、法律依据、留存期限与访问范围；
 * - invalidate / aggregate / media：会话随账户删除失效；应用日志为聚合形态不识别到个人；
 *   本地上传的头像文件删除。
 *
 * 导出采用字段白名单 + 稳定排序（createdAt desc, _id desc）+ 受控分页：
 * 单页上限 500，默认响应同时给出每个集合的总量、已返回数和续页游标，不再静默截断。
 * 邮件凭证只导出元数据（不含 tokenHash），节流桶只导出计数（不含 HMAC 桶键），
 * outbox 只导出投递状态与掩码（不含正文、链接、原始地址与哈希）。
 *
 * 删除具备可续做性：失败的请求按 userHash 找回，从首个未完成步骤继续，
 * 台账计数与实际处置一致；重复完成请求幂等返回原 requestId。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');

const API_DIR = path.resolve(__dirname, '..');
const User = require('../models/User');
const WatchHistory = require('../models/WatchHistory');
const SearchHistory = require('../models/SearchHistory');
const UnlockHistory = require('../models/UnlockHistory');
const UserVideoList = require('../models/UserVideoList');
const Notification = require('../models/Notification');
const CoinHistory = require('../models/CoinHistory');
const PaymentHistory = require('../models/PaymentHistory');
const Order = require('../models/Order');
const DataRequest = require('../models/DataRequest');
const Report = require('../models/Report');
const AttributionEvent = require('../models/AttributionEvent');
const EmailToken = require('../models/EmailToken');
const EmailOutbox = require('../models/EmailOutbox');
const RateLimitEntry = require('../models/RateLimitEntry');
const { hashIdentifier } = require('../lib/privacy');

const LEGAL_RETENTION_YEARS = 5;
const REPORT_RETENTION_YEARS = 3;
const ATTRIBUTION_RETENTION_YEARS = 5;
const RETENTION_POLICY_VERSION = '2026-12-11';
const EXPORT_LIMIT_PER_COLLECTION = 500;
// 邮件处置只针对账号安全类用途（验证/找回）；其他用途即使同邮箱也不在账户删除范围。
const OUTBOX_PURPOSES = ['verify', 'reset'];
// 投递记录的受众归属：前台用户 vs 后台管理员，避免同一邮箱的两套账号互删对方投递。
const OUTBOX_AUDIENCE_CLIENT = 'client';
// 执行租约：跨进程接管 processing 台账前，原执行者必须超过该时长没有心跳；
// 每次写台账都会续租。测试可用 DATA_REQUEST_EXECUTION_LEASE_MS 缩短等待。
const EXECUTION_LEASE_MS = Number(process.env.DATA_REQUEST_EXECUTION_LEASE_MS) > 0
  ? Number(process.env.DATA_REQUEST_EXECUTION_LEASE_MS)
  : 5000;

const DATA_INVENTORY = {
  delete: [
    { model: 'WatchHistory', key: 'user', collection: 'watchhistories' },
    { model: 'SearchHistory', key: 'user', collection: 'searchhistories' },
    { model: 'UnlockHistory', key: 'user', collection: 'unlockhistories' },
    { model: 'UserVideoList', key: 'user', collection: 'uservideolists' },
    { model: 'Notification', key: 'userId', collection: 'notifications' },
    // L87：一次性邮件凭证随账户删除，避免残留可用重置链接。
    { model: 'EmailToken', key: 'targetId', collection: 'emailtokens', filter: { kind: 'user' } },
  ],
  retain: [
    {
      group: 'finance',
      model: 'PaymentHistory',
      key: 'user',
      collection: 'paymenthistories',
      purpose: '支付/套餐流水法定留存，用于账单、退款与争议核算',
      legalBasis: '法定义务：交易记录保存要求（税务与电子商务合规）',
      retentionYears: LEGAL_RETENTION_YEARS,
      accessScope: '财务与合规岗',
    },
    {
      group: 'finance',
      model: 'Order',
      key: 'user',
      collection: 'orders',
      purpose: '订单事实留存，用于履约核对与审计追踪',
      legalBasis: '法定义务：交易记录保存要求（税务与电子商务合规）',
      retentionYears: LEGAL_RETENTION_YEARS,
      accessScope: '财务与合规岗',
    },
    {
      group: 'finance',
      model: 'CoinHistory',
      key: 'userId',
      collection: 'coinhistories',
      purpose: '虚拟币收支流水留存，用于反作弊与资金审计',
      legalBasis: '合法利益：反欺诈与内部审计（已做去标识化）',
      retentionYears: LEGAL_RETENTION_YEARS,
      accessScope: '风控与合规岗',
    },
    {
      group: 'moderation',
      model: 'Report',
      key: 'userId',
      collection: 'reports',
      purpose: '内容举报处理与争议审计的最小事实留存',
      legalBasis: '合法利益：内容审核与争议处理（已做去标识化）',
      retentionYears: REPORT_RETENTION_YEARS,
      accessScope: '内容与合规运营岗',
    },
    {
      group: 'analytics',
      model: 'AttributionEvent',
      key: 'userId',
      collection: 'attributionevents',
      purpose: '归因转化与收入核对留存，用于财务对账与反作弊',
      legalBasis: '法定义务：交易与收入记录保存要求（已做去标识化）',
      retentionYears: ATTRIBUTION_RETENTION_YEARS,
      accessScope: '财务与风控岗',
    },
  ],
  invalidate: [
    {
      scope: 'sessions',
      note: '会话随账户文档删除而失效：JWT 校验依赖 User.sessionVersion，用户不存在即无法通过。',
    },
  ],
  aggregate: [
    {
      scope: 'application-logs',
      note: '应用日志为聚合形态，不保存可直接识别到个人的字段；按请求逐用户清理属运维流程（runbook）。',
    },
  ],
  media: [
    {
      scope: 'user-uploads',
      note: '仅删除用户自有本地 uploads 文件（如头像）；平台媒体与对象存储内容不属于用户数据。',
    },
  ],
};

// 导出字段白名单：个人数据快照只包含明确列出的字段，密码/会话/令牌/哈希/原始投递永不导出。
const EXPORT_FIELD_ALLOWLIST = {
  profile: ['_id', 'email', 'name', 'image', 'loginType', 'isAnonymouse', 'createdAt'],
  watchHistory: ['_id', 'shortVideo', 'movieSeries', 'currentWatchTime', 'watchedAt', 'createdAt'],
  searchHistory: ['_id', 'keyword', 'createdAt'],
  unlockHistory: ['_id', 'shortVideo', 'createdAt'],
  userVideoLists: ['_id', 'shortVideo', 'movieSeries', 'createdAt'],
  coinHistory: ['_id', 'type', 'coin', 'price', 'paymentGateway', 'createdAt'],
  paymentHistory: ['_id', 'planType', 'price', 'offerPrice', 'amountMinor', 'currencyCode', 'coin', 'bonusCoin', 'paymentGateway', 'status', 'date', 'createdAt'],
  orders: ['_id', 'productType', 'currencyCode', 'amountMinor', 'chargedCurrencyCode', 'chargedAmountMinor', 'status', 'createdAt'],
  notifications: ['_id', 'title', 'description', 'type', 'createdAt'],
  reports: ['_id', 'type', 'videoId', 'reason', 'status', 'assignee', 'createdAt'],
  attributionEvents: ['_id', 'eventId', 'type', 'channel', 'orderId', 'conversionKey', 'amountMinor', 'currencyCode', 'ts', 'createdAt'],
  emailTokens: ['_id', 'kind', 'purpose', 'credentialVersion', 'expiresAt', 'consumedAt', 'revokedAt', 'createdAt'],
  rateLimitEntries: ['_id', 'windowStart', 'expiresAt', 'count', 'createdAt'],
  emailOutbox: ['_id', 'purpose', 'channel', 'delivered', 'reason', 'toMasked', 'createdAt'],
};

const EXPORT_COLLECTION_ORDER = [
  'watchHistory',
  'searchHistory',
  'unlockHistory',
  'userVideoLists',
  'coinHistory',
  'payments',
  'orders',
  'notifications',
  'reports',
  'attributionEvents',
  'emailTokens',
  'rateLimitEntries',
  'emailOutbox',
];

function userHashOf(userId) {
  return crypto.createHash('sha256').update(String(userId)).digest('hex');
}

// 持有证明：只存 sha256(邮箱小写)，账户删除后仍可用“requestId + 注册邮箱”查询状态。
function contactHashOf(email) {
  return crypto.createHash('sha256').update(String(email || '').trim().toLowerCase()).digest('hex');
}

function newRequestId() {
  return `drq_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
}

function pick(obj, fields) {
  const out = {};
  for (const f of fields) {
    if (obj && obj[f] !== undefined) out[f] = obj[f];
  }
  return out;
}

// ===== 导出分页 =====

const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;

// 历史数据可能缺失 createdAt：此时用 _id 作为游标排序键，并用 m=1 标记，
// 避免 new Date(undefined) 抛 RangeError；MongoDB 降序下缺失时间戳记录集中在尾部，
// 因此一旦游标落在缺失时间戳记录上，后续页只需按 createdAt:null + _id 继续向前。
function encodeExportCursor(createdAt, id) {
  const valid = createdAt instanceof Date && Number.isFinite(createdAt.getTime());
  const payload = { id: String(id) };
  if (valid) payload.c = createdAt.toISOString();
  else payload.m = 1;
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeExportCursor(cursor) {
  try {
    const parsed = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (!parsed || !OBJECT_ID_PATTERN.test(String(parsed.id))) return null;
    if (parsed.m === 1) {
      if (parsed.c !== undefined) return null;
      return { missing: true, id: String(parsed.id) };
    }
    const at = new Date(parsed.c);
    if (!Number.isFinite(at.getTime())) return null;
    return { at, id: String(parsed.id) };
  } catch {
    return null;
  }
}

function applyExportCursor(query, cursor) {
  const oid = new mongoose.Types.ObjectId(cursor.id);
  if (cursor.missing) {
    // createdAt:null 同时命中「字段缺失」与「显式 null」，与稳定排序的尾部块一致。
    return { ...query, createdAt: null, _id: { $lt: oid } };
  }
  return {
    ...query,
    $or: [
      { createdAt: { $lt: cursor.at } },
      { createdAt: cursor.at, _id: { $lt: oid } },
      // 缺时间戳/显式 null 的稳定排序块永远在尾部；从日期游标翻页时必须带过来，否则会漏行。
      { createdAt: null },
    ],
  };
}

function normalizeExportLimit(limit) {
  const parsed = Math.floor(Number(limit ?? EXPORT_LIMIT_PER_COLLECTION));
  if (!Number.isFinite(parsed) || parsed <= 0) return EXPORT_LIMIT_PER_COLLECTION;
  return Math.min(parsed, EXPORT_LIMIT_PER_COLLECTION);
}

function validateExportOptions(options = {}) {
  const { collection, cursor, limit } = options || {};
  if (collection !== undefined && !EXPORT_COLLECTION_ORDER.includes(collection)) {
    return { ok: false, code: 'INVALID_EXPORT_COLLECTION', message: 'Unknown export collection' };
  }
  if (cursor !== undefined && !collection) {
    return { ok: false, code: 'INVALID_EXPORT_CURSOR', message: 'Export cursor requires collection' };
  }
  if (cursor !== undefined && !decodeExportCursor(cursor)) {
    return { ok: false, code: 'INVALID_EXPORT_CURSOR', message: 'Invalid export cursor' };
  }
  if (limit !== undefined && (!Number.isFinite(Number(limit)) || Math.floor(Number(limit)) <= 0)) {
    return { ok: false, code: 'INVALID_EXPORT_LIMIT', message: 'Invalid export limit' };
  }
  return { ok: true };
}

function exportCollectionDefs({ userId, email }) {
  const emailHash = hashIdentifier(email);
  return [
    { key: 'watchHistory', Model: WatchHistory, query: { user: userId }, fields: EXPORT_FIELD_ALLOWLIST.watchHistory },
    { key: 'searchHistory', Model: SearchHistory, query: { user: userId }, fields: EXPORT_FIELD_ALLOWLIST.searchHistory },
    { key: 'unlockHistory', Model: UnlockHistory, query: { user: userId }, fields: EXPORT_FIELD_ALLOWLIST.unlockHistory },
    { key: 'userVideoLists', Model: UserVideoList, query: { user: userId }, fields: EXPORT_FIELD_ALLOWLIST.userVideoLists },
    { key: 'coinHistory', Model: CoinHistory, query: { userId }, fields: EXPORT_FIELD_ALLOWLIST.coinHistory },
    { key: 'payments', Model: PaymentHistory, query: { user: userId }, fields: EXPORT_FIELD_ALLOWLIST.paymentHistory },
    { key: 'orders', Model: Order, query: { user: userId }, fields: EXPORT_FIELD_ALLOWLIST.orders },
    { key: 'notifications', Model: Notification, query: { userId }, fields: EXPORT_FIELD_ALLOWLIST.notifications },
    { key: 'reports', Model: Report, query: { userId }, fields: EXPORT_FIELD_ALLOWLIST.reports },
    { key: 'attributionEvents', Model: AttributionEvent, query: { userId }, fields: EXPORT_FIELD_ALLOWLIST.attributionEvents },
    {
      key: 'emailTokens',
      Model: EmailToken,
      query: { targetId: userId, kind: 'user' },
      fields: EXPORT_FIELD_ALLOWLIST.emailTokens,
    },
    {
      key: 'rateLimitEntries',
      Model: RateLimitEntry,
      query: { bucket: { $in: [`client:verify:${userId}`, `client:forgot:${emailHash}`] } },
      fields: EXPORT_FIELD_ALLOWLIST.rateLimitEntries,
      // 桶键含 HMAC/用户 ID，只输出类别与计数，不输出桶键本身。
      decorate: (row, raw) => ({
        ...row,
        bucketKind: String(raw && raw.bucket || '').startsWith('client:verify:') ? 'verify' : 'forgot',
      }),
    },
    {
      key: 'emailOutbox',
      Model: EmailOutbox,
      // 可证明的用途与主体范围：仅当前 HMAC 标识、前台受众且用途为验证/找回的记录。
      // 后台投递与无法可靠归属的历史记录不进入普通用户的导出。
      query: { toHash: emailHash, purpose: { $in: OUTBOX_PURPOSES }, audience: OUTBOX_AUDIENCE_CLIENT },
      fields: EXPORT_FIELD_ALLOWLIST.emailOutbox,
    },
  ];
}

async function exportRows(conf, { limit, cursor }) {
  const total = await conf.Model.countDocuments(conf.query);
  const filter = cursor ? applyExportCursor(conf.query, cursor) : conf.query;
  // 多取一条判断是否还有续页，避免用 offset 计数产生额外查询。
  const docs = await conf.Model.find(filter).sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean();
  const hasMore = docs.length > limit;
  const page = hasMore ? docs.slice(0, limit) : docs;
  const rows = page.map((raw) => {
    const picked = pick(raw, conf.fields);
    return conf.decorate ? conf.decorate(picked, raw) : picked;
  });
  const last = page[page.length - 1];
  return {
    rows,
    pageInfo: {
      total,
      returned: rows.length,
      hasMore,
      nextCursor: hasMore && last ? encodeExportCursor(last.createdAt, last._id) : null,
    },
  };
}

async function buildExportSnapshot(user, options = {}) {
  const userId = user._id || user.id || user;
  const profile = await User.findById(userId).lean();
  if (!profile) throw new Error('USER_NOT_FOUND');
  const email = String(profile.email || '').trim().toLowerCase();
  const limit = normalizeExportLimit(options.limit);
  const cursor = options.cursor ? decodeExportCursor(options.cursor) : null;
  const defs = exportCollectionDefs({ userId, email });
  const selected = options.collection ? defs.filter((d) => d.key === options.collection) : defs;

  const snapshot = { profile: pick(profile, EXPORT_FIELD_ALLOWLIST.profile) };
  const pageInfo = {};
  for (const def of selected) {
    const result = await exportRows(def, { limit, cursor });
    snapshot[def.key] = result.rows;
    pageInfo[def.key] = result.pageInfo;
  }
  return { snapshot, pageInfo };
}

async function requestExport(user, options = {}) {
  const validation = validateExportOptions(options);
  if (!validation.ok) return validation;

  const userId = user._id || user.id || user;
  const built = await buildExportSnapshot(user, options);
  const profile = await User.findById(userId).lean();

  const counts = {};
  const totals = {};
  const truncated = [];
  for (const [key, info] of Object.entries(built.pageInfo)) {
    counts[key] = info.returned;
    totals[key] = info.total;
    if (info.hasMore) truncated.push(key);
  }

  const req = await DataRequest.create({
    requestId: newRequestId(),
    userId,
    userHash: userHashOf(userId),
    contactHash: profile?.email ? contactHashOf(profile.email) : '',
    type: 'export',
    status: 'completed',
    result: { counts, totals, truncated, retentionPolicyVersion: RETENTION_POLICY_VERSION },
    completedAt: new Date(),
  });
  return {
    ok: true,
    requestId: req.requestId,
    snapshot: built.snapshot,
    pageInfo: built.pageInfo,
    truncated,
  };
}

// ===== 删除与留存 =====

function removeLocalUpload(imagePath) {
  if (typeof imagePath !== 'string' || !imagePath.startsWith('/uploads/')) return 'invalid';
  const abs = path.join(API_DIR, 'uploads', imagePath.replace(/^\/uploads\//, ''));
  // 防目录穿越：解析后必须仍在 uploads 内
  const uploadsRoot = path.join(API_DIR, 'uploads');
  if (!abs.startsWith(uploadsRoot + path.sep)) return 'invalid';
  try {
    if (fs.existsSync(abs)) {
      fs.unlinkSync(abs);
      return 'removed';
    }
    return 'absent';
  } catch {
    return 'failed';
  }
}

function mergeRetention(base, additions) {
  const map = new Map((base || []).map((item) => [item.collection, item]));
  for (const item of additions) {
    const prev = map.get(item.collection);
    // 并发/续做可能重复计数：取较大值收敛，绝不把已处置记录写成 0。
    map.set(item.collection, {
      ...item,
      kept: Math.max(Number(prev && prev.kept) || 0, Number(item.kept) || 0),
    });
  }
  return [...map.values()];
}

// 计数合并：续做或并发执行时按集合取最大值，避免后到的 0 覆盖真实处置数。
function mergeCountsMax(base, incoming) {
  const out = { ...(base && typeof base === 'object' ? base : {}) };
  for (const [key, value] of Object.entries(incoming || {})) {
    out[key] = Math.max(Number(out[key]) || 0, Number(value) || 0);
  }
  return out;
}

function pushDeferred(list, entry) {
  if (!Array.isArray(list)) return;
  if (!list.some((item) => item.scope === entry.scope)) list.push(entry);
}

// 同一主体的删除执行串行化：进程内队列 + DB 唯一认领键双保险。
// 多实例部署下由 claimKey 唯一索引保证单台账，计数/留存用 max 收敛。
const deletionQueues = new Map();
async function runExclusive(key, task) {
  const prior = deletionQueues.get(key) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const tail = prior.then(() => gate);
  deletionQueues.set(key, tail);
  await prior.catch(() => {});
  try {
    return await task();
  } finally {
    release();
    if (deletionQueues.get(key) === tail) deletionQueues.delete(key);
  }
}

async function findCompletedDeletion(userHash) {
  return DataRequest.findOne({ userHash, type: 'deletion', status: 'completed' })
    .sort({ createdAt: -1 })
    .lean();
}

async function findResumableDeletion(userHash) {
  return DataRequest.findOne({ userHash, type: 'deletion', status: { $in: ['processing', 'failed'] } })
    .sort({ createdAt: -1 })
    .lean();
}

// 原子认领：同一 userHash 只存在一条删除台账；并发首次请求收敛到同一 requestId。
// 取得台账后还要取得「执行权」：execution.token + heartbeat 构成数据库级执行归属，
// 跨进程下只有当前租约持有者能写步骤/计数/完成状态，避免两路同时提交同一步或迟到写覆盖。
function newExecutionToken() {
  return crypto.randomBytes(12).toString('hex');
}

async function takeExecution(existing, { force = false } = {}) {
  const now = new Date();
  const filter = {
    _id: existing._id,
    claimKey: existing.claimKey,
    type: 'deletion',
    status: existing.status,
  };
  // failed 表示上一任执行者已退出，可立即重领；processing 只在心跳租约过期后接管。
  if (!force) {
    filter.$or = [
      { 'result.execution.token': { $exists: false } },
      { 'result.execution.heartbeat': { $lt: new Date(now.getTime() - EXECUTION_LEASE_MS) } },
    ];
  }
  return DataRequest.findOneAndUpdate(
    filter,
    {
      $set: {
        'result.execution': {
          token: newExecutionToken(),
          heartbeat: now,
          epoch: Number((existing.result && existing.result.execution && existing.result.execution.epoch) || 0) + 1,
          startedAt: now,
        },
      },
    },
    { new: true }
  ).lean();
}

async function classifyClaim(existing, insertedToken) {
  if (existing.status === 'completed') return { mode: 'completed', doc: existing };
  const exec = existing.result && existing.result.execution;
  if (insertedToken && exec && exec.token === insertedToken) return { mode: 'owner', doc: existing };
  // failed 立即可被重领；processing 只在心跳租约过期后接管（崩溃恢复）。
  if (existing.status === 'failed' || existing.status === 'processing') {
    const adopted = await takeExecution(existing, { force: existing.status === 'failed' });
    if (adopted) return { mode: 'owner', doc: adopted };
  }
  return { mode: 'busy', doc: existing };
}

async function claimDeletionLedger(userId, hash) {
  const claimKey = `del:${hash}`;
  const insertedToken = newExecutionToken();
  const now = new Date();
  const inserted = {
    requestId: newRequestId(),
    userId,
    userHash: hash,
    claimKey,
    type: 'deletion',
    status: 'processing',
    result: {
      retentionPolicyVersion: RETENTION_POLICY_VERSION,
      steps: {},
      deleted: {},
      retentionCounts: {},
      deferred: [],
      mailScope: null,
      pendingMedia: '',
      execution: { token: insertedToken, heartbeat: now, epoch: 1, startedAt: now },
    },
  };
  try {
    const doc = await DataRequest.findOneAndUpdate(
      { claimKey, type: 'deletion' },
      { $setOnInsert: inserted },
      { new: true, upsert: true }
    ).lean();
    return classifyClaim(doc, insertedToken);
  } catch (err) {
    if (err && err.code === 11000) {
      const existing = await DataRequest.findOne({ claimKey, type: 'deletion' }).lean();
      if (existing) return classifyClaim(existing, null);
    }
    throw err;
  }
}

// 主体范围取证：区分「资料查询失败」「缺历史联系方式」「有效账号」。
// 任何一种无法证明邮箱独占权的状态都不会进入无条件的邮件清理分支。
async function loadSubjectScope(userId) {
  let profile;
  try {
    profile = await User.findById(userId).lean();
  } catch (err) {
    return { state: 'query_failed', error: err };
  }
  if (!profile) return { state: 'missing_account' };
  const email = String(profile.email || '').trim().toLowerCase();
  if (!email) return { state: 'missing_contact', profile };
  let emailAccountCount = 1;
  try {
    emailAccountCount = await User.countDocuments({ email });
  } catch (err) {
    return { state: 'query_failed', error: err };
  }
  return {
    state: 'ok',
    profile,
    email,
    emailHash: hashIdentifier(email),
    emailAccountCount,
  };
}

function scopeFromLoaded(loaded) {
  const base = { purposes: OUTBOX_PURPOSES, emailHash: null, emailAccountCount: 0 };
  if (loaded.state === 'missing_account') {
    return { ...base, mode: 'deferred-mail', reason: 'ACCOUNT_ALREADY_DELETED' };
  }
  if (loaded.state === 'missing_contact') {
    return { ...base, mode: 'deferred-mail', reason: 'MISSING_CONTACT' };
  }
  if (loaded.emailAccountCount > 1) {
    // 同邮箱存在多个账号：无法证明邮件/找回节流桶归本主体独占，交 L107 受控处置。
    return {
      ...base,
      mode: 'deferred-mail',
      reason: 'SHARED_EMAIL',
      emailHash: loaded.emailHash,
      emailAccountCount: loaded.emailAccountCount,
    };
  }
  return {
    ...base,
    mode: 'delete-mail',
    reason: 'SOLE_ACCOUNT',
    emailHash: loaded.emailHash,
    emailAccountCount: loaded.emailAccountCount,
  };
}

const RETENTION_STEPS = {
  finance: 'financeRetained',
  moderation: 'reportsRetained',
  analytics: 'attributionRetained',
};

async function markLedgerFailure(requestId, token, err) {
  // 只有当前执行持有者能把台账置为 failed；迟到进程不得覆盖完成状态。
  const filter = {
    requestId,
    status: { $in: ['processing', 'failed'] },
  };
  if (token) filter['result.execution.token'] = token;
  await DataRequest.updateOne(
    filter,
    { $set: { status: 'failed', error: String((err && err.message) || err), completedAt: new Date() } }
  ).catch(() => {});
}

async function requestDeletion(user, { confirm } = {}) {
  if (confirm !== true) {
    return { ok: false, code: 'CONFIRM_REQUIRED', message: '显式确认（confirm=true）后方可删除' };
  }
  const userId = user._id || user.id || user;
  const hash = userHashOf(userId);

  // 幂等：已完成过的删除不重复执行，直接返回原台账
  const existing = await findCompletedDeletion(hash);
  if (existing) {
    return { ok: true, requestId: existing.requestId, alreadyCompleted: true };
  }

  return runExclusive(`del:${hash}`, async () => {
    // 锁内再判一次：并发的第二路直接复用已完成台账。
    const completedInside = await findCompletedDeletion(hash);
    if (completedInside) {
      return { ok: true, requestId: completedInside.requestId, alreadyCompleted: true };
    }

    const claim = await claimDeletionLedger(userId, hash);
    if (claim.mode === 'completed') {
      return { ok: true, requestId: claim.doc.requestId, alreadyCompleted: true };
    }
    if (claim.mode === 'busy') {
      // 另一执行者仍持有租约：只回执既有请求号，绝不重复执行处置步骤。
      return { ok: true, requestId: claim.doc.requestId, busy: true, status: 'processing' };
    }

    const requestId = claim.doc.requestId;
    const exec = claim.doc.result && claim.doc.result.execution ? claim.doc.result.execution : {};
    const execToken = typeof exec.token === 'string' && exec.token ? exec.token : null;
    const result = claim.doc.result && typeof claim.doc.result === 'object' ? claim.doc.result : {};
    const steps = result.steps && typeof result.steps === 'object' ? result.steps : {};
    const deleted = result.deleted && typeof result.deleted === 'object' ? { ...result.deleted } : {};
    let retention = Array.isArray(claim.doc.retention) ? claim.doc.retention : [];
    let deferred = Array.isArray(result.deferred) ? [...result.deferred] : [];
    let subjectProfile = null;
    const hadProgress = Object.keys(steps).length > 0;

    // 数据库级执行归属：所有进度写都必须带本进程租约 token 且台账未完成；
    // 迟到进程（已被接管/已完成）matchedCount=0，不得再写计数、状态或错误。
    const ownedSet = async ($set) => {
      if (!execToken) throw new Error('EXECUTION_LOST');
      const res = await DataRequest.updateOne(
        { requestId, 'result.execution.token': execToken, status: { $in: ['processing', 'failed'] } },
        { $set: { 'result.execution.heartbeat': new Date(), ...$set } }
      );
      if (!res || res.matchedCount === 0) throw new Error('EXECUTION_LOST');
    };

    // 以下全部写路径都在 try 内：首次取证后的范围持久化也必须走统一接管出口。
    try {
    // 首次请求重新取证主体范围；续做优先复用台账中已证明的范围（账户可能已删除）。
    let scope = result.mailScope && typeof result.mailScope === 'object' ? result.mailScope : null;
    if (!scope) {
      const loaded = await loadSubjectScope(userId);
      if (loaded.state === 'query_failed') {
        await markLedgerFailure(requestId, execToken, loaded.error);
        return {
          ok: false,
          code: 'DELETE_FAILED',
          message: String((loaded.error && loaded.error.message) || loaded.error),
          requestId,
        };
      }
      if (loaded.profile) subjectProfile = loaded.profile;
      scope = scopeFromLoaded(loaded);
      const $set = { 'result.mailScope': scope, 'result.deferred': deferred };
      if (loaded.state === 'ok') $set.contactHash = contactHashOf(loaded.email);
      // 头像归属按账号确定，缺邮箱的旧账号也必须能在中断后继续清理。
      if (loaded.profile?.image) $set['result.pendingMedia'] = loaded.profile.image;
      await ownedSet($set);
      result.mailScope = scope;
    } else if (scope.reason === 'ACCOUNT_ALREADY_DELETED' && !scope.emailHash) {
      // 旧台账缺少可证明的邮件范围且账户已不存在：不得据空范围清理。
      scope = { ...scope, mode: 'deferred-mail', reason: 'ACCOUNT_ALREADY_DELETED' };
    }

    const setStep = async (step, extra = {}) => {
      steps[step] = true;
      const $set = { [`result.steps.${step}`]: true };
      for (const [key, value] of Object.entries(extra)) $set[`result.${key}`] = value;
      await ownedSet($set);
    };

    // 删除成功与步骤落账之间可能中断。执行前保存同一过滤范围的数量，
    // 正常执行使用实际删除数，重试与先前检查点按已有的最大值规则合并。
    const deleteRows = async (Model, filter, collection) => {
      const prior = Number(result.deletionCounts?.[collection]) || 0;
      const count = await Model.countDocuments(filter);
      if (count > prior) await ownedSet({ [`result.deletionCounts.${collection}`]: count });
      const res = await Model.deleteMany(filter);
      deleted[collection] = Math.max(prior, Number(res.deletedCount || 0));
    };

      if (!steps.contentDeleted) {
        for (const item of DATA_INVENTORY.delete) {
          const Model = mongoose.models[item.model];
          await deleteRows(Model, { ...item.filter, [item.key]: userId }, item.collection);
        }
        await setStep('contentDeleted', { deleted: mergeCountsMax(result.deleted, deleted) });
      }

      // 跨留存组累积计数：每组完成时只写本组会丢掉前一组已落账的计数。
      const storedCounts = result.retentionCounts && typeof result.retentionCounts === 'object'
        ? { ...result.retentionCounts }
        : {};
      for (const [group, step] of Object.entries(RETENTION_STEPS)) {
        if (steps[step]) continue;
        const additions = [];
        for (const item of DATA_INVENTORY.retain.filter((entry) => entry.group === group)) {
          let kept = Number(storedCounts[item.collection]);
          if (!Number.isFinite(kept)) {
            kept = await mongoose.models[item.model].countDocuments({ [item.key]: userId });
            storedCounts[item.collection] = kept;
            // 先写计数检查点，再去标识化：中断重试不会把已处置记录计成 0。
            await ownedSet({ 'result.retentionCounts': { ...storedCounts } });
          }
          const Model = mongoose.models[item.model];
          if (group === 'moderation') {
            // 举报时间线中的提交人一并去标识化，正文与状态等最小事实保留。
            await Model.updateMany(
              { [item.key]: userId },
              { $set: { [item.key]: null, 'timeline.$[].by': '' } }
            );
          } else {
            await Model.updateMany({ [item.key]: userId }, { $set: { [item.key]: null } });
          }
          additions.push({
            collection: item.collection,
            kept,
            purpose: item.purpose,
            legalBasis: item.legalBasis,
            retentionUntil: new Date(Date.now() + item.retentionYears * 365 * 24 * 60 * 60 * 1000),
            accessScope: item.accessScope,
          });
        }
        retention = mergeRetention(retention, additions);
        await ownedSet({
          [`result.steps.${step}`]: true,
          'result.retentionCounts': { ...storedCounts },
          retention: [...retention],
        });
      }

      if (!steps.throttleBucketsDeleted) {
        const buckets = [{ bucket: `client:verify:${userId}` }];
        if (scope.mode === 'delete-mail' && scope.emailHash) {
          buckets.push({ bucket: `client:forgot:${scope.emailHash}` });
        } else {
          // 缺联系方式/共享邮箱/账户已不存在：无法证明 forgot 桶独占，
          // 一律保留并登记交 L107 受控处置，绝不生成无条件删除。
          pushDeferred(deferred, {
            scope: 'ratelimit:forgot',
            reason: scope.reason,
            emailAccountCount: scope.emailAccountCount,
          });
        }
        await deleteRows(RateLimitEntry, { $or: buckets }, 'ratelimitentries');
        await setStep('throttleBucketsDeleted', {
          deleted: mergeCountsMax(result.deleted, deleted),
          deferred: [...deferred],
        });
      }

      if (!steps.outboxDeleted) {
        if (scope.mode === 'delete-mail' && scope.emailHash) {
          // 过滤器始终同时限定主体 HMAC、用途与前台受众，绝不生成无条件删除。
          await deleteRows(EmailOutbox, {
            toHash: scope.emailHash,
            purpose: { $in: scope.purposes },
            audience: OUTBOX_AUDIENCE_CLIENT,
          }, 'emailoutbox');
          // 同邮箱下后台投递或无法可靠归属的历史记录不属本主体，保留并交 L107 处置。
          const unattached = await EmailOutbox.countDocuments({
            toHash: scope.emailHash,
            purpose: { $in: scope.purposes },
            audience: { $ne: OUTBOX_AUDIENCE_CLIENT },
          });
          if (unattached > 0) {
            pushDeferred(deferred, { scope: 'emailoutbox:unattributed', reason: 'L107_PENDING' });
          }
        } else {
          deleted.emailoutbox = 0;
          pushDeferred(deferred, {
            scope: 'emailoutbox',
            reason: scope.reason,
            emailAccountCount: scope.emailAccountCount,
          });
        }
        await setStep('outboxDeleted', {
          deleted: mergeCountsMax(result.deleted, deleted),
          deferred: [...deferred],
        });
      }

      if (!steps.mediaRemoved) {
        let pending = typeof result.pendingMedia === 'string' ? result.pendingMedia : '';
        if (!pending && subjectProfile && subjectProfile.image) {
          pending = subjectProfile.image;
          await ownedSet({ 'result.pendingMedia': pending });
        }
        let removedFile = false;
        if (pending) {
          const outcome = removeLocalUpload(pending);
          if (outcome === 'failed') {
            // 文件删除失败必须可重试：先落检查点再让台账转失败，
            // 续做时凭 pendingMedia 重试，避免头像残留却记成已清理。
            await ownedSet({ 'result.pendingMedia': pending });
            throw new Error('LOCAL_MEDIA_DELETE_FAILED');
          }
          // 续做时文件已不存在，说明上次尝试已完成清除，不得记为未处理。
          removedFile = outcome === 'removed' || outcome === 'absent';
        }
        await setStep('mediaRemoved', { removedFile, pendingMedia: '' });
      }

      if (!steps.userDeleted) {
        await User.deleteOne({ _id: userId });
        await setStep('userDeleted', { deleted: mergeCountsMax(result.deleted, deleted) });
      }

      await ownedSet({ status: 'completed', completedAt: new Date(), error: '', 'result.deferred': deferred });
      return {
        ok: true,
        requestId,
        deleted: mergeCountsMax(result.deleted, deleted),
        retentionCount: retention.length,
        deferred,
        resumed: hadProgress || claim.doc.status === 'failed',
      };
    } catch (err) {
      if (String((err && err.message) || err) === 'EXECUTION_LOST') {
        // 本进程执行权已被接管或台账已完成：不写失败、不覆盖计数，只回执当前状态。
        const current = await DataRequest.findOne({ requestId }).lean().catch(() => null);
        return {
          ok: true,
          requestId,
          superseded: true,
          alreadyCompleted: !!(current && current.status === 'completed'),
          status: current ? current.status : 'unknown',
        };
      }
      await markLedgerFailure(requestId, execToken, err);
      return { ok: false, code: 'DELETE_FAILED', message: String(err.message || err), requestId };
    }
  });
}

/**
 * V87-J：删后恢复入口。账户已删除时旧令牌失效，凭不可猜测的 requestId + 注册邮箱
 * （与状态查询同一持有证明）核对后，从首个未完成步骤续做到完成。
 */
async function recoverDeletion(requestId, email) {
  const cleanId = String(requestId || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanId || cleanId.length > 80 || !/^[A-Za-z0-9_-]+$/.test(cleanId) || !cleanEmail) {
    return { ok: false, code: 'REQUEST_NOT_FOUND', message: 'Request not found' };
  }
  const req = await DataRequest.findOne({ requestId: cleanId, type: 'deletion' }).lean();
  if (!req) return { ok: false, code: 'REQUEST_NOT_FOUND', message: 'Request not found' };
  if (!req.contactHash || req.contactHash !== contactHashOf(cleanEmail)) {
    return { ok: false, code: 'CONTACT_MISMATCH', message: 'Contact mismatch' };
  }
  if (req.status === 'completed') {
    return { ok: true, requestId: req.requestId, alreadyCompleted: true };
  }
  if (!req.userId) {
    return { ok: false, code: 'DELETE_FAILED', message: '台账缺少主体标识', requestId: req.requestId };
  }
  let pseudoUser;
  try {
    pseudoUser = { _id: new mongoose.Types.ObjectId(String(req.userId)) };
  } catch {
    return { ok: false, code: 'DELETE_FAILED', message: '台账主体标识无效', requestId: req.requestId };
  }
  return requestDeletion(pseudoUser, { confirm: true });
}

function publicStatus(req) {
  return {
    requestId: req.requestId,
    type: req.type,
    status: req.status,
    requestedAt: req.createdAt,
    completedAt: req.completedAt,
    retentionCount: Array.isArray(req.retention) ? req.retention.length : 0,
    result: req.result || null,
    error: req.error || '',
  };
}

async function getRequestStatus(userId, requestId) {
  const filter = { userHash: userHashOf(userId) };
  if (requestId !== undefined) filter.requestId = requestId;
  const req = await DataRequest.findOne(filter).sort({ createdAt: -1, _id: -1 }).lean();
  return req ? publicStatus(req) : null;
}

// 无令牌路径（账户已删除）：仅凭不可猜测的 requestId 定位台账，再核对联系邮箱持有证明。
async function getRequestStatusById(requestId) {
  const req = await DataRequest.findOne({ requestId }).lean();
  if (!req) return null;
  return { ...publicStatus(req), contactHash: req.contactHash || '' };
}

module.exports = {
  DATA_INVENTORY,
  EXPORT_FIELD_ALLOWLIST,
  EXPORT_COLLECTION_ORDER,
  EXPORT_LIMIT_PER_COLLECTION,
  LEGAL_RETENTION_YEARS,
  REPORT_RETENTION_YEARS,
  ATTRIBUTION_RETENTION_YEARS,
  RETENTION_POLICY_VERSION,
  buildExportSnapshot,
  requestExport,
  requestDeletion,
  recoverDeletion,
  getRequestStatus,
  getRequestStatusById,
  contactHashOf,
  userHashOf,
};
