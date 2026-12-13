'use strict';

/**
 * 数据库操作守卫（L04）。
 *
 * - classifyDatabaseName：按库名判定 production / preproduction / demo / development / unknown；
 * - guardSeed：演示重建（清空+导入）只允许显式允许的独立演示库，生产恒拒绝；
 * - guardDestructiveReset：任意破坏性重置的通用前置校验。
 */

// 「裸名」生产库：不带 demo/smoke/dev/test/staging 等限定词的单/双段名称视为生产。
// 例：lumedrama、lume、app、production。
const BARE_PRODUCTION_PATTERN = /^[a-z][a-z0-9_-]{1,47}$/i;
const SAFE_QUALIFIERS = /(demo|smoke|test|sample|example|fixture|dev|development|local|preprod|pre-prod|staging|stage|qa|uat)/i;
const PRODUCTION_PATTERN = /(^|[_\-.])(prod|production)($|[_\-.])/i;
const PREPROD_PATTERN = /(^|[_\-.])(preprod|pre-prod|staging|stage)($|[_\-.])/i;
const DEMO_PATTERN = /(^|[_\-.])(demo|smoke|test|sample|example|fixture)($|[_\-.])/i;
const DEV_PATTERN = /(^|[_\-.])(dev|development|local)($|[_\-.])/i;

function databaseNameFromUri(uri) {
  if (!uri) return '';
  try {
    const url = new URL(uri);
    return decodeURIComponent(url.pathname.replace(/^\/+|\/+$/g, ''));
  } catch {
    const m = String(uri).match(/\/([^/?]+)(?:\?|$)/);
    return m ? m[1] : '';
  }
}

function classifyDatabaseName(name) {
  const value = String(name || '').trim().toLowerCase();
  if (!value) return 'unknown';
  if (PRODUCTION_PATTERN.test(value)) return 'production';
  // 未被任何安全限定词修饰的裸名按生产处理（默认拒绝优先）。
  if (BARE_PRODUCTION_PATTERN.test(value) && !SAFE_QUALIFIERS.test(value)) {
    return 'production';
  }
  if (PREPROD_PATTERN.test(value)) return 'preproduction';
  if (DEMO_PATTERN.test(value)) return 'demo';
  if (DEV_PATTERN.test(value)) return 'development';
  if (/^[a-z0-9_\-.]+$/.test(value)) return 'unknown';
  return 'unknown';
}

// 只接受精确的 "true"（大小写不敏感），避免 "1/yes/on" 等弱确认误放行破坏性操作。
function envFlag(value) {
  return typeof value === 'string' && value.trim().toLowerCase() === 'true';
}

function guardSeed({ nodeEnv = process.env.NODE_ENV, mongoUri = process.env.MONGO_URI } = {}) {
  const env = String(nodeEnv || 'development').trim();
  const classification = classifyDatabaseName(databaseNameFromUri(mongoUri));
  const reasons = [];

  // 生产 NODE_ENV 永不放行重建，无论库名看起来多像演示库（防「生产连到演示库」混用）。
  let allowed = env !== 'production';
  if (env === 'production') {
    reasons.push('NODE_ENV=production 永不执行演示重建');
  }
  if (classification === 'production') {
    allowed = false;
    reasons.push(`生产目标拒绝运行演示重建（库名分类=${classification}）`);
  } else if (classification === 'preproduction') {
    // 预发布重建需同时满足：非生产环境 + 显式开关。
    if (env === 'production') {
      allowed = false;
      reasons.push('NODE_ENV=production 不得对预发布库执行演示重建');
    }
    if (!envFlag(process.env.SEED_ALLOW_REBUILD)) {
      allowed = false;
      reasons.push('缺少 SEED_ALLOW_REBUILD=true 显式许可');
    }
    if (envFlag(process.env.SEED_ALLOW_REBUILD) && env !== 'production' && !envFlag(process.env.SEED_ALLOW_NON_DEMO_RESET)) {
      allowed = false;
      reasons.push('预发布重建还需 SEED_ALLOW_NON_DEMO_RESET=true');
    }
  } else if (classification === 'demo' || classification === 'development') {
    if (!envFlag(process.env.SEED_ALLOW_REBUILD)) {
      allowed = false;
      reasons.push('缺少 SEED_ALLOW_REBUILD=true 显式许可');
    }
  } else {
    allowed = false;
    reasons.push(`无法识别的数据库分类（库名=${databaseNameFromUri(mongoUri) || '(空)'}），拒绝重建`);
  }

  if (allowed) reasons.push(`已放行：分类=${classification}，env=${env}`);
  return { allowed, classification, reasons };
}

function guardDestructiveReset({ mongoUri = process.env.MONGO_URI, requireExplicitConfirmation = true } = {}) {
  const decision = guardSeed({ mongoUri });
  if (requireExplicitConfirmation && !envFlag(process.env.ALLOW_DESTRUCTIVE_RESET)) {
    decision.allowed = false;
    decision.reasons.push('缺少 ALLOW_DESTRUCTIVE_RESET=true 显式确认');
  }
  return decision;
}

module.exports = {
  classifyDatabaseName,
  databaseNameFromUri,
  guardSeed,
  guardDestructiveReset,
  PRODUCTION_PATTERN,
  PREPROD_PATTERN,
  DEMO_PATTERN,
  DEV_PATTERN,
};
