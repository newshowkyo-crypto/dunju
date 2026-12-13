'use strict';

/**
 * L107 邮件维护脚本共享口径：托管索引、实际连接库核对与目标分类批准。
 *
 * 只被 api/scripts/sync-email-indexes.cjs 与 api/scripts/prune-email-outbox.cjs 引用，
 * 不引入业务模型，保持脚本可独立执行。
 */

const { classifyDatabaseName, databaseNameFromUri } = require('../db-guard');

const OUTBOX_RETENTION_DAYS = 30;
const OUTBOX_TTL_SECONDS = OUTBOX_RETENTION_DAYS * 24 * 60 * 60;

// 与 EmailToken / RateLimitEntry / EmailOutbox 的 schema.indexes() 一一对应。
// 名称沿用 MongoDB 默认命名；所有创建都走定向 createIndex，绝不调用 syncIndexes，
// 避免删除库中未声明的独立运维索引。
const MANAGED_INDEX_SPECS = {
  emailTokens: [
    { name: 'tokenHash_1', key: { tokenHash: 1 }, unique: true },
    { name: 'targetId_1_purpose_1', key: { targetId: 1, purpose: 1 } },
    { name: 'expiresAt_1', key: { expiresAt: 1 }, expireAfterSeconds: 0 },
  ],
  rateLimitEntries: [
    { name: 'bucket_1', key: { bucket: 1 }, unique: true },
    { name: 'expiresAt_1', key: { expiresAt: 1 }, expireAfterSeconds: 0 },
  ],
  emailOutbox: [
    { name: 'toHash_1', key: { toHash: 1 } },
    { name: 'createdAt_1', key: { createdAt: 1 }, expireAfterSeconds: OUTBOX_TTL_SECONDS },
  ],
};

function hostOf(uri) {
  try {
    return new URL(String(uri)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function normalizeKey(key) {
  if (!key || typeof key !== 'object') return '';
  return JSON.stringify(
    Object.keys(key)
      .sort()
      .reduce((acc, name) => {
        acc[name] = key[name];
        return acc;
      }, {})
  );
}

function sameKey(a, b) {
  return normalizeKey(a) === normalizeKey(b);
}

function samePartial(a, b) {
  return JSON.stringify(a || null) === JSON.stringify(b || null);
}

function indexMatchesSpec(index, spec) {
  if (!index || !spec) return false;
  if (!sameKey(index.key, spec.key)) return false;
  if (!!index.unique !== !!spec.unique) return false;
  if (!!index.sparse !== !!spec.sparse) return false;
  if (spec.expireAfterSeconds === undefined) {
    if (index.expireAfterSeconds !== undefined) return false;
  } else if (Number(index.expireAfterSeconds) !== Number(spec.expireAfterSeconds)) {
    return false;
  }
  return samePartial(index.partialFilterExpression, spec.partialFilterExpression);
}

function safeIndexInfo(index) {
  return {
    name: index.name,
    key: index.key,
    unique: !!index.unique,
    sparse: !!index.sparse,
    expireAfterSeconds: index.expireAfterSeconds,
  };
}

/**
 * 核对实际连接身份与目标分类，并确认显式批准。
 * - NODE_ENV=production 永不放行（即使设置开关）；
 * - 生产分类库名必须显式 allowFlagName=1；
 * - 无法识别的库名分类一律拒绝。
 */
function verifyMaintenanceTarget({ connection, mongoUri, nodeEnv, allowFlagName }) {
  const actualName = connection && connection.db ? connection.db.databaseName : '';
  const uriName = databaseNameFromUri(mongoUri);
  if (uriName && actualName && uriName !== actualName) {
    return {
      allowed: false,
      reasons: [`实际连接库与目标不符：URI=${uriName}，实际=${actualName}`],
      database: { name: actualName, host: hostOf(mongoUri), classification: classifyDatabaseName(actualName) },
    };
  }
  const name = actualName || uriName;
  const classification = classifyDatabaseName(name);
  const reasons = [];
  let allowed = true;
  if (!name) {
    allowed = false;
    reasons.push('无法确定实际连接库名');
  }
  if (classification === 'unknown') {
    allowed = false;
    reasons.push(`无法识别的库名分类（库名=${name || '(空)'}），拒绝维护操作`);
  }
  if (String(nodeEnv || '') === 'production') {
    allowed = false;
    reasons.push(`NODE_ENV=production 永不执行维护操作（即使设置 ${allowFlagName}=1）`);
  } else if (classification === 'production' && String(process.env[allowFlagName] || '') !== '1') {
    allowed = false;
    reasons.push(`生产目标需显式 ${allowFlagName}=1（库名分类=${classification}）`);
  }
  if (allowed) reasons.push(`已核对：库=${name}，分类=${classification}，env=${nodeEnv || 'development'}`);
  return {
    allowed,
    reasons,
    database: { name, host: hostOf(mongoUri), classification },
  };
}

/** 模型 schema 漂移时失败关闭，避免脚本按过期口径建索引。 */
function assertManagedSpecsMatchSchemas(models) {
  for (const [collection, Model] of Object.entries(models)) {
    const declared = new Set(Model.schema.indexes().map(([key]) => normalizeKey(key)));
    const missing = MANAGED_INDEX_SPECS[collection].filter((spec) => !declared.has(normalizeKey(spec.key)));
    if (missing.length > 0) {
      throw new Error(
        `${Model.modelName} schema 缺少托管索引声明：${missing.map((spec) => spec.name).join(', ')}`
      );
    }
  }
}

module.exports = {
  OUTBOX_RETENTION_DAYS,
  OUTBOX_TTL_SECONDS,
  MANAGED_INDEX_SPECS,
  hostOf,
  normalizeKey,
  sameKey,
  samePartial,
  indexMatchesSpec,
  safeIndexInfo,
  verifyMaintenanceTarget,
  assertManagedSpecsMatchSchemas,
};
