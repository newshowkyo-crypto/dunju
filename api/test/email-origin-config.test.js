'use strict';

/**
 * L94 邮件站点源与部署配置回归。
 *
 * 覆盖：
 * - readOrigins/normalizeOrigin：只取 http(s) origin，丢弃 path/query，非法返回 null；
 * - validateDeploymentOrigins：生产与 public/public-staging 强制显式 HTTPS 公网地址，本地不阻断；
 * - mailOrigin：缺失站点源或公开投递使用 HTTP 时失败关闭（绝不回退 API/本机）；
 * - assertLinkAudience：跨域或非法链接在写入 outbox 前拒绝；
 * - sendEmail：未配置站点源直接抛错，不落任何 outbox。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeOrigin,
  readOrigins,
  validateDeploymentOrigins,
  requiresPublicMailOrigins,
  mailOrigin,
  assertLinkAudience,
} = require('../lib/site-urls');
const { sendEmail } = require('../lib/mailer');

const HTTPS_SITE = { FRONTEND_URL: 'https://app.example.com', ADMIN_URL: 'https://admin.example.com' };
const LOCAL_SITE = { FRONTEND_URL: 'http://127.0.0.1:82', ADMIN_URL: 'http://127.0.0.1:83' };

test('normalizeOrigin 只保留 http(s) origin 并丢弃路径', () => {
  assert.equal(normalizeOrigin('https://app.example.com/path?q=1#h'), 'https://app.example.com');
  assert.equal(normalizeOrigin('http://127.0.0.1:82'), 'http://127.0.0.1:82');
  assert.equal(normalizeOrigin('ftp://app.example.com'), null);
  assert.equal(normalizeOrigin('not a url'), null);
  assert.equal(normalizeOrigin(''), null);
});

test('readOrigins 归一站点源与凭证投影的 API 地址', () => {
  const origins = readOrigins({
    FRONTEND_URL: 'https://app.example.com/x',
    ADMIN_URL: 'bad',
    API_PUBLIC_URL: 'https://api.example.com/base?x=1',
  });
  assert.deepEqual(origins, {
    frontend: 'https://app.example.com',
    admin: null,
    api: 'https://api.example.com',
  });
  assert.equal(readOrigins({}).api, null, '未投影 API 地址时应为 null');
});

test('validateDeploymentOrigins：本地开发不要求站点源', () => {
  assert.deepEqual(validateDeploymentOrigins({ NODE_ENV: 'development' }), []);
  assert.deepEqual(validateDeploymentOrigins({ NODE_ENV: 'test', APP_DEPLOYMENT: 'local' }), []);
});

test('validateDeploymentOrigins：生产缺配置逐项报错', () => {
  const errors = validateDeploymentOrigins({
    NODE_ENV: 'production',
    JWT_SECRET: 'x',
    UPLOAD_BASE: 'https://cdn.example.com',
  });
  assert.ok(errors.some((item) => item.includes('FRONTEND_URL')));
  assert.ok(errors.some((item) => item.includes('ADMIN_URL')));
});

test('validateDeploymentOrigins：公开预发布同样强制，且拒绝 HTTP/私网', () => {
  const http = validateDeploymentOrigins({ NODE_ENV: 'test', APP_DEPLOYMENT: 'public-staging', ...HTTPS_SITE });
  assert.deepEqual(http, []);

  const insecure = validateDeploymentOrigins({ NODE_ENV: 'test', APP_DEPLOYMENT: 'public', ...LOCAL_SITE });
  assert.ok(insecure.some((item) => item.includes('FRONTEND_URL') && item.includes('HTTPS')));
  assert.ok(insecure.some((item) => item.includes('ADMIN_URL') && item.includes('HTTPS')));

  const privateHost = validateDeploymentOrigins({
    NODE_ENV: 'production',
    FRONTEND_URL: 'https://127.0.0.1:82',
    ADMIN_URL: 'https://10.0.0.5',
  });
  assert.ok(privateHost.some((item) => item.includes('本机或私网')));
});

test('mailOrigin：缺失站点源失败关闭，不回退本机/API', () => {
  assert.throws(() => mailOrigin('client', {}), (err) => err.code === 'SITE_ORIGIN_NOT_CONFIGURED');
  assert.throws(
    () => mailOrigin('admin', { FRONTEND_URL: 'https://app.example.com' }),
    (err) => err.code === 'SITE_ORIGIN_NOT_CONFIGURED' && /ADMIN_URL/.test(err.message)
  );
  assert.equal(mailOrigin('client', LOCAL_SITE), 'http://127.0.0.1:82');
  assert.equal(mailOrigin('admin', LOCAL_SITE), 'http://127.0.0.1:83');
});

test('mailOrigin：正式发信（SMTP 或公开部署）拒绝 HTTP', () => {
  assert.equal(
    requiresPublicMailOrigins({ SMTP_URL: 'smtp://user:pass@smtp.example.com', NODE_ENV: 'development' }),
    true
  );
  assert.throws(
    () => mailOrigin('client', { NODE_ENV: 'test', SMTP_URL: 'smtp://smtp.example.com', ...LOCAL_SITE }),
    (err) => err.code === 'SITE_ORIGIN_INSECURE'
  );
  assert.throws(
    () => mailOrigin('admin', { APP_DEPLOYMENT: 'public', ...LOCAL_SITE }),
    (err) => err.code === 'SITE_ORIGIN_INSECURE'
  );
  // 已配置 SMTP 但站点为 HTTPS 公网时放行。
  assert.equal(
    mailOrigin('client', { NODE_ENV: 'development', SMTP_URL: 'smtp://smtp.example.com', ...HTTPS_SITE }),
    'https://app.example.com'
  );
});

test('assertLinkAudience：只接受对应站点源内的链接', () => {
  assert.doesNotThrow(() =>
    assertLinkAudience('https://app.example.com/verify-email?token=abc', 'client', HTTPS_SITE)
  );
  assert.throws(
    () => assertLinkAudience('https://evil.example.com/verify-email?token=abc', 'client', HTTPS_SITE),
    (err) => err.code === 'SITE_ORIGIN_LINK_MISMATCH'
  );
  assert.throws(
    () => assertLinkAudience('https://admin.example.com/reset-password?token=abc', 'client', HTTPS_SITE),
    (err) => err.code === 'SITE_ORIGIN_LINK_MISMATCH'
  );
  assert.throws(
    () => assertLinkAudience('::not-a-url', 'client', HTTPS_SITE),
    (err) => err.code === 'SITE_ORIGIN_LINK_INVALID'
  );
});

test('sendEmail：站点源缺失时在落库前抛错', async () => {
  const snapshot = { ...process.env };
  try {
    delete process.env.FRONTEND_URL;
    delete process.env.ADMIN_URL;
    await assert.rejects(
      sendEmail({ to: 'a@example.com', subject: 's', purpose: 'verify', link: 'http://127.0.0.1:81/verify-email?token=x' }),
      (err) => err.code === 'SITE_ORIGIN_NOT_CONFIGURED'
    );
  } finally {
    for (const key of ['FRONTEND_URL', 'ADMIN_URL']) {
      if (snapshot[key] === undefined) delete process.env[key];
      else process.env[key] = snapshot[key];
    }
  }
});
