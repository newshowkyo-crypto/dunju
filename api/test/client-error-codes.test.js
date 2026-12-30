'use strict';

/**
 * L35 客户端 API 稳定错误码回归。
 *
 * 单元层：CODES 枚举、sendClientError 输出形状。
 * 集成层（真实隔离库 lumedrama_l35_codes）：认证/账户删除/数据请求/邀请/结算下单与
 *         支付状态查询的失败响应必须携带已知 code；所有 status:false 响应不得缺 code。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('./helpers/test-db');
const bcrypt = require('bcryptjs');

const { CODES, isKnownCode, sendClientError } = require('../lib/client-errors');

// ===== 单元层 =====

test('单元：错误码枚举稳定且可判定', () => {
  assert.ok(Object.keys(CODES).length >= 20);
  assert.equal(CODES.INVALID_CREDENTIALS, 'INVALID_CREDENTIALS');
  assert.equal(isKnownCode('INVALID_CREDENTIALS'), true);
  assert.equal(isKnownCode('NOT_A_CODE'), false);
});

test('单元：sendClientError 保留 message 并补充 code 与扩展字段', () => {
  const res = {
    statusCode: 0,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  sendClientError(res, 400, CODES.INVALID_DETAILS, 'Please check', { data: { orderId: 'x' } });
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, {
    status: false,
    message: 'Please check',
    code: 'INVALID_DETAILS',
    data: { orderId: 'x' },
  });
});

// ===== 集成层 =====

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L35_API_PORT || 18135);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l35_codes');
const CLIENT_KEY = 'l35-client-key';
const PASSWORD = 'ErrorCodesPassw0rd!35';

let child = null;

async function request(method, route, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json', key: CLIENT_KEY };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

before(async () => {
  const conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
    // 空站默认关闭邀请。启用后才能区分无效邀请码与功能未开放。
    await conn.db.collection('settings').insertOne({
      loginRewardSwitch: false, referralRewardSwitch: true, referralRewardCoins: 40,
    });
    await conn.db.collection('users').insertMany([
      {
        name: 'Blocked User',
        email: 'blocked@example.test',
        password: bcrypt.hashSync(PASSWORD, 10),
        coins: 0,
        isBlocked: true,
        sessionVersion: 0,
        referralCode: 'REFBLOCKED0',
      },
      {
        name: 'Referrer',
        email: 'referrer@example.test',
        password: bcrypt.hashSync(PASSWORD, 10),
        coins: 0,
        isBlocked: false,
        sessionVersion: 0,
        referralCode: 'REFREAL001',
      },
    ]);
  } finally {
    await conn.close();
  }

  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      CLIENT_KEY,
      JWT_SECRET: 'l35-integration-secret-0123456789',
      ADMIN_KEY: 'l35-admin-key-0123456789',
      RATE_LIMIT_MAX: '100000',
      AUTH_RATE_LIMIT_MAX: '10000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api] ${chunk}`));

  const deadline = Date.now() + 30000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) { ready = true; break; }
    } catch { /* retry */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.ok(ready, `API 未在 ${PORT} 就绪`);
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

test('集成：注册/登录输入校验返回稳定错误码', async () => {
  const bad = await request('POST', '/api/client/user/loginOrSignUp', {
    body: { email: 'not-an-email', password: '' },
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.code, CODES.INVALID_DETAILS);

  const noName = await request('POST', '/api/client/user/loginOrSignUp', {
    body: { email: 'noname@example.test', password: PASSWORD },
  });
  assert.equal(noName.status, 400);
  assert.equal(noName.data.code, CODES.NAME_REQUIRED);

  const ok = await request('POST', '/api/client/user/loginOrSignUp', {
    body: { name: 'Good User', email: 'good@example.test', password: PASSWORD },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.status, true);
});

test('集成：密码错误与账号封禁返回区分错误码', async () => {
  const wrong = await request('POST', '/api/client/user/loginOrSignUp', {
    body: { email: 'good@example.test', password: 'WrongPassw0rd!35' },
  });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.data.code, CODES.INVALID_CREDENTIALS);

  const authWrong = await request('POST', '/api/client/user/authenticateOrRegister', {
    body: { email: 'good@example.test', password: 'WrongPassw0rd!35' },
  });
  assert.equal(authWrong.status, 400);
  assert.equal(authWrong.data.code, CODES.INVALID_CREDENTIALS);

  const blocked = await request('POST', '/api/client/user/loginOrSignUp', {
    body: { email: 'blocked@example.test', password: PASSWORD },
  });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.code, CODES.ACCOUNT_BLOCKED);
});

test('集成：删除确认与数据请求状态返回稳定错误码', async () => {
  const login = await request('POST', '/api/client/user/loginOrSignUp', {
    body: { name: 'Delete Me', email: 'delete-me@example.test', password: PASSWORD },
  });
  const token = login.data.data.token;

  const confirm = await request('DELETE', '/api/client/user/deleteUserAccount', {
    token,
    body: {},
  });
  assert.equal(confirm.status, 400);
  assert.equal(confirm.data.code, CODES.CONFIRM_REQUIRED);

  const badId = await request('GET', '/api/client/user/dataRequestStatus?requestId=%21%21%21');
  assert.equal(badId.status, 400);
  assert.equal(badId.data.code, CODES.INVALID_REQUEST_ID);

  const needProof = await request(
    'GET',
    '/api/client/user/dataRequestStatus?requestId=abc123&email='
  );
  assert.equal(needProof.status, 401);
  assert.equal(needProof.data.code, CODES.EMAIL_PROOF_REQUIRED);
});

test('集成：邀请码无效返回稳定错误码', async () => {
  const login = await request('POST', '/api/client/user/loginOrSignUp', {
    body: { name: 'Ref User', email: 'ref-user@example.test', password: PASSWORD },
  });
  const token = login.data.data.token;
  const bad = await request(
    'PATCH',
    '/api/client/user/validateAndApplyReferralCode?referralCode=NOPE000',
    { token }
  );
  assert.equal(bad.status, 400);
  assert.equal(bad.data.code, CODES.INVALID_REFERRAL_CODE);
});

test('集成：结算下单/支付状态失败返回稳定错误码', async () => {
  const login = await request('POST', '/api/client/user/loginOrSignUp', {
    body: { name: 'Pay User', email: 'pay-user@example.test', password: PASSWORD },
  });
  const token = login.data.data.token;

  const missingPlan = await request('POST', '/api/client/coinplan/processStripePayment', {
    token,
    body: { coinPlanId: '665fa00000000000000000aa', token: 'tok_visa', currency: 'usd' },
  });
  assert.equal(missingPlan.status, 404);
  assert.equal(missingPlan.data.code, CODES.PLAN_NOT_FOUND);

  const badOrder = await request(
    'GET',
    '/api/client/coinplan/fetchPaymentStatus?orderId=not-an-id',
    { token }
  );
  assert.equal(badOrder.status, 400);
  assert.equal(badOrder.data.code, CODES.INVALID_ORDER_ID);
});

test('集成：所有失败响应均带已知错误码（抽样汇总）', async () => {
  // 复用上面的代表性失败集合，确保没有遗漏 code 的旧分支。
  const cases = [];
  cases.push(await request('POST', '/api/client/user/loginOrSignUp', { body: {} }));
  cases.push(await request('DELETE', '/api/client/user/deleteUserAccount', {
    token: 'bad-token',
    body: {},
  }));
  for (const item of cases) {
    if (item.data && item.data.status === false) {
      assert.ok(item.data.code, `响应缺少 code：${JSON.stringify(item.data)}`);
      assert.equal(isKnownCode(item.data.code), true, `未知错误码 ${item.data.code}`);
    }
  }
});
