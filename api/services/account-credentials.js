'use strict';

/**
 * L106 账号最终写入：统一以「提交时快照」为条件的单次原子提交。
 *
 * 过滤条件固定包含 _id、email、credentialVersion 与调用方给出的账号状态；
 * 写入异常时按最新账号状态分类，路由据此决定「精确恢复凭证」或「结果待确认不恢复」。
 */
const { snapshotOf, recoverWriteOutcome } = require('../lib/credential-commit');

async function safeFind(Model, id) {
  try {
    const query = Model.findById(id);
    return query && typeof query.lean === 'function' ? await query.lean() : await query;
  } catch {
    return null;
  }
}

// 历史账号可能没有 credentialVersion 字段（L92 之前写入），按业务口径等价于 0。
function credentialVersionFilter(version) {
  return Number(version) === 0
    ? { $or: [{ credentialVersion: 0 }, { credentialVersion: null }, { credentialVersion: { $exists: false } }] }
    : { credentialVersion: Number(version) };
}

/**
 * @param {object} input
 * @param {object} input.Model Mongoose model（findOneAndUpdate/findById）
 * @param {{targetId:string|ObjectId, email:string, credentialVersion:number, snapshot?:object}} input.expected
 * @param {object} [input.stateCondition] 额外状态条件（如 isBlocked/isActive）
 * @param {object} input.update Mongo 更新体
 * @param {string[]} [input.markers] 写入抛错后用于识别「可能已提交」的字段
 * @returns {Promise<{outcome:'applied'|'definite-not-written'|'stale-binding'|'unknown', reason?:string, error?:Error, doc?:object}>}
 */
async function commitAccountWrite({ Model, expected, stateCondition = {}, update, markers = [] }) {
  const filter = {
    _id: expected.targetId,
    email: expected.email,
    ...credentialVersionFilter(Number(expected.credentialVersion)),
    ...stateCondition,
  };

  let doc;
  try {
    doc = await Model.findOneAndUpdate(filter, update, { returnDocument: 'after' });
  } catch (error) {
    const fresh = await safeFind(Model, expected.targetId);
    const verdict = recoverWriteOutcome({
      before: expected.snapshot || snapshotOf({ email: expected.email, credentialVersion: expected.credentialVersion }),
      after: snapshotOf(fresh),
      writeError: error,
      markers,
    });
    return {
      outcome: verdict.action === 'restore' ? 'definite-not-written' : 'unknown',
      reason: verdict.reason,
      error,
      doc: fresh,
    };
  }

  if (doc) return { outcome: 'applied', doc };

  const fresh = await safeFind(Model, expected.targetId);
  if (!fresh) return { outcome: 'definite-not-written', reason: 'missing', doc: null };
  const staleBinding =
    String(fresh.email) !== String(expected.email) ||
    Number(fresh.credentialVersion ?? 0) !== Number(expected.credentialVersion);
  if (staleBinding) return { outcome: 'stale-binding', doc: fresh };
  return { outcome: 'definite-not-written', reason: 'state-changed', doc: fresh };
}

async function commitUserVerification({ userId, email, credentialVersion, snapshot }) {
  const User = require('../models/User');
  return commitAccountWrite({
    Model: User,
    expected: { targetId: userId, email, credentialVersion, snapshot },
    stateCondition: { isBlocked: { $ne: true } },
    update: { $set: { emailVerified: true } },
    markers: ['emailVerified'],
  });
}

async function commitUserPasswordReset({ userId, email, credentialVersion, newPassword }) {
  const bcrypt = require('bcryptjs');
  const User = require('../models/User');
  const hashed = await bcrypt.hash(newPassword, 10);
  return commitAccountWrite({
    Model: User,
    expected: { targetId: userId, email, credentialVersion },
    stateCondition: { isBlocked: { $ne: true } },
    update: { $set: { password: hashed }, $inc: { sessionVersion: 1, credentialVersion: 1 } },
  });
}

async function commitAdminPasswordReset({ adminId, email, credentialVersion, newPassword }) {
  const bcrypt = require('bcryptjs');
  const Admin = require('../models/Admin');
  const hashed = await bcrypt.hash(newPassword, 10);
  return commitAccountWrite({
    Model: Admin,
    expected: { targetId: adminId, email, credentialVersion },
    stateCondition: { isActive: { $ne: false } },
    update: { $set: { password: hashed }, $inc: { sessionVersion: 1, credentialVersion: 1 } },
  });
}

async function commitAdminPasswordChange({ adminId, email, credentialVersion, newPassword }) {
  const bcrypt = require('bcryptjs');
  const Admin = require('../models/Admin');
  const hashed = await bcrypt.hash(newPassword, 10);
  return commitAccountWrite({
    Model: Admin,
    expected: { targetId: adminId, email, credentialVersion },
    stateCondition: { isActive: { $ne: false } },
    update: { $set: { password: hashed }, $inc: { sessionVersion: 1, credentialVersion: 1 } },
  });
}

module.exports = {
  commitAccountWrite,
  credentialVersionFilter,
  commitUserVerification,
  commitUserPasswordReset,
  commitAdminPasswordReset,
  commitAdminPasswordChange,
};
