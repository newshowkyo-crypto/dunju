'use strict';

/**
 * L50 运维探针集成（隔离库）：/api/ops/status 需 OPS_TOKEN 持有证明，
 * 返回数据库就绪、迁移状态、近 24h 支付失败、退款失败、未决拒付与缺失媒体，
 * 并按阈值输出可复核的告警码。
 */

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');
const { ObjectId } = mongoose;

const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l50_ops');
const OPS_TOKEN = 'l50-ops-token-0123456789';

let server;
let base;
let savedToken;

before(async () => {
  await connectTestMongoose(MONGO_URI);
  await dropGuarded(mongoose.connection);
  const app = express();
  app.use('/api/ops', require('../routes/ops'));
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/ops`;
  savedToken = process.env.OPS_TOKEN;
});

after(async () => {
  if (server) server.close();
  await dropGuarded(mongoose.connection).catch(() => {});
  await mongoose.disconnect();
  if (savedToken === undefined) delete process.env.OPS_TOKEN;
  else process.env.OPS_TOKEN = savedToken;
});

beforeEach(async () => {
  // 每个用例重置台账，仅保留本用例自建数据
  const db = mongoose.connection.db;
  for (const name of ['paymenthistories', 'refundrecords', 'disputerecords', 'shortvideos']) {
    await db.collection(name).deleteMany({});
  }
});

function headers(token = OPS_TOKEN) {
  return token ? { 'x-ops-token': token } : {};
}

test('未配置 OPS_TOKEN 时探针 fail-closed（503）', async () => {
  delete process.env.OPS_TOKEN;
  const res = await fetch(`${base}/status`, { headers: headers('') });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.status, false);
});

test('缺少或错误 OPS_TOKEN 一律 401', async () => {
  process.env.OPS_TOKEN = OPS_TOKEN;
  const missing = await fetch(`${base}/status`);
  assert.equal(missing.status, 401);
  const wrong = await fetch(`${base}/status`, { headers: headers('wrong-token') });
  assert.equal(wrong.status, 401);
});

test('正确令牌返回就绪信号、迁移版本与业务计数', async () => {
  process.env.OPS_TOKEN = OPS_TOKEN;
  const { MIGRATION_VERSION } = require('../scripts/migrate');

  const user = new ObjectId();
  const order = new ObjectId();
  await mongoose.connection.db.collection('paymenthistories').insertOne({
    user,
    planType: 'coin',
    price: 99,
    status: 'failed',
    createdAt: new Date(),
  });
  await mongoose.connection.db.collection('refundrecords').insertOne({
    orderId: order,
    userId: user,
    paymentIntentId: 'pi_l50_test',
    amountMinor: 9900,
    currencyCode: 'USD',
    status: 'failed',
    idempotencyKey: 'rf_l50_1',
    createdAt: new Date(),
  });
  await mongoose.connection.db.collection('disputerecords').insertOne({
    orderId: order,
    userId: user,
    paymentIntentId: 'pi_l50_test',
    amountMinor: 9900,
    currencyCode: 'USD',
    status: 'open',
    idempotencyKey: 'dp_l50_1',
    createdAt: new Date(),
  });
  await mongoose.connection.db.collection('shortvideos').insertOne({
    title: 'missing media',
    videoImage: '/uploads/missing-l50.jpg',
    videoUrl: '',
  });

  const res = await fetch(`${base}/status`, { headers: headers() });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, true);
  const data = body.data;
  assert.equal(data.dbReady, true);
  assert.equal(data.migration.version, MIGRATION_VERSION);
  assert.ok(data.payments.failed24h >= 1);
  assert.ok(data.refunds.failed >= 1);
  assert.ok(data.disputes.open >= 1);
  assert.ok(data.media.missing >= 1);

  const codes = data.alerts.map((a) => a.code);
  for (const code of ['PAYMENT_FAILED', 'REFUND_FAILED', 'DISPUTE_OPEN', 'MEDIA_MISSING']) {
    assert.ok(codes.includes(code), `应出现告警 ${code}，实际：${codes.join(',')}`);
  }
  for (const alert of data.alerts) {
    assert.ok(['info', 'warning', 'critical'].includes(alert.level));
    assert.ok(alert.message);
  }
});

test('无异常时告警为空且 dbReady 稳定', async () => {
  process.env.OPS_TOKEN = OPS_TOKEN;
  // 隔离库默认没有迁移记录；补齐已应用迁移，验证「无待应用迁移」时告警为空。
  const { migrations } = require('../scripts/migrate');
  await mongoose.connection.db.collection('__dbMigrations').updateOne(
    { _id: 'migration-state' },
    { $set: { applied: migrations.map((m) => m.version), updatedAt: new Date() } },
    { upsert: true }
  );

  const res = await fetch(`${base}/status`, { headers: headers() });
  assert.equal(res.status, 200);
  const data = (await res.json()).data;
  assert.equal(data.dbReady, true);
  assert.equal(data.migration.pending, 0);
  assert.deepEqual(data.alerts, []);
});
