'use strict';

/**
 * P1 凭证加密仓（产品化收口阶段二）。
 *
 * - AES-256-GCM，密钥由部署主密钥 CREDENTIAL_MASTER_KEY 派生（SHA-256 v1 域分隔）；
 * - 每次写入随机 IV，AAD 绑定 provider:key（不含版本，支持回滚历史密文），密文/标签分开存储；
 * - 只输出尾部掩码，绝不返回明文或可直接复用的密文给后台接口。
 */

const crypto = require('node:crypto');

const KEY_VERSION = 'v1';
const DOMAIN = 'lumedrama-credential-v1';

function deriveKey(masterKey) {
  if (!masterKey || String(masterKey).trim().length < 32) {
    const err = new Error('CREDENTIAL_MASTER_KEY 缺失或长度不足 32（生产失败关闭）');
    err.code = 'CREDENTIAL_MASTER_KEY_MISSING';
    throw err;
  }
  return crypto.createHash('sha256').update(`${DOMAIN}:${String(masterKey)}`).digest();
}

function mask(value, secret) {
  const text = value == null ? '' : String(value);
  if (!secret) {
    // 非敏感值也只在列表中显示摘要，避免整段配置被 SSR/截图带出
    return text.length <= 8 ? '••••' : `${text.slice(0, 4)}••••${text.slice(-4)}`;
  }
  if (text.length <= 4) return '••••';
  return `••••${text.slice(-4)}`;
}

function encrypt(plaintext, aad, masterKey) {
  const key = deriveKey(masterKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(String(aad), 'utf8'));
  const data = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: KEY_VERSION,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: data.toString('base64'),
  };
}

function decrypt(bundle, aad, masterKey) {
  if (!bundle || bundle.v !== KEY_VERSION) throw new Error('不支持的凭证密文版本');
  const key = deriveKey(masterKey);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(bundle.iv, 'base64'));
  decipher.setAAD(Buffer.from(String(aad), 'utf8'));
  decipher.setAuthTag(Buffer.from(bundle.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(bundle.data, 'base64')), decipher.final()]).toString('utf8');
}

module.exports = { deriveKey, encrypt, decrypt, mask, KEY_VERSION };
