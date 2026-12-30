'use strict';

/**
 * L87 扩展数据请求回归（V87-A~H）。
 *
 * - V87-A：两个合成账户经真实用户入口导出，核对字段白名单、主体归属与跨用户隔离；
 * - V87-B：501 条以上且同创建时间的数据稳定排序、总量/续页语义与单页上限；
 * - V87-C：H5 举报正文只走 JSON，运营可结案，URL 与普通日志无正文；
 * - V87-D：删除后按主体处置，财务/举报最小事实、期限与审计可对账，注入失败后重试可续做；
 * - V87-E：资料读取失败的主体保护，缺联系方式/共享邮箱的邮件范围延后处置；
 * - V87-F：并发唯一认领，以及留存计数/本地媒体/完成状态的检查点续做；
 * - V87-G：缺 createdAt 历史记录的分页游标语义与 HTTP truncated 合约；
 * - V87-H：真实解析链下表单举报被拒（415），JSON 入口保持可用；
 * - V87-I：两独立进程抢同一主体，数据库级执行归属防重复执行与迟到覆盖；
 * - V87-J：HTTP 删除终态写失败有可查回执，凭 requestId+邮箱经原入口恢复；
 * - V87-K：前后台同邮箱投递按受众隔离，历史无归属记录不被前台删除；
 * - V87-L：有日期页切换到缺/空日期页不漏行、不重复；
 * - V87-M：认领索引迁移定向维护，保留独立运维索引；
 * - V87-N：DELETE 入口对 busy/superseded/alreadyCompleted/普通完成返回与台账一致的 HTTP 处理中或完成状态。
 */

// 仅测试进程：把跨进程执行租约缩短到 1.5s，供 V87-N 真实 HTTP 场景快速验证接管。
process.env.DATA_REQUEST_EXECUTION_LEASE_MS = '1500';

const { test, before, after, describe } = require('node:test');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { spawn, spawnSync } = require('node:child_process');
const express = require('express');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const ROOT = path.resolve(API_DIR, '..');
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l87_drq', 'DATA_REQUEST_MONGO_URI');
const CLIENT_KEY = 'l87-client-key-0123456789';
const ADMIN_KEY = 'l87-admin-key-0123456789abcdef';
const JWT_SECRET = 'l87-jwt-secret-0123456789abcdef';
let UPLOAD_DIR;
let WORKER_FILE;
let RELEASE_FILE;
const avatarPath = (name) => `/uploads/${path.basename(UPLOAD_DIR)}/${name}.png`;

const User = require('../models/User');
const Admin = require('../models/Admin');
const WatchHistory = require('../models/WatchHistory');
const SearchHistory = require('../models/SearchHistory');
const UnlockHistory = require('../models/UnlockHistory');
const UserVideoList = require('../models/UserVideoList');
const Notification = require('../models/Notification');
const CoinHistory = require('../models/CoinHistory');
const PaymentHistory = require('../models/PaymentHistory');
const Order = require('../models/Order');
const DataRequest = require('../models/DataRequest');
const Report = require('../models/Report');
const AttributionEvent = require('../models/AttributionEvent');
const EmailToken = require('../models/EmailToken');
const EmailOutbox = require('../models/EmailOutbox');
const RateLimitEntry = require('../models/RateLimitEntry');
const { signClientToken, signAdminToken } = require('../lib/session');
const { hashIdentifier, maskEmail } = require('../lib/privacy');
const { logger } = require('../lib/logger');
const {
  DATA_INVENTORY,
  EXPORT_FIELD_ALLOWLIST,
  LEGAL_RETENTION_YEARS,
  REPORT_RETENTION_YEARS,
  ATTRIBUTION_RETENTION_YEARS,
  EXPORT_LIMIT_PER_COLLECTION,
  buildExportSnapshot,
  requestExport,
  requestDeletion,
  recoverDeletion,
  getRequestStatusById,
  contactHashOf,
} = require('../services/data-requests');

let server;
let base;
let admin;
let adminToken;
let seq = 0;

async function startRouter() {
  const app = express();
  // 镜像 api/app.js：json 与 urlencoded 都挂载，验证真实解析链下的 Content-Type 门控。
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use('/api/client', require('../routes/client'));
  app.use('/api/admin/admin', require('../routes/admin'));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
}

before(async () => {
  process.env.JWT_SECRET = JWT_SECRET;
  process.env.CLIENT_KEY = CLIENT_KEY;
  process.env.ADMIN_KEY = ADMIN_KEY;
  await connectTestMongoose(MONGO_URI, { serverSelectionTimeoutMS: 10000 });
  await dropGuarded(mongoose.connection);
  // Reset removed the indexes created at model initialization. The shared
  // email fixture requires both a unique user email and a unique rate bucket.
  await Promise.all([User.syncIndexes(), RateLimitEntry.syncIndexes()]);
  fs.mkdirSync(path.join(API_DIR, 'uploads'), { recursive: true });
  UPLOAD_DIR = fs.mkdtempSync(path.join(API_DIR, 'uploads', 'l87-test-'));
  WORKER_FILE = path.join(UPLOAD_DIR, 'v87i-worker.cjs');
  RELEASE_FILE = path.join(UPLOAD_DIR, 'v87i-release.txt');
  admin = await Admin.create({
    name: 'L87 Admin',
    email: `l87_admin_${Date.now().toString(36)}@example.test`,
    password: 'Admin-Passw0rd!',
  });
  adminToken = signAdminToken(admin, process.env);
  await startRouter();
});

after(async () => {
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  try {
    if (UPLOAD_DIR) fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
    if (mongoose.connection.readyState === 1) {
      await Promise.allSettled(Object.values(mongoose.models).map((model) => model.init()));
      await dropGuarded(mongoose.connection);
    }
  } finally {
    await mongoose.disconnect();
  }
});

const ALL_MODELS = [
  WatchHistory, SearchHistory, UnlockHistory, UserVideoList, Notification,
  CoinHistory, PaymentHistory, Order, DataRequest, Report, AttributionEvent,
  EmailToken, EmailOutbox, RateLimitEntry, Admin, User,
];

async function resetFixtures() {
  for (const M of ALL_MODELS) await M.deleteMany({});
  admin = await Admin.create({
    name: 'L87 Admin',
    email: `l87_admin_${Date.now().toString(36)}_${(seq++).toString(36)}@example.test`,
    password: 'Admin-Passw0rd!',
  });
  adminToken = signAdminToken(admin, process.env);
}

function nextEmail(tag) {
  seq += 1;
  return `l87_${tag}_${seq}_${Date.now().toString(36)}@example.test`;
}

async function seedUser(tag, { avatar = true } = {}) {
  const image = avatar ? avatarPath(tag) : '';
  const user = await User.create({
    email: nextEmail(tag),
    name: `L87 ${tag}`,
    password: 'Secret-Passw0rd!',
    image,
    loginType: 1,
  });
  if (avatar) fs.writeFileSync(path.join(UPLOAD_DIR, `${tag}.png`), 'png-bytes');
  return user;
}

function authHeaders(token) {
  return { key: CLIENT_KEY, Authorization: `Bearer ${token}` };
}

async function exportHttp(user, body = {}) {
  const token = signClientToken(user, process.env);
  const res = await fetch(`${base}/api/client/user/requestDataExport`, {
    method: 'POST',
    headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function seedBusinessData(user, tag) {
  const videoId = new mongoose.Types.ObjectId();
  const otherId = new mongoose.Types.ObjectId();
  const watch = await WatchHistory.create({ user: user._id, shortVideo: otherId, currentWatchTime: 7 });
  const search = await SearchHistory.create({ user: user._id, keyword: `搜索-${tag}` });
  const unlock = await UnlockHistory.create({ user: user._id, shortVideo: otherId });
  const list = await UserVideoList.create({ user: user._id, shortVideo: otherId });
  const notification = await Notification.create({ userId: user._id, title: `通知-${tag}` });
  const coin = await CoinHistory.create({ userId: user._id, type: 1, coin: 100, price: 1 });
  const payment = await PaymentHistory.create({
    user: user._id, planType: 'vip', price: 9.9, paymentGateway: 'stripe', status: 'success',
  });
  const order = await Order.create({
    user: user._id, productType: 'vip', currencyCode: 'USD', amountMinor: 990, status: 'success',
  });

  const tokenDoc = await EmailToken.create({
    tokenHash: `token-hash-${tag}-SECRET`,
    kind: 'user',
    targetId: user._id,
    purpose: 'reset',
    email: user.email,
    credentialVersion: 1,
    expiresAt: new Date(Date.now() + 3600 * 1000),
  });
  const verifyBucket = await RateLimitEntry.create({
    bucket: `client:verify:${user._id}`, count: 2, expiresAt: new Date(Date.now() + 600 * 1000),
  });
  let forgotBucket;
  try {
    forgotBucket = await RateLimitEntry.create({
      bucket: `client:forgot:${hashIdentifier(user.email)}`, count: 1, expiresAt: new Date(Date.now() + 600 * 1000),
    });
  } catch (err) {
    // 共享邮箱场景下 forgot 桶按邮箱唯一，只应存在一个；复用既有桶。
    if (!err || err.code !== 11000) throw err;
  }
  const outbox = await EmailOutbox.create({
    to: '',
    toHash: hashIdentifier(user.email),
    toMasked: maskEmail(user.email),
    subject: '重置你的密码',
    text: `https://example.test/reset?token=${tag}-OUTBOX-SECRET`,
    purpose: 'reset',
    channel: 'test',
    delivered: false,
    reason: 'no-real-channel-configured',
  });
  const report = await Report.create({
    userId: user._id,
    type: 'video',
    videoId: String(videoId),
    reason: `举报正文-${tag}-SECRET`,
    status: 'open',
    timeline: [{ at: new Date(), by: String(user._id), action: 'submit', note: '' }],
  });
  const attribution = await AttributionEvent.create({
    eventId: `evt_${tag}_${Date.now().toString(36)}`,
    type: 'play',
    userId: user._id,
    channel: { source: 'share', medium: 'video', campaign: `campaign-${tag}` },
    ts: new Date(),
  });
  const attribution2 = await AttributionEvent.create({
    eventId: `evt_${tag}_2_${Date.now().toString(36)}`,
    type: 'order',
    userId: user._id,
    channel: { source: 'organic', medium: 'app', campaign: '' },
    amountMinor: 990,
    currencyCode: 'USD',
    ts: new Date(),
  });
  return {
    videoId, otherId, watch, search, unlock, list, notification, coin, payment, order,
    tokenDoc, verifyBucket, forgotBucket, outbox, report, attribution, attribution2,
  };
}

function idsOf(rows) {
  return rows.map((r) => String(r._id));
}

// ===== V87-I 双进程执行归属探针 =====
const WORKER_SOURCE = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const API_DIR = process.env.W87_API_DIR;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const mongoose = require(path.join(API_DIR, 'node_modules', 'mongoose'));
  await mongoose.connect(process.env.W87_MONGO_URI, { serverSelectionTimeoutMS: 10000 });
  const DataRequest = require(path.join(API_DIR, 'models', 'DataRequest'));
  const { requestDeletion } = require(path.join(API_DIR, 'services', 'data-requests'));
  if (process.env.W87_MODE === 'hold') {
    const original = DataRequest.updateOne;
    let held = false;
    DataRequest.updateOne = async function patched(filter, update, options) {
      const keys = update && update.$set ? Object.keys(update.$set) : [];
      if (!held && keys.some((k) => k.startsWith('result.'))) {
        held = true;
        process.stdout.write('HELD\\n');
        await new Promise((resolve) => {
          const release = String(process.env.W87_RELEASE_FILE || '');
          const timer = setInterval(() => {
            try {
              if (release && fs.statSync(release).size > 0) { clearInterval(timer); resolve(); }
            } catch {}
          }, 60);
        });
      }
      return original.call(this, filter, update, options);
    };
  }
  let res;
  const deadline = Date.now() + 40000;
  do {
    res = await requestDeletion({ _id: process.env.W87_USER_ID }, { confirm: true });
    if (res && res.busy && Date.now() < deadline) await sleep(200);
  } while (res && res.busy && Date.now() < deadline);
  if (res && res.busy) throw new Error('V87-I worker 未能接管执行权');
  process.stdout.write('RESULT ' + JSON.stringify(res) + '\\n');
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exitCode = 1;
});
`;

function spawnWorker(mode, userId) {
  const child = spawn(process.execPath, [WORKER_FILE], {
    cwd: API_DIR,
    env: {
      ...process.env,
      W87_API_DIR: API_DIR,
      W87_MONGO_URI: MONGO_URI,
      W87_USER_ID: String(userId),
      W87_MODE: mode,
      W87_RELEASE_FILE: RELEASE_FILE,
      W87_LEASE_MS: '1500',
      DATA_REQUEST_EXECUTION_LEASE_MS: '1500',
      NODE_ENV: 'test',
    },
  });
  const state = { child, stdout: '', stderr: '', held: false, result: null };
  child.stdout.on('data', (buf) => {
    state.stdout += buf.toString();
    if (state.stdout.includes('HELD')) state.held = true;
    const match = state.stdout.match(/RESULT (.*)\n/);
    if (match) {
      try { state.result = JSON.parse(match[1]); } catch { state.result = null; }
    }
  });
  child.stderr.on('data', (buf) => { state.stderr += buf.toString(); });
  state.done = new Promise((resolve) => {
    child.on('exit', (code) => resolve({ code, stdout: state.stdout, stderr: state.stderr }));
  });
  return state;
}

async function waitFor(cond, message, timeoutMs = 25000, intervalMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`超时：${message}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 本文件用例共享同一 Mongo 数据库与后台账号，必须串行执行
describe('L87 扩展数据请求（串行共享库）', { concurrency: false }, () => {
  test('清单契约：新增集合登记、导出白名单排除令牌/哈希/原始投递字段', () => {
    const del = DATA_INVENTORY.delete.map((d) => d.model);
    assert.ok(del.includes('EmailToken'), 'EmailToken 应在删除清单');
    for (const m of ['PaymentHistory', 'Order', 'CoinHistory', 'Report', 'AttributionEvent']) {
      const item = DATA_INVENTORY.retain.find((r) => r.model === m);
      assert.ok(item, `${m} 应在留存清单`);
      assert.ok(item.purpose && item.legalBasis && item.accessScope, `${m} 留存需说明目的/依据/访问范围`);
      assert.ok(item.retentionYears > 0, `${m} 需有明确留存年限`);
    }
    assert.equal(REPORT_RETENTION_YEARS > 0, true);
    assert.equal(ATTRIBUTION_RETENTION_YEARS > 0, true);

    const allowed = Object.values(EXPORT_FIELD_ALLOWLIST).flat();
    for (const forbidden of ['password', 'tokenHash', 'sessionVersion', 'toHash', 'text']) {
      assert.equal(allowed.includes(forbidden), false, `导出白名单不得含 ${forbidden}`);
    }
    // 原始邮箱仅在用户本人 profile 中作为导出字段；凭证/投递类集合不得回显邮箱。
    assert.equal(EXPORT_FIELD_ALLOWLIST.profile.includes('email'), true);
    assert.equal(EXPORT_FIELD_ALLOWLIST.emailTokens.includes('email'), false);
    assert.equal(EXPORT_FIELD_ALLOWLIST.emailOutbox.includes('email'), false);
    assert.equal(EXPORT_FIELD_ALLOWLIST.emailOutbox.includes('toHash'), false);
    for (const key of ['reports', 'attributionEvents', 'emailTokens', 'rateLimitEntries', 'emailOutbox']) {
      assert.ok(Array.isArray(EXPORT_FIELD_ALLOWLIST[key]), `缺少导出白名单 ${key}`);
    }
    assert.equal(EXPORT_LIMIT_PER_COLLECTION, 500);
  });

  test('V87-A：两账户导出字段白名单、本人归属、历史记录与跨用户隔离', async () => {
    await resetFixtures();
    const userA = await seedUser('a');
    const userB = await seedUser('b');
    const a = await seedBusinessData(userA, 'A');
    const b = await seedBusinessData(userB, 'B');
    await PaymentHistory.updateOne({ _id: a.payment._id }, { $set: { currencyCode: 'JPY', amountMinor: 1200, price: 1200 } });

    const resA = await exportHttp(userA);
    assert.equal(resA.status, 200, JSON.stringify(resA.body));
    assert.equal(resA.body.status, true);
    const snapA = resA.body.data.snapshot;

    const topKeys = Object.keys(snapA).sort();
    assert.deepEqual(topKeys, [
      'attributionEvents', 'coinHistory', 'emailOutbox', 'emailTokens', 'notifications',
      'orders', 'payments', 'profile', 'rateLimitEntries', 'reports', 'searchHistory',
      'unlockHistory', 'userVideoLists', 'watchHistory',
    ]);

    // 字段白名单：profile 不含密码/会话版本，只含批准字段
    for (const key of Object.keys(snapA.profile)) {
      assert.ok(EXPORT_FIELD_ALLOWLIST.profile.includes(key), `profile 出现未批准字段 ${key}`);
    }
    assert.equal('password' in snapA.profile, false);
    assert.equal('sessionVersion' in snapA.profile, false);

    // 本人历史与新增业务数据归属
    assert.deepEqual(idsOf(snapA.watchHistory), [String(a.watch._id)]);
    assert.deepEqual(idsOf(snapA.searchHistory), [String(a.search._id)]);
    assert.deepEqual(idsOf(snapA.unlockHistory), [String(a.unlock._id)]);
    assert.deepEqual(idsOf(snapA.userVideoLists), [String(a.list._id)]);
    assert.deepEqual(idsOf(snapA.notifications), [String(a.notification._id)]);
    assert.deepEqual(idsOf(snapA.coinHistory), [String(a.coin._id)]);
    assert.deepEqual(idsOf(snapA.payments), [String(a.payment._id)]);
    assert.equal(snapA.payments[0].currencyCode, 'JPY');
    assert.equal(snapA.payments[0].amountMinor, 1200);
    assert.deepEqual(idsOf(snapA.orders), [String(a.order._id)]);
    assert.deepEqual(idsOf(snapA.reports), [String(a.report._id)]);
    assert.deepEqual(new Set(idsOf(snapA.attributionEvents)).size, 2);
    assert.deepEqual(idsOf(snapA.emailTokens), [String(a.tokenDoc._id)]);
    assert.equal(snapA.emailTokens[0].kind, 'user');
    assert.equal(snapA.emailTokens[0].purpose, 'reset');
    assert.equal('tokenHash' in snapA.emailTokens[0], false);
    assert.equal('email' in snapA.emailTokens[0], false);
    assert.equal(snapA.rateLimitEntries.length, 2);
    for (const row of snapA.rateLimitEntries) {
      assert.equal('bucket' in row, false, '节流桶不得导出桶键');
      assert.ok(['verify', 'forgot'].includes(row.bucketKind));
    }
    assert.deepEqual(idsOf(snapA.emailOutbox), [String(a.outbox._id)]);
    for (const key of ['to', 'toHash', 'subject', 'text']) {
      assert.equal(key in snapA.emailOutbox[0], false, `outbox 不得导出 ${key}`);
    }

    // 整个 A 快照不得出现 B 的专属标记或 ID
    const rawA = JSON.stringify(snapA);
    assert.equal(rawA.includes('B-SECRET'), false);
    assert.equal(rawA.includes(String(b.report._id)), false);
    assert.equal(rawA.includes(String(b.outbox._id)), false);

    const resB = await exportHttp(userB);
    assert.equal(resB.status, 200, JSON.stringify(resB.body));
    const rawB = JSON.stringify(resB.body.data.snapshot);
    assert.equal(rawB.includes('A-SECRET'), false);
    assert.equal(rawB.includes(String(a.report._id)), false);

    // 台账只记数量，不落地原始快照/令牌
    const req = await DataRequest.findOne({ requestId: resA.body.data.requestId }).lean();
    assert.equal(req.type, 'export');
    assert.equal(req.status, 'completed');
    assert.equal(JSON.stringify(req.result).includes('token-hash-A-SECRET'), false);
    assert.equal(req.result.totals.watchHistory, 1);
    assert.equal(req.result.truncated.length, 0);
  });

  test('V87-B：501 条同创建时间记录稳定排序、总量/续页与单页上限', async () => {
    await resetFixtures();
    const user = await seedUser('bulk', { avatar: false });
    const sameTime = new Date('2026-12-11T08:00:00.000Z');
    const docs = Array.from({ length: 505 }, (_, i) => ({
      user: user._id,
      shortVideo: new mongoose.Types.ObjectId(),
      currentWatchTime: i,
      createdAt: sameTime,
      updatedAt: sameTime,
    }));
    await WatchHistory.collection.insertMany(docs);

    const expected = await WatchHistory.find({ user: user._id })
      .sort({ createdAt: -1, _id: -1 })
      .lean();
    assert.equal(expected.length, 505);
    const expectedIds = expected.map((row) => String(row._id));

    const first = await exportHttp(user);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const page1 = first.body.data.snapshot.watchHistory;
    assert.equal(page1.length, EXPORT_LIMIT_PER_COLLECTION, '单页必须受上限约束');
    const info1 = first.body.data.pageInfo.watchHistory;
    assert.equal(info1.total, 505);
    assert.equal(info1.returned, 500);
    assert.equal(info1.hasMore, true);
    assert.ok(info1.nextCursor, '续页必须有游标');
    assert.deepEqual(idsOf(page1), expectedIds.slice(0, 500));

    const capped = await exportHttp(user, { collection: 'watchHistory', limit: 1000 });
    assert.equal(capped.status, 200, JSON.stringify(capped.body));
    assert.equal(capped.body.data.snapshot.watchHistory.length, EXPORT_LIMIT_PER_COLLECTION);

    const second = await exportHttp(user, {
      collection: 'watchHistory',
      cursor: info1.nextCursor,
    });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const page2 = second.body.data.snapshot.watchHistory;
    const info2 = second.body.data.pageInfo.watchHistory;
    assert.equal(info2.total, 505);
    assert.equal(info2.returned, 5);
    assert.equal(info2.hasMore, false);
    assert.equal(info2.nextCursor, null);
    assert.deepEqual([...idsOf(page1), ...idsOf(page2)], expectedIds, '两页合并必须与稳定全量顺序一致');

    const statusOf = (owner, id) => fetch(`${base}/api/client/user/dataRequestStatus?requestId=${id}`, {
      headers: authHeaders(signClientToken(owner, process.env)),
    });
    for (const page of [first, second]) {
      const id = page.body.data.requestId;
      const receipt = await statusOf(user, id);
      assert.equal(receipt.status, 200, '翻页后仍可查询本人此前的导出回执');
      assert.equal((await receipt.json()).data.requestId, id);
    }
    const other = await seedUser('other-export', { avatar: false });
    assert.equal((await statusOf(other, first.body.data.requestId)).status, 404);

    const badCursor = await exportHttp(user, {
      collection: 'watchHistory',
      cursor: 'not-a-cursor',
    });
    assert.equal(badCursor.status, 400);
    assert.equal(badCursor.body.code, 'INVALID_EXPORT_CURSOR');

    const noCollection = await exportHttp(user, { cursor: info1.nextCursor });
    assert.equal(noCollection.status, 400);
    assert.equal(noCollection.body.code, 'INVALID_EXPORT_CURSOR');

    const badCollection = await exportHttp(user, { collection: 'users' });
    assert.equal(badCollection.status, 400);
    assert.equal(badCollection.body.code, 'INVALID_EXPORT_COLLECTION');

    // 服务层直接调用同样返回结构化分页信息
    const direct = await buildExportSnapshot(user, { collection: 'watchHistory' });
    assert.equal(direct.snapshot.watchHistory.length, EXPORT_LIMIT_PER_COLLECTION);
    assert.equal(direct.pageInfo.watchHistory.total, 505);
  });

  test('V87-C：H5 举报只走 JSON，运营结案，URL 与普通日志无正文', async () => {
    await resetFixtures();
    const user = await seedUser('report');
    const token = signClientToken(user, process.env);
    const marker = `REPORT_BODY_MARKER_${Date.now().toString(36)}`;

    const logs = [];
    const origInfo = logger.info;
    const origLog = console.log;
    logger.info = (...args) => { logs.push(args); };
    console.log = (...args) => { logs.push(args); };

    let reportId;
    try {
      const res = await fetch(`${base}/api/client/report/reportByUser`, {
        method: 'POST',
        headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'video', reportReason: marker, videoId: '665fa00000000000000000aa' }),
      });
      assert.equal(res.status, 200, await res.clone().text());
      const body = await res.json();
      assert.equal(body.status, true);
      reportId = body.data.reportId;
      assert.ok(reportId);

      const stored = await Report.findById(reportId).lean();
      assert.equal(stored.reason, marker);
      assert.equal(stored.userId.toString(), user._id.toString());

      // 旧 URL 传参不得进入正文或被日志记录；服务端以 JSON 正文为准
      const queryMarker = `QUERY_${marker}`;
      const res2 = await fetch(
        `${base}/api/client/report/reportByUser?reportReason=${encodeURIComponent(queryMarker)}`,
        {
          method: 'POST',
          headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'video', reportReason: marker, videoId: '665fa00000000000000000bb' }),
        }
      );
      assert.equal(res2.status, 200);
      const stored2 = await Report.findOne({}).sort({ createdAt: -1 }).lean();
      assert.equal(stored2.reason, marker);

      // 运营入口分派并结案
      const assignRes = await fetch(`${base}/api/admin/admin/reports/${reportId}/assign`, {
        method: 'POST',
        headers: { key: ADMIN_KEY, Authorization: adminToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: '受理' }),
      });
      assert.equal(assignRes.status, 200, await assignRes.clone().text());
      const closeRes = await fetch(`${base}/api/admin/admin/reports/${reportId}/close`, {
        method: 'POST',
        headers: { key: ADMIN_KEY, Authorization: adminToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: '已处理' }),
      });
      assert.equal(closeRes.status, 200, await closeRes.clone().text());
      const closed = await Report.findById(reportId).lean();
      assert.equal(closed.status, 'closed');
      assert.ok(closed.timeline.some((item) => item.action === 'assign'));
      assert.ok(closed.timeline.some((item) => item.action === 'close'));
    } finally {
      logger.info = origInfo;
      console.log = origLog;
    }

    const serializedLogs = JSON.stringify(logs);
    assert.equal(serializedLogs.includes(marker), false, '普通应用日志不得包含举报正文');
    assert.equal(serializedLogs.includes(`reportReason=${marker}`), false, '日志不得出现正文赋值形态');

    // 前端入口：createReport 必须把正文放入 JSON body，URL 不带查询串
    const libDir = path.join(ROOT, 'frontend', 'lib');
    const apiSrc = fs.readFileSync(path.join(libDir, 'api.js'), 'utf8');
    const rewritten = apiSrc
      .replace(
        "import { LOCALE_COOKIE } from './locale';",
        "import localePkg from './locale.js';\nconst { LOCALE_COOKIE } = localePkg;"
      );
    assert.notEqual(rewritten, apiSrc, '前端 api.js 结构变化导致夹具失效，需同步用例');
    fs.writeFileSync(path.join(UPLOAD_DIR, 'api.mjs'), rewritten);
    fs.copyFileSync(path.join(libDir, 'locale.js'), path.join(UPLOAD_DIR, 'locale.js'));

    const prevFetch = globalThis.fetch;
    const prevBase = process.env.NEXT_PUBLIC_API_BASE;
    let captured = null;
    globalThis.fetch = async (url, opts) => {
      captured = { url: String(url), opts };
      return { ok: true, json: async () => ({ status: true, message: 'ok', data: {} }) };
    };
    process.env.NEXT_PUBLIC_API_BASE = 'http://127.0.0.1:9';
    try {
      const mod = await import(pathToFileURL(path.join(UPLOAD_DIR, 'api.mjs')).href);
      await mod.createReport({
        userId: String(user._id),
        type: 'video',
        reportReason: marker,
        videoId: '665fa00000000000000000cc',
      });
      assert.ok(captured, '前端 createReport 未发起请求');
      const parsed = new URL(captured.url);
      assert.equal(parsed.pathname, '/api/client/report/reportByUser');
      assert.equal(parsed.search, '', '举报 URL 不得携带查询参数');
      const sentBody = JSON.parse(captured.opts.body);
      assert.equal(sentBody.reportReason, marker);
    } finally {
      globalThis.fetch = prevFetch;
      if (prevBase === undefined) delete process.env.NEXT_PUBLIC_API_BASE;
      else process.env.NEXT_PUBLIC_API_BASE = prevBase;
      try {
        fs.rmSync(path.join(UPLOAD_DIR, 'api.mjs'), { force: true });
        fs.rmSync(path.join(UPLOAD_DIR, 'locale.js'), { force: true });
      } catch {}
    }
  });

  test('V87-D：删除按主体处置、举报/财务留存对账、注入失败后重试续做', async () => {
    await resetFixtures();
    const user = await seedUser('delete');
    const seeded = await seedBusinessData(user, 'DEL');
    const before = {
      watch: await WatchHistory.countDocuments({ user: user._id }),
      payments: await PaymentHistory.countDocuments({ user: user._id }),
      orders: await Order.countDocuments({ user: user._id }),
      coins: await CoinHistory.countDocuments({ userId: user._id }),
      reports: await Report.countDocuments({ userId: user._id }),
      attribution: await AttributionEvent.countDocuments({ userId: user._id }),
      tokens: await EmailToken.countDocuments({ targetId: user._id }),
      buckets: await RateLimitEntry.countDocuments({
        bucket: { $in: [`client:verify:${user._id}`, `client:forgot:${hashIdentifier(user.email)}`] },
      }),
      outbox: await EmailOutbox.countDocuments({ toHash: hashIdentifier(user.email) }),
    };
    assert.deepEqual(before, {
      watch: 1, payments: 1, orders: 1, coins: 1,
      reports: 1, attribution: 2, tokens: 1, buckets: 2, outbox: 1,
    });

    // 无关记录：不得被本次删除误伤
    await RateLimitEntry.create({ bucket: 'unrelated:bucket', count: 9, expiresAt: new Date(Date.now() + 600000) });
    await EmailOutbox.create({
      to: '', toHash: hashIdentifier('someone-else@example.test'), toMasked: maskEmail('someone-else@example.test'),
      subject: 'other', text: 'other', purpose: 'reset', channel: 'test', delivered: false,
    });

    const originalDeleteOne = User.deleteOne;
    let failNext = true;
    User.deleteOne = async function patchedDeleteOne(...args) {
      if (failNext) {
        failNext = false;
        throw new Error('INJECTED_USER_DELETE_FAILURE');
      }
      return originalDeleteOne.apply(this, args);
    };

    let first;
    let resumed;
    try {
      first = await requestDeletion(user, { confirm: true });
      assert.equal(first.ok, false);
      assert.equal(first.code, 'DELETE_FAILED');
      assert.ok(first.requestId);

      // 失败后仍未删除账户；重试必须沿用同一 requestId 并从失败步骤续做
      assert.equal(await User.countDocuments({ _id: user._id }), 1);
      resumed = await requestDeletion(user, { confirm: true });
      assert.equal(resumed.ok, true);
      assert.equal(resumed.requestId, first.requestId);
    } finally {
      User.deleteOne = originalDeleteOne;
    }

    assert.equal(await User.countDocuments({ _id: user._id }), 0, '重试后账户应删除');
    assert.equal(await WatchHistory.countDocuments({}), 0, '内容类应删除');
    assert.equal(await SearchHistory.countDocuments({}), 0);
    assert.equal(await UnlockHistory.countDocuments({}), 0);
    assert.equal(await UserVideoList.countDocuments({}), 0);
    assert.equal(await Notification.countDocuments({}), 0);
    assert.equal(await EmailToken.countDocuments({ targetId: user._id }), 0, '邮件凭证应删除');
    assert.equal(
      await RateLimitEntry.countDocuments({
        bucket: { $in: [`client:verify:${user._id}`, `client:forgot:${hashIdentifier(user.email)}`] },
      }),
      0,
      '本人节流桶应删除'
    );
    assert.equal(await EmailOutbox.countDocuments({ toHash: hashIdentifier(user.email) }), 0, '可按当前密钥关联的 outbox 应删除');
    assert.equal(await RateLimitEntry.countDocuments({ bucket: 'unrelated:bucket' }), 1, '无关桶不得删除');
    assert.equal(await EmailOutbox.countDocuments({ toHash: { $ne: hashIdentifier(user.email) } }), 1, '无关 outbox 不得删除');
    assert.equal(fs.existsSync(path.join(UPLOAD_DIR, 'delete.png')), false, '头像文件应清除');

    // 财务/虚拟币去标识化但保留事实
    const pay = await PaymentHistory.findOne({ _id: seeded.payment._id }).lean();
    assert.equal(pay.user, null);
    assert.equal(pay.price, 9.9);
    const order = await Order.findOne({ _id: seeded.order._id }).lean();
    assert.equal(order.user, null);
    assert.equal(order.amountMinor, 990);
    const coin = await CoinHistory.findOne({ _id: seeded.coin._id }).lean();
    assert.equal(coin.userId, null);
    assert.equal(coin.coin, 100);

    // 举报与归因最小事实去标识化留存
    const report = await Report.findOne({ _id: seeded.report._id }).lean();
    assert.equal(report.userId, null, '举报主体应去标识化');
    assert.equal(report.status, 'open', '举报状态事实保留');
    assert.equal(report.timeline[0].by, '', '举报时间线不得回指用户');
    const attr = await AttributionEvent.find({ _id: { $in: [seeded.attribution._id, seeded.attribution2._id] } }).lean();
    assert.equal(attr.length, 2);
    for (const row of attr) {
      assert.equal(row.userId, null, '归因主体应去标识化');
      assert.ok(row.eventId, '归因事件事实保留');
    }

    // 台账：一次请求、步骤完整、计数与实际一致、留存期限具体
    const req = await DataRequest.findOne({ requestId: first.requestId }).lean();
    assert.equal(req.type, 'deletion');
    assert.equal(req.status, 'completed');
    assert.equal(req.error, '');
    const steps = req.result.steps;
    for (const step of [
      'contentDeleted', 'financeRetained', 'reportsRetained', 'attributionRetained',
      'throttleBucketsDeleted', 'outboxDeleted', 'mediaRemoved', 'userDeleted',
    ]) {
      assert.equal(steps[step], true, `步骤未完成：${step}`);
    }
    assert.equal(req.result.deleted.watchhistories, before.watch);
    assert.equal(req.result.deleted.emailtokens, before.tokens);
    assert.equal(req.result.deleted.ratelimitentries, before.buckets);
    assert.equal(req.result.deleted.emailoutbox, before.outbox);
    assert.equal(req.result.removedFile, true);
    assert.equal(req.result.steps.mediaRemoved, true);

    const retentionByCollection = Object.fromEntries(req.retention.map((r) => [r.collection, r]));
    assert.equal(retentionByCollection.paymenthistories.kept, 1);
    assert.equal(retentionByCollection.orders.kept, 1);
    assert.equal(retentionByCollection.coinhistories.kept, 1);
    assert.equal(retentionByCollection.reports.kept, 1);
    assert.equal(retentionByCollection.attributionevents.kept, 2);
    for (const item of req.retention) {
      assert.ok(item.purpose && item.legalBasis && item.accessScope, `${item.collection} 缺留存说明`);
      assert.ok(item.retentionUntil instanceof Date, `${item.collection} 缺到期日`);
    }
    const reportExpiry = retentionByCollection.reports.retentionUntil.getTime();
    assert.ok(Math.abs(reportExpiry - (Date.now() + REPORT_RETENTION_YEARS * 365 * 24 * 60 * 60 * 1000)) < 24 * 60 * 60 * 1000);
    const attrExpiry = retentionByCollection.attributionevents.retentionUntil.getTime();
    assert.ok(Math.abs(attrExpiry - (Date.now() + ATTRIBUTION_RETENTION_YEARS * 365 * 24 * 60 * 60 * 1000)) < 24 * 60 * 60 * 1000);

    // 幂等：再次请求沿用原台账，不再产生新处置
    const again = await requestDeletion(user, { confirm: true });
    assert.equal(again.ok, true);
    assert.equal(again.requestId, first.requestId);
    assert.equal(again.alreadyCompleted, true);
    assert.equal(await DataRequest.countDocuments({ type: 'deletion' }), 1);

    // 删后核验：旧会话失败封闭；凭 requestId + 注册邮箱可查状态
    const oldToken = signClientToken(user, process.env);
    const afterExport = await fetch(`${base}/api/client/user/requestDataExport`, {
      method: 'POST',
      headers: { ...authHeaders(oldToken), 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(afterExport.status, 401, '删除后旧令牌应失效');

    const status = await getRequestStatusById(first.requestId);
    assert.equal(status.status, 'completed');
    assert.equal(status.contactHash, contactHashOf(user.email));
    assert.ok(status.retentionCount >= 5);
  });

  test('V87-E1：资料读取失败时主体保护，不进入任何邮件清理分支', async () => {
    await resetFixtures();
    const user = await seedUser('scope-fail');
    await seedBusinessData(user, 'SF');

    const outboxCalls = [];
    const bucketCalls = [];
    const origOutboxDeleteMany = EmailOutbox.deleteMany;
    const origBucketDeleteMany = RateLimitEntry.deleteMany;
    const origFindById = User.findById;
    EmailOutbox.deleteMany = async function patched(...args) {
      outboxCalls.push(args);
      return origOutboxDeleteMany.apply(this, args);
    };
    RateLimitEntry.deleteMany = async function patched(...args) {
      bucketCalls.push(args);
      return origBucketDeleteMany.apply(this, args);
    };
    User.findById = function patchedFindById() {
      return {
        lean: async () => {
          throw new Error('INJECTED_SUBJECT_READ_FAILURE');
        },
      };
    };

    let res;
    try {
      res = await requestDeletion(user, { confirm: true });
    } finally {
      User.findById = origFindById;
      EmailOutbox.deleteMany = origOutboxDeleteMany;
      RateLimitEntry.deleteMany = origBucketDeleteMany;
    }

    assert.equal(res.ok, false);
    assert.equal(res.code, 'DELETE_FAILED');
    assert.equal(res.message, 'INJECTED_SUBJECT_READ_FAILURE');
    assert.ok(res.requestId, '失败也必须落可追踪台账');
    assert.equal(await User.countDocuments({ _id: user._id }), 1, '查询失败不得删除账户');
    assert.equal(await WatchHistory.countDocuments({ user: user._id }), 1, '查询失败不得删除内容');
    assert.equal(await PaymentHistory.countDocuments({ user: user._id }), 1, '查询失败不得去标识化留存');
    assert.equal(outboxCalls.length, 0, '查询失败不得触碰 outbox');
    assert.equal(bucketCalls.length, 0, '查询失败不得触碰节流桶');

    const ledger = await DataRequest.findOne({ requestId: res.requestId }).lean();
    assert.equal(ledger.type, 'deletion');
    assert.equal(ledger.status, 'failed');
    assert.match(ledger.error, /INJECTED_SUBJECT_READ_FAILURE/);
    assert.equal(ledger.result.mailScope, null, '未取证成功不得写入邮件范围');
  });

  test('V87-E2：缺联系方式旧账号仍按 userId 处置，邮件范围延后并留证', async () => {
    await resetFixtures();
    const user = await seedUser('no-contact');
    await seedBusinessData(user, 'NC');
    await User.collection.updateOne({ _id: user._id }, { $set: { email: '' } });

    const res = await requestDeletion(user, { confirm: true });
    assert.equal(res.ok, true, JSON.stringify(res));

    // 内容与凭证按 userId 正常处置
    assert.equal(await User.countDocuments({ _id: user._id }), 0, '账户应删除');
    assert.equal(await WatchHistory.countDocuments({ user: user._id }), 0);
    assert.equal(await SearchHistory.countDocuments({ user: user._id }), 0);
    assert.equal(await EmailToken.countDocuments({ targetId: user._id }), 0, '邮件凭证应删除');
    assert.equal(await RateLimitEntry.countDocuments({ bucket: `client:verify:${user._id}` }), 0, '本人 verify 桶应删除');
    // 无法证明邮箱独占的邮件数据一律保留
    const forgotBucket = `client:forgot:${hashIdentifier(user.email)}`;
    assert.equal(await RateLimitEntry.countDocuments({ bucket: forgotBucket }), 1, '缺联系方式不得删除 forgot 桶');
    assert.equal(
      await EmailOutbox.countDocuments({ toHash: hashIdentifier(user.email), purpose: 'reset' }),
      1,
      '缺联系方式不得删除 outbox'
    );

    const ledger = await DataRequest.findOne({ requestId: res.requestId }).lean();
    assert.equal(ledger.status, 'completed');
    assert.equal(ledger.result.mailScope.mode, 'deferred-mail');
    assert.equal(ledger.result.mailScope.reason, 'MISSING_CONTACT');
    const deferredScopes = ledger.result.deferred.map((item) => item.scope);
    assert.ok(deferredScopes.includes('emailoutbox'), 'outbox 应登记延后');
    assert.ok(deferredScopes.includes('ratelimit:forgot'), 'forgot 桶应登记延后');
    assert.equal(ledger.contactHash, '', '无联系方式不得写持有证明');
    assert.equal(ledger.result.deleted.watchhistories, 1);
    assert.equal(ledger.result.deleted.ratelimitentries, 1, '只应删除 verify 桶');
  });

  test('V87-E3：共享邮箱不得互删，导出可见性受主体范围约束并登记延后', async () => {
    await resetFixtures();
    const sharedEmail = nextEmail('shared');
    let userA;
    let userB;
    let emailIndexName = null;
    try {
      const indexes = await User.collection.indexes();
      const emailIndex = indexes.find((idx) => idx.key && idx.key.email === 1);
      assert.ok(emailIndex, '测试前置：User 应有 email 唯一索引');
      emailIndexName = emailIndex.name;
      await User.collection.dropIndex(emailIndexName);

      userA = await User.create({
        email: sharedEmail,
        name: 'Shared A',
        password: 'Secret-Passw0rd!',
        image: avatarPath('shared-a'),
        loginType: 1,
      });
      fs.writeFileSync(path.join(UPLOAD_DIR, 'shared-a.png'), 'png-bytes');
      userB = await User.create({
        email: sharedEmail,
        name: 'Shared B',
        password: 'Secret-Passw0rd!',
        image: avatarPath('shared-b'),
        loginType: 1,
        isAnonymouse: true,
      });
      fs.writeFileSync(path.join(UPLOAD_DIR, 'shared-b.png'), 'png-bytes');

      const a = await seedBusinessData(userA, 'SA');
      const b = await seedBusinessData(userB, 'SB');

      // 同邮箱的投递记录按邮箱范围互相可见（掩码元数据），但令牌始终按主体隔离
      const expA = await exportHttp(userA);
      assert.equal(expA.status, 200, JSON.stringify(expA.body));
      assert.equal(expA.body.data.snapshot.emailOutbox.length, 2, '共享邮箱 outbox 按邮箱范围可见');
      assert.deepEqual(idsOf(expA.body.data.snapshot.emailTokens), [String(a.tokenDoc._id)], 'A 只见本人令牌');

      const expB = await exportHttp(userB);
      assert.equal(expB.status, 200, JSON.stringify(expB.body));
      assert.equal(expB.body.data.snapshot.emailOutbox.length, 2);
      assert.deepEqual(idsOf(expB.body.data.snapshot.emailTokens), [String(b.tokenDoc._id)], 'B 只见本人令牌');

      const res = await requestDeletion(userA, { confirm: true });
      assert.equal(res.ok, true, JSON.stringify(res));

      assert.equal(await User.countDocuments({ _id: userA._id }), 0, 'A 账户应删除');
      assert.equal(await User.countDocuments({ _id: userB._id }), 1, '同邮箱他账号不得删除');
      assert.equal(await WatchHistory.countDocuments({ user: userB._id }), 1, '他账号内容不得删除');
      assert.equal(await EmailToken.countDocuments({ targetId: userB._id }), 1, '他账号令牌不得删除');
      assert.equal(await EmailToken.countDocuments({ targetId: userA._id }), 0, 'A 令牌应删除');
      assert.equal(await RateLimitEntry.countDocuments({ bucket: `client:verify:${userA._id}` }), 0, 'A verify 桶应删除');
      assert.equal(
        await RateLimitEntry.countDocuments({ bucket: `client:forgot:${hashIdentifier(sharedEmail)}` }),
        1,
        '共享邮箱 forgot 桶不得删除'
      );
      assert.equal(
        await EmailOutbox.countDocuments({ toHash: hashIdentifier(sharedEmail) }),
        2,
        '共享邮箱 outbox 不得删除'
      );

      const ledger = await DataRequest.findOne({ requestId: res.requestId }).lean();
      assert.equal(ledger.status, 'completed');
      assert.equal(ledger.result.mailScope.mode, 'deferred-mail');
      assert.equal(ledger.result.mailScope.reason, 'SHARED_EMAIL');
      assert.equal(ledger.result.mailScope.emailAccountCount, 2);
      const deferredScopes = ledger.result.deferred.map((item) => item.scope);
      assert.ok(deferredScopes.includes('emailoutbox'), '共享 outbox 应登记延后');
      assert.ok(deferredScopes.includes('ratelimit:forgot'), '共享 forgot 桶应登记延后');
      assert.equal(ledger.contactHash, contactHashOf(sharedEmail));
    } finally {
      if (userA || userB) {
        await User.deleteMany({ _id: { $in: [userA && userA._id, userB && userB._id].filter(Boolean) } }).catch(() => {});
      }
      await User.syncIndexes().catch(() => {});
      const restored = await User.collection.indexes();
      const restoredEmailIndex = restored.find((idx) => idx.key && idx.key.email === 1);
      assert.ok(restoredEmailIndex && restoredEmailIndex.unique, '测试收尾必须恢复 email 唯一索引');
      assert.equal(restoredEmailIndex && restoredEmailIndex.name, emailIndexName);
    }
  });

  test('V87-F1：同主体并发认领收敛到单一 requestId 与单条台账', async () => {
    await resetFixtures();
    await DataRequest.syncIndexes();
    const user = await seedUser('concurrent');
    await seedBusinessData(user, 'CC');

    const results = await Promise.all([
      requestDeletion(user, { confirm: true }),
      requestDeletion(user, { confirm: true }),
    ]);
    for (const res of results) {
      assert.equal(res.ok, true, JSON.stringify(res));
    }
    assert.equal(results[0].requestId, results[1].requestId, '并发请求必须复用同一 requestId');
    assert.equal(await DataRequest.countDocuments({ type: 'deletion' }), 1, '只能存在一条删除台账');
    assert.equal(await User.countDocuments({ _id: user._id }), 0, '账户应删除');
    assert.equal(await WatchHistory.countDocuments({}), 0);

    const ledger = await DataRequest.findOne({ requestId: results[0].requestId }).lean();
    assert.equal(ledger.status, 'completed');
    assert.equal(ledger.result.steps.userDeleted, true);
    assert.equal(ledger.result.deleted.watchhistories, 1);
    assert.equal(ledger.result.deleted.emailtokens, 1);
    assert.equal(ledger.result.deleted.ratelimitentries, 2, 'sole account 两个桶都应删除');
    assert.equal(ledger.result.deleted.emailoutbox, 1);
    assert.equal(ledger.result.mailScope.reason, 'SOLE_ACCOUNT');
  });

  test('V87-F5：旧账号缺邮箱且中途失败，重试仍清理本人的头像', async () => {
    await resetFixtures();
    const user = await seedUser('resume-avatar');
    await User.collection.updateOne({ _id: user._id }, { $set: { email: '' } });
    const remove = WatchHistory.deleteMany;
    let failed;
    try {
      WatchHistory.deleteMany = async () => { throw new Error('INJECTED_CONTENT_FAILURE'); };
      failed = await requestDeletion(user, { confirm: true });
      assert.equal(failed.code, 'DELETE_FAILED');
      assert.equal(fs.existsSync(path.join(UPLOAD_DIR, 'resume-avatar.png')), true);
    } finally {
      WatchHistory.deleteMany = remove;
    }
    const resumed = await requestDeletion(user, { confirm: true });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.requestId, failed.requestId);
    assert.equal(fs.existsSync(path.join(UPLOAD_DIR, 'resume-avatar.png')), false);
    const ledger = await DataRequest.findOne({ requestId: resumed.requestId }).lean();
    assert.equal(ledger.result.removedFile, true);
    assert.equal(ledger.contactHash, '');
  });

  test('V87-F6：删除成功但步骤写入中断，逐步重试仍保留中断前的数量', async () => {
    await resetFixtures();
    const user = await seedUser('resume-count', { avatar: false });
    await seedBusinessData(user, 'resume-count');
    const save = DataRequest.updateOne;
    let requestId;
    try {
      for (const step of ['contentDeleted', 'throttleBucketsDeleted', 'outboxDeleted']) {
        DataRequest.updateOne = function (query, update, options) {
          if (update.$set?.['result.steps.' + step]) throw new Error('INJECTED_' + step);
          return save.call(this, query, update, options);
        };
        const interrupted = await requestDeletion(user, { confirm: true });
        assert.equal(interrupted.code, 'DELETE_FAILED');
        assert.equal(interrupted.message, 'INJECTED_' + step);
        requestId ||= interrupted.requestId;
        assert.equal(interrupted.requestId, requestId);
      }
    } finally {
      DataRequest.updateOne = save;
    }
    const resumed = await requestDeletion(user, { confirm: true });
    assert.equal(resumed.requestId, requestId);
    assert.equal(resumed.ok, true);
    const { result } = await DataRequest.findOne({ requestId }).lean();
    assert.equal(result.deleted.watchhistories, 1);
    assert.equal(result.deleted.emailtokens, 1);
    assert.equal(result.deleted.ratelimitentries, 2);
    assert.equal(result.deleted.emailoutbox, 1);
  });

  test('V87-F2：留存计数先落检查点再去标识化，中断重试不得把已处置计成 0', async () => {
    await resetFixtures();
    const user = await seedUser('retain-check', { avatar: false });
    await seedBusinessData(user, 'RC');

    const originalUpdateOne = DataRequest.updateOne;
    let injected = false;
    const setKeys = (update) => (update && update.$set ? Object.keys(update.$set) : []);
    DataRequest.updateOne = async function patchedUpdateOne(filter, update, options) {
      if (!injected && setKeys(update).includes('result.retentionCounts')) {
        injected = true;
        throw new Error('INJECTED_RETENTION_CHECKPOINT_FAILURE');
      }
      return originalUpdateOne.call(this, filter, update, options);
    };

    let first;
    let resumed;
    try {
      first = await requestDeletion(user, { confirm: true });
      assert.equal(first.ok, false);
      assert.equal(first.code, 'DELETE_FAILED');
      assert.ok(first.requestId);
      // 首次失败发生在 paymenthistories 计数检查点：尚未去标识化
      assert.equal(await PaymentHistory.countDocuments({ user: user._id }), 1, '检查点失败不得提前去标识化');

      DataRequest.updateOne = originalUpdateOne;
      resumed = await requestDeletion(user, { confirm: true });
    } finally {
      DataRequest.updateOne = originalUpdateOne;
    }

    assert.equal(resumed.ok, true);
    assert.equal(resumed.requestId, first.requestId, '重试必须沿用同一 requestId');
    assert.equal(resumed.resumed, true);
    const pay = await PaymentHistory.findOne({}).lean();
    assert.equal(pay.user, null, '重试后应完成去标识化');
    assert.equal(pay.price, 9.9);

    const ledger = await DataRequest.findOne({ requestId: first.requestId }).lean();
    assert.equal(ledger.status, 'completed');
    const retention = Object.fromEntries(ledger.retention.map((r) => [r.collection, r]));
    assert.equal(retention.paymenthistories.kept, 1, '已处置计数不得被重试覆盖为 0');
    assert.equal(retention.orders.kept, 1);
    assert.equal(retention.coinhistories.kept, 1);
    assert.equal(ledger.result.retentionCounts.paymenthistories, 1);
    assert.equal(ledger.result.steps.financeRetained, true);
  });

  test('V87-F3：本地媒体删除失败先落检查点再重试，不得残留却记已清理', async () => {
    await resetFixtures();
    const user = await seedUser('media-check');
    await seedBusinessData(user, 'MC');
    const avatarAbs = path.join(UPLOAD_DIR, 'media-check.png');

    const originalUnlinkSync = fs.unlinkSync;
    let injected = false;
    fs.unlinkSync = function patchedUnlinkSync(target) {
      if (!injected) {
        injected = true;
        throw new Error('INJECTED_UNLINK_FAILURE');
      }
      return originalUnlinkSync(target);
    };

    let first;
    try {
      first = await requestDeletion(user, { confirm: true });
    } finally {
      fs.unlinkSync = originalUnlinkSync;
    }
    assert.equal(first.ok, false);
    assert.equal(first.code, 'DELETE_FAILED');
    assert.equal(fs.existsSync(avatarAbs), true, '注入失败后文件必须仍在原地等待重试');

    const failedLedger = await DataRequest.findOne({ requestId: first.requestId }).lean();
    assert.equal(failedLedger.status, 'failed');
    assert.equal(failedLedger.result.pendingMedia, avatarPath('media-check'), '媒体路径必须落检查点');

    const resumed = await requestDeletion(user, { confirm: true });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.requestId, first.requestId);
    assert.equal(fs.existsSync(avatarAbs), false, '重试应清除媒体文件');
    assert.equal(await User.countDocuments({ _id: user._id }), 0);

    const ledger = await DataRequest.findOne({ requestId: first.requestId }).lean();
    assert.equal(ledger.status, 'completed');
    assert.equal(ledger.result.removedFile, true);
    assert.equal(ledger.result.pendingMedia, '');
    assert.equal(ledger.result.steps.mediaRemoved, true);
  });

  test('V87-F4：完成状态写入失败后重试仍收敛为 completed 且幂等', async () => {
    await resetFixtures();
    const user = await seedUser('complete-check', { avatar: false });
    await seedBusinessData(user, 'CM');

    const originalUpdateOne = DataRequest.updateOne;
    let injected = false;
    DataRequest.updateOne = async function patchedUpdateOne(filter, update, options) {
      if (!injected && update && update.$set && update.$set.status === 'completed') {
        injected = true;
        throw new Error('INJECTED_COMPLETE_WRITE_FAILURE');
      }
      return originalUpdateOne.call(this, filter, update, options);
    };

    let first;
    let resumed;
    try {
      first = await requestDeletion(user, { confirm: true });
      assert.equal(first.ok, false);
      assert.equal(first.code, 'DELETE_FAILED');
      assert.equal(await User.countDocuments({ _id: user._id }), 0, '完成写入失败时账户已删除，不得回滚事实');
      DataRequest.updateOne = originalUpdateOne;
      resumed = await requestDeletion(user, { confirm: true });
    } finally {
      DataRequest.updateOne = originalUpdateOne;
    }

    assert.equal(resumed.ok, true);
    assert.equal(resumed.requestId, first.requestId);
    assert.equal(resumed.alreadyCompleted, undefined);
    const ledger = await DataRequest.findOne({ requestId: first.requestId }).lean();
    assert.equal(ledger.status, 'completed');
    assert.equal(ledger.error, '');
    assert.equal(await DataRequest.countDocuments({ type: 'deletion' }), 1);
  });

  test('V87-G：缺 createdAt 历史记录分页稳定、总量准确且不抛 RangeError', async () => {
    await resetFixtures();
    const user = await seedUser('legacy', { avatar: false });

    const newer = new Date('2026-12-11T09:00:00.000Z');
    const older = new Date('2026-12-10T09:00:00.000Z');
    await SearchHistory.collection.insertMany([
      { user: user._id, keyword: 'dated-newer', createdAt: newer, updatedAt: newer },
      { user: user._id, keyword: 'dated-older', createdAt: older, updatedAt: older },
    ]);
    const missingDocs = Array.from({ length: 501 }, (_, i) => ({
      user: user._id,
      keyword: `missing-${i}`,
    }));
    await SearchHistory.collection.insertMany(missingDocs);

    const expected = await SearchHistory.find({ user: user._id }).sort({ createdAt: -1, _id: -1 }).lean();
    assert.equal(expected.length, 503);
    assert.equal(expected[0].keyword, 'dated-newer');
    assert.equal(expected[1].keyword, 'dated-older');
    assert.equal('createdAt' in expected[2], false, '历史记录应缺失 createdAt');
    const expectedIds = expected.map((row) => String(row._id));

    const first = await exportHttp(user);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const page1 = first.body.data.snapshot.searchHistory;
    const info1 = first.body.data.pageInfo.searchHistory;
    assert.equal(info1.total, 503);
    assert.equal(info1.returned, EXPORT_LIMIT_PER_COLLECTION);
    assert.equal(info1.hasMore, true);
    assert.ok(info1.nextCursor, '续页必须有游标');
    assert.deepEqual(idsOf(page1), expectedIds.slice(0, EXPORT_LIMIT_PER_COLLECTION));
    assert.equal(page1[0].keyword, 'dated-newer');
    assert.equal('createdAt' in page1[EXPORT_LIMIT_PER_COLLECTION - 1], false, '首页尾部应已进入缺时间戳块');

    const cursorPayload = JSON.parse(Buffer.from(info1.nextCursor, 'base64url').toString('utf8'));
    assert.equal(cursorPayload.m, 1, '游标必须标记缺时间戳语义');
    assert.equal('c' in cursorPayload, false, 'm=1 游标不得携带时间戳');

    assert.ok(first.body.data.truncated.includes('searchHistory'), 'HTTP 合约必须显式返回 truncated');

    const second = await exportHttp(user, { collection: 'searchHistory', cursor: info1.nextCursor });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const page2 = second.body.data.snapshot.searchHistory;
    const info2 = second.body.data.pageInfo.searchHistory;
    assert.equal(info2.total, 503);
    assert.equal(info2.returned, 3);
    assert.equal(info2.hasMore, false);
    assert.equal(info2.nextCursor, null);
    assert.deepEqual([...idsOf(page1), ...idsOf(page2)], expectedIds, '两页合并必须与稳定全量顺序一致');
    assert.ok(page2.every((row) => !('createdAt' in row)), '第二页应全部为缺时间戳记录');

    const ledger = await DataRequest.findOne({ requestId: first.body.data.requestId }).lean();
    assert.equal(ledger.result.totals.searchHistory, 503);
    assert.deepEqual(ledger.result.truncated, ['searchHistory']);
  });

  test('V87-H：真实解析链下表单举报返回 415 且不落库，JSON 入口保持可用', async () => {
    await resetFixtures();
    const user = await seedUser('form-report');
    const token = signClientToken(user, process.env);
    const marker = `FORM_REPORT_MARKER_${Date.now().toString(36)}`;

    const formRes = await fetch(`${base}/api/client/report/reportByUser`, {
      method: 'POST',
      headers: { ...authHeaders(token), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        type: 'video',
        reportReason: marker,
        videoId: '665fa00000000000000000dd',
      }).toString(),
    });
    assert.equal(formRes.status, 415, await formRes.clone().text());
    const formBody = await formRes.json();
    assert.equal(formBody.status, false);
    assert.equal(formBody.code, 'UNSUPPORTED_MEDIA_TYPE');
    assert.equal(await Report.countDocuments({ reason: marker }), 0, '表单正文不得落库');
    assert.equal(await Report.countDocuments({}), 0);

    const noContentType = await fetch(`${base}/api/client/report/reportByUser`, {
      method: 'POST',
      headers: authHeaders(token),
    });
    assert.equal(noContentType.status, 415, '无 Content-Type 也不得进入举报处理');

    const jsonRes = await fetch(`${base}/api/client/report/reportByUser`, {
      method: 'POST',
      headers: { ...authHeaders(token), 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ type: 'video', reportReason: marker, videoId: '665fa00000000000000000ee' }),
    });
    assert.equal(jsonRes.status, 200, await jsonRes.clone().text());
    const jsonBody = await jsonRes.json();
    assert.equal(jsonBody.status, true);
    const stored = await Report.findById(jsonBody.data.reportId).lean();
    assert.equal(stored.reason, marker);
  });

  test('V87-I：两独立进程只有一个执行链，迟到写入不得覆盖完成状态与计数', async () => {
    await resetFixtures();
    await DataRequest.syncIndexes();
    fs.writeFileSync(WORKER_FILE, WORKER_SOURCE);
    try { fs.rmSync(RELEASE_FILE, { force: true }); } catch {}
    const user = await seedUser('xproc', { avatar: false });
    await seedBusinessData(user, 'XP');

    // A 先认领并停在首个台账写入前；B 等租约过期后接管并完成；随后释放 A 制造迟到路径。
    const procA = spawnWorker('hold', user._id);
    await waitFor(() => procA.held, 'A 应停在首次进度写入前');
    const procB = spawnWorker('run', user._id);
    await waitFor(() => procB.result !== null, 'B 应接管并完成删除');
    const doneB = await procB.done;
    assert.equal(doneB.code, 0, doneB.stderr);

    fs.writeFileSync(RELEASE_FILE, 'go');
    const doneA = await procA.done;
    assert.equal(doneA.code, 0, doneA.stderr);
    assert.ok(procA.result && procA.result.requestId, 'A 必须回执同一请求号');
    assert.equal(procA.result.requestId, procB.result.requestId, '跨进程必须复用同一 requestId');
    assert.ok(
      procA.result.superseded === true || procA.result.busy === true,
      'A 迟到后不得再执行处置'
    );

    assert.equal(procB.result.ok, true);
    assert.equal(await User.countDocuments({ _id: user._id }), 0);
    assert.equal(await WatchHistory.countDocuments({}), 0);
    assert.equal(await EmailToken.countDocuments({ targetId: user._id }), 0);
    assert.equal(await EmailOutbox.countDocuments({ toHash: hashIdentifier(user.email) }), 0);

    const ledger = await DataRequest.findOne({ requestId: procB.result.requestId }).lean();
    assert.equal(ledger.status, 'completed', '最终必须是完成态，不能被迟到写改成 failed');
    assert.equal(ledger.error, '');
    assert.equal(ledger.result.deleted.watchhistories, 1, '计数必须是真实处置数，不得被 0 覆盖');
    assert.equal(ledger.result.deleted.emailtokens, 1);
    assert.equal(ledger.result.deleted.ratelimitentries, 2);
    assert.equal(ledger.result.deleted.emailoutbox, 1);
    assert.equal(await DataRequest.countDocuments({ type: 'deletion' }), 1);
    assert.ok(Number(ledger.result.execution.epoch) >= 2, '接管后执行纪元必须递增');
  });

  test('V87-J：HTTP 删除终态写失败有可查回执，凭 requestId+邮箱经原入口恢复', async () => {
    await resetFixtures();
    const user = await seedUser('http-recover', { avatar: false });
    await seedBusinessData(user, 'HR');
    const token = signClientToken(user, process.env);

    const originalUpdateOne = DataRequest.updateOne;
    let injected = false;
    DataRequest.updateOne = async function patchedUpdateOne(filter, update, options) {
      if (!injected && update && update.$set && update.$set.status === 'completed') {
        injected = true;
        throw new Error('INJECTED_HTTP_COMPLETE_WRITE_FAILURE');
      }
      return originalUpdateOne.call(this, filter, update, options);
    };

    let first;
    let recovered;
    let wrongProof;
    try {
      const del1 = await fetch(`${base}/api/client/user/deleteUserAccount`, {
        method: 'DELETE',
        headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      first = { status: del1.status, body: await del1.json().catch(() => null) };
      assert.equal(first.status, 500);
      assert.ok(first.body && first.body.requestId, '失败响应必须携带可查询回执 requestId');
      assert.equal(await User.countDocuments({ _id: user._id }), 0, '账户已物理删除，不能因台账写失败回滚');

      const oldTokenExport = await fetch(`${base}/api/client/user/requestDataExport`, {
        method: 'POST',
        headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(oldTokenExport.status, 401, '删除后旧会话必须继续失效');

      const failedLedger = await DataRequest.findOne({ requestId: first.body.requestId }).lean();
      assert.equal(failedLedger.status, 'failed');

      const recoverRes = await fetch(`${base}/api/client/user/deleteUserAccount`, {
        method: 'DELETE',
        headers: { key: CLIENT_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true, requestId: first.body.requestId, email: user.email }),
      });
      recovered = { status: recoverRes.status, body: await recoverRes.json().catch(() => null) };
      assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
      assert.equal(recovered.body.data.requestId, first.body.requestId);

      const wrongEmailRes = await fetch(`${base}/api/client/user/deleteUserAccount`, {
        method: 'DELETE',
        headers: { key: CLIENT_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true, requestId: first.body.requestId, email: nextEmail('wrong') }),
      });
      wrongProof = { status: wrongEmailRes.status, body: await wrongEmailRes.json().catch(() => null) };
      assert.equal(wrongProof.status, 403, '错误持有证明必须拒绝恢复且不泄露台账');
      assert.notEqual(wrongProof.body.requestId, first.body.requestId);
    } finally {
      DataRequest.updateOne = originalUpdateOne;
    }

    const ledger = await DataRequest.findOne({ requestId: first.body.requestId }).lean();
    assert.equal(ledger.status, 'completed', '后台恢复必须收敛到完成');
    assert.equal(ledger.error, '');
    assert.equal(ledger.result.steps.userDeleted, true);
    assert.equal(ledger.result.deleted.watchhistories, 1);
    assert.equal(ledger.result.deleted.emailtokens, 1);
    assert.equal(ledger.result.deleted.emailoutbox, 1);
    assert.equal(await DataRequest.countDocuments({ type: 'deletion' }), 1);

    const oldTokenAfter = await fetch(`${base}/api/client/user/requestDataExport`, {
      method: 'POST',
      headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(oldTokenAfter.status, 401, '恢复完成后旧会话仍失效');

    const statusById = await getRequestStatusById(first.body.requestId);
    assert.equal(statusById.status, 'completed');
    assert.equal(statusById.contactHash, contactHashOf(user.email));
  });

  test('V87-K：前后台同邮箱投递按受众隔离，历史无归属记录不被前台删除', async () => {
    await resetFixtures();
    const sharedEmail = nextEmail('dual');
    const admin = await Admin.findOne({}).lean();
    await Admin.updateOne({ _id: admin._id }, { $set: { email: sharedEmail } });

    const user = await User.create({
      email: sharedEmail,
      name: 'Dual user',
      password: 'Secret-Passw0rd!',
      image: avatarPath('dual'),
      loginType: 1,
    });
    fs.writeFileSync(path.join(UPLOAD_DIR, 'dual.png'), 'png-bytes');
    await seedBusinessData(user, 'DK');
    await EmailToken.create({
      kind: 'admin', targetId: user._id, purpose: 'reset', email: sharedEmail,
      tokenHash: 'admin-test-only', expiresAt: new Date(Date.now() + 3600000),
    });

    // 后台找回投递（audience=admin）与无 audience 的历史记录（交 L107）
    await EmailOutbox.create({
      to: '',
      toHash: hashIdentifier(sharedEmail),
      toMasked: maskEmail(sharedEmail),
      subject: '重置你的后台密码',
      text: 'legacy-admin-link',
      purpose: 'reset',
      audience: 'admin',
      channel: 'test',
      delivered: false,
      reason: 'no-real-channel-configured',
    });
    await EmailOutbox.collection.insertOne({
      to: '',
      toHash: hashIdentifier(sharedEmail),
      toMasked: maskEmail(sharedEmail),
      subject: '历史投递',
      text: 'legacy-link',
      purpose: 'reset',
      channel: 'test',
      delivered: false,
      reason: 'legacy-unattributed',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const exp = await exportHttp(user);
    assert.equal(exp.status, 200, JSON.stringify(exp.body));
    assert.equal(exp.body.data.snapshot.emailOutbox.length, 1, '前台导出只见本人受众的投递');
    assert.equal(exp.body.data.pageInfo.emailOutbox.total, 1);

    const res = await requestDeletion(user, { confirm: true });
    assert.equal(res.ok, true, JSON.stringify(res));

    assert.equal(await EmailOutbox.countDocuments({ audience: 'client' }), 0, '本人受众投递应删除');
    assert.equal(await EmailOutbox.countDocuments({ audience: 'admin' }), 1, '后台投递不得被前台账户删除');
    assert.equal(await EmailToken.countDocuments({ kind: 'user', targetId: user._id }), 0);
    assert.equal(await EmailToken.countDocuments({ kind: 'admin', targetId: user._id }), 1, '相同 ID 的后台凭证应保留');
    assert.equal(
      await EmailOutbox.countDocuments({ toHash: hashIdentifier(sharedEmail), audience: { $ne: 'client' } }),
      2,
      '后台与历史无归属记录都必须保留'
    );
    assert.equal(await Admin.countDocuments({ _id: admin._id }), 1, '后台账号必须保留');
    assert.equal(fs.existsSync(path.join(UPLOAD_DIR, 'dual.png')), false);

    const ledger = await DataRequest.findOne({ requestId: res.requestId }).lean();
    assert.equal(ledger.status, 'completed');
    const deferredScopes = ledger.result.deferred.map((item) => item.scope);
    assert.ok(deferredScopes.includes('emailoutbox:unattributed'), '无归属残留必须登记交 L107');
    assert.equal(ledger.result.deleted.emailoutbox, 1);
  });

  test('V87-L：有日期页切换到缺/空日期页不漏行、不重复，总数一致', async () => {
    await resetFixtures();
    const user = await seedUser('paging-boundary', { avatar: false });
    const sameDate = new Date('2026-12-10T09:00:00.000Z');
    await SearchHistory.collection.insertMany([
      { user: user._id, keyword: 'dated-b', createdAt: sameDate, updatedAt: sameDate },
      { user: user._id, keyword: 'dated-a', createdAt: sameDate, updatedAt: sameDate },
      { user: user._id, keyword: 'missing' },
      { user: user._id, keyword: 'nulled', createdAt: null, updatedAt: null },
    ]);

    const expected = await SearchHistory.find({ user: user._id }).sort({ createdAt: -1, _id: -1 }).lean();
    assert.equal(expected.length, 4);
    assert.deepEqual(expected.slice(0, 2).map((row) => row.keyword).sort(), ['dated-a', 'dated-b'], '同日期按 _id 稳定排序');
    assert.equal(expected[2].createdAt == null || expected[3].createdAt == null, true);
    const expectedIds = expected.map((row) => String(row._id));

    const first = await exportHttp(user, { collection: 'searchHistory', limit: 2 });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const page1 = first.body.data.snapshot.searchHistory;
    const info1 = first.body.data.pageInfo.searchHistory;
    assert.equal(info1.total, 4);
    assert.equal(info1.returned, 2);
    assert.equal(info1.hasMore, true);
    assert.ok(first.body.data.truncated.includes('searchHistory'));
    assert.deepEqual(idsOf(page1), expectedIds.slice(0, 2), '首页必须是两条有日期记录');

    const second = await exportHttp(user, { collection: 'searchHistory', cursor: info1.nextCursor, limit: 2 });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const page2 = second.body.data.snapshot.searchHistory;
    const info2 = second.body.data.pageInfo.searchHistory;
    assert.equal(info2.total, 4, '第二页总量必须与全量一致');
    assert.equal(info2.returned, 2, '日期块后的缺/空日期记录不得漏出');
    assert.equal(info2.hasMore, false);

    const merged = [...idsOf(page1), ...idsOf(page2)];
    assert.deepEqual(merged, expectedIds, '两页合并必须等于稳定全量顺序');
    assert.equal(new Set(merged).size, 4, '分页不得产生重复主键');
    assert.ok(page2.every((row) => row.createdAt == null), '第二页应为缺/空日期记录');
  });

  test('V87-M：认领索引迁移默认预览，定向维护且保留独立运维索引', async () => {
    await resetFixtures();
    const uri = `mongodb://127.0.0.1:27017/${mongoose.connection.db.databaseName}`;
    const script = path.join(API_DIR, 'scripts', 'sync-datarequest-claim.cjs');
    const runScript = (args) => spawnSync(process.execPath, [script, ...args], {
      cwd: API_DIR,
      env: { ...process.env, MONGO_URI: uri, NODE_ENV: 'test' },
      encoding: 'utf8',
    });

    // 模拟迁移前状态：认领唯一索引不存在，库里有独立运维索引与缺 claimKey 的旧台账
    try { await DataRequest.collection.dropIndex('drq_one_deletion_per_subject'); } catch {}
    await DataRequest.collection.createIndex({ contactHash: 1 }, { name: 'l87_ops_probe_idx' });
    const opsBefore = (await DataRequest.collection.indexes()).find((idx) => idx.name === 'l87_ops_probe_idx');
    assert.ok(opsBefore, '前置：独立运维索引应存在');

    const stamp = Date.now();
    await DataRequest.collection.insertMany([
      {
        requestId: `drq_old_a_${stamp}`, userId: null, userHash: 'h1', claimKey: '', type: 'deletion',
        status: 'failed', result: {}, retention: [], error: 'legacy', completedAt: null,
        createdAt: new Date(stamp - 2000), updatedAt: new Date(stamp - 2000),
      },
      {
        requestId: `drq_old_b_${stamp}`, userId: null, userHash: 'h1', claimKey: '', type: 'deletion',
        status: 'failed', result: {}, retention: [], error: 'legacy', completedAt: null,
        createdAt: new Date(stamp - 1000), updatedAt: new Date(stamp - 1000),
      },
      {
        requestId: `drq_old_c_${stamp}`, userId: null, userHash: 'h2', claimKey: '', type: 'deletion',
        status: 'failed', result: {}, retention: [], error: 'legacy', completedAt: null,
        createdAt: new Date(stamp), updatedAt: new Date(stamp),
      },
    ]);

    try {
      const dry = runScript(['--dry-run']);
      assert.equal(dry.status, 0, dry.stderr);
      const dryReport = JSON.parse(dry.stdout);
      assert.equal(dryReport.dryRun, true);
      assert.equal(dryReport.plannedUpdates, 3, '同主体最新一条保留 del:，另一条 legacy:，另一主体回填 del:');
      const stillEmpty = await DataRequest.collection.countDocuments({ type: 'deletion', claimKey: '' });
      assert.equal(stillEmpty, 3, '干跑不得写库');
      const opsAfterDry = (await DataRequest.collection.indexes()).find((idx) => idx.name === 'l87_ops_probe_idx');
      assert.ok(opsAfterDry, '干跑不得删除任何索引');

      const apply = runScript([]);
      assert.equal(apply.status, 0, apply.stderr);
      const applyReport = JSON.parse(apply.stdout);
      assert.equal(applyReport.plannedUpdates, 3);
      assert.equal(applyReport.updates.every((u) => u.modified), true);
      assert.equal(applyReport.index.unique, true);
      assert.equal(applyReport.index.partialFilterExpression.type, 'deletion');
      assert.equal(applyReport.remainingEmptyClaimKey, 0);
      assert.ok(applyReport.totalIndexes >= 2, '执行后索引不得被批量清理');

      const opsAfterApply = (await DataRequest.collection.indexes()).find((idx) => idx.name === 'l87_ops_probe_idx');
      assert.ok(opsAfterApply, '迁移必须保留独立运维索引');

      const plans = await DataRequest.collection.find({ type: 'deletion' }, { projection: { requestId: 1, claimKey: 1, createdAt: 1, userHash: 1 } }).toArray();
      const byHash = {};
      for (const doc of plans) (byHash[doc.userHash] = byHash[doc.userHash] || []).push(doc);
      const h1 = byHash.h1.slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      assert.equal(h1[0].claimKey, 'del:h1', '最新台账必须回填 del:<userHash>');
      assert.equal(h1[1].claimKey, `legacy:${h1[1].requestId}`, '其余历史台账必须回填 legacy:<requestId>');
      assert.equal(byHash.h2[0].claimKey, 'del:h2');

      const rerun = runScript([]);
      assert.equal(rerun.status, 0, rerun.stderr);
      const rerunReport = JSON.parse(rerun.stdout);
      assert.equal(rerunReport.plannedUpdates, 0, '重复执行必须幂等');
      const opsAfterRerun = (await DataRequest.collection.indexes()).find((idx) => idx.name === 'l87_ops_probe_idx');
      assert.ok(opsAfterRerun, '复跑仍必须保留独立运维索引');
    } finally {
      await DataRequest.deleteMany({ requestId: { $regex: `drq_old_[abc]_${stamp}` } }).catch(() => {});
      try { await DataRequest.collection.dropIndex('l87_ops_probe_idx'); } catch {}
    }
  });

  test('V87-N：删除入口 busy/superseded/alreadyCompleted/完成的 HTTP 状态与台账一致', async () => {
    const deleteHttp = async (user, token) => {
      const res = await fetch(`${base}/api/client/user/deleteUserAccount`, {
        method: 'DELETE',
        headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    };

    // 场景一：普通首次完成 → completed。
    await resetFixtures();
    const plain = await seedUser('n-status-plain', { avatar: false });
    await seedBusinessData(plain, 'NP');
    const plainToken = signClientToken(plain, process.env);
    const plainRes = await deleteHttp(plain, plainToken);
    assert.equal(plainRes.status, 200, JSON.stringify(plainRes.body));
    assert.equal(plainRes.body.data.status, 'completed');
    assert.equal(plainRes.body.data.busy, false);
    assert.equal(plainRes.body.data.superseded, false);
    assert.ok(plainRes.body.data.requestId);

    // 场景二：外部进程持租约 → 真实 HTTP 请求返回 processing(busy)，与台账 processing 一致。
    await resetFixtures();
    await DataRequest.syncIndexes();
    fs.writeFileSync(WORKER_FILE, WORKER_SOURCE);
    try { fs.rmSync(RELEASE_FILE, { force: true }); } catch {}
    const busyUser = await seedUser('n-status-busy', { avatar: false });
    await seedBusinessData(busyUser, 'NB');
    const busyToken = signClientToken(busyUser, process.env);
    const holder = spawnWorker('hold', busyUser._id);
    await waitFor(() => holder.held, '外部执行者应取得租约');
    const busyRes = await deleteHttp(busyUser, busyToken);
    assert.equal(busyRes.status, 200, JSON.stringify(busyRes.body));
    assert.equal(busyRes.body.data.status, 'processing', 'busy 必须回执处理中');
    assert.equal(busyRes.body.data.busy, true);
    assert.ok(busyRes.body.data.requestId);
    const busyLedger = await DataRequest.findOne({ requestId: busyRes.body.data.requestId }).lean();
    assert.equal(busyLedger.status, 'processing', 'HTTP processing 必须与台账一致');
    // 释放持锁者，令其自然完成，保持库干净并核对最终收敛。
    fs.writeFileSync(RELEASE_FILE, 'go');
    await holder.done;
    const busyLedgerDone = await DataRequest.findOne({ requestId: busyRes.body.data.requestId }).lean();
    assert.equal(busyLedgerDone.status, 'completed');

    // 场景三：真实 HTTP 请求被外部进程接管 → 迟到者回执 processing(superseded)，不得 completed。
    await resetFixtures();
    await DataRequest.syncIndexes();
    fs.writeFileSync(WORKER_FILE, WORKER_SOURCE);
    const lateUser = await seedUser('n-status-late', { avatar: false });
    await seedBusinessData(lateUser, 'NL');
    const lateToken = signClientToken(lateUser, process.env);

    const originalUpdateOne = DataRequest.updateOne;
    let held = false;
    let released = false;
    let releaseGate = () => {};
    const gate = new Promise((resolve) => { releaseGate = resolve; });
    let takerResult = null;
    DataRequest.updateOne = async function patchedUpdateOne(filter, update, options) {
      if (!held && update && update.$set && Object.keys(update.$set).some((k) => k.startsWith('result.'))) {
        held = true;
        await gate;
      }
      return originalUpdateOne.call(this, filter, update, options);
    };
    let pendingLate = null;
    try {
      pendingLate = (async () => {
        const res = await fetch(`${base}/api/client/user/deleteUserAccount`, {
          method: 'DELETE',
          headers: { ...authHeaders(lateToken), 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirm: true }),
        });
        return { status: res.status, body: await res.json().catch(() => null) };
      })();
      await waitFor(() => held, '服务端删除请求应停在进度写前');
      await sleep(1700); // 超过本文件设置的 1.5s 执行租约
      const taker = spawnWorker('run', lateUser._id);
      await waitFor(() => taker.result !== null, '外部进程应接管并完成');
      const takerExit = await taker.done;
      assert.equal(takerExit.code, 0, takerExit.stderr);
      takerResult = taker.result;
      assert.equal(takerResult.ok, true);
      assert.notEqual(takerResult.busy, true, '接管者必须实际执行完成');

      releaseGate();
      released = true;
      const lateRes = await pendingLate;
      assert.equal(lateRes.status, 200, JSON.stringify(lateRes.body));
      assert.equal(lateRes.body.data.superseded, true, '迟到执行者必须标记 superseded');
      assert.equal(lateRes.body.data.status, 'processing', '迟到执行者不得返回 completed');
      assert.equal(lateRes.body.data.requestId, takerResult.requestId, '必须回执同一 requestId');
      const lateLedger = await DataRequest.findOne({ requestId: lateRes.body.data.requestId }).lean();
      assert.equal(lateLedger.status, 'completed', '接管完成后台账为 completed；迟到 HTTP 响应仍为处理中回执');
      assert.equal(await User.countDocuments({ _id: lateUser._id }), 0);
    } finally {
      if (!released) { releaseGate(); released = true; }
      DataRequest.updateOne = originalUpdateOne;
    }

    // 场景四：已完成台账经恢复入口幂等查询 → alreadyCompleted + completed。
    const againRes = await fetch(`${base}/api/client/user/deleteUserAccount`, {
      method: 'DELETE',
      headers: { key: CLIENT_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true, requestId: takerResult.requestId, email: lateUser.email }),
    });
    assert.equal(againRes.status, 200);
    const againBody = await againRes.json();
    assert.equal(againBody.data.alreadyCompleted, true);
    assert.equal(againBody.data.status, 'completed', '台账 completed 时必须回执 completed');
  });
});
