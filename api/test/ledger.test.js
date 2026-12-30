'use strict';

/**
 * L17 钱包流水与解锁事务回归。
 *
 * 真实副本集验证：测试自带的单节点 mongod 副本集（本机 MongoDB 7.0），
 * 未触碰既有 27017 独立实例；隔离库 lumedrama_l17_ledger / lumedrama_l17_http。
 *
 * 覆盖：条件余额、幂等键重试、并发不透支、同键并发只扣一次、
 * 事务抛错整体回滚、单集/批量解锁一致、签到发奖、支付履约幂等、
 * 旧重复流水的保留审计轨迹修复，以及经 HTTP 路由的端到端一致性。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, createTestConnection, dropGuarded } = require('./helpers/test-db');
const bcrypt = require('bcryptjs');
const { MongoClient } = require('mongodb');

const ledger = require('../services/ledger');
const { grantVip } = require('../services/vip-policy');
const User = require('../models/User');
const CoinHistory = require('../models/CoinHistory');
const UnlockHistory = require('../models/UnlockHistory');
const PaymentHistory = require('../models/PaymentHistory');
const { ObjectId } = mongoose.Types;

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const EVIDENCE_DIR = path.join(
  REPO_ROOT,
  'docs',
  'plans',
  '2026-12-09-short-drama-loop',
  'evidence'
);

const MONGOD_BIN = process.env.MONGOD_BIN || 'C:\\Program Files\\MongoDB\\Server\\7.0\\bin\\mongod.exe';
const RS_PORT = Number(process.env.L17_RS_PORT || 27018);
const RS_NAME = 'rs-l17';
const SERVICE_DB = 'lumedrama_test_l17_ledger';
const HTTP_DB = 'lumedrama_test_l17_http';
const HTTP_PORT = Number(process.env.L17_HTTP_PORT || 18118);
const CLIENT_KEY = 'l17-client-key';
const PASSWORD = 'LedgerPassw0rd!17';

let mongod = null;
let dbPath = null;
let mongoClient = null;
let httpChild = null;
let connHttp = null;

async function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer(base, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await waitMs(250);
  }
  throw new Error(`API 未就绪：${base}`);
}

before(async () => {
  assert.ok(fs.existsSync(MONGOD_BIN), `未找到 mongod：${MONGOD_BIN}`);

  dbPath = fs.mkdtempSync(path.join(REPO_ROOT, '.l17-rs-'));
  const logFd = fs.openSync(path.join(EVIDENCE_DIR, 'V17-mongod-rs.log'), 'a');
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
  await Promise.all([
    User.init(),
    CoinHistory.init(),
    UnlockHistory.init(),
    PaymentHistory.init(),
  ]);
});

after(async () => {
  if (httpChild && httpChild.exitCode === null && !httpChild.killed) {
    httpChild.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => httpChild.once('exit', resolve)),
      waitMs(5000),
    ]);
    if (httpChild.exitCode === null) httpChild.kill('SIGKILL');
  }
  if (connHttp) {
    await dropGuarded(connHttp).catch(() => {});
    await connHttp.close();
  }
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
    name: 'Ledger User',
    email: `ledger-${seq}-${Date.now()}@example.test`,
    password: PASSWORD,
    coins,
    likedVideos: [],
  });
}

function vid() {
  return new ObjectId();
}

// ===== 服务层 =====

test('拓扑探测：首次 hello 失败不得以单机方式写账，重试仍可用事务', async (t) => {
  const user = await makeUser(100);
  const db = mongoose.connection.db;
  t.mock.method(db, 'admin', () => ({
    command: async () => { throw new Error('hello unavailable'); },
  }), { times: 1 });
  await assert.rejects(ledger.debitCoins({
    userId: user._id,
    amount: 10,
    type: CoinHistory.COIN_TYPE.UNLOCK_VIDEO,
    bizKey: `probe-failure:${user._id}`,
    videoId: vid(),
  }), /hello unavailable/);
  assert.equal((await User.findById(user._id).lean()).coins, 100);
  assert.equal(await CoinHistory.countDocuments({ userId: user._id }), 0);
  assert.equal(await ledger.supportsTransactions(), true);
});

test('拓扑探测：当前连接支持多文档事务', async () => {
  assert.equal(await ledger.supportsTransactions(), true);
});

test('扣款：余额不足被拒且不产生余额/流水变化', async () => {
  const user = await makeUser(50);
  const result = await ledger.debitCoins({
    userId: user._id,
    amount: 100,
    type: CoinHistory.COIN_TYPE.UNLOCK_VIDEO,
    bizKey: `k-insufficient:${user._id}`,
    videoId: vid(),
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'INSUFFICIENT');
  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.coins, 50);
  assert.equal(await CoinHistory.countDocuments({ userId: user._id }), 0);
});

test('扣款成功 + 同键重试仅扣一次', async () => {
  const user = await makeUser(1000);
  const video = vid();
  const first = await ledger.debitCoins({
    userId: user._id,
    amount: 100,
    type: CoinHistory.COIN_TYPE.UNLOCK_VIDEO,
    bizKey: `k-debit:${user._id}`,
    videoId: video,
  });
  assert.equal(first.ok, true);
  assert.equal(first.duplicate, false);

  const retry = await ledger.debitCoins({
    userId: user._id,
    amount: 100,
    type: CoinHistory.COIN_TYPE.UNLOCK_VIDEO,
    bizKey: `k-debit:${user._id}`,
    videoId: video,
  });
  assert.equal(retry.duplicate, true);

  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.coins, 900);
  const rows = await CoinHistory.find({ userId: user._id }).lean();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].coin, -100);
  assert.equal(String(rows[0].videoId), String(video));
});

test('入账成功 + 同键重试仅入一次（含额外字段增量）', async () => {
  const user = await makeUser(0);
  const params = {
    userId: user._id,
    amount: 110,
    type: CoinHistory.COIN_TYPE.COIN_PLAN,
    bizKey: `k-credit:${user._id}`,
    extraIncrements: { purchasedCoin: 110 },
    paymentGateway: 'stripe',
    uniqueId: 'pi_test_ledger',
  };
  const first = await ledger.creditCoins(params);
  assert.equal(first.duplicate, false);
  const retry = await ledger.creditCoins(params);
  assert.equal(retry.duplicate, true);

  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.coins, 110);
  assert.equal(fresh.purchasedCoin, 110);
  assert.equal(await CoinHistory.countDocuments({ userId: user._id }), 1);
});

test('并发扣款：不透支且仅成功次数等于可扣次数', async () => {
  const user = await makeUser(300);
  const results = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      ledger.debitCoins({
        userId: user._id,
        amount: 100,
        type: CoinHistory.COIN_TYPE.UNLOCK_VIDEO,
        bizKey: `k-concurrent:${user._id}:${i}`,
        videoId: vid(),
      })
    )
  );
  const okCount = results.filter((r) => r.ok && !r.duplicate).length;
  const insufficient = results.filter((r) => !r.ok && r.code === 'INSUFFICIENT').length;
  assert.equal(okCount, 3);
  assert.equal(insufficient, 2);

  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.coins, 0);
  assert.equal(await CoinHistory.countDocuments({ userId: user._id }), 3);
});

test('并发同业务键：只生效一次', async () => {
  const user = await makeUser(1000);
  const video = vid();
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      ledger.debitCoins({
        userId: user._id,
        amount: 100,
        type: CoinHistory.COIN_TYPE.UNLOCK_VIDEO,
        bizKey: `k-concurrent-same:${user._id}`,
        videoId: video,
      })
    )
  );
  assert.ok(results.every((r) => r.ok), '并发同键请求不应报错');
  const charged = results.filter((r) => !r.duplicate).length;
  assert.equal(charged, 1);

  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.coins, 900);
  assert.equal(await CoinHistory.countDocuments({ userId: user._id }), 1);
});

test('事务中抛错：扣款与流水整体回滚', async () => {
  const user = await makeUser(500);
  await assert.rejects(
    ledger.withLedgerTransaction(async (txn) => {
      await ledger._internals.debitCoinsInTxn(
        {
          userId: user._id,
          amount: 100,
          type: CoinHistory.COIN_TYPE.UNLOCK_VIDEO,
          bizKey: `k-rollback:${user._id}`,
          videoId: vid(),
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

test('付费解锁：扣款/流水/解锁一致，重试不重复扣', async () => {
  const user = await makeUser(500);
  const video = vid();
  const first = await ledger.unlockPaidVideo({
    userId: user._id,
    shortVideoId: video,
    cost: 195,
  });
  assert.equal(first.ok, true);
  assert.equal(first.duplicate, false);

  const retry = await ledger.unlockPaidVideo({
    userId: user._id,
    shortVideoId: video,
    cost: 195,
  });
  assert.equal(retry.duplicate, true);

  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.coins, 305);
  assert.equal(await UnlockHistory.countDocuments({ user: user._id }), 1);
  assert.equal(await CoinHistory.countDocuments({ userId: user._id }), 1);
});

test('付费解锁：余额不足不产生解锁记录', async () => {
  const user = await makeUser(10);
  const video = vid();
  const result = await ledger.unlockPaidVideo({ userId: user._id, shortVideoId: video, cost: 195 });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'INSUFFICIENT');
  assert.equal(await UnlockHistory.countDocuments({ user: user._id }), 0);
  assert.equal(await CoinHistory.countDocuments({ userId: user._id }), 0);
});

test('批量自动解锁：汇总扣款、逐条幂等、已解锁跳过', async () => {
  const user = await makeUser(100);
  const v1 = vid();
  const v2 = vid();
  const v3 = vid();

  const first = await ledger.unlockEpisodesAuto({
    userId: user._id,
    videos: [
      { _id: v1, coin: 10 },
      { _id: v2, coin: 20 },
    ],
  });
  assert.equal(first.ok, true);
  assert.equal(first.unlocked.length, 2);

  const repeatSame = await ledger.unlockEpisodesAuto({
    userId: user._id,
    videos: [
      { _id: v1, coin: 10 },
      { _id: v2, coin: 20 },
    ],
  });
  assert.equal(repeatSame.duplicate, true);
  assert.equal(repeatSame.unlocked.length, 0);

  // 混合请求：v2 已解锁跳过，仅对 v3 计费
  const mixed = await ledger.unlockEpisodesAuto({
    userId: user._id,
    videos: [
      { _id: v2, coin: 20 },
      { _id: v3, coin: 5 },
    ],
  });
  assert.equal(mixed.duplicate, false);
  assert.equal(mixed.unlocked.length, 1);

  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.coins, 65); // 100 - 10 - 20 - 5
  const rows = await UnlockHistory.find({ user: user._id, unlockType: 'auto' }).lean();
  assert.equal(rows.length, 3);
  assert.equal(await CoinHistory.countDocuments({ userId: user._id }), 2); // 两批各一条汇总
});

test('每日签到发奖：同日幂等，余额/奖励币/流水一致', async () => {
  const user = await makeUser(0);
  const today = new Date().toISOString().split('T')[0];
  const first = await ledger.creditDailyCheckIn({ userId: user._id, reward: 10, today, streak: 1 });
  assert.equal(first.duplicate, false);
  const retry = await ledger.creditDailyCheckIn({ userId: user._id, reward: 10, today, streak: 1 });
  assert.equal(retry.duplicate, true);

  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.coins, 10);
  assert.equal(fresh.rewardCoin, 10);
  assert.equal(fresh.dailyCheckIn.streak, 1);
  assert.equal(await CoinHistory.countDocuments({ userId: user._id }), 1);
});

test('支付履约：余额/purchasedCoin/套餐流水/金币流水同事务且可重放', async () => {
  const user = await makeUser(0);
  const plan = {
    _id: vid(),
    coin: 100,
    bonusCoin: 10,
    price: 9.99,
    offerPrice: 7.5,
  };
  const pid = `pi_test_${Date.now()}`;
  const first = await ledger.creditCoinPurchase({ userId: user._id, plan, paymentIntentId: pid });
  assert.equal(first.duplicate, false);
  const replay = await ledger.creditCoinPurchase({ userId: user._id, plan, paymentIntentId: pid });
  assert.equal(replay.duplicate, true);

  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.coins, 110);
  assert.equal(fresh.purchasedCoin, 110);
  assert.equal(await PaymentHistory.countDocuments({ user: user._id, uniqueId: pid }), 1);
  assert.equal(await CoinHistory.countDocuments({ userId: user._id }), 1);
});

test('VIP 履约：同一支付意图并发授予只延长一次并只记一笔', async () => {
  const user = await makeUser(0);
  const input = {
    userId: user._id, plan: { _id: vid(), validityType: 'day', validity: 1 },
    from: new Date('2040-03-01T00:00:00Z'), paymentIntentId: 'pi_vip_replay',
  };
  const results = await Promise.all([grantVip(input), grantVip(input)]);
  assert.equal(results.filter((r) => !r.duplicate).length, 1);
  assert.equal(await PaymentHistory.countDocuments({ uniqueId: input.paymentIntentId }), 1);
  const saved = await User.findById(user._id).lean();
  assert.equal(saved.planExpiry.toISOString(), '2040-03-02T00:00:00.000Z');
});

test('VIP 履约：同一用户的两笔不同支付并发时都要累计期限', async () => {
  const user = await makeUser(0);
  const plan = { _id: vid(), validityType: 'day', validity: 1 };
  await Promise.all(['pi_vip_first', 'pi_vip_second'].map((paymentIntentId) =>
    grantVip({ userId: user._id, plan, paymentIntentId, from: new Date('2040-03-01T00:00:00Z') })
  ));
  const saved = await User.findById(user._id).lean();
  assert.equal(saved.planExpiry.toISOString(), '2040-03-03T00:00:00.000Z');
  assert.equal(await PaymentHistory.countDocuments({ user: user._id }), 2);
});

test('VIP 履约：流水写入失败时回滚会员变动，重试只授予一次', async () => {
  const user = await makeUser(0);
  const grant = (planId) => grantVip({
    userId: user._id, plan: { _id: planId, validityType: 'day', validity: 1 },
    from: new Date('2040-03-01T00:00:00Z'), paymentIntentId: 'pi_vip_retry',
  });
  await assert.rejects(grant('invalid-plan-id'), { name: 'ValidationError' });
  const saved = await User.findById(user._id).lean();
  assert.equal(saved.planExpiry, null);
  assert.equal(saved.isVip, false);
  assert.equal(await PaymentHistory.countDocuments({ user: user._id }), 0);
  const retry = await grant(vid());
  assert.equal(retry.planExpiry.toISOString(), '2040-03-02T00:00:00.000Z');
  assert.equal(await PaymentHistory.countDocuments({ user: user._id }), 1);
});

test('旧重复流水：保留原始行，追加修正行，可重复执行', async () => {
  const user = await makeUser(10);
  const dupKey = `dup-${Date.now()}`;
  await CoinHistory.create([
    { userId: user._id, type: 2, coin: 10, uniqueId: dupKey },
    { userId: user._id, type: 2, coin: 10, uniqueId: dupKey },
  ]);

  const groups = await ledger.findDuplicateCoinGroups();
  const target = groups.find((g) => g._id.uniqueId === dupKey);
  assert.ok(target, '应检出重复组');
  assert.equal(target.count, 2);

  const dry = await ledger.repairDuplicateCoinGroups({ dryRun: true });
  assert.equal(dry.length, 1);
  assert.equal(dry[0].correction, -10);
  assert.equal(await CoinHistory.countDocuments({ userId: user._id }), 2, 'dryRun 不应写修正行');

  const repaired = await ledger.repairDuplicateCoinGroups({});
  assert.equal(repaired.length, 1);
  const rows = await CoinHistory.find({ userId: user._id }).lean();
  assert.equal(rows.length, 3, '原始 2 行 + 修正 1 行，审计轨迹保留');
  const net = rows.reduce((sum, r) => sum + r.coin, 0);
  assert.equal(net, 10, '修正后流水净额应等于业务余额 10');
  const fixRows = rows.filter((r) => r.type === ledger.LEDGER_FIX_TYPE);
  assert.equal(fixRows.length, 1);
  assert.equal(fixRows[0].coin, -10);

  const repairedAgain = await ledger.repairDuplicateCoinGroups({});
  assert.equal(repairedAgain.length, 1, '重复执行仍报告同一组');
  assert.equal(
    await CoinHistory.countDocuments({ userId: user._id }),
    3,
    '重复执行不得再补修正行'
  );
  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.coins, 10, '修复只动流水口径，不动用户余额');
});

// ===== HTTP 路由层 =====

async function seedHttpDb() {
  const uri = resolveTestMongoUri(
    `mongodb://127.0.0.1:${RS_PORT}/${HTTP_DB}?directConnection=true&replicaSet=${RS_NAME}`
  );
  const conn = await createTestConnection(uri);
  await dropGuarded(conn);
  const userDocs = await conn.db.collection('users').insertMany([
    {
      name: 'R1',
      email: 'r1@example.test',
      password: bcrypt.hashSync(PASSWORD, 10),
      coins: 500,
      coin: 500,
      likedVideos: [],
      dailyCheckIn: { lastDate: '', streak: 0 },
    },
    {
      name: 'R2',
      email: 'r2@example.test',
      password: bcrypt.hashSync(PASSWORD, 10),
      coins: 500,
      coin: 500,
      likedVideos: [],
      dailyCheckIn: { lastDate: '', streak: 0 },
    },
    {
      name: 'R3',
      email: 'r3@example.test',
      password: bcrypt.hashSync(PASSWORD, 10),
      coins: 5,
      coin: 5,
      likedVideos: [],
      dailyCheckIn: { lastDate: '', streak: 0 },
    },
    {
      name: 'R4',
      email: 'r4@example.test',
      password: bcrypt.hashSync(PASSWORD, 10),
      coins: 0,
      coin: 0,
      likedVideos: [],
      dailyCheckIn: { lastDate: '', streak: 0 },
    },
  ]);
  const ids = Object.values(userDocs.insertedIds);
  const videos = await conn.db.collection('shortvideos').insertMany([
    { _id: new ObjectId(), isLocked: true, coin: 195, episodeNumber: 1, videoUrl: '/x1.mp4' },
    { _id: new ObjectId(), isLocked: true, coin: 195, episodeNumber: 2, videoUrl: '/x2.mp4' },
    { _id: new ObjectId(), isLocked: true, coin: 20, episodeNumber: 3, videoUrl: '/x3.mp4' },
    { _id: new ObjectId(), isLocked: true, coin: 30, episodeNumber: 4, videoUrl: '/x4.mp4' },
    { _id: new ObjectId(), isLocked: true, coin: 195, episodeNumber: 5, videoUrl: '/x5.mp4' },
  ]);
  const videoIds = Object.values(videos.insertedIds);
  await conn.db.collection('settings').insertOne({
    siteName: 'Lume Drama',
    stripeSwitch: true,
    // L19：HTTP 端到端用例显式开启广告奖励/解锁开关（默认关闭是生产口径）
    adRewardSwitch: true,
    adUnlockSwitch: true,
    // L20：账本用例聚焦扣款/解锁，显式关闭试看集以固定付费墙语义
    freeEpisodesForNonVip: 0,
    currency: { name: 'USD', symbol: '$', countryCode: 'USA', currencyCode: 'USD', isDefault: true },
  });
  await conn.db.collection('dailyrewards').insertMany(
    Array.from({ length: 7 }, (_, i) => ({ day: i + 1, dailyRewardCoin: 10 * (i + 1) }))
  );
  await conn.close();
  return { ids, videoIds };
}

function spawnHttpServer(uri) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(HTTP_PORT),
      MONGO_URI: uri,
      NODE_ENV: 'test',
      CLIENT_KEY,
      ADMIN_KEY: 'l17-admin-key-0123456789',
      JWT_SECRET: 'l17-http-secret-0123456789',
      RATE_LIMIT_MAX: '100000',
      AUTH_RATE_LIMIT_MAX: '10000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api:${HTTP_PORT}] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api:${HTTP_PORT}] ${chunk}`));
  return child;
}

async function loginHttp(email) {
  const res = await fetch(`http://127.0.0.1:${HTTP_PORT}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const body = await res.json();
  assert.equal(body.status, true, `登录失败：${email}`);
  return body.data.token;
}

test('路由端到端：解锁/广告/批量/签到全部经账本且结果一致', async () => {
  const uri = resolveTestMongoUri(
    `mongodb://127.0.0.1:${RS_PORT}/${HTTP_DB}?replicaSet=${RS_NAME}&directConnection=true`
  );
  const { ids, videoIds } = await seedHttpDb();
  httpChild = spawnHttpServer(uri);
  await waitForServer(`http://127.0.0.1:${HTTP_PORT}`);
  connHttp = await createTestConnection(uri);
  const headers = (token) => ({
    key: CLIENT_KEY,
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  });

  // 单集付费解锁 + 重试不再扣款
  const t1 = await loginHttp('r1@example.test');
  const d1 = await fetch(`http://127.0.0.1:${HTTP_PORT}/api/client/shortVideo/deductCoinForVideoView`, {
    method: 'POST',
    headers: headers(t1),
    body: JSON.stringify({ shortVideoId: String(videoIds[0]) }),
  });
  assert.equal((await d1.json()).message, 'Unlocked');
  const d1again = await fetch(
    `http://127.0.0.1:${HTTP_PORT}/api/client/shortVideo/deductCoinForVideoView`,
    {
      method: 'POST',
      headers: headers(t1),
      body: JSON.stringify({ shortVideoId: String(videoIds[0]) }),
    }
  );
  assert.equal((await d1again.json()).message, 'Unlocked');
  const r1 = await connHttp.db.collection('users').findOne({ _id: ids[0] });
  assert.equal(r1.coins, 305);
  assert.equal(
    await connHttp.db.collection('unlockhistories').countDocuments({ user: ids[0] }),
    1
  );

  // 广告解锁重复上报只有一条
  const t2 = await loginHttp('r2@example.test');
  for (let i = 0; i < 2; i++) {
    const ad = await fetch(
      `http://127.0.0.1:${HTTP_PORT}/api/client/shortVideo/viewAdToUnlockVideo`,
      {
        method: 'POST',
        headers: headers(t2),
        body: JSON.stringify({ shortVideoId: String(videoIds[1]) }),
      }
    );
    assert.equal(ad.status, 200);
  }
  // 批量解锁 [v3, v4] = 20 + 30
  const auto = await fetch(
    `http://127.0.0.1:${HTTP_PORT}/api/client/shortVideo/unlockEpisodesAutomatically`,
    {
      method: 'POST',
      headers: headers(t2),
      body: JSON.stringify({ shortVideoIds: [String(videoIds[2]), String(videoIds[3])] }),
    }
  );
  assert.equal(auto.status, 200);
  const r2 = await connHttp.db.collection('users').findOne({ _id: ids[1] });
  assert.equal(r2.coins, 450);
  assert.equal(
    await connHttp.db.collection('unlockhistories').countDocuments({ user: ids[1], unlockType: 'ad' }),
    1
  );
  assert.equal(
    await connHttp.db.collection('unlockhistories').countDocuments({ user: ids[1], unlockType: 'auto' }),
    2
  );

  // 余额不足
  const t3 = await loginHttp('r3@example.test');
  const poor = await fetch(
    `http://127.0.0.1:${HTTP_PORT}/api/client/shortVideo/deductCoinForVideoView`,
    {
      method: 'POST',
      headers: headers(t3),
      body: JSON.stringify({ shortVideoId: String(videoIds[4]) }),
    }
  );
  assert.equal(poor.status, 400);
  assert.equal((await poor.json()).message, 'Insufficient coins');
  const r3 = await connHttp.db.collection('users').findOne({ _id: ids[2] });
  assert.equal(r3.coins, 5);

  // 签到发奖一次，同日重试 400
  const t4 = await loginHttp('r4@example.test');
  const checkIn = await fetch(
    `http://127.0.0.1:${HTTP_PORT}/api/client/dailyCoinReward/handleDailyCheckInReward`,
    { method: 'POST', headers: headers(t4), body: '{}' }
  );
  assert.equal(checkIn.status, 200);
  const checkInBody = await checkIn.json();
  assert.equal(checkInBody.data.reward, 10);
  const checkInAgain = await fetch(
    `http://127.0.0.1:${HTTP_PORT}/api/client/dailyCoinReward/handleDailyCheckInReward`,
    { method: 'POST', headers: headers(t4), body: '{}' }
  );
  assert.equal(checkInAgain.status, 400);
  assert.equal((await checkInAgain.json()).message, 'Already checked in today');
  const r4 = await connHttp.db.collection('users').findOne({ _id: ids[3] });
  assert.equal(r4.coins, 10);
  assert.equal(await connHttp.db.collection('coinhistories').countDocuments({ userId: ids[3] }), 1);
});
