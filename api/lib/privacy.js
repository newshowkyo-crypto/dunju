'use strict';

/**
 * L93 数据最小化工具：运营记录中的节流标识与收件人一律不可逆化。
 *
 * - hashIdentifier：HMAC-SHA256（密钥取服务端 JWT_SECRET），同一部署内稳定可关联，
 *   但不能从记录反推原始邮箱/标识；密钥轮换后历史哈希不可再算，符合最小化目的。
 * - maskEmail：保留域名与首尾少量字符并用 [at] 代替 @，足以人工排查；
 *   去掉掩码星号后也不会还原成可投递地址形态。
 */

const crypto = require('node:crypto');

function hashIdentifier(value, secret = process.env.JWT_SECRET) {
  const key = String(secret || 'lumedrama-outbox-minimization');
  return crypto.createHmac('sha256', key).update(String(value ?? '')).digest('hex');
}

function maskEmail(email) {
  const value = String(email || '').trim().toLowerCase();
  if (!value) return '';
  const [local, domain] = value.split('@');
  if (!domain) return `${value.slice(0, 1)}***`;
  const head = local.slice(0, 1);
  const tail = local.length > 2 ? local.slice(-1) : '';
  return `${head}***${tail}[at]${domain}`;
}

module.exports = { hashIdentifier, maskEmail };
