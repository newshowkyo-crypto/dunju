'use strict';

/**
 * L01 API 冒烟（V01）——可重跑、隔离数据库。
 *
 * 运行：npm --prefix api test   （或 node --test api/test/）
 * 环境变量：
 *   SMOKE_API_PORT    默认 18101
 *   SMOKE_MONGO_URI   默认 mongodb://127.0.0.1:27017/lumedrama_smoke_l01
 *   SMOKE_CLIENT_KEY / SMOKE_ADMIN_KEY / SMOKE_JWT_SECRET  合成测试值
 *
 * 每轮开始前整库 drop，结束后再次 drop；合成账号见 test/fixtures/synthetic-account.json。
 * 不使用任何真实凭据、真实商户或生产库。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const mongoose = require('mongoose');
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.SMOKE_API_PORT || 18101);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_smoke_l01', 'SMOKE_MONGO_URI');
const CLIENT_KEY = process.env.SMOKE_CLIENT_KEY || 'smoke-client-key';
const ADMIN_KEY = process.env.SMOKE_ADMIN_KEY || 'smoke-admin-key';
const JWT_SECRET = process.env.SMOKE_JWT_SECRET || 'smoke-jwt-secret';
const ACCOUNT = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic-account.json'), 'utf8')
);

let child = null;

async function dropDatabase() {
  const conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }
}

async function waitForReady(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no attempt';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`API 未在 ${timeoutMs}ms 内就绪：${last}`);
}

function requestHeaders(extra = {}) {
  return { 'Content-Type': 'application/json', key: CLIENT_KEY, ...extra };
}

async function apiFetch(method, requestPath, body, extraHeaders) {
  const res = await fetch(`${BASE}${requestPath}`, {
    method,
    headers: requestHeaders(extraHeaders),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

before(async () => {
  await dropDatabase();
  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      CLIENT_KEY,
      ADMIN_KEY,
      JWT_SECRET,
      JWT_EXPIRE: '1h',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api] ${chunk}`));
  await waitForReady();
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
  await dropDatabase();
});

test('健康检查返回运行状态', async () => {
  const res = await fetch(`${BASE}/api/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, true);
  assert.match(body.message, /running/i);
});

test('缺少或错误客户端 key 的公开读接口被拒绝', async () => {
  const missing = await fetch(`${BASE}/api/client/category/listCategory`);
  assert.equal(missing.status, 401);
  assert.match((await missing.json()).message, /Invalid key/i);

  const wrong = await fetch(`${BASE}/api/client/category/listCategory`, {
    headers: { key: 'wrong-key' },
  });
  assert.equal(wrong.status, 401);
});

test('公开分类列表在有效 key 下可达且连接数据库', async () => {
  const { status, json } = await apiFetch('GET', '/api/client/category/listCategory');
  assert.equal(status, 200);
  assert.equal(json.status, true);
  assert.ok(Array.isArray(json.data));
});

test('合成账号可注册并重复登录（幂等重跑）', async () => {
  const payload = {
    name: ACCOUNT.name,
    email: ACCOUNT.email,
    password: ACCOUNT.password,
  };
  const first = await apiFetch('POST', '/api/client/user/loginOrSignUp', payload);
  assert.equal(first.status, 200);
  assert.equal(first.json.status, true);
  assert.equal(first.json.message, 'Registered successfully');
  const token = first.json.data.token;
  assert.ok(typeof token === 'string' && token.length > 20);
  assert.equal(first.json.data.user.email, ACCOUNT.email);
  assert.equal(first.json.data.user.name, ACCOUNT.name);

  const second = await apiFetch('POST', '/api/client/user/loginOrSignUp', payload);
  assert.equal(second.status, 200);
  assert.equal(second.json.status, true);
  assert.equal(second.json.message, 'Login successful');
  assert.equal(second.json.data.user.email, ACCOUNT.email);
});

test('本人资料读取使用会话身份', async () => {
  const login = await apiFetch('POST', '/api/client/user/loginOrSignUp', {
    name: ACCOUNT.name,
    email: ACCOUNT.email,
    password: ACCOUNT.password,
  });
  const token = login.json.data.token;
  const profile = await apiFetch(
    'GET',
    `/api/client/user/fetchProfile?userId=${login.json.data.user._id}`,
    undefined,
    { Authorization: `Bearer ${token}` }
  );
  assert.equal(profile.status, 200);
  assert.equal(profile.json.status, true);
  assert.equal(profile.json.data.email, ACCOUNT.email);
});

test('未知客户端路由返回 404 合约', async () => {
  const { status, json } = await apiFetch('GET', '/api/client/__smoke_missing__');
  assert.equal(status, 404);
  assert.equal(json.status, false);
});
