'use strict';

/**
 * L99 同键并发退款预留回归。
 *
 * 背景：L70 套件直接运行时多个用例被 guard 提前跳过；本文件用隔离库真实执行，
 * 复现「两个相同幂等键并发各预留在途额度，只写一笔退款却占用双倍预留」并锁定修复：
 *  - 同键并发只能有一条退款、一次权益扣回和一条归因；
 *  - 创建竞争后不得残留无效预留，剩余可退金额必须与实际可执行退款一致；
 *  - 不同键并发累计不得超过订单实收。
 *
 * 隔离环境：回环 MongoDB，sandbox/stub 适配器，不触达真实网关。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');
const Order = require('../models/Order');
const RefundRecord = require('../models/RefundRecord');
const AttributionEvent = require('../models/AttributionEvent');
const { createPendingOrder } = require('../services/order-service');
const { creditCoinPurchase } = require('../services/ledger');
const reconcile = require('../services/payments/reconcile');
const attribution = require('../services/attribution');

const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l99_refund_concurrency');
const PASSWORD = 'L99-Passw0rd!';

let conn = null;

async function userRow(userId) {
  return conn.db.collection('users').findOne({ _id: userId });
}

async function makeUser(tag) {
  const res = await conn.db.collection('users').insertOne({
    name: `L99 ${tag}`,
    email: `l99-${tag}-${Date.now()}@example.test`,
    password: 'x',
    coins: 0,
    coin: 0,
    purchasedCoin: 0,
  });
  return res.insertedId;
}

async function seedPlan() {
  if (await conn.db.collection('coinplans').countDocuments()) return;
  await conn.db.collection('coinplans').insertOne({
    coin: 100,
    bonusCoin: 10,
    price: 9.99,
    offerPrice: 9.99,
    isActive: true,
  });
}

async function makeOrder(userId, { amountMinor = 1000, benefits = { coin: 100, bonusCoin: 10 } } = {}) {
  const plan = await conn.db.collection('coinplans').findOne();
  const order = await createPendingOrder({
    userId,
    productType: 'coin',
    productId: String(plan._id),
    currencyCode: 'USD',
    amountMinor,
    offerAmountMinor: amountMinor,
    price: amountMinor,
    offerPrice: amountMinor,
    gateway: 'stripe',
    benefits,
  });
  await conn.db.collection('orders').updateOne(
    { _id: order._id },
    { $set: { paymentIntentId: `pi_l99_${String(order._id).slice(-6)}`, status: 'success', chargedAmountMinor: amountMinor } }
  );
  return Order.findById(order._id).lean();
}

async function seedCredit(order) {
  const plan = await conn.db.collection('coinplans').findOne();
  return creditCoinPurchase({
    userId: order.user,
    plan,
    paymentIntentId: order.paymentIntentId,
    order,
  });
}

function withAdapterEnv(adapter, scenario, fn) {
  const savedAdapter = process.env.PAYMENT_ADAPTER;
  const savedScenario = process.env.PAYMENT_STUB_REFUND_SCENARIO;
  process.env.PAYMENT_ADAPTER = adapter;
  if (scenario === undefined) delete process.env.PAYMENT_STUB_REFUND_SCENARIO;
  else process.env.PAYMENT_STUB_REFUND_SCENARIO = scenario;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (savedAdapter === undefined) delete process.env.PAYMENT_ADAPTER;
      else process.env.PAYMENT_ADAPTER = savedAdapter;
      if (savedScenario === undefined) delete process.env.PAYMENT_STUB_REFUND_SCENARIO;
      else process.env.PAYMENT_STUB_REFUND_SCENARIO = savedScenario;
    });
}

before(async () => {
  await connectTestMongoose(MONGO_URI);
  conn = mongoose.connection;
  await dropGuarded(conn);
  await Promise.all([RefundRecord.syncIndexes(), AttributionEvent.syncIndexes()]);
  await seedPlan();
});

after(async () => {
  if (conn) {
    await dropGuarded(conn);
    await mongoose.disconnect();
  }
});

test('同键并发退款：只产生一条成功退款、一次权益扣回和一条归因，剩余可退 800', async () => {
  await withAdapterEnv('sandbox', undefined, async () => {
    const userId = await makeUser('same-key');
    const order = await makeOrder(userId);
    await seedCredit(order);
    assert.equal((await userRow(userId)).coins, 110);

    const body = { order, amountMinor: 200, idempotencyKey: `l99-same-${String(order._id).slice(-6)}`, operator: 't' };
    const results = await Promise.allSettled([
      reconcile.applyRefund(body),
      reconcile.applyRefund({ ...body }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(rejected.length, 0, JSON.stringify(rejected.map((r) => String(r.reason && r.reason.message))));
    assert.equal(fulfilled.length, 2);
    const payloads = fulfilled.map((r) => r.value);
    const ids = new Set(payloads.map((p) => String(p.refund && p.refund._id)));
    assert.equal(ids.size, 1, '同键并发必须返回同一笔退款（重放或处理中应答指向同一台账）');
    assert.ok(
      payloads.some((p) => p.refund && p.refund.status === 'succeeded'),
      JSON.stringify(payloads)
    );

    const records = await RefundRecord.find({ paymentIntentId: order.paymentIntentId }).lean();
    assert.equal(records.length, 1, '同键并发数据库只允许一条退款台账');
    assert.equal(Number(records[0].amountMinor), 200);

    const fresh = await Order.findById(order._id).lean();
    assert.equal(fresh.refundReservedMinor, 200, '只应占用本次成功的 200 预留，不得叠加');

    const coins = (await userRow(userId)).coins;
    assert.equal(coins, 110 - Math.floor((110 * 200) / 1000), '权益只能按 200 的比例扣回一次');

    const events = await AttributionEvent.find({ type: 'refund', conversionKey: String(records[0]._id) }).lean();
    assert.equal(events.length, 1, '同键并发只能有一条退款归因');

    // 剩余 800 必须真实可退，验证可退余额口径与实际可执行一致。
    const totals = await reconcile.refundableAmount(fresh);
    assert.equal(totals.remainingMinor, 800);
    const rest = await reconcile.applyRefund({
      order: fresh,
      amountMinor: 800,
      idempotencyKey: `l99-rest-${String(order._id).slice(-6)}`,
      operator: 't',
    });
    assert.equal(rest.refund.status, 'succeeded');
    const after = await Order.findById(order._id).lean();
    assert.equal(after.status, 'refunded');
    assert.equal((await userRow(userId)).coins, 0, '200+800 两笔共 1000，权益应全部扣回');
  });
});

test('同键并发申请全额退款，预留耗尽可退额后仍返回同一笔退款', async () => {
  await withAdapterEnv('sandbox', undefined, async () => {
    const userId = await makeUser('same-full');
    const order = await makeOrder(userId);
    await seedCredit(order);
    const request = { order, amountMinor: 1000, idempotencyKey: 'l99-same-full' };
    const results = await Promise.allSettled([reconcile.applyRefund(request), reconcile.applyRefund({ ...request })]);
    for (const result of results) assert.equal(result.status, 'fulfilled', result.reason?.message);
    const [a, b] = results.map((result) => result.value);
    assert.equal(String(a.refund._id), String(b.refund._id));
    assert.equal([a, b].filter((response) => response.duplicate).length, 1);
    assert.equal(await RefundRecord.countDocuments({ paymentIntentId: order.paymentIntentId }), 1);
    const fresh = await Order.findById(order._id).lean();
    assert.equal(fresh.refundReservedMinor, 1000);
    assert.equal(fresh.status, 'refunded');
    assert.equal((await userRow(userId)).coins, 0);
    assert.equal(await AttributionEvent.countDocuments({ type: 'refund', conversionKey: String(a.refund._id) }), 1);
  });
});

test('同一笔失败的全额退款并发重试，只重新预留一次并共享回执', async () => {
  await withAdapterEnv('stub', 'failed_once', async () => {
    const userId = await makeUser('retry-full');
    const order = await makeOrder(userId);
    await seedCredit(order);
    const body = { order, amountMinor: 1000, idempotencyKey: 'l99-retry-full' };
    await assert.rejects(reconcile.applyRefund(body), /declined/i);
    const record = await RefundRecord.findOne({ orderId: order._id }).lean();
    assert.equal(record.status, 'failed');
    const attempts = await Promise.allSettled([reconcile.retryRefund({ record }), reconcile.retryRefund({ record })]);
    for (const result of attempts) {
      assert.equal(result.status, 'fulfilled', result.reason?.message);
      assert.equal(String(result.value.refund._id), String(record._id));
    }
    assert.equal((await RefundRecord.findById(record._id)).status, 'succeeded');
    assert.equal((await Order.findById(order._id)).refundReservedMinor, 1000);
    assert.equal((await userRow(userId)).coins, 0);
    assert.equal(await AttributionEvent.countDocuments({ type: 'refund', conversionKey: String(record._id) }), 1);
  });
});

test('并发复用同键但金额不同，只有与实际退款一致的请求获得回执', async () => {
  await withAdapterEnv('sandbox', undefined, async () => {
    const order = await makeOrder(await makeUser('conflicting-full'));
    await seedCredit(order);
    const amounts = [1000, 500];
    const attempts = await Promise.allSettled(amounts.map((amountMinor) =>
      reconcile.applyRefund({ order, amountMinor, idempotencyKey: 'l99-conflicting-full' })));
    const rows = await RefundRecord.find({ orderId: order._id }).lean();
    assert.equal(rows.length, 1);
    const winner = amounts.indexOf(rows[0].amountMinor);
    assert.equal(attempts[winner].status, 'fulfilled');
    assert.equal(attempts[1 - winner].reason?.statusCode, 409);
    assert.equal((await Order.findById(order._id)).refundReservedMinor, rows[0].amountMinor);
  });
});

test('同键并发遇网关失败：无成功退款、无权益扣回且不留预留', async () => {
  await withAdapterEnv('stub', 'failed', async () => {
    const userId = await makeUser('same-key-failed');
    const order = await makeOrder(userId);
    await seedCredit(order);

    const body = { order, amountMinor: 200, idempotencyKey: `l99-fail-${String(order._id).slice(-6)}`, operator: 't' };
    const results = await Promise.allSettled([
      reconcile.applyRefund(body),
      reconcile.applyRefund({ ...body }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    for (const r of rejected) {
      assert.match(String(r.reason.message), /declined/i);
    }
    for (const r of fulfilled) {
      assert.notEqual(r.value.refund.status, 'succeeded', '网关失败期间不得出现成功退款应答');
    }
    assert.ok(fulfilled.length + rejected.length === 2);

    const records = await RefundRecord.find({ paymentIntentId: order.paymentIntentId }).lean();
    assert.equal(records.length, 1);
    assert.equal(records[0].status, 'failed');
    const fresh = await Order.findById(order._id).lean();
    assert.equal(fresh.refundReservedMinor, 0, '失败后不得残留预留');
    assert.equal((await userRow(userId)).coins, 110, '失败不得扣回权益');
  });
});

test('退款预留按当前成交状态和支付意图核对，不能使用过期订单快照', async () => {
  await withAdapterEnv('sandbox', undefined, async () => {
    const order = await makeOrder(await makeUser('unpaid'));
    const request = { order, amountMinor: 1000, idempotencyKey: 'l99-unpaid' };
    for (const status of ['canceled', 'pending', 'processing', 'failed', 'refunded']) {
      await Order.updateOne({ _id: order._id }, { $set: { status, chargedAmountMinor: 0 } });
      await assert.rejects(reconcile.applyRefund(request), { statusCode: 400 });
      const saved = await Order.findById(order._id).lean();
      assert.equal(saved.status, status);
      assert.equal(saved.refundReservedMinor, 0);
    }
    await Order.updateOne({ _id: order._id }, { $set: { status: 'success', paymentIntentId: 'pi_l99_replaced' } });
    await assert.rejects(reconcile.applyRefund(request), { statusCode: 400 });
    assert.equal(await RefundRecord.countDocuments({ orderId: order._id }), 0);
    assert.equal((await Order.findById(order._id)).refundReservedMinor, 0);

    // 已成交旧订单仍可用报价作上限，全额退款后重放原请求不能再预留。
    const paid = await Order.findById(order._id).lean();
    const first = await reconcile.applyRefund({ ...request, order: paid });
    const replay = await reconcile.applyRefund({ ...request, order: await Order.findById(order._id).lean() });
    assert.equal(replay.duplicate, true);
    assert.equal(String(replay.refund._id), String(first.refund._id));
    assert.equal((await Order.findById(order._id)).refundReservedMinor, 1000);
  });
});

test('失败退款的幂等键不能用于另一笔订单或变更退款金额', async () => {
  await withAdapterEnv('stub', 'failed_once', async () => {
    const first = await makeOrder(await makeUser('refund-key-a'));
    const second = await makeOrder(await makeUser('refund-key-b'));
    const request = { order: first, amountMinor: 300, idempotencyKey: 'l99-conflict' };
    await assert.rejects(reconcile.applyRefund(request), /declined/i);
    for (const override of [{ order: second }, { amountMinor: 500 }]) {
      await assert.rejects(reconcile.applyRefund({ ...request, ...override }), { statusCode: 409 });
    }
    assert.equal((await RefundRecord.findOne({ idempotencyKey: request.idempotencyKey })).status, 'failed');
    for (const order of [first, second]) {
      assert.equal((await Order.findById(order._id)).refundReservedMinor, 0);
    }
    const retried = await reconcile.applyRefund(request);
    assert.equal(retried.refund.status, 'succeeded');
    assert.equal(retried.refund.amountMinor, 300);
  });
});

test('退款重试和查询不能把原意图的退款结算到另一支付意图', async () => {
  for (const scenario of ['failed_once', 'pending']) {
    await withAdapterEnv('stub', scenario, async () => {
      const order = await makeOrder(await makeUser('refund-intent-' + scenario));
      const idempotencyKey = 'l99-intent-' + scenario;
      const submit = reconcile.applyRefund({ order, amountMinor: 100, idempotencyKey });
      const retry = scenario === 'failed_once';
      if (retry) await assert.rejects(submit, /declined/i);
      else await submit;
      const record = await RefundRecord.findOne({ idempotencyKey }).lean();
      await Order.updateOne({ _id: order._id }, { $set: { paymentIntentId: order.paymentIntentId + '_new' } });
      process.env.PAYMENT_STUB_REFUND_SCENARIO = 'succeeded';
      const action = retry ? reconcile.retryRefund : reconcile.refreshRefund;
      await assert.rejects(action({ record }), { statusCode: 409 });
      assert.equal((await RefundRecord.findById(record._id)).status, record.status);
      assert.equal((await Order.findById(order._id)).refundReservedMinor, retry ? 0 : 100);
    });
  }
});

test('不同键并发累计上限：只成功一笔且不超订单实收', async () => {
  await withAdapterEnv('sandbox', undefined, async () => {
    const userId = await makeUser('diff-key');
    const order = await makeOrder(userId);
    await seedCredit(order);

    const results = await Promise.allSettled([
      reconcile.applyRefund({ order, amountMinor: 600, idempotencyKey: `l99-d1-${String(order._id).slice(-6)}`, operator: 't' }),
      reconcile.applyRefund({ order, amountMinor: 600, idempotencyKey: `l99-d2-${String(order._id).slice(-6)}`, operator: 't' }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.match(String(rejected[0].reason.message), /exceeds/);

    const records = await RefundRecord.find({ paymentIntentId: order.paymentIntentId }).lean();
    assert.equal(records.length, 1);
    assert.equal(Number(records[0].amountMinor), 600);
    const fresh = await Order.findById(order._id).lean();
    assert.equal(fresh.refundReservedMinor, 600);
  });
});

test('同键失败后可原键重试成功，且预留与权益只结算一次', async () => {
  await withAdapterEnv('stub', 'failed_once', async () => {
    const userId = await makeUser('same-key-retry');
    const order = await makeOrder(userId);
    await seedCredit(order);

    const key = `l99-retry-${String(order._id).slice(-6)}`;
    await assert.rejects(
      reconcile.applyRefund({ order, amountMinor: 200, idempotencyKey: key, operator: 't' }),
      (err) => Number(err.statusCode) === 400 && /declined/i.test(err.message)
    );
    let record = await RefundRecord.findOne({ idempotencyKey: key }).lean();
    assert.equal(record.status, 'failed');
    let fresh = await Order.findById(order._id).lean();
    assert.equal(fresh.refundReservedMinor, 0);

    const retried = await reconcile.retryRefund({ record, operator: 't' });
    assert.equal(retried.refund.status, 'succeeded');
    record = await RefundRecord.findOne({ idempotencyKey: key }).lean();
    assert.equal(record.status, 'succeeded');
    fresh = await Order.findById(order._id).lean();
    assert.equal(fresh.refundReservedMinor, 200);

    const debits = await conn.db
      .collection('coinhistories')
      .countDocuments({ bizKey: `refund-coin:${order.paymentIntentId}:${key}` });
    assert.equal(debits, 1, '重试不得重复扣回');
    const events = await AttributionEvent.find({ type: 'refund', conversionKey: String(record._id) }).lean();
    assert.equal(events.length, 1);
  });
});

test('在途退款占满剩余额度时，订单仍为部分退款，直到实退达到实收', async () => {
  await withAdapterEnv('stub', 'pending', async () => {
    const userId = await makeUser('mixed-refunds');
    const order = await makeOrder(userId);
    await seedCredit(order);
    const pending = await reconcile.applyRefund({ order, amountMinor: 300, idempotencyKey: 'l99-mixed-pending' });
    process.env.PAYMENT_STUB_REFUND_SCENARIO = 'succeeded';
    await reconcile.applyRefund({ order, amountMinor: 700, idempotencyKey: 'l99-mixed-paid' });
    assert.deepEqual(await reconcile.refundableAmount(order), {
      grossMinor: 1000, refundedMinor: 700, inflightMinor: 300, remainingMinor: 0,
    });
    assert.equal((await Order.findById(order._id)).status, 'success');
    assert.equal((await userRow(userId)).coins, 33);

    process.env.PAYMENT_STUB_REFUND_SCENARIO = 'failed';
    await reconcile.refreshRefund({ record: pending.refund });
    assert.equal((await Order.findById(order._id)).status, 'success');
    assert.equal((await reconcile.refundableAmount(order)).remainingMinor, 300);
    process.env.PAYMENT_STUB_REFUND_SCENARIO = 'succeeded';
    await reconcile.applyRefund({ order, amountMinor: 300, idempotencyKey: 'l99-mixed-rest' });
    assert.equal((await Order.findById(order._id)).status, 'refunded');
    assert.equal((await userRow(userId)).coins, 0);
  });
});

test('并发刷新同一失败退款只释放一次预留，不挪用其他笔的额度', async () => {
  await withAdapterEnv('stub', 'pending', async () => {
    const order = await makeOrder(await makeUser('failed-refresh'));
    const pending = await reconcile.applyRefund({ order, amountMinor: 200, idempotencyKey: 'l99-fail-refresh' });
    await reconcile.applyRefund({ order, amountMinor: 500, idempotencyKey: 'l99-other-pending' });
    process.env.PAYMENT_STUB_REFUND_SCENARIO = 'failed';
    await Promise.all([
      reconcile.refreshRefund({ record: pending.refund }),
      reconcile.refreshRefund({ record: pending.refund }),
    ]);
    assert.equal((await Order.findById(order._id)).refundReservedMinor, 500);
    assert.equal((await reconcile.refundableAmount(order)).remainingMinor, 500);
    assert.equal((await RefundRecord.findById(pending.refund._id)).status, 'failed');
  });
});

// 复用生产查询，仅控制两个异步查询的落库顺序，避免定时等待造成竞态。
function beforeNextRefundWrite(t, status, run) {
  const write = RefundRecord.findOneAndUpdate.bind(RefundRecord);
  let waiting = true;
  t.mock.method(RefundRecord, 'findOneAndUpdate', (filter, update, options) => {
    const query = write(filter, update, options);
    if (!waiting || update.$set.status !== status) return query;
    waiting = false;
    return { lean: async () => { await run(); return query.lean(); } };
  });
}

test('旧查询的成功结果晚于失败和重试时，不得扣回新一轮的权益', async (t) => {
  await withAdapterEnv('stub', 'pending', async () => {
    const userId = await makeUser('late-success');
    const order = await makeOrder(userId);
    await seedCredit(order);
    const { refund: record } = await reconcile.applyRefund({ order, amountMinor: 300, idempotencyKey: 'l99-late-success' });
    beforeNextRefundWrite(t, 'succeeded', async () => {
      process.env.PAYMENT_STUB_REFUND_SCENARIO = 'failed';
      await reconcile.refreshRefund({ record });
      const retry = await reconcile.retryRefund({ record });
      assert.equal(retry.refundStatus, 'processing');
    });
    process.env.PAYMENT_STUB_REFUND_SCENARIO = 'succeeded';
    const late = await reconcile.refreshRefund({ record });
    assert.equal((await RefundRecord.findById(record._id)).status, 'processing');
    assert.equal(late.duplicate, true);
    assert.equal(late.refundStatus, 'processing');
    assert.equal((await userRow(userId)).coins, 110);
    assert.equal((await Order.findById(order._id)).refundReservedMinor, 300);
  });
});

test('旧查询的处理中结果晚于成功时，返回最新的成功记录', async (t) => {
  await withAdapterEnv('stub', 'pending', async () => {
    const order = await makeOrder(await makeUser('late-pending'));
    const { refund: record } = await reconcile.applyRefund({ order, amountMinor: 200, idempotencyKey: 'l99-late-pending' });
    beforeNextRefundWrite(t, 'processing', async () => {
      process.env.PAYMENT_STUB_REFUND_SCENARIO = 'succeeded';
      await reconcile.refreshRefund({ record });
    });
    const late = await reconcile.refreshRefund({ record });
    assert.equal(late.refundStatus, 'succeeded');
    assert.equal(late.refund.status, 'succeeded');
    assert.equal(late.duplicate, true);
  });
});

test('在途刷新并发收敛：只反权益一次且退款归因唯一', async () => {
  await withAdapterEnv('stub', 'pending', async () => {
    const userId = await makeUser('refresh-race');
    const order = await makeOrder(userId);
    await seedCredit(order);

    const key = `l99-refresh-${String(order._id).slice(-6)}`;
    const pending = await reconcile.applyRefund({
      order,
      amountMinor: 300,
      idempotencyKey: key,
      operator: 't',
    });
    assert.equal(pending.refundStatus, 'processing');

    process.env.PAYMENT_STUB_REFUND_SCENARIO = 'succeeded';
    const results = await Promise.allSettled([
      reconcile.refreshRefund({ record: pending.refund }),
      reconcile.refreshRefund({ record: pending.refund }),
    ]);
    for (const r of results) {
      assert.notEqual(r.status, 'rejected', JSON.stringify(String(r.reason && r.reason.message)));
    }

    const fresh = await Order.findById(order._id).lean();
    const totals = await reconcile.refundableAmount(fresh);
    assert.equal(totals.refundedMinor, 300, '并发刷新不得重复计入实退');
    assert.equal(totals.inflightMinor, 0);
    const coins = (await userRow(userId)).coins;
    assert.equal(coins, 110 - Math.floor((110 * 300) / 1000), '并发刷新只能扣回一次权益');

    const events = await AttributionEvent.find({ type: 'refund', conversionKey: String(pending.refund._id) }).lean();
    assert.equal(events.length, 1, '并发刷新只能产生一条退款归因');
  });
});

test('沙箱退款后归因缺失可由补偿恢复且只补一条', async () => {
  await withAdapterEnv('sandbox', undefined, async () => {
    const userId = await makeUser('attr-compensate');
    const order = await makeOrder(userId);
    await seedCredit(order);

    const done = await reconcile.applyRefund({
      order,
      amountMinor: 200,
      idempotencyKey: `l99-attr-${String(order._id).slice(-6)}`,
      operator: 't',
    });
    assert.equal(done.refund.status, 'succeeded');
    const refundId = String(done.refund._id);

    // 模拟退款成功但归因写入失败后的缺失状态。
    await AttributionEvent.deleteMany({ type: 'refund', conversionKey: refundId });
    assert.equal(await AttributionEvent.countDocuments({ type: 'refund', conversionKey: refundId }), 0);

    const run = await attribution.compensateMissingAttribution({ limit: 50 });
    assert.equal(run.missingRefunds, 1, JSON.stringify(run));
    assert.equal(run.compensatedRefunds, 1, JSON.stringify(run));

    const events = await AttributionEvent.find({ type: 'refund', conversionKey: refundId }).lean();
    assert.equal(events.length, 1, '补偿必须且只能补一条');
    assert.equal(Number(events[0].amountMinor), 200);
    assert.equal(String(events[0].currencyCode).toLowerCase(), 'usd');
    assert.equal(run.duplicateRefunds, 0, '首补不得计为幂等命中');
  });
});
