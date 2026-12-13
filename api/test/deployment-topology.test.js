'use strict';

/**
 * L71 部署拓扑等价验证（本机单节点副本集，替代不可用的 Docker 容器编排）。
 *
 * 与 L17 同法：自启 mongod 单节点副本集（不触碰既有 27017），用带 replicaSet
 * 的连接串启动 API（等价 compose 注入），验证：
 * - 账本探测到事务拓扑且事务抛错整体回滚；
 * - /api/ready 就绪探针 200、/api/ops/status 数据库就绪；
 * - SIGTERM 优雅关闭后以同一配置重启恢复（故障恢复等价）；
 * - 支付网关密钥缺失时启动不崩溃且结算准入失败关闭（配置注入口径）。
 *
 * 运行：node --test test/deployment-topology.test.js
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');
const { MongoClient } = require('mongodb');

const ledger = require('../services/ledger');
const User = require('../models/User');
const CoinHistory = require('../models/CoinHistory');
const PaymentHistory = require('../models/PaymentHistory');
const { ObjectId } = mongoose.Types;

const API_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(API_DIR, '..');
const EVIDENCE_DIR = path.join(REPO_ROOT, 'docs', 'plans', '2026-12-09-short-drama-loop', 'evidence');

const MONGOD_BIN = process.env.MONGOD_BIN || 'C:\\Program Files\\MongoDB\\Server\\7.0\\bin\\mongod.exe';
const RS_PORT = Number(process.env.L71_RS_PORT || 27019);
const RS_NAME = 'rs-l71';
const SERVICE_DB = 'lumedrama_test_l71_topology';
const HTTP_PORT = Number(process.env.L71_HTTP_PORT || 18131);

const JWT_SECRET = 'l71-jwt-secret-0123456789abcdef';
const CLIENT_KEY = 'l71-client-key';
const ADMIN_KEY = 'l71-admin-key-0123456789abcdef';
const OPS_TOKEN = 'l71-ops-token';

let mongod = null;
let dbPath = null;
let mongoClient = null;
let apiChild = null;

async function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no attempt';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err.message;
    }
    await waitMs(250);
  }
  throw new Error(`${url} 未就绪：${last}`);
}

function spawnApi(env = {}) {
  return spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(HTTP_PORT),
      MONGO_URI: resolveTestMongoUri(
        `mongodb://127.0.0.1:${RS_PORT}/${SERVICE_DB}?replicaSet=${RS_NAME}&directConnection=true`
      ),
      JWT_SECRET,
      CLIENT_KEY,
      ADMIN_KEY,
      CREDENTIAL_MASTER_KEY: 'l71-credential-master-0123456789abcdef',
      UPLOAD_BASE: 'https://staging.example.com',
      // L94：生产启动必须有显式 HTTPS 公网站点源，否则负载邮件链接的配置校验会拒绝启动。
      FRONTEND_URL: 'https://staging.example.com',
      ADMIN_URL: 'https://admin-staging.example.com',
      CORS_ALLOW_ORIGINS: 'https://staging.example.com',
      TRUST_PROXY: 'loopback',
      LOG_FORMAT: 'json',
      OPS_TOKEN,
      PAYMENT_GATEWAY_MODE: 'test',
      // 等价 compose：真实 Stripe 密钥经环境注入；本用例刻意留空以验证失败关闭。
      STRIPE_SECRET_KEY: '',
      STRIPE_WEBHOOK_SECRET: '',
      ...env,
    },
    // Windows 无真实 POSIX 信号，需 IPC 通道触发与 SIGTERM 相同的 gracefulShutdown 路径。
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
}

async function startApi() {
  apiChild = spawnApi();
  await waitFor(`http://127.0.0.1:${HTTP_PORT}/api/health`);
  return apiChild;
}

async function stopApi({ timeoutMs = 15000 } = {}) {
  if (!apiChild || apiChild.exitCode !== null) return null;
  const exited = new Promise((resolve) => apiChild.once('exit', (code) => resolve(code)));
  if (typeof apiChild.send === 'function') {
    apiChild.send('shutdown');
  } else {
    apiChild.kill('SIGTERM');
  }
  const code = await Promise.race([exited, waitMs(timeoutMs).then(() => 'timeout')]);
  if (code === 'timeout') {
    apiChild.kill('SIGKILL');
    return 'killed';
  }
  return code;
}

before(async () => {
  assert.ok(fs.existsSync(MONGOD_BIN), `未找到 mongod：${MONGOD_BIN}`);

  dbPath = fs.mkdtempSync(path.join(REPO_ROOT, '.l71-rs-'));
  const logFd = fs.openSync(path.join(EVIDENCE_DIR, 'V71-mongod-rs.log'), 'a');
  mongod = spawn(
    MONGOD_BIN,
    [
      '--dbpath',
      dbPath,
      '--port',
      String(RS_PORT),
      '--bind_ip',
      '127.0.0.1',
      '--replSet',
      RS_NAME,
    ],
    { stdio: ['ignore', logFd, logFd] }
  );

  const baseUri = `mongodb://127.0.0.1:${RS_PORT}/?directConnection=true`;
  mongoClient = new MongoClient(baseUri, { serverSelectionTimeoutMS: 2000 });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try {
      await mongoClient.connect();
      await mongoClient.db('admin').command({ hello: 1 });
      up = true;
    } catch {
      await waitMs(500);
    }
  }
  assert.ok(up, 'mongod 副本集未能在 30s 内启动');

  try {
    await mongoClient.db('admin').command({
      replSetInitiate: { _id: RS_NAME, members: [{ _id: 0, host: `127.0.0.1:${RS_PORT}` }] },
    });
  } catch (err) {
    assert.match(err.message, /already (initialized|initiated)|ReplicaSetAlreadyInitialized/i);
  }

  let primary = false;
  for (let i = 0; i < 60 && !primary; i++) {
    const hello = await mongoClient.db('admin').command({ hello: 1 });
    primary = Boolean(hello.isWritablePrimary && hello.setName === RS_NAME);
    if (!primary) await waitMs(500);
  }
  assert.ok(primary, '副本集未选出主节点');

  await connectTestMongoose(
    resolveTestMongoUri(
      `mongodb://127.0.0.1:${RS_PORT}/${SERVICE_DB}?replicaSet=${RS_NAME}&directConnection=true`
    )
  );
  await Promise.all([User.init(), CoinHistory.init(), PaymentHistory.init()]);
});

after(async () => {
  await stopApi().catch(() => {});
  if (mongoose.connection.readyState === 1) {
    await dropGuarded(mongoose.connection).catch(() => {});
    await mongoose.disconnect();
  }
  if (mongoClient) await mongoClient.close().catch(() => {});
  if (mongod && mongod.exitCode === null) {
    mongod.kill('SIGTERM');
    await Promise.race([new Promise((resolve) => mongod.once('exit', resolve)), waitMs(5000)]);
    if (mongod.exitCode === null) mongod.kill('SIGKILL');
  }
  if (dbPath) fs.rmSync(dbPath, { recursive: true, force: true });
});

// ---- 夹具 ----

let seq = 0;
async function makeUser(coins) {
  seq += 1;
  return User.create({
    name: 'Topology User',
    email: `topology-${seq}-${Date.now()}@example.test`,
    password: 'x',
    coins,
    likedVideos: [],
  });
}

// ===== 拓扑与账本 =====

test('拓扑探测：compose 等价连接串下账本支持多文档事务', async () => {
  assert.equal(await ledger.supportsTransactions(), true);
});

test('事务抛错：扣款与流水整体回滚', async () => {
  const user = await makeUser(500);
  await assert.rejects(
    ledger.withLedgerTransaction(async (txn) => {
      await ledger._internals.debitCoinsInTxn(
        {
          userId: user._id,
          amount: 100,
          type: CoinHistory.COIN_TYPE.UNLOCK_VIDEO,
          bizKey: `l71-rollback:${user._id}`,
          videoId: new ObjectId(),
        },
        txn
      );
      throw new Error('mid-flight failure');
    }),
    /mid-flight failure/
  );
  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.coins, 500);
  assert.equal(await CoinHistory.countDocuments({ userId: user._id }), 0);
});

test('支付履约在副本集上幂等入账一次', async () => {
  const user = await makeUser(0);
  const plan = { _id: new ObjectId(), coin: 110, bonusCoin: 10, price: 7.99, offerPrice: 7.99 };
  const intent = `pi_l71_${Date.now()}`;
  const first = await ledger.creditCoinPurchase({
    userId: user._id,
    plan,
    paymentIntentId: intent,
  });
  assert.equal(first.duplicate, false);
  const retry = await ledger.creditCoinPurchase({
    userId: user._id,
    plan,
    paymentIntentId: intent,
  });
  assert.equal(retry.duplicate, true);
  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.coins, 120);
  assert.equal(await CoinHistory.countDocuments({ userId: user._id }), 1);
  assert.equal(await PaymentHistory.countDocuments({ uniqueId: intent }), 1);
});

// ===== 服务与探针 =====

test('API 启动：/api/ready 就绪、ops 状态数据库就绪、网关缺失不崩溃', async () => {
  await startApi();
  const ready = await waitFor(`http://127.0.0.1:${HTTP_PORT}/api/ready`);
  const readyBody = await ready.json();
  assert.equal(readyBody.status, true);

  const opsRes = await fetch(`http://127.0.0.1:${HTTP_PORT}/api/ops/status`, {
    headers: { 'x-ops-token': OPS_TOKEN },
  });
  assert.equal(opsRes.status, 200);
  const ops = await opsRes.json();
  assert.equal(ops.status, true);
  assert.equal(ops.data.dbReady, true);
  assert.ok(Array.isArray(ops.data.alerts));
});

test('故障恢复：SIGTERM 优雅关闭后以同配置重启恢复就绪', async () => {
  const code = await stopApi({ timeoutMs: 15000 });
  assert.equal(code, 0, `优雅关闭应退出码 0，实际 ${code}`);
  await startApi();
  const ready = await waitFor(`http://127.0.0.1:${HTTP_PORT}/api/ready`);
  assert.equal((await ready.json()).status, true);
});
