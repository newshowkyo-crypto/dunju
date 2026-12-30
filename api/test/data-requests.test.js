'use strict';

/**
 * L44 账号删除 / 导出与合规留存（隔离库集成回归）。
 *
 * 验收：演示账号完成请求到处理闭环；应删数据按规则删除；财务类按法定留存
 * 去标识化保留，保留记录可说明目的、期限与访问范围；状态可查询；本人核验必填。
 */

const { test, before, after, describe } = require('node:test');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l44_drq', 'DATA_REQUEST_MONGO_URI');
const CLIENT_KEY = 'l44-client-key-0123456789';
let uploadDir;

const User = require('../models/User');
const WatchHistory = require('../models/WatchHistory');
const SearchHistory = require('../models/SearchHistory');
const UnlockHistory = require('../models/UnlockHistory');
const UserVideoList = require('../models/UserVideoList');
const CoinHistory = require('../models/CoinHistory');
const PaymentHistory = require('../models/PaymentHistory');
const Order = require('../models/Order');
const Notification = require('../models/Notification');
const DataRequest = require('../models/DataRequest');
const {
  DATA_INVENTORY,
  EXPORT_FIELD_ALLOWLIST,
  buildExportSnapshot,
  requestExport,
  requestDeletion,
  getRequestStatus,
} = require('../services/data-requests');

let server;
let base;
let token;
let userId;

async function startRouter() {
  const app = express();
  app.use(express.json());
  app.use('/api/client/user', require('../routes/client/user'));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/client/user`;
}

before(async () => {
  process.env.JWT_SECRET = 'unit-test-secret-0123456789';
  // 用例自带固定客户端 key：全量回归由外部注入其他测试的 key，进程内自行固定
  process.env.CLIENT_KEY = CLIENT_KEY;
  await connectTestMongoose(MONGO_URI, { serverSelectionTimeoutMS: 10000 });
  await dropGuarded(mongoose.connection);
  await startRouter();
  fs.mkdirSync(path.join(API_DIR, 'uploads'), { recursive: true });
  uploadDir = fs.mkdtempSync(path.join(API_DIR, 'uploads', 'l44-test-'));
});

after(async () => {
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  try {
    if (uploadDir) fs.rmSync(uploadDir, { recursive: true, force: true });
    if (mongoose.connection.readyState === 1) {
      await Promise.allSettled(Object.values(mongoose.models).map((model) => model.init()));
      await dropGuarded(mongoose.connection);
    }
  } finally {
    await mongoose.disconnect();
  }
});

let seedSeq = 0;
async function resetFixtures() {
  for (const M of [WatchHistory, SearchHistory, UnlockHistory, UserVideoList, CoinHistory, PaymentHistory, Order, Notification, DataRequest, User]) {
    await M.deleteMany({});
  }
}
async function seedDemo() {
  await resetFixtures();
  seedSeq += 1;
  const demo = await User.create({
    email: `d44_${seedSeq}_${Date.now().toString(36)}@example.test`,
    name: 'D44 Demo',
    password: 'Secret-Passw0rd!',
    image: `/uploads/${path.basename(uploadDir)}/avatar.png`,
    loginType: 1,
  });
  userId = demo._id;
  const videoId = new mongoose.Types.ObjectId();
  await WatchHistory.create({ user: demo._id, shortVideo: videoId, currentWatchTime: 42 });
  await SearchHistory.create({ user: demo._id, keyword: '玫瑰' });
  await UnlockHistory.create({ user: demo._id, shortVideo: videoId });
  await UserVideoList.create({ user: demo._id, shortVideo: videoId });
  await CoinHistory.create({ userId: demo._id, type: 1, coin: 100 });
  await PaymentHistory.create({ user: demo._id, planType: 'vip', price: 9.9, paymentGateway: 'stripe', status: 'success' });
  await Order.create({ user: demo._id, productType: 'vip', currencyCode: 'USD', amountMinor: 990 });
  await Notification.create({ userId: demo._id, title: '新剧上线' });
  const avatarAbs = path.join(uploadDir, 'avatar.png');
  fs.writeFileSync(avatarAbs, 'png-bytes');
  return demo;
}

function authHeaders(extra = {}) {
  return { key: CLIENT_KEY, Authorization: `Bearer ${token}`, ...extra };
}

// 本文件用例共享同一 Mongo 数据库与 token，必须串行执行
describe('L44 数据请求（串行共享库）', { concurrency: false }, () => {
test('清单契约：删除/留存集合完整且留存含目的、依据、期限、访问范围', () => {
  const del = DATA_INVENTORY.delete.map((d) => d.model);
  for (const m of ['WatchHistory', 'SearchHistory', 'UnlockHistory', 'UserVideoList', 'Notification']) {
    assert.ok(del.includes(m), `${m} 应在删除清单`);
  }
  const ret = DATA_INVENTORY.retain;
  for (const m of ['PaymentHistory', 'Order', 'CoinHistory']) {
    const item = ret.find((r) => r.model === m);
    assert.ok(item, `${m} 应在留存清单`);
    assert.ok(item.purpose && item.legalBasis && item.accessScope, `${m} 留存需说明目的/依据/访问范围`);
    assert.equal(item.retentionYears > 0, true, `${m} 需有明确留存年限`);
  }
  const allowed = Object.values(EXPORT_FIELD_ALLOWLIST).flat();
  assert.equal(allowed.includes('password'), false, '导出字段白名单不得含密码');
  assert.equal(allowed.some((f) => /session|token/i.test(f)), false, '导出字段白名单不得含会话令牌');
});

test('导出：生成脱敏快照并登记 export 请求', async () => {
  const demo = await seedDemo();
  token = require('../lib/session').signClientToken(demo, process.env);
  const res = await requestExport(demo);
  assert.equal(res.ok, true);
  assert.ok(res.requestId, '应有 requestId');
  const snap = res.snapshot;
  assert.equal(snap.profile.email, demo.email);
  assert.equal(JSON.stringify(snap).includes('Secret-Passw0rd!'), false, '导出不得含密码明文');
  assert.equal(snap.watchHistory.length, 1);
  assert.equal(snap.payments.length, 1);
  const req = await DataRequest.findOne({ requestId: res.requestId }).lean();
  assert.equal(req.type, 'export');
  assert.equal(req.status, 'completed');
  // 幂等清场，避免影响后续用例
  await WatchHistory.deleteMany({});
  await SearchHistory.deleteMany({});
  await UserVideoList.deleteMany({});
  await UnlockHistory.deleteMany({});
  await PaymentHistory.deleteMany({});
  await Order.deleteMany({});
  await Notification.deleteMany({});
  await DataRequest.deleteMany({});
  await User.deleteMany({});
});

test('删除：confirm 缺失拒绝；本人核验由令牌保证', async () => {
  const demo = await seedDemo();
  const noConfirm = await requestDeletion(demo, {});
  assert.equal(noConfirm.ok, false);
  assert.equal(noConfirm.code, 'CONFIRM_REQUIRED');
  assert.equal(await User.countDocuments({ _id: demo._id }), 1, '未确认不得删除任何数据');
});

test('删除闭环：删除类清空、财务类去标识化留存、头像文件清除、登记可说明留存', async () => {
  const demo = await seedDemo();
  const res = await requestDeletion(demo, { confirm: true });
  assert.equal(res.ok, true);
  assert.ok(res.requestId);

  assert.equal(await User.countDocuments({ _id: demo._id }), 0, '账户应删除');
  assert.equal(await WatchHistory.countDocuments({}), 0, '观看历史应删除');
  assert.equal(await SearchHistory.countDocuments({}), 0, '搜索历史应删除');
  assert.equal(await UnlockHistory.countDocuments({}), 0, '解锁记录应删除');
  assert.equal(await UserVideoList.countDocuments({}), 0, '收藏/列表应删除');
  assert.equal(await Notification.countDocuments({}), 0, '站内通知应删除');

  // 财务法定留存：断开关联但保留交易事实
  const pay = await PaymentHistory.findOne({}).lean();
  assert.equal(pay.user, null, 'PaymentHistory 应去标识化（user=null）');
  const order = await Order.findOne({}).lean();
  assert.equal(order.user, null, 'Order 应去标识化');
  const coin = await CoinHistory.findOne({}).lean();
  assert.equal(coin.userId, null, 'CoinHistory 应去标识化');
  assert.equal(coin.coin, 100, '财务金额事实保留');

  const req = await DataRequest.findOne({ requestId: res.requestId }).lean();
  assert.equal(req.type, 'deletion');
  assert.equal(req.status, 'completed');
  assert.ok(Array.isArray(req.retention) && req.retention.length >= 3, '留存记录≥3');
  const payRetention = req.retention.find((r) => r.collection === 'paymenthistories');
  assert.ok(payRetention, '应有 paymenthistories 留存条目');
  assert.ok(payRetention.purpose && payRetention.legalBasis && payRetention.accessScope);
  assert.ok(payRetention.retentionUntil instanceof Date, '留存截止应为日期');

  assert.equal(fs.existsSync(path.join(uploadDir, 'avatar.png')), false, '本地头像文件应清除');

  // 幂等：重复请求返回同一 requestId，不产生第二条
  const again = await requestDeletion({ _id: demo._id }, { confirm: true });
  assert.equal(again.requestId, res.requestId);
  assert.equal(await DataRequest.countDocuments({ type: 'deletion' }), 1);

  // 状态查询
  const st = await getRequestStatus(demo._id);
  assert.equal(st.type, 'deletion');
  assert.equal(st.status, 'completed');
  assert.ok(st.retentionCount >= 3);
});

test('HTTP：删除需 confirm，未认证拒绝；状态接口可用', async () => {
  const demo = await seedDemo();
  token = require('../lib/session').signClientToken(demo, process.env);

  const unauthorized = await fetch(`${base}/deleteUserAccount`, { method: 'DELETE', headers: { key: CLIENT_KEY } });
  assert.equal(unauthorized.status, 401);

  const noConfirm = await fetch(`${base}/deleteUserAccount`, {
    method: 'DELETE',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: '{}',
  });
  assert.equal(noConfirm.status, 400, '缺 confirm 应 400');
  assert.equal(await User.countDocuments({ _id: demo._id }), 1);

  const okRes = await fetch(`${base}/deleteUserAccount`, {
    method: 'DELETE',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ confirm: true }),
  });
  assert.equal(okRes.status, 200, JSON.stringify(await okRes.clone().json()));
  const body = await okRes.json();
  assert.equal(body.status, true);
  assert.ok(body.data?.requestId);

  // 删除后令牌失效：状态查询改为 requestId + 注册邮箱持有证明，失败必须封闭
  const statusUrl = `${base}/dataRequestStatus?requestId=${encodeURIComponent(body.data.requestId)}`;
  const noProof = await fetch(statusUrl, { headers: { key: CLIENT_KEY } });
  assert.equal(noProof.status, 401, '删除后缺邮箱证明应 401');
  const wrongProof = await fetch(`${statusUrl}&email=${encodeURIComponent('not-the-owner@example.test')}`, { headers: { key: CLIENT_KEY } });
  assert.equal(wrongProof.status, 403, '邮箱不匹配应 403');

  const stRes = await fetch(`${statusUrl}&email=${encodeURIComponent(demo.email)}`, { headers: { key: CLIENT_KEY } });
  assert.equal(stRes.status, 200);
  const stBody = await stRes.json();
  assert.equal(stBody.status, true);
  assert.equal(stBody.data.status, 'completed');
  assert.ok(stBody.data.retentionCount >= 3);
  const check = (email) => fetch(base + '/deletionStatus', {
    method: 'POST', headers: { key: CLIENT_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: body.data.requestId, email }),
  });
  assert.equal((await check('someone-else@example.test')).status, 404);
  const receipt = await check(demo.email);
  assert.deepEqual((await receipt.json()).data, { requestId: body.data.requestId, status: 'completed' });
  assert.match(receipt.headers.get('cache-control'), /no-store/);
});
});
