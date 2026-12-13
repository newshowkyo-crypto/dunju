'use strict';

// L42 一次性邮件令牌服务：明文只在生成时返回一次，库中只留 sha256。
// L92：凭证绑定签发时的邮箱与账号 credentialVersion；每次签发原子自增版本，
// 只有版本等于账号当前版本的凭证有效（并发签发自然收敛到最后一次），
// 改邮箱/改密使旧凭证立即失效；恢复按「同次操作标识」精确回滚，绝不覆盖后续撤销。
const crypto = require('node:crypto');
const EmailToken = require('../models/EmailToken');

const TTL = {
  verify: 24 * 60 * 60 * 1000,
  reset: 30 * 60 * 1000,
};

const MODELS = {
  user: () => require('../models/User'),
  admin: () => require('../models/Admin'),
};

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function subjectModel(kind) {
  const factory = MODELS[kind];
  if (!factory) throw new Error(`unknown token kind: ${kind}`);
  return factory();
}

/**
 * 原子自增账号的 credentialVersion，返回新版本。
 * $inc 由 Mongo 单文档原子执行，并发签发各自拿到不同版本，只有最后提交者等于账号当前版本。
 */
async function nextCredentialVersion(kind, targetId) {
  const Model = subjectModel(kind);
  const doc = await Model.findOneAndUpdate(
    { _id: targetId },
    { $inc: { credentialVersion: 1 } },
    { returnDocument: 'after', projection: { credentialVersion: 1 } }
  );
  if (!doc) return null;
  return Number(doc.credentialVersion || 0);
}

/**
 * @param {{kind:'user'|'admin', targetId:string|ObjectId, purpose:'verify'|'reset',
 *   ttlMs?:number, supersede?:boolean}} input
 * supersede=true（路由签发时使用）：先原子自增版本再写入新凭证，旧凭证版本落后即失效。
 * supersede=false（测试/内部使用）：绑定账号当前版本，不自增。
 */
async function issueToken({ kind, targetId, purpose, ttlMs, supersede = false }) {
  const Model = subjectModel(kind);
  let email;
  let credentialVersion;

  if (supersede) {
    credentialVersion = await nextCredentialVersion(kind, targetId);
    if (credentialVersion === null) throw new Error('issuer subject not found');
    const account = await Model.findById(targetId).lean();
    email = account?.email;
  } else {
    const account = await Model.findById(targetId).lean();
    if (!account) throw new Error('issuer subject not found');
    email = account.email;
    credentialVersion = Number(account.credentialVersion ?? 0);
  }

  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + (ttlMs || TTL[purpose]));
  await EmailToken.create({
    tokenHash: hashToken(token),
    kind,
    targetId,
    purpose,
    email,
    credentialVersion,
    expiresAt,
  });

  if (supersede && credentialVersion > 0) {
    // L106 跨用途规则：新签发全局撤销「该主体、该账号类型下版本更旧」的未使用凭证，
    // 不区分 verify/reset——它们共用 credentialVersion，旧链接在签发瞬间即失效并留审计痕迹。
    await revokeTokens({ targetId, kind, belowCredentialVersion: credentialVersion });
  }
  return { token, expiresAt, credentialVersion };
}

function bindingFilter(expected) {
  const filter = {};
  if (!expected) return filter;
  if (expected.email !== undefined) filter.email = expected.email;
  if (expected.credentialVersion !== undefined) {
    filter.credentialVersion = Number(expected.credentialVersion);
  }
  return filter;
}

function bindingMatches(doc, expected) {
  if (!expected) return true;
  if (expected.email !== undefined && doc.email !== expected.email) return false;
  if (
    expected.credentialVersion !== undefined &&
    Number(doc.credentialVersion ?? 0) !== Number(expected.credentialVersion)
  ) {
    return false;
  }
  return true;
}

/**
 * 读取账号当前的绑定口径。服务层据此强制「凭证版本必须等于账号当前版本」，
 * 即使调用方未显式传 expected，旧版本凭证也不能用（防并发签发后的漏网旧链接）。
 */
async function accountBinding(kind, targetId) {
  const Model = subjectModel(kind);
  const account = await Model.findById(targetId).lean();
  if (!account) return null;
  return { email: account.email, credentialVersion: Number(account.credentialVersion ?? 0) };
}

/**
 * 校验并消费令牌：用途/主体类型必须匹配，且必须绑定账号当前的邮箱与凭证版本。
 * 过期、已消费、被撤销或版本落后一律拒绝。
 */
async function consumeToken({ token, kind, purpose, expected }) {
  if (!token || typeof token !== 'string') return { ok: false, reason: 'missing-token' };
  const now = new Date();
  const base = await EmailToken.findOne({ tokenHash: hashToken(token) }).lean();
  if (!base) return { ok: false, reason: 'invalid-token' };
  if (base.kind !== kind || base.purpose !== purpose) return { ok: false, reason: 'wrong-purpose' };
  if (base.revokedAt) return { ok: false, reason: 'revoked' };
  if (base.consumedAt) return { ok: false, reason: 'already-used' };
  if (!base.expiresAt || base.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, reason: 'expired' };
  }
  const account = await accountBinding(kind, base.targetId);
  if (!account) return { ok: false, reason: 'invalid-token' };
  // 双重口径：既绑定账号当前邮箱+版本，也接受调用方显式传入的预期绑定。
  const required = {
    email: expected && expected.email !== undefined ? expected.email : account.email,
    credentialVersion:
      expected && expected.credentialVersion !== undefined
        ? Number(expected.credentialVersion)
        : account.credentialVersion,
  };
  if (!bindingMatches(base, { email: account.email, credentialVersion: account.credentialVersion })) {
    return { ok: false, reason: 'superseded' };
  }
  if (expected && !bindingMatches(base, expected)) return { ok: false, reason: 'superseded' };

  const consumed = await EmailToken.findOneAndUpdate(
    {
      tokenHash: hashToken(token),
      kind,
      purpose,
      consumedAt: null,
      revokedAt: null,
      expiresAt: { $gt: now },
      ...bindingFilter(required),
    },
    { $set: { consumedAt: now } },
    { returnDocument: 'after' }
  );
  if (consumed) return { ok: true, doc: consumed };
  // 消费窗口内状态被并发改动：按最新状态分类返回
  const fresh = await EmailToken.findOne({ _id: base._id }).lean();
  if (!fresh) return { ok: false, reason: 'invalid-token' };
  if (fresh.revokedAt) return { ok: false, reason: 'revoked' };
  if (fresh.consumedAt) return { ok: false, reason: 'already-used' };
  const freshAccount = await accountBinding(kind, fresh.targetId);
  if (!freshAccount || !bindingMatches(fresh, freshAccount)) {
    return { ok: false, reason: 'superseded' };
  }
  return { ok: false, reason: 'invalid-token' };
}

/**
 * L92/L106：把「本次消费」放回可用态。必须携带完整消费标识：
 * 令牌明文 + 同次 consumedAt（精确时间）+ 签发时 credentialVersion；
 * 任一缺失或错位都直接拒绝，绝不用通配条件批量复活凭证，也不覆盖后续撤销。
 */
async function restoreToken({ token, consumedAt, credentialVersion }) {
  if (!token || typeof token !== 'string') return false;
  if (consumedAt === undefined || consumedAt === null) return false;
  const consumedDate = consumedAt instanceof Date ? consumedAt : new Date(consumedAt);
  if (Number.isNaN(consumedDate.getTime())) return false;
  if (credentialVersion === undefined || credentialVersion === null) return false;
  const version = Number(credentialVersion);
  if (Number.isNaN(version)) return false;
  const result = await EmailToken.updateOne(
    {
      tokenHash: hashToken(token),
      consumedAt: consumedDate,
      credentialVersion: version,
      revokedAt: null,
      expiresAt: { $gt: new Date() },
    },
    { $set: { consumedAt: null } }
  );
  return Number(result.modifiedCount || 0) > 0;
}

/**
 * 撤销某主体某用途下的未使用令牌（改邮箱/改密/重复签发时调用）。
 * belowCredentialVersion 存在时只撤销版本更旧的记录，用于保留最新凭证的审计清理。
 */
async function revokeTokens({ targetId, kind, purpose, belowCredentialVersion }) {
  if (!targetId) return 0;
  const filter = { targetId: String(targetId), kind, consumedAt: null, revokedAt: null };
  if (purpose !== undefined) filter.purpose = purpose;
  if (belowCredentialVersion !== undefined) {
    filter.credentialVersion = { $lt: Number(belowCredentialVersion) };
  }
  const result = await EmailToken.updateMany(filter, { $set: { revokedAt: new Date() } });
  return Number(result.modifiedCount || 0);
}

/** 仅校验不消费（用于页面进入时提示与路由定位主体）。 */
async function peekToken({ token, kind, purpose, expected }) {
  if (!token || typeof token !== 'string') return { ok: false, reason: 'missing-token' };
  const doc = await EmailToken.findOne({ tokenHash: hashToken(token) }).lean();
  if (!doc) return { ok: false, reason: 'invalid-token' };
  if (doc.kind !== kind || doc.purpose !== purpose) return { ok: false, reason: 'wrong-purpose' };
  if (doc.revokedAt) return { ok: false, reason: 'revoked' };
  if (doc.consumedAt) return { ok: false, reason: 'already-used' };
  if (!doc.expiresAt || doc.expiresAt.getTime() < Date.now()) return { ok: false, reason: 'expired' };
  const account = await accountBinding(kind, doc.targetId);
  if (!account) return { ok: false, reason: 'invalid-token' };
  if (!bindingMatches(doc, { email: account.email, credentialVersion: account.credentialVersion })) {
    return { ok: false, reason: 'superseded' };
  }
  if (!bindingMatches(doc, expected)) return { ok: false, reason: 'superseded' };
  return { ok: true, doc };
}

module.exports = {
  issueToken,
  consumeToken,
  peekToken,
  revokeTokens,
  restoreToken,
  hashToken,
  nextCredentialVersion,
  TOKEN_TTL: TTL,
};
