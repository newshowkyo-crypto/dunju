'use strict';

/**
 * G1 运行时凭证投影回归（真实 HTTP + 隔离 MongoDB）：
 * - active 凭证保存/启用后立即写入 process.env，运行模块读取生效；
 * - 覆盖保存为 draft、停用、轮换后旧环境值在同一请求内被撤销；
 * - OPS 端点读取投影令牌（热加载，无需重启）；
 * - 非 active（draft/disabled）永不进入投影。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const MASTER_KEY = 'g1-runtime-master-key-0123456789abcdef';
const NEW_TOKEN = 'runtime-ops-token-0123456789';
const ENV_TOKEN = 'env-injected-old-token';

let server;
let baseUrl;
let token;
let adminKey;

async function api(method, urlPath, body, headers = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: token, key: adminKey, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* ignore */
  }
  return { status: res.status, body: json };
}

before(async () => {
  process.env.CREDENTIAL_MASTER_KEY = MASTER_KEY;
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'g1-jwt-secret-0123456789abcdef';
  process.env.CLIENT_KEY = 'g1-client-key';
  adminKey = 'g1-admin-key-0123456789abcdef';
  process.env.ADMIN_KEY = adminKey;
  process.env.FRONTEND_URL = 'https://staging.example.com';
  process.env.ADMIN_URL = 'https://admin-staging.example.com';
  process.env.OPS_TOKEN = ENV_TOKEN;

  const uri = resolveTestMongoUri(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/lumedrama_test', null, '_g1_runtime');
  await connectTestMongoose(uri);

  const Admin = require('../models/Admin');
  const { signAdminToken } = require('../lib/session');
  const admin = await Admin.create({
    name: 'G1 QC Admin',
    email: 'g1-qc-admin@example.com',
    password: 'G1-Strong-Passw0rd!',
  });
  token = signAdminToken(admin);

  // 投影层初始为空：清除其它入口残留的状态与环境键。
  const runtimeCredentials = require('../lib/runtime-credentials');
  runtimeCredentials.clearRuntimeCredentials();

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
  await dropGuarded(mongoose.connection);
  await mongoose.disconnect();
  delete process.env.CREDENTIAL_MASTER_KEY;
});

test('G1 draft 不投影：保存后环境键保持不变', async () => {
  const saved = await api('PUT', '/api/admin/credentials/save', {
    provider: 'ops',
    key: 'opsToken',
    value: NEW_TOKEN,
  });
  assert.equal(saved.status, 200);
  assert.equal(process.env.OPS_TOKEN, ENV_TOKEN, 'draft 凭证不得改写运行时环境');
});

test('G1 测试通过并启用后，投影立即覆盖环境注入值', async () => {
  const tested = await api('POST', '/api/admin/credentials/test', { provider: 'ops', key: 'opsToken' });
  assert.equal(tested.body.data.result, 'ok');

  const enabled = await api('POST', '/api/admin/credentials/enable', { provider: 'ops', key: 'opsToken' });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.data.status, 'active');
  assert.equal(process.env.OPS_TOKEN, NEW_TOKEN);

  // OPS 端点必须读取投影值（热加载，未重启进程）。
  const allowed = await fetch(`${baseUrl}/api/ops/status`, { headers: { 'x-ops-token': NEW_TOKEN } });
  assert.equal(allowed.status, 200);
  const denied = await fetch(`${baseUrl}/api/ops/status`, { headers: { 'x-ops-token': ENV_TOKEN } });
  assert.equal(denied.status, 401);
});

test('G1 覆盖保存使凭证降级为 draft，旧投影同请求内被撤销', async () => {
  const overwritten = await api('PUT', '/api/admin/credentials/save', {
    provider: 'ops',
    key: 'opsToken',
    value: `${NEW_TOKEN}-v2`,
  });
  assert.equal(overwritten.status, 200);
  assert.equal(overwritten.body.data.status, 'draft');
  assert.equal(process.env.OPS_TOKEN, undefined, '被覆盖的 active 凭证必须立即停止生效');
});

test('G1 停用与轮换同样立即撤销投影', async () => {
  // 重新启用 v2 后停用。
  await api('POST', '/api/admin/credentials/test', { provider: 'ops', key: 'opsToken' });
  await api('POST', '/api/admin/credentials/enable', { provider: 'ops', key: 'opsToken' });
  assert.equal(process.env.OPS_TOKEN, `${NEW_TOKEN}-v2`);

  const rotated = await api('POST', '/api/admin/credentials/rotate', {
    provider: 'ops',
    key: 'opsToken',
    value: `${NEW_TOKEN}-v3`,
  });
  assert.equal(rotated.status, 200);
  assert.equal(process.env.OPS_TOKEN, undefined, '轮换后必须立即撤销旧值');

  await api('POST', '/api/admin/credentials/test', { provider: 'ops', key: 'opsToken' });
  await api('POST', '/api/admin/credentials/enable', { provider: 'ops', key: 'opsToken' });
  assert.equal(process.env.OPS_TOKEN, `${NEW_TOKEN}-v3`);

  const disabled = await api('POST', '/api/admin/credentials/disable', { provider: 'ops', key: 'opsToken' });
  assert.equal(disabled.status, 200);
  assert.equal(process.env.OPS_TOKEN, undefined, '停用后必须立即失效');
  const closed = await fetch(`${baseUrl}/api/ops/status`, { headers: { 'x-ops-token': `${NEW_TOKEN}-v3` } });
  assert.equal(closed.status, 503, 'OPS 应回到 fail-closed');
});
