'use strict';

/**
 * L09 网络与请求边界回归（V09）。
 *
 * 单元层：CORS 白名单解析（开发默认/生产失败关闭）、代理信任、请求体上限、
 * 超时与限流参数校验、固定窗口限流行为、后台入口门禁、生产错误脱敏。
 * 集成层：真实服务上的 CORS 头、公共健康信息无配置泄漏、旧版 banner 路径默认关闭、
 * 认证入口限流触发 429。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('./helpers/test-db');

const {
  resolveCors,
  resolveTrustProxy,
  resolveTimeouts,
  resolveRateLimits,
  parseBodyLimit,
} = require('../config/net');
const { createRateLimiter, clearRateLimits } = require('../middlewares/rate-limit');
const { createAdminAccessGate } = require('../middlewares/admin-access');
const { createErrorHandler } = require('../middlewares/errors');

const BASE_ENV = {
  NODE_ENV: 'development',
  MONGO_URI: 'mongodb://127.0.0.1:27017/lumedrama_test_l09_net',
  JWT_SECRET: 'unit-test-secret-0123456789',
  CLIENT_KEY: 'unit-client-key',
  ADMIN_KEY: 'unit-admin-key-0123456789',
};

function env(overrides) {
  return { ...BASE_ENV, ...overrides };
}

function fakeRes() {
  const headers = {};
  const res = {
    headers,
    statusCode: 200,
    body: undefined,
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

test('CORS：开发默认放行本机 82/83，非法来源拒绝', () => {
  const cors = resolveCors(env({ NODE_ENV: 'development', CORS_ALLOW_ORIGINS: '' }));
  assert.deepEqual(cors.allowedOrigins, [
    'http://127.0.0.1:82',
    'http://localhost:82',
    'http://127.0.0.1:83',
    'http://localhost:83',
  ]);
  assert.equal(cors.isAllowedOrigin('http://127.0.0.1:83'), true);
  assert.equal(cors.isAllowedOrigin('http://evil.example'), false);
});

test('CORS：生产未配置即拒绝全部跨域（失败关闭）', () => {
  const cors = resolveCors(env({ NODE_ENV: 'production', CORS_ALLOW_ORIGINS: '' }));
  assert.deepEqual(cors.allowedOrigins, []);
  assert.equal(cors.origin, false);
  assert.equal(cors.isAllowedOrigin('http://127.0.0.1:83'), false);
});

test('CORS：生产显式白名单生效且禁止通配符/非法 origin', () => {
  const cors = resolveCors(
    env({
      NODE_ENV: 'production',
      CORS_ALLOW_ORIGINS: 'https://h5.example.com, https://admin.example.com',
    })
  );
  assert.equal(cors.isAllowedOrigin('https://admin.example.com'), true);
  assert.equal(cors.isAllowedOrigin('https://other.example.com'), false);

  assert.throws(() => resolveCors(env({ CORS_ALLOW_ORIGINS: '*' })), /通配符/);
  assert.throws(
    () => resolveCors(env({ CORS_ALLOW_ORIGINS: 'h5.example.com' })),
    /非法来源/
  );
});

test('TRUST_PROXY：默认不信任，仅接受约定取值', () => {
  assert.equal(resolveTrustProxy(env({ TRUST_PROXY: '' })), false);
  assert.equal(resolveTrustProxy(env({ TRUST_PROXY: 'loopback' })), 'loopback');
  assert.equal(resolveTrustProxy(env({ TRUST_PROXY: '2' })), 2);
  assert.throws(() => resolveTrustProxy(env({ TRUST_PROXY: '99' })), /范围/);
  assert.throws(() => resolveTrustProxy(env({ TRUST_PROXY: 'yes' })), /TRUST_PROXY/);
});

test('请求体上限与超时参数校验', () => {
  assert.equal(parseBodyLimit(undefined), '50mb');
  assert.equal(parseBodyLimit('64mb'), '64mb');
  assert.throws(() => parseBodyLimit('65mb'), /64mb/);
  assert.throws(() => parseBodyLimit('abc'), /格式/);
  assert.equal(resolveTimeouts(env({ REQUEST_TIMEOUT_MS: '5000' })).requestTimeoutMs, 5000);
  assert.throws(() => resolveTimeouts(env({ REQUEST_TIMEOUT_MS: '10' })), /范围/);
});

test('速率限制参数校验与固定窗口行为', () => {
  assert.deepEqual(resolveRateLimits(env({})), {
    windowMs: 60000,
    globalMax: 300,
    authMax: 30,
  });
  assert.throws(() => resolveRateLimits(env({ RATE_LIMIT_MAX: '0' })), /范围/);

  clearRateLimits();
  const limiter = createRateLimiter({ windowMs: 60000, max: 2, prefix: 'case' });
  const req = { ip: '127.0.0.1' };
  const first = fakeRes();
  limiter(req, first, () => {});
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers['x-ratelimit-limit'], '2');

  const second = fakeRes();
  limiter(req, second, () => {});
  assert.equal(second.statusCode, 200);
  assert.equal(second.headers['x-ratelimit-remaining'], '0');

  const third = fakeRes();
  let nextCalled = false;
  limiter(req, third, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, false);
  assert.equal(third.statusCode, 429);
  assert.deepEqual(third.body, { status: false, message: 'Too many requests' });
  assert.ok(Number(third.headers['retry-after']) >= 1);

  const other = fakeRes();
  limiter({ ip: '127.0.0.2' }, other, () => {});
  assert.equal(other.statusCode, 200);
  clearRateLimits();
});

test('后台入口门禁：空配置放行；配置后按 Host/X-Forwarded-Host 判定', () => {
  const open = createAdminAccessGate({ allowedHosts: [] });
  const passthrough = fakeRes();
  let called = false;
  open({ headers: {} }, passthrough, () => {
    called = true;
  });
  assert.equal(called, true);

  const gate = createAdminAccessGate({ allowedHosts: ['admin.example.com'] });
  const denied = fakeRes();
  gate({ headers: { host: 'evil.example.com' } }, denied, () => {});
  assert.equal(denied.statusCode, 403);

  const allowed = fakeRes();
  gate({ headers: { host: 'admin.example.com' } }, allowed, () => {});
  assert.equal(allowed.statusCode, 200);

  const forwarded = fakeRes();
  gate(
    { headers: { host: 'internal:81', 'x-forwarded-host': 'admin.example.com' } },
    forwarded,
    () => {}
  );
  assert.equal(forwarded.statusCode, 200);
});

test('错误输出：生产脱敏，开发保留细节', () => {
  const production = createErrorHandler({ production: true });
  const prodRes = fakeRes();
  production(new Error('mongo connect ECONNREFUSED 10.0.0.1'), {}, prodRes, () => {});
  assert.equal(prodRes.statusCode, 500);
  assert.deepEqual(prodRes.body, {
    status: false,
    message: 'Internal Server Error',
    code: 'INTERNAL_ERROR',
  });

  const development = createErrorHandler({ production: false });
  const devRes = fakeRes();
  development(new Error('boom-detail'), {}, devRes, () => {});
  assert.deepEqual(devRes.body, { status: false, message: 'boom-detail', code: 'INTERNAL_ERROR' });
});

// ===== 集成层：真实服务（隔离库 + 独立端口）=====

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L09_API_PORT || 18109);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l09_net');
const JWT_SECRET = 'integration-jwt-secret-0123456789';
const ADMIN_KEY = 'integration-admin-key-0123456789';
let child = null;

before(async () => {
  const conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }
  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      NODE_ENV: 'test',
      CLIENT_KEY: 'l09-client-key',
      ADMIN_KEY,
      JWT_SECRET,
      // 收紧认证入口限流以便在一个窗口内观测 429
      AUTH_RATE_LIMIT_MAX: '2',
      RATE_LIMIT_MAX: '500',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api] ${chunk}`));

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) break;
    } catch {
      /* retry */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
});

after(async () => {
  if (child && child.exitCode === null && !child.killed) {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  const conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }
});

test('集成：CORS 白名单来源回显 ACAO，非白名单无该头', async () => {
  const allowed = await fetch(`${BASE}/api/health`, {
    headers: { Origin: 'http://127.0.0.1:83' },
  });
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://127.0.0.1:83');

  const denied = await fetch(`${BASE}/api/health`, {
    headers: { Origin: 'http://evil.example' },
  });
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
});

test('集成：公共健康/就绪信息不含配置', async () => {
  for (const route of ['/api/health', '/api/ready']) {
    const res = await fetch(`${BASE}${route}`);
    const text = await res.text();
    assert.ok(!text.includes(MONGO_URI), `${route} 泄漏 MONGO_URI`);
    assert.ok(!text.includes(JWT_SECRET), `${route} 泄漏 JWT_SECRET`);
    assert.ok(!text.includes(ADMIN_KEY), `${route} 泄漏 ADMIN_KEY`);
    const body = JSON.parse(text);
    assert.deepEqual(Object.keys(body).sort(), ['message', 'status', 'time']);
  }
});

test('集成：旧版 banner 直挂路径默认关闭（404 而非进入后台路由）', async () => {
  const res = await fetch(`${BASE}/banner/getBanner`);
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.message, 'Route not found');
});

test('集成：认证入口限流在阈值后返回 429 与 Retry-After', async () => {
  const payload = JSON.stringify({ email: 'nobody@example.test', password: 'wrong-password' });
  const headers = { 'Content-Type': 'application/json', key: ADMIN_KEY };
  const results = [];
  for (let i = 0; i < 3; i += 1) {
    const res = await fetch(`${BASE}/api/admin/admin/login`, {
      method: 'POST',
      headers,
      body: payload,
    });
    results.push(res);
  }
  assert.equal(results[0].status, 200);
  assert.equal(results[1].status, 200);
  assert.equal(results[2].status, 429);
  assert.match(await results[2].text(), /Too many requests/);
  assert.ok(Number(results[2].headers.get('retry-after')) >= 1);
});
