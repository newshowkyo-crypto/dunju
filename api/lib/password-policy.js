'use strict';

/**
 * 口令策略（L12 / L92）。
 *
 * L92：bcrypt 只取前 72 字节，超长口令会被静默截断。所有「写入新口令」的入口统一按
 * 字节数校验上限；登录/比较不做限制，存量超长口令仍可正常登录（保持兼容）。
 */

const MIN_LENGTH = 12;
// bcrypt 72 字节上限：超过部分不参与摘要，必须显式拒绝新口令。
const MAX_BYTES = 72;

function byteLength(value) {
  return Buffer.byteLength(String(value || ''), 'utf8');
}

function validateAdminPassword(password) {
  const errors = [];
  if (typeof password !== 'string' || !password) {
    return { ok: false, errors: ['口令不能为空'] };
  }
  if (password.length < MIN_LENGTH) errors.push(`口令长度至少 ${MIN_LENGTH} 位`);
  if (byteLength(password) > MAX_BYTES) errors.push(`口令不得超过 ${MAX_BYTES} 字节（当前 ${byteLength(password)} 字节）`);
  if (/\s/.test(password)) errors.push('口令不得包含空白字符');
  if (!/[A-Za-z]/.test(password)) errors.push('口令需包含字母');
  if (!/[0-9]/.test(password)) errors.push('口令需包含数字');
  return { ok: errors.length === 0, errors };
}

/**
 * 客户端重置/注册的新口令规则：8..72 字节（与重置入口原有 8 位下限一致）。
 * @returns {{ok:boolean, reason?:string}}
 */
function validateNewClientPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return { ok: false, reason: 'INVALID_DETAILS' };
  }
  const bytes = byteLength(password);
  if (bytes > MAX_BYTES) {
    return { ok: false, reason: 'PASSWORD_TOO_LONG', bytes, maxBytes: MAX_BYTES };
  }
  return { ok: true };
}

module.exports = { MIN_LENGTH, MAX_BYTES, byteLength, validateAdminPassword, validateNewClientPassword };
