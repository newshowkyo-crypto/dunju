'use strict';

/**
 * L13 会话分离与授权回归。
 *
 * 单元层：客户端/管理端 token 受众（aud）与会话版本（sv）签发、跨受众拒绝、
 * 请求防伪守卫的 Content-Type/方法/Origin 判定。
 * 集成层：真实服务上跨受众越权拒绝、后台停用后旧会话失效、改密撤销旧会话、
 * 用户登出撤销、封禁账号登录与鉴权拒绝、表单类跨站请求 Origin 防伪。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('./helpers/test-db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const {
  signClientToken,
  signAdminToken,
  verify,
  CLIENT_AUDIENCE,
  ADMIN_AUDIENCE,
} = require('../lib/session');
const { createRequestForgeryGuard, isFormContentType } = require('../middlewares/request-forgery');

const JWT_SECRET = 'l13-unit-secret-0123456789abcdef';
const ENV = { JWT_SECRET };

// ===== 单元层：token 受众与会话版本 =====

test('token：客户端与管理端受众隔离，载荷含 sv', () => {
  const clientTok = signClientToken({ _id: 'u1', sessionVersion: 2 }, ENV);
  const adminTok = signAdminToken(
    { _id: 'a1', name: 'A', email: 'a@example.test', image: '', sessionVersion: 5 },
    ENV
  );
  const client = jwt.decode(clientTok);
  assert.equal(client.aud, CLIENT_AUDIENCE);
  assert.equal(client.role, 'user');
  assert.equal(client.sv, 2);

  const admin = jwt.decode(adminTok);
  assert.equal(admin.aud, ADMIN_AUDIENCE);
  assert.equal(admin.role, 'admin');
  assert.equal(admin.sv, 5);

  // 跨受众一律拒绝
  assert.throws(() => verify(clientTok, ADMIN_AUDIENCE, ENV), /audience/);
  assert.throws(() => verify(adminTok, CLIENT_AUDIENCE, ENV), /audience/);
  assert.equal(verify(clientTok, CLIENT_AUDIENCE, ENV).id, 'u1');
});

test('token：缺失 aud/角色不匹配时 verify 失败（防手工伪造）', () => {
  const forged = jwt.sign({ id: 'u1', role: 'user' }, JWT_SECRET, { expiresIn: '1h' });
  assert.throws(() => verify(forged, CLIENT_AUDIENCE, ENV));
  const forgedAdmin = jwt.sign({ _id: 'a1', role: 'user', aud: ADMIN_AUDIENCE }, JWT_SECRET, {
    expiresIn: '1h',
  });
  assert.throws(() => verify(forgedAdmin, ADMIN_AUDIENCE, ENV));
});

// ===== 单元层：请求防伪守卫 =====

test('防伪守卫：仅表单类状态变更请求按 Origin 判定', () => {
  assert.equal(isFormContentType('application/x-www-form-urlencoded; charset=UTF-8'), true);
  assert.equal(isFormContentType('multipart/form-data; boundary=x'), true);
  assert.equal(isFormContentType('application/json'), false);
  assert.equal(isFormContentType(undefined), false);

  const guard = createRequestForgeryGuard({
    isAllowedOrigin: (origin) => origin === 'http://127.0.0.1:83',
  });

  const call = (req) => {
    let nextCalled = false;
    const res = {
      statusCode: 200,
      body: undefined,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
    };
    guard(req, res, () => {
      nextCalled = true;
    });
    return { res, nextCalled };
  };

  const evilFormPost = {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://evil.example' },
  };
  const blocked = call(evilFormPost);
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.res.statusCode, 403);
  assert.deepEqual(blocked.res.body, { status: false, message: 'Origin rejected !' });

  const allowed = call({ ...evilFormPost, headers: { ...evilFormPost.headers, origin: 'http://127.0.0.1:83' } });
  assert.equal(allowed.nextCalled, true);

  const noOrigin = call({ method: 'POST', headers: { 'content-type': 'multipart/form-data' } });
  assert.equal(noOrigin.nextCalled, true);

  const jsonWithEvilOrigin = call({
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
  });
  assert.equal(jsonWithEvilOrigin.nextCalled, true);

  const getWithEvilOrigin = call({
    method: 'GET',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://evil.example' },
  });
  assert.equal(getWithEvilOrigin.nextCalled, true);
});

// ===== 集成层：真实服务（隔离库 + 独立端口）=====

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L13_API_PORT || 18113);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l13_session');
const ADMIN_KEY = 'l13-admin-key-0123456789abcdef';
const CLIENT_KEY = 'l13-client-key';
const ADMIN_EMAIL = 'boss@example.test';
const ADMIN_P0 = 'AdminPassw0rd!13';
const ADMIN_P1 = 'AdminPassw0rd!13NEW';
const USER_A_EMAIL = 'alice@example.test';
const USER_B_EMAIL = 'blocked@example.test';
const USER_PASSWORD = 'ClientPassw0rd!13';

let child = null;

before(async () => {
  const conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
    await conn.db.collection('admins').insertOne({
      name: 'Boss',
      email: ADMIN_EMAIL,
      password: bcrypt.hashSync(ADMIN_P0, 10),
      image: '',
      isActive: true,
      sessionVersion: 0,
    });
    await conn.db.collection('users').insertMany([
      {
        name: 'Alice',
        email: USER_A_EMAIL,
        password: bcrypt.hashSync(USER_PASSWORD, 10),
        coins: 0,
        isBlocked: false,
        sessionVersion: 0,
      },
      {
        name: 'Blocked Bob',
        email: USER_B_EMAIL,
        password: bcrypt.hashSync(USER_PASSWORD, 10),
        coins: 0,
        isBlocked: true,
        sessionVersion: 0,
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
      NODE_ENV: 'test',
      CLIENT_KEY,
      ADMIN_KEY,
      JWT_SECRET: 'l13-integration-secret-0123456789',
      RATE_LIMIT_MAX: '100000',
      AUTH_RATE_LIMIT_MAX: '10000',
      ADMIN_URL: 'http://127.0.0.1:18212',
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
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      /* retry */
    }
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

async function adminLogin(email, password) {
  const res = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email, password }),
  });
  return res.json();
}

async function clientLoginOrSignUp(email, password) {
  const res = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ email, password }),
  });
  return { status: res.status, body: await res.json() };
}

test('绑定管理员仅共享登录凭据，前台会话受改密和停用约束', async () => {
  const email = 'linked@example.test';
  const { provisionViewer } = require('../scripts/provision-operator-viewer');
  const User = require('../models/User');
  const Admin = require('../models/Admin');
  const login = async (password, intent = 'login', path = 'loginOrSignUp') => {
    const res = await fetch(BASE + '/api/client/user/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
      body: JSON.stringify({ email, password, intent }),
    });
    return res.json();
  };
  const profile = (token) => fetch(BASE + '/api/client/user/fetchProfile', {
    headers: { key: CLIENT_KEY, Authorization: 'Bearer ' + token },
  });
  await mongoose.connect(MONGO_URI);
  try {
    const admin = await Admin.create({ email, name: 'Managed', password: ADMIN_P0 });
    await Admin.create({ email: USER_A_EMAIL, name: 'Independent', password: ADMIN_P0 });
    await assert.rejects(provisionViewer(USER_A_EMAIL), /Existing viewer/);
    const independent = await clientLoginOrSignUp(USER_A_EMAIL, USER_PASSWORD);
    assert.equal(independent.body.data.user.operatorLogin, undefined);
    assert.equal(await provisionViewer(email), 'created');
    assert.equal(await provisionViewer(email), 'already linked');
    const viewer = await User.findOne({ email }).lean();
    assert.equal(viewer.password, undefined);
    assert.equal(viewer.coins, 0);
    assert.equal((await login(USER_PASSWORD)).status, false);
    assert.equal((await login(ADMIN_P0, 'register')).status, false);
    assert.equal((await login(ADMIN_P0, 'login', 'authenticateOrRegister')).status, false);
    const { data } = await login(ADMIN_P0);
    assert.equal(data.user.operatorLogin, 'http://127.0.0.1:18212/login');
    assert.equal(data.user.operatorId, undefined);
    assert.equal(jwt.decode(data.token).aud, CLIENT_AUDIENCE);
    assert.equal((await profile(data.token)).status, 200);
    const denied = await fetch(BASE + '/api/admin/admin/getProfile', {
      headers: { key: ADMIN_KEY, Authorization: data.token },
    });
    assert.equal(denied.status, 401);
    const operator = await adminLogin(email, ADMIN_P0);
    const change = await fetch(BASE + '/api/admin/admin/updatePassword', {
      method: 'PUT', headers: { key: ADMIN_KEY, Authorization: operator.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPass: ADMIN_P0, newPass: ADMIN_P1, confirmPass: ADMIN_P1 }),
    });
    assert.equal((await change.json()).status, true);
    assert.equal((await profile(data.token)).status, 401);
    assert.equal((await login(ADMIN_P0)).status, false);
    const fresh = await login(ADMIN_P1);
    assert.equal(fresh.status, true);
    await Admin.updateOne({ _id: admin._id }, { $set: { isActive: false } });
    assert.equal((await profile(fresh.data.token)).status, 401);
    assert.equal((await login(ADMIN_P1)).status, false);
  } finally {
    await mongoose.disconnect();
  }
});

test('集成：客户端/管理端登录签发各自受众 token', async () => {
  const client = await clientLoginOrSignUp(USER_A_EMAIL, USER_PASSWORD);
  assert.equal(client.body.status, true);
  const clientPayload = jwt.decode(client.body.data.token);
  assert.equal(clientPayload.aud, CLIENT_AUDIENCE);
  assert.equal(clientPayload.role, 'user');

  const admin = await adminLogin(ADMIN_EMAIL, ADMIN_P0);
  assert.equal(admin.status, true);
  const adminPayload = jwt.decode(admin.token);
  assert.equal(adminPayload.aud, ADMIN_AUDIENCE);
  assert.equal(adminPayload.role, 'admin');
});

test('集成：跨受众 token 互相拒绝（后台/前台越权阻断）', async () => {
  const client = await clientLoginOrSignUp(USER_A_EMAIL, USER_PASSWORD);
  const admin = await adminLogin(ADMIN_EMAIL, ADMIN_P0);

  const adminRouteWithUserTok = await fetch(`${BASE}/api/admin/admin/getProfile`, {
    headers: { Authorization: client.body.data.token, key: ADMIN_KEY },
  });
  assert.equal(adminRouteWithUserTok.status, 401);
  assert.match(await adminRouteWithUserTok.text(), /Invalid or expired token/);

  const clientRouteWithAdminTok = await fetch(`${BASE}/api/client/user/logout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY, Authorization: `Bearer ${admin.token}` },
  });
  assert.equal(clientRouteWithAdminTok.status, 401);
});

test('集成：管理员改密后旧会话立即失效，新密码可登录', async () => {
  const login = await adminLogin(ADMIN_EMAIL, ADMIN_P0);
  assert.equal(login.status, true);
  const oldToken = login.token;

  const change = await fetch(`${BASE}/api/admin/admin/updatePassword`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: oldToken, key: ADMIN_KEY },
    body: JSON.stringify({ oldPass: ADMIN_P0, newPass: ADMIN_P1, confirmPass: ADMIN_P1 }),
  });
  assert.equal(change.status, 200);
  assert.equal((await change.json()).status, true);

  const withOld = await fetch(`${BASE}/api/admin/admin/getProfile`, {
    headers: { Authorization: oldToken, key: ADMIN_KEY },
  });
  assert.equal(withOld.status, 401);
  assert.match(await withOld.text(), /Session revoked/);

  const relogin = await adminLogin(ADMIN_EMAIL, ADMIN_P1);
  assert.equal(relogin.status, true);
  const withNew = await fetch(`${BASE}/api/admin/admin/getProfile`, {
    headers: { Authorization: relogin.token, key: ADMIN_KEY },
  });
  assert.equal(withNew.status, 200);
});

test('集成：后台账号停用后旧会话与登录均被拒绝', async () => {
  const login = await adminLogin(ADMIN_EMAIL, ADMIN_P1);
  assert.equal(login.status, true);

  const conn = await createTestConnection(MONGO_URI);
  try {
    await conn.db.collection('admins').updateOne({ email: ADMIN_EMAIL }, { $set: { isActive: false } });
  } finally {
    await conn.close();
  }

  const withToken = await fetch(`${BASE}/api/admin/admin/getProfile`, {
    headers: { Authorization: login.token, key: ADMIN_KEY },
  });
  assert.equal(withToken.status, 401);
  assert.match(await withToken.text(), /Session revoked/);

  const again = await adminLogin(ADMIN_EMAIL, ADMIN_P1);
  assert.equal(again.status, false);
  assert.equal(again.message, 'Account disabled !');
});

test('集成：用户登出即撤销会话，旧 token 再调用受保护接口被拒', async () => {
  const login = await clientLoginOrSignUp(USER_A_EMAIL, USER_PASSWORD);
  const token = login.body.data.token;

  const logout = await fetch(`${BASE}/api/client/user/logout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY, Authorization: `Bearer ${token}` },
  });
  assert.equal(logout.status, 200);
  assert.equal((await logout.json()).status, true);

  const reuse = await fetch(`${BASE}/api/client/user/logout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY, Authorization: `Bearer ${token}` },
  });
  assert.equal(reuse.status, 401);
  assert.match(await reuse.text(), /Session revoked/);
});

test('集成：封禁用户不能登录换新会话，既有 token 访问受保护接口被拒', async () => {
  const login = await clientLoginOrSignUp(USER_B_EMAIL, USER_PASSWORD);
  assert.equal(login.status, 403);
  assert.equal(login.body.message, 'Account blocked');

  const conn = await createTestConnection(MONGO_URI);
  let forged;
  try {
    const doc = await conn.db.collection('users').findOne({ email: USER_B_EMAIL });
    forged = signClientToken({ _id: doc._id, sessionVersion: 0 }, {
      JWT_SECRET: 'l13-integration-secret-0123456789',
    });
  } finally {
    await conn.close();
  }
  const res = await fetch(`${BASE}/api/client/user/logout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY, Authorization: `Bearer ${forged}` },
  });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), {
    status: false,
    message: 'Account blocked',
    code: 'ACCOUNT_BLOCKED',
  });
});

test('集成：表单类跨站请求按 Origin 拒绝，JSON 与同源表单放行', async () => {
  const formBody = 'email=nobody@example.test&password=whatever';
  const evilForm = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      key: CLIENT_KEY,
      Origin: 'http://evil.example',
    },
    body: formBody,
  });
  assert.equal(evilForm.status, 403);
  assert.deepEqual(await evilForm.json(), { status: false, message: 'Origin rejected !' });

  const sameOriginForm = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      key: CLIENT_KEY,
      Origin: 'http://127.0.0.1:83',
    },
    body: formBody,
  });
  assert.notEqual(sameOriginForm.status, 403);

  const jsonEvilOrigin = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      key: CLIENT_KEY,
      Origin: 'http://evil.example',
    },
    body: JSON.stringify({ email: 'nobody@example.test', password: 'whatever' }),
  });
  assert.notEqual(jsonEvilOrigin.status, 403);
});
