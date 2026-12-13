'use strict';

/**
 * 环境配置边界（L02）。
 *
 * - 所有运行环境（服务、脚本）统一经 loadEnv() 读取并校验必填项；
 * - 生产环境拒绝本机地址、占位/示例密钥与非法 NODE_ENV（混用模式）；
 * - 模板只提供占位值，真实密钥由部署方注入，不入库。
 */

const path = require('node:path');

// 固定从 api/.env 读取，避免调用方 cwd 不同导致配置来源漂移。
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

// L94：邮件链接站点地址与公开部署校验，统一由站点源模块负责解析与失败关闭。
const { validateDeploymentOrigins } = require('../lib/site-urls');

const REQUIRED_KEYS = ['MONGO_URI', 'JWT_SECRET', 'CLIENT_KEY', 'ADMIN_KEY'];
const ALLOWED_NODE_ENVS = new Set(['development', 'test', 'production']);
const PLACEHOLDER_PATTERN =
  /^(example|changeme|change[-_]?me|secret|password|123456|test|todo|placeholder|your[_-].*|<.*>)$/i;
const PRIVATE_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (PRIVATE_HOSTS.has(host)) return true;
  if (/^127\./.test(host)) return true;
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  return false;
}

const DEPLOYMENT_PROFILES = ['local', 'development', 'public', 'public-staging'];

function validate(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || 'development').trim();
  const errors = [];

  // L93：部署身份用于区分本地隔离 harness 与公开部署；未知取值一律拒绝（失败关闭）。
  const deploymentProfile = String(env.APP_DEPLOYMENT || '').trim().toLowerCase();
  if (deploymentProfile && !DEPLOYMENT_PROFILES.includes(deploymentProfile)) {
    errors.push(`未知 APP_DEPLOYMENT「${deploymentProfile}」，允许：${DEPLOYMENT_PROFILES.join('、')}`);
  }

  if (!ALLOWED_NODE_ENVS.has(nodeEnv)) {
    errors.push(`NODE_ENV="${nodeEnv}" 无效，只允许 development、test、production（禁止混用模式）`);
  }

  for (const key of REQUIRED_KEYS) {
    if (!env[key] || !String(env[key]).trim()) {
      errors.push(`${key} 为必填项`);
    }
  }

  const port = Number(env.PORT || 81);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    errors.push(`PORT 无效：${env.PORT}`);
  }

  // L94：生产或公开预发布必须显式提供可达的 HTTPS 公网站点地址；本地/开发缺失不阻断。
  errors.push(...validateDeploymentOrigins(env));

  if (nodeEnv === 'production') {
    // L93：明文链接测试适配器仅限批准的非生产隔离条件；生产/公开预发布启动即失败关闭。
    if (String(env.MAIL_INBOX_ISOLATION || '') === '1') {
      errors.push('生产/公开部署禁止开启 MAIL_INBOX_ISOLATION（不得落库明文邮件凭证）');
    }

    for (const key of ['JWT_SECRET', 'ADMIN_KEY']) {
      const value = String(env[key] || '').trim();
      if (PLACEHOLDER_PATTERN.test(value) || value.length < 16) {
        errors.push(`生产环境 ${key} 必须是非占位且长度不少于 16 位`);
      }
    }
    const clientKey = String(env.CLIENT_KEY || '').trim();
    if (PLACEHOLDER_PATTERN.test(clientKey) || clientKey.length < 8) {
      errors.push('生产环境 CLIENT_KEY 必须是非占位且长度不少于 8 位');
    }

    // P1 凭证中心：后台保存的凭证一律 AES-256-GCM 加密；生产缺主密钥直接失败关闭。
    const credentialMasterKey = String(env.CREDENTIAL_MASTER_KEY || '').trim();
    if (credentialMasterKey.length < 32 || PLACEHOLDER_PATTERN.test(credentialMasterKey)) {
      errors.push('生产环境 CREDENTIAL_MASTER_KEY 必须是非占位且长度不少于 32 位（凭证中心主密钥）');
    }

    if (env.UPLOAD_BASE) {
      let url;
      try {
        url = new URL(env.UPLOAD_BASE);
      } catch {
        errors.push(`UPLOAD_BASE 不是合法 URL：${env.UPLOAD_BASE}`);
      }
      if (url) {
        if (url.protocol !== 'https:') {
          errors.push('生产环境 UPLOAD_BASE 必须使用 HTTPS');
        }
        if (isPrivateHost(url.hostname)) {
          errors.push('生产环境 UPLOAD_BASE 不得为本机或私网地址');
        }
      }
    }
  }

  return { ok: errors.length === 0, errors, nodeEnv };
}

function loadEnv(env = process.env) {
  const result = validate(env);
  if (!result.ok) {
    const error = new Error(`环境配置校验失败：\n - ${result.errors.join('\n - ')}`);
    error.code = 'ENV_CONFIG_INVALID';
    throw error;
  }
  return {
    NODE_ENV: result.nodeEnv,
    PORT: Number(env.PORT || 81),
    MONGO_URI: env.MONGO_URI,
    JWT_SECRET: env.JWT_SECRET,
    JWT_EXPIRE: env.JWT_EXPIRE || '24h',
    CLIENT_KEY: env.CLIENT_KEY,
    ADMIN_KEY: env.ADMIN_KEY,
    UPLOAD_BASE: env.UPLOAD_BASE || 'http://127.0.0.1:81',
    // L94：邮件链接统一使用声明的站点源，缺省为空串交由 mailOrigin() 失败关闭。
    FRONTEND_URL: env.FRONTEND_URL || '',
    ADMIN_URL: env.ADMIN_URL || '',
  };
}

module.exports = { loadEnv, validate, REQUIRED_KEYS, ALLOWED_NODE_ENVS };
