'use strict';

/**
 * P1 后台凭证中心回归（产品化收口阶段二）。
 *
 * 真实 HTTP + 隔离 MongoDB：
 * - GET 只返回掩码/元数据，响应不含明文与密文包；
 * - 空值不覆盖、显式 clear 才清除；
 * - TCP 连接测试真实执行（本地合成 TCP 服务）；
 * - 测试未通过禁止启用；启用/停用/轮换/回滚产生审计历史；
 * - 缺主密钥失败关闭。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const MASTER_KEY = 'p1-credential-master-key-0123456789abcdef';
const SECRET = 'p1-smtp-secret-value-0123456789';

let server;
let baseUrl;
let token;
let adminKey;
let tcpServer;
let tcpPort;

async function api(method, urlPath, body, headers = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: token,
      key: adminKey,
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* ignore */
  }
  return { status: res.status, body: json, text: JSON.stringify(json) };
}

before(async () => {
  tcpServer = net.createServer((socket) => socket.end());
  await new Promise((resolve) => tcpServer.listen(0, '127.0.0.1', resolve));
  tcpPort = tcpServer.address().port;

  process.env.CREDENTIAL_MASTER_KEY = MASTER_KEY;
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'p1-jwt-secret-0123456789abcdef';
  process.env.CLIENT_KEY = 'p1-client-key';
  adminKey = 'p1-admin-key-0123456789abcdef';
  process.env.ADMIN_KEY = adminKey;
  process.env.FRONTEND_URL = 'https://staging.example.com';
  process.env.ADMIN_URL = 'https://admin-staging.example.com';

  const uri = resolveTestMongoUri(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/lumedrama_test', null, '_p1_credentials');
  await connectTestMongoose(uri);

  const Admin = require('../models/Admin');
  const { signAdminToken } = require('../lib/session');
  const admin = await Admin.create({
    name: 'P1 QC Admin',
    email: 'p1-qc-admin@example.com',
    password: 'P1-Strong-Passw0rd!',
  });
  token = signAdminToken(admin);

  const app = require('../app');
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  if (tcpServer) await new Promise((resolve) => tcpServer.close(resolve));
  await dropGuarded(mongoose.connection);
  await mongoose.disconnect();
  delete process.env.CREDENTIAL_MASTER_KEY;
});

test('P1 目录包含全部要求的凭证分组', async () => {
  const res = await api('GET', '/api/admin/credentials/meta');
  assert.equal(res.status, 200);
  const ids = res.body.data.groups.map((group) => group.id);
  for (const id of ['site', 'smtp', 'payment', 'storage', 'transcode', 'ads', 'social', 'notify', 'ops', 'vps']) {
    assert.ok(ids.includes(id), `缺少分组 ${id}`);
  }
});

test('P1 保存凭证后 GET 只出现掩码，不出现明文或密文包', async () => {
  const save = await api('PUT', '/api/admin/credentials/save', {
    provider: 'smtp',
    key: 'smtpPassword',
    value: SECRET,
  });
  assert.equal(save.status, 200);
  assert.equal(save.body.data.tailMask, `••••${SECRET.slice(-4)}`);

  const list = await api('GET', '/api/admin/credentials');
  assert.equal(list.status, 200);
  const payload = JSON.stringify(list.body);
  assert.ok(!payload.includes(SECRET), '列表响应泄露明文');
  assert.ok(!/"iv"/.test(payload), '列表响应泄露密文 IV');
  assert.ok(!/"tag"/.test(payload), '列表响应泄露密文认证标签');
  for (const group of list.body.data) {
    for (const field of group.fields) assert.equal('value' in field, false, '列表字段不得包含 value 密文包');
  }
  assert.ok(JSON.stringify(list.body).includes(`••••${SECRET.slice(-4)}`), '列表应包含尾部掩码');

  // 查看元数据与状态也必须留痕（不含任何值）。
  const audit = await api('GET', '/api/admin/credentials/audit');
  assert.equal(audit.status, 200);
  assert.ok(audit.body.data.some((row) => row.action === 'view' && row.actorName === 'P1 QC Admin'), '缺少查看审计');
  assert.ok(!audit.text.includes(SECRET), '审计响应不得出现明文');
});

test('P1 空值不覆盖已生效凭证，clear=true 才清除', async () => {
  const center = require('../services/credential-center');
  const before = await center.resolve('smtp', 'smtpPassword');
  assert.equal(before, SECRET);

  const empty = await api('PUT', '/api/admin/credentials/save', {
    provider: 'smtp',
    key: 'smtpPassword',
    value: '',
  });
  assert.equal(empty.status, 409);
  assert.equal(await center.resolve('smtp', 'smtpPassword'), SECRET);

  const cleared = await api('PUT', '/api/admin/credentials/save', {
    provider: 'smtp',
    key: 'smtpPassword',
    value: '',
    clear: true,
  });
  assert.equal(cleared.status, 200);
  assert.equal(await center.resolve('smtp', 'smtpPassword'), null);
});

test('P1 TCP 测试通过后才能启用，失败测试不得启用', async () => {
  await api('PUT', '/api/admin/credentials/save', { provider: 'smtp', key: 'smtpHost', value: '127.0.0.1' });
  await api('PUT', '/api/admin/credentials/save', { provider: 'smtp', key: 'smtpPort', value: String(tcpPort) });
  await api('PUT', '/api/admin/credentials/save', { provider: 'smtp', key: 'smtpPassword', value: SECRET });

  const failedEnable = await api('POST', '/api/admin/credentials/enable', { provider: 'smtp', key: 'smtpPassword' });
  assert.equal(failedEnable.status, 409);
  assert.equal(failedEnable.body.code, 'CREDENTIAL_TEST_REQUIRED');

  const tested = await api('POST', '/api/admin/credentials/test', { provider: 'smtp', key: 'smtpPassword' });
  assert.equal(tested.status, 200);
  assert.equal(tested.body.data.result, 'ok');

  const enabled = await api('POST', '/api/admin/credentials/enable', { provider: 'smtp', key: 'smtpPassword' });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.data.status, 'active');

  const disabled = await api('POST', '/api/admin/credentials/disable', { provider: 'smtp', key: 'smtpPassword' });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.data.status, 'disabled');
});

test('P1 格式校验失败的测试不得启用', async () => {
  await api('PUT', '/api/admin/credentials/save', { provider: 'site', key: 'siteDomain', value: 'not-a-url' });
  const tested = await api('POST', '/api/admin/credentials/test', { provider: 'site', key: 'siteDomain' });
  // G3：格式校验失败使用语义枚举 invalid（不再是笼统的 fail）。
  assert.equal(tested.body.data.result, 'invalid');
  const enable = await api('POST', '/api/admin/credentials/enable', { provider: 'site', key: 'siteDomain' });
  assert.equal(enable.status, 409);
});

test('P1 轮换与回滚保留版本并写审计历史', async () => {
  await api('PUT', '/api/admin/credentials/save', { provider: 'smtp', key: 'smtpHost', value: '127.0.0.1' });
  await api('PUT', '/api/admin/credentials/save', { provider: 'smtp', key: 'smtpPort', value: String(tcpPort) });
  await api('PUT', '/api/admin/credentials/save', { provider: 'smtp', key: 'smtpPassword', value: SECRET });
  await api('POST', '/api/admin/credentials/test', { provider: 'smtp', key: 'smtpPassword' });
  const v1 = (await api('GET', '/api/admin/credentials')).body.data
    .flatMap((group) => group.fields)
    .find((field) => field.provider === 'smtp' && field.key === 'smtpPassword');

  const rotated = await api('POST', '/api/admin/credentials/rotate', {
    provider: 'smtp',
    key: 'smtpPassword',
    value: `${SECRET}-rotated`,
  });
  assert.equal(rotated.status, 200);
  assert.equal(rotated.body.data.version, v1.version + 1);
  assert.equal(rotated.body.data.status, 'draft');

  const rollback = await api('POST', '/api/admin/credentials/rollback', {
    provider: 'smtp',
    key: 'smtpPassword',
    version: v1.version,
  });
  assert.equal(rollback.status, 200);
  assert.equal(rollback.body.data.tailMask, v1.tailMask);
  assert.equal(rollback.body.data.status, 'draft');
  assert.equal(rollback.body.data.lastTestResult, null);
  const center = require('../services/credential-center');
  assert.equal(await center.resolve('smtp', 'smtpPassword'), SECRET);

  const history = await api('GET', '/api/admin/credentials/history?provider=smtp&key=smtpPassword');
  assert.equal(history.status, 200);
  const actions = history.body.data.map((row) => row.action);
  for (const action of ['save', 'test', 'enable', 'disable', 'rotate', 'rollback']) {
    assert.ok(actions.includes(action), `历史缺少动作 ${action}`);
  }
  assert.ok(!history.text.includes(SECRET), '历史响应不得出现明文');
});

test('P1 缺主密钥时保存失败关闭', async () => {
  const saved = process.env.CREDENTIAL_MASTER_KEY;
  delete process.env.CREDENTIAL_MASTER_KEY;
  try {
    const center = require('../services/credential-center');
    await assert.rejects(
      () => center.save({ provider: 'site', key: 'siteDomain', value: 'https://x.example.com' }, { id: 'u1', name: 't' }),
      (err) => err.code === 'CREDENTIAL_MASTER_KEY_MISSING'
    );
  } finally {
    process.env.CREDENTIAL_MASTER_KEY = saved;
  }
});
