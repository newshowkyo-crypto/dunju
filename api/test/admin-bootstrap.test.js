'use strict';

/**
 * L12 受控引导首个管理员回归（V12）。
 *
 * 单元层：口令策略。
 * 集成层（开发/测试服务器）：空库窗口可用但强制安全口令；唯一账号；重复创建拒绝。
 * 集成层（生产服务器）：空库 HTTP 注册与状态探测全部关闭；只能由带外令牌的
 *   scripts/bootstrap-admin.js 创建首个管理员；重复执行安全退出且不覆盖既有账号。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('./helpers/test-db');

const { validateAdminPassword } = require('../lib/password-policy');

const API_DIR = path.resolve(__dirname, '..');
const BASE_KEYS = {
  CLIENT_KEY: 'l12-client-key',
  JWT_SECRET: 'l12-jwt-secret-0123456789',
};
const STRONG_PASSWORD = 'L12-Strong-Passw0rd!';

function runScript(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(API_DIR, 'scripts', 'bootstrap-admin.js'), ...args], {
      cwd: API_DIR,
      // P1：生产脚本同样受凭证中心主密钥契约约束，测试注入合成值。
      env: {
        ...process.env,
        CREDENTIAL_MASTER_KEY: 'l12-credential-master-0123456789abcdef',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

async function startServer({ port, mongoUri, nodeEnv, extraEnv = {} }) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      MONGO_URI: mongoUri,
      NODE_ENV: nodeEnv,
      // L94：生产/测试启动都需显式站点源；公开部署要求 HTTPS 公网地址。
      FRONTEND_URL: 'https://app.example.com',
      ADMIN_URL: 'https://admin.example.com',
      ADMIN_KEY: 'l12-admin-key-0123456789',
      // P1：生产启动要求凭证中心主密钥；测试注入合成值。
      CREDENTIAL_MASTER_KEY: 'l12-credential-master-0123456789abcdef',
      ...BASE_KEYS,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api:${port}] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api:${port}] ${chunk}`));

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      /* retry */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.ok(ready, `API 未在 30s 内就绪（端口 ${port}）`);
  return { child, base };
}

async function stopServer(child) {
  if (child && child.exitCode === null && !child.killed) {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}

test('口令策略：弱口令拒绝，强口令通过', () => {
  assert.equal(validateAdminPassword('short1').ok, false);
  assert.equal(validateAdminPassword('alllettersandlong').ok, false);
  assert.equal(validateAdminPassword('NoDigitsHere!!').ok, false);
  assert.equal(validateAdminPassword('has space 12345').ok, false);
  assert.equal(validateAdminPassword(STRONG_PASSWORD).ok, true);
});

// ===== 开发/测试环境：空库窗口保留，但强制安全口令与唯一账号 =====

const DEV_MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l12_dev_admin');
let devServer = null;

before(async () => {
  const conn = await createTestConnection(DEV_MONGO_URI);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }
  devServer = await startServer({
    port: 18111,
    mongoUri: DEV_MONGO_URI,
    nodeEnv: 'test',
  });
});

after(async () => {
  if (devServer) await stopServer(devServer.child);
  await stopServer(prodServer ? prodServer.child : null);
  const conn = await createTestConnection(DEV_MONGO_URI);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }
  const prodConn = await createTestConnection(PROD_MONGO_URI);
  try {
    await dropGuarded(prodConn);
  } finally {
    await prodConn.close();
  }
});

test('开发：空库可创建首个管理员，弱口令被拒', async () => {
  const probe = await fetch(`${devServer.base}/api/admin/login/fetchLoginOrNot`);
  const probeBody = await probe.json();
  assert.equal(probeBody.data.login, false);

  const weak = await fetch(`${devServer.base}/api/admin/admin/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Weak', email: 'weak@example.test', password: '123456' }),
  });
  const weakBody = await weak.json();
  assert.equal(weakBody.status, false);
  assert.match(weakBody.message, /长度|字母|数字/);

  const ok = await fetch(`${devServer.base}/api/admin/admin/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Dev Admin', email: 'dev-admin@example.test', password: STRONG_PASSWORD }),
  });
  const okBody = await ok.json();
  assert.equal(okBody.status, true);
  assert.equal(okBody.admin.password, '');
  assert.equal(okBody.admin.email, 'dev-admin@example.test');

  const duplicate = await fetch(`${devServer.base}/api/admin/admin/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Dup', email: 'dup@example.test', password: STRONG_PASSWORD }),
  });
  assert.equal(duplicate.status, 403);
  const dupBody = await duplicate.json();
  assert.equal(dupBody.status, false);
});

// ===== 生产环境：HTTP 路径全部关闭，仅带外脚本可引导 =====

const PROD_MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_prodsim_admin');
let prodServer = null;

test('生产：空库不泄露、HTTP 注册被拒', async () => {
  const conn = await createTestConnection(PROD_MONGO_URI);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }

  prodServer = await startServer({
    port: 18112,
    mongoUri: PROD_MONGO_URI,
    nodeEnv: 'production',
    extraEnv: { UPLOAD_BASE: 'https://uploads.example.test' },
  });

  const probe = await fetch(`${prodServer.base}/api/admin/login/fetchLoginOrNot`);
  const probeBody = await probe.json();
  assert.equal(probeBody.data.login, true, '空库状态不得对外披露');

  const create = await fetch(`${prodServer.base}/api/admin/admin/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Sneaky', email: 'sneaky@example.test', password: STRONG_PASSWORD }),
  });
  assert.equal(create.status, 403);
  const createBody = await create.json();
  assert.match(createBody.message, /受控引导脚本/);
});

test('生产：无带外令牌时脚本失败关闭', async () => {
  const result = await runScript([], {
    NODE_ENV: 'production',
    MONGO_URI: PROD_MONGO_URI,
    ADMIN_INITIAL_EMAIL: 'ops@example.test',
    ADMIN_INITIAL_PASSWORD: STRONG_PASSWORD,
  });
  assert.notEqual(result.code, 0);
  assert.match(`${result.stdout}${result.stderr}`, /ADMIN_BOOTSTRAP_TOKEN/);
});

test('生产：带外令牌引导成功、重复执行安全退出且不覆盖既有账号', async () => {
  const first = await runScript(
    ['--token', 'out-of-band-l12-token'],
    {
      NODE_ENV: 'production',
      MONGO_URI: PROD_MONGO_URI,
      ADMIN_BOOTSTRAP_TOKEN: 'out-of-band-l12-token',
      ADMIN_INITIAL_EMAIL: 'ops@example.test',
      ADMIN_INITIAL_NAME: 'Ops Admin',
      ADMIN_INITIAL_PASSWORD: STRONG_PASSWORD,
    }
  );
  assert.equal(first.code, 0, `${first.stdout}${first.stderr}`);
  assert.match(first.stdout, /首个管理员已创建/);
  assert.ok(!`${first.stdout}${first.stderr}`.includes(STRONG_PASSWORD), '输出不得包含口令明文');

  const again = await runScript(
    ['--token', 'out-of-band-l12-token'],
    {
      NODE_ENV: 'production',
      MONGO_URI: PROD_MONGO_URI,
      ADMIN_BOOTSTRAP_TOKEN: 'out-of-band-l12-token',
      ADMIN_INITIAL_EMAIL: 'other@example.test',
      ADMIN_INITIAL_PASSWORD: 'Another-Strong-Passw0rd!',
    }
  );
  assert.equal(again.code, 0);
  assert.match(again.stdout, /忽略本次引导/);

  const conn = await createTestConnection(PROD_MONGO_URI);
  try {
    const admins = await conn.db.collection('admins').find({}).toArray();
    assert.equal(admins.length, 1, '重复引导不得创建第二个管理员');
    assert.equal(admins[0].email, 'ops@example.test', '重复引导不得覆盖既有账号');
    assert.equal(admins[0].name, 'Ops Admin');
  } finally {
    await conn.close();
  }

  // 受控创建的管理员可以正常登录（生产路径未受影响）
  const login = await fetch(`${prodServer.base}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: 'l12-admin-key-0123456789' },
    body: JSON.stringify({ email: 'ops@example.test', password: STRONG_PASSWORD }),
  });
  const loginBody = await login.json();
  assert.equal(login.status, 200);
  assert.equal(loginBody.status, true);
  assert.ok(typeof loginBody.token === 'string' && loginBody.token.length > 20);

  // 演示库默认账号不得出现在受控生产库
  const demoLogin = await fetch(`${prodServer.base}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: 'l12-admin-key-0123456789' },
    body: JSON.stringify({ email: 'admin', password: '123456' }),
  });
  const demoBody = await demoLogin.json();
  assert.equal(demoBody.status, false);
});
