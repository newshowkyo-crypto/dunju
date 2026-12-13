'use strict';

/**
 * L08 API 运行依赖升级回归（V08）。
 *
 * 覆盖 mongoose 9 / mongodb 驱动 7 升级后的关键行为：
 *  - 模型 pre('save') Promise 钩子（注册/登录密码哈希链路）
 *  - 后台文件上传（multipart 正常写入与类型拒绝的错误响应合约）
 *  - 驱动会话/事务在独立实例上的可用性探测（副本集才支持事务，独立实例如实断言其不可用）
 *
 * 隔离环境：库 lumedrama_l08_deps，端口 18108；上传落在 api/uploads 下的一次性目录并在用例内清理。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, createTestConnection, dropGuarded } = require('./helpers/test-db');
const { MongoClient } = require('mongodb');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L08_API_PORT || 18108);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l08_deps', 'L08_MONGO_URI');
const ADMIN_KEY = 'l08-admin-key';
const JWT_SECRET = 'l08-jwt-secret';
const ACCOUNT = {
  name: 'L08 Probe',
  email: 'l08-probe@example.test',
  password: 'L08-Passw0rd!',
};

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

before(async () => {
  await dropDatabase();
  await connectTestMongoose(MONGO_URI);
  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      CLIENT_KEY: 'l08-client-key',
      ADMIN_KEY,
      JWT_SECRET,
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
  await mongoose.disconnect();
  await dropDatabase();
});

async function adminToken() {
  const res = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: ACCOUNT.email, password: ACCOUNT.password }),
  });
  const json = await res.json();
  assert.equal(res.status, 200, `后台登录失败：${JSON.stringify(json)}`);
  assert.equal(json.status, true);
  assert.ok(typeof json.token === 'string' && json.token.length > 20);
  return json.token;
}

// 注意：multipart 文本字段必须先于文件部分发送，否则 multer 在处理文件时
// req.body 尚未包含 folderStructure，会落入默认目录（既有行为，用例固定顺序规避）。
function multipart(fields) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (value instanceof Blob) form.append(name, value, value.__filename || 'probe.bin');
    else form.append(name, value);
  }
  return form;
}

test('pre(save) Promise 钩子在 mongoose 9 下完成密码哈希并可登录', async () => {
  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  await Admin.create({ name: ACCOUNT.name, email: ACCOUNT.email, password: ACCOUNT.password });
  const token = await adminToken();
  assert.ok(token);
});

test('后台上传：白名单文件写入并返回可访问 URL，随后清理', async () => {
  const token = await adminToken();
  const folder = `LumeDrama/admin/l08probe-${Date.now()}`;
  const blob = new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], {
    type: 'image/png',
  });
  blob.__filename = 'probe.png';
  const form = multipart({ folderStructure: folder, content: blob });

  const res = await fetch(`${BASE}/api/admin/file/upload-file`, {
    method: 'POST',
    headers: { key: ADMIN_KEY, Authorization: token },
    body: form,
  });
  const json = await res.json();
  assert.equal(res.status, 200, `上传失败：${JSON.stringify(json)}`);
  assert.equal(json.status, true);
  assert.match(json.url, /^\/uploads\//);

  const rel = json.url.replace(/^\/uploads\//, '');
  const written = path.join(API_DIR, 'uploads', rel);
  assert.ok(fs.existsSync(written), `上传文件未落盘：${written}`);
  fs.rmSync(path.join(API_DIR, 'uploads', folder), { recursive: true, force: true });
  assert.ok(!fs.existsSync(path.join(API_DIR, 'uploads', folder)), '测试上传目录未清理');
});

test('后台上传：非白名单类型返回 400 JSON 错误合约', async () => {
  const token = await adminToken();
  const folder = `LumeDrama/admin/l08reject-${Date.now()}`;
  const blob = new Blob([Buffer.from('<html><script>alert(1)</script></html>')], {
    type: 'text/html',
  });
  blob.__filename = 'evil.html';
  const form = multipart({ folderStructure: folder, content: blob });

  const res = await fetch(`${BASE}/api/admin/file/upload-file`, {
    method: 'POST',
    headers: { key: ADMIN_KEY, Authorization: token },
    body: form,
  });
  const json = await res.json();
  assert.equal(res.status, 400);
  assert.equal(json.status, false);
  assert.match(json.message, /Unsupported file type/);
  const targetDir = path.join(API_DIR, 'uploads', folder);
  const leftovers = fs.existsSync(targetDir) ? fs.readdirSync(targetDir) : [];
  assert.deepEqual(leftovers, [], '被拒文件不应落盘');
  fs.rmSync(targetDir, { recursive: true, force: true });
});

test('驱动会话/事务探测：副本集提交成功，独立实例按拓扑如实失败', async () => {
  const client = new MongoClient(MONGO_URI, { retryWrites: false });
  await client.connect();
  try {
    const hello = await client.db().command({ hello: 1 });
    const session = client.startSession();
    try {
      let outcome;
      try {
        await session.withTransaction(async () => {
          await client.db().collection('l08_tx_probe').insertOne({ ok: 1 }, { session });
        });
        outcome = 'committed';
        const stored = await client
          .db()
          .collection('l08_tx_probe')
          .findOne({ ok: 1 });
        assert.ok(stored, '事务提交后应能读到写入文档');
        await client.db().collection('l08_tx_probe').deleteMany({});
      } catch (err) {
        outcome = `rejected:${err.code || err.message}`;
      }
      if (hello.setName) {
        assert.equal(outcome, 'committed', '副本集环境事务应提交成功');
      } else {
        assert.match(
          outcome,
          /^rejected:/,
          '独立实例不支持事务，应明确失败而非静默成功'
        );
        assert.match(outcome, /retryable writes|IllegalOperation|replica set|transaction|mongos/i);
      }
    } finally {
      await session.endSession();
    }
  } finally {
    await client.close();
  }
});
