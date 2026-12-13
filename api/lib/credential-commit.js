'use strict';

/**
 * L106 账号最终写入的提交语义与失败恢复判定。
 *
 * 所有最终账号写入都必须以「提交时快照」为条件：邮箱、credentialVersion 与账号状态。
 * 写入抛错后区分两类结果：
 *   - definite-not-written：绑定（邮箱/版本）未变且无提交标记变化，可精确恢复本次消费；
 *   - unknown：邮箱或凭证版本已被并发推进（或提交标记已变化），禁止恢复，避免复活失效凭证。
 */

const PUBLIC_COMMIT_ERROR = '账号状态未能确认，请稍后再试';

function snapshotOf(account) {
  if (!account) return null;
  return {
    email: account.email,
    credentialVersion: Number(account.credentialVersion ?? 0),
  };
}

/**
 * @param {{before:object, after:object, writeError:Error, markers?:string[]}} input
 * @returns {{action:'applied'|'restore'|'unknown', reason:string}}
 */
function recoverWriteOutcome({ before, after, writeError, markers = [] }) {
  if (!writeError) return { action: 'applied', reason: '' };
  if (!before || !after) return { action: 'unknown', reason: 'account-missing' };
  if (String(before.email) !== String(after.email)) {
    return { action: 'unknown', reason: 'email-changed' };
  }
  if (Number(before.credentialVersion) !== Number(after.credentialVersion)) {
    return { action: 'unknown', reason: 'credential-version-advanced' };
  }
  const markerChanged = markers.some((key) => before[key] !== after[key]);
  if (markerChanged) return { action: 'unknown', reason: 'commit-marker-changed' };
  return { action: 'restore', reason: 'write-confirmed-not-applied' };
}

module.exports = { PUBLIC_COMMIT_ERROR, snapshotOf, recoverWriteOutcome };
