'use strict';

/**
 * L95 邮件凭证页的 HTTP 与日志保护契约。
 *
 * - H5 verify/reset 与后台 reset 必须输出 Cache-Control: no-store、
 *   Referrer-Policy: no-referrer、X-Robots-Tag: noindex, nofollow；
 * - 默认语言（无前缀）与标准标签/旧别名前缀使用同一份 source 清单与响应头常量；
 * - 归因停用（lib/analytics.js）与 next.config 安全头共用 locale.js 的凭证页识别；
 * - 应用/测试日志不得携带 token 等查询字段（统一脱敏）。
 *
 * 运行：node --test "tests/config/*.test.cjs"
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const locale = require('../../frontend/lib/locale.js');

function loadConfig(rel) {
  // next.config 构建期会校验 NEXT_PUBLIC_*；测试进程只允许名单内变量，先剥离再还原
  const saved = {};
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('NEXT_PUBLIC_')) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  }
  try {
    return require(rel);
  } finally {
    Object.assign(process.env, saved);
  }
}

test('L95 凭证页路径识别：默认语言、标准标签、旧别名与近似路径', () => {
  for (const p of ['/verify-email', '/reset-password', '/zh-CN/verify-email', '/de-DE/reset-password', '/zht/verify-email', '/zh-tw/reset-password']) {
    assert.equal(locale.isCredentialPathname(p), true, `${p} 应识别为凭证页`);
  }
  for (const p of ['/', '/login', '/verify-emailx', '/reset-password-x', '/account/verify-email']) {
    assert.equal(locale.isCredentialPathname(p), false, `${p} 不应识别为凭证页`);
  }
});

test('L95 H5 headers 覆盖全部凭证来源且带齐三项安全头', async () => {
  const config = loadConfig('../../frontend/next.config.js');
  const entries = await config.headers();
  const sources = locale.getCredentialHeaderSources();
  for (const source of sources) {
    const entry = entries.find((item) => item.source === source);
    assert.ok(entry, `缺少 headers source ${source}`);
    for (const header of locale.CREDENTIAL_SECURITY_HEADERS) {
      assert.ok(
        entry.headers.some((h) => h.key === header.key && h.value === header.value),
        `${source} 缺少 ${header.key}: ${header.value}`
      );
    }
  }
  assert.equal(entries.length, sources.length, '不应给非凭证路径加安全头');
});

test('L95 后台 headers 只保护 reset-password', async () => {
  const config = loadConfig('../../admin/next.config.js');
  const entries = await config.headers();
  const sources = entries.map((item) => item.source);
  assert.deepEqual(sources, ['/reset-password']);
  for (const header of locale.CREDENTIAL_SECURITY_HEADERS) {
    assert.ok(
      entries[0].headers.some((h) => h.key === header.key && h.value === header.value),
      `后台 reset 缺少 ${header.key}`
    );
  }
});

test('L95 归因停用与安全头共用同一套凭证页口径', () => {
  const analytics = read('frontend/lib/analytics.js');
  assert.match(analytics, /import locale from '\.\/locale'/);
  assert.match(analytics, /locale\.isCredentialPathname\(window\.location\.pathname\)/);
  assert.doesNotMatch(analytics, /const CREDENTIAL_PATHS/, '凭证页清单必须只在 locale.js 维护');
});

test('L95 日志脱敏：token/password/authorization/cookie 形态一律 REDACTED', () => {
  const { redact } = require('../../api/lib/logger.js');
  assert.equal(redact('verify?token=abc123'), 'verify?token=[REDACTED]');
  assert.equal(redact('password: hunter2'), 'password=[REDACTED]');
  assert.deepEqual(redact({ token: 'abc', nested: { authorization: 'Bearer x' } }), {
    token: '[REDACTED]',
    nested: { authorization: '[REDACTED]' },
  });

  // 错误中间件只记方法/路径/状态码，不记 query 与请求体
  const errors = read('api/middlewares/errors.js');
  assert.doesNotMatch(errors, /req\.query/);
  assert.doesNotMatch(errors, /req\.body/);

  // 凭证相关路由的日志调用不得把 token 作为字段名带出
  for (const rel of ['api/routes/client/user.js', 'api/routes/admin.js']) {
    const src = read(rel);
    assert.doesNotMatch(src, /logger\.\w+\([^;\n]*token\s*[:}]/, `${rel} 日志字段不得携带 token`);
  }

  // e2e harness 归档前统一脱敏
  const { sanitize } = require('../../tests/e2e/harness.cjs');
  assert.equal(sanitize('token=abc123'), 'token=<redacted>');
  assert.deepEqual(sanitize({ secret: 'x' }), { secret: '<redacted>' });
});
