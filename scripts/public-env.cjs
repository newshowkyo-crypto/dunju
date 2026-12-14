'use strict';

/**
 * 前端公开变量边界（L02）。
 *
 * NEXT_PUBLIC_* 会被内联进浏览器包，因此只允许本文件列出的、已确认的公开变量。
 * next.config.js 在构建/启动时调用 assertAllowedPublicVars()，出现未确认变量直接失败。
 * 生产环境的本机地址与占位值规则由完整校验函数提供，供部署前检查与测试复用。
 */

const ALLOWED_PUBLIC_VARS = [
  'NEXT_PUBLIC_API_BASE',
  'NEXT_PUBLIC_CLIENT_KEY',
  'NEXT_PUBLIC_ADMIN_KEY',
  'NEXT_PUBLIC_ADMIN_SAME_ORIGIN',
  'NEXT_PUBLIC_H5_SAME_ORIGIN',
  'NEXT_PUBLIC_SITE_URL',
  'NEXT_PUBLIC_GPT_REWARDED_AD_UNIT',
  // L41：正式商店下载链接（mobile.js 消费）；未配置时按钮整体不渲染
  'NEXT_PUBLIC_APP_STORE_URL',
  'NEXT_PUBLIC_GOOGLE_PLAY_URL',
];

const PRIVATE_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);
const PLACEHOLDER_PATTERN =
  /^(example|changeme|change[-_]?me|secret|password|123456|test|todo|placeholder|your[_-].*|<.*>)$/i;

function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (PRIVATE_HOSTS.has(host)) return true;
  if (/^127\./.test(host)) return true;
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  return false;
}

function validatePublicEnv(env = process.env) {
  const errors = [];

  for (const key of Object.keys(env)) {
    if (key.startsWith('NEXT_PUBLIC_') && !ALLOWED_PUBLIC_VARS.includes(key)) {
      errors.push(`未确认的公开变量 ${key}；只允许 ${ALLOWED_PUBLIC_VARS.join('、')}`);
    }
  }

  const base = env.NEXT_PUBLIC_API_BASE;
  if (base && env.NODE_ENV === 'production') {
    let url;
    try {
      url = new URL(base);
    } catch {
      errors.push(`生产环境 NEXT_PUBLIC_API_BASE 不是合法 URL：${base}`);
    }
    if (url) {
      if (url.protocol !== 'https:') errors.push('生产环境 NEXT_PUBLIC_API_BASE 必须使用 HTTPS');
      if (isPrivateHost(url.hostname)) errors.push('生产环境 NEXT_PUBLIC_API_BASE 不得为本机或私网地址');
    }
  }

  // L41：下载链接一旦配置必须是合法 http(s) URL（空 = 功能关闭，允许）
  for (const key of ['NEXT_PUBLIC_APP_STORE_URL', 'NEXT_PUBLIC_GOOGLE_PLAY_URL']) {
    const value = String(env[key] || '').trim();
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        errors.push(`${key} 仅允许 http/https URL`);
      }
    } catch {
      errors.push(`${key} 不是合法 URL：${value}`);
    }
  }

  for (const key of ['NEXT_PUBLIC_CLIENT_KEY', 'NEXT_PUBLIC_ADMIN_KEY']) {
    const value = String(env[key] || '').trim();
    if (value && PLACEHOLDER_PATTERN.test(value)) {
      errors.push(`${key} 不得使用占位/示例值`);
    }
  }

  return { ok: errors.length === 0, errors };
}

// 仅校验变量名白名单；供 next.config.js 在构建期调用（构建期的生产 URL 规则由部署前检查负责）。
function assertAllowedPublicVarNames(env = process.env) {
  const unknown = Object.keys(env).filter(
    (key) => key.startsWith('NEXT_PUBLIC_') && !ALLOWED_PUBLIC_VARS.includes(key)
  );
  if (unknown.length) {
    throw new Error(
      `公开变量校验失败：未确认的公开变量 ${unknown.join('、')}；只允许 ${ALLOWED_PUBLIC_VARS.join('、')}`
    );
  }
  return { ok: true, errors: [] };
}

function assertAllowedPublicVars(env = process.env) {
  const result = validatePublicEnv(env);
  if (!result.ok) {
    throw new Error(`公开变量校验失败：\n - ${result.errors.join('\n - ')}`);
  }
  return result;
}

module.exports = {
  ALLOWED_PUBLIC_VARS,
  validatePublicEnv,
  assertAllowedPublicVarNames,
  assertAllowedPublicVars,
};

if (require.main === module) {
  try {
    assertAllowedPublicVars();
    console.log(`公开变量校验通过：${ALLOWED_PUBLIC_VARS.join('、')}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
