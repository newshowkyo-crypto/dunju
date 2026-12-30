'use strict';

/**
 * L28 明确 VIP 期限和一次性购买权益（回归）。
 *
 * 验收：月末到期、未到期续购叠加、同一支付意图幂等；消费者可确认期限与价格；
 * 退款按授予链撤权；vipStatus 与 playback-policy.isVipActive 同口径。
 *
 * 单元：computeVipExpiry 的 UTC 日历月末收敛与状态判断。
 * 隔离集成：库 lumedrama_l28_vip，端口 18130；PAYMENT_ADAPTER=sandbox 走受控
 * 发货，不触达真实网关。
 */

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { startTestApi, stopTestApiAndDropDb } = require('./helpers/selfboot-api');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded, testDatabaseReady } = require('./helpers/test-db');

const {
  DAY_MS,
  computeVipExpiry,
  isExpired,
  vipStatus,
  grantVip,
  revokeVipForRefund,
} = require('../services/vip-policy');
const { isVipActive } = require('../services/playback-policy');
const { signClientToken } = require('../lib/session');
const { applyRefund, refundableAmount } = require('../services/payments/reconcile');
const { createPendingOrder } = require('../services/order-service');

const User = require('../models/User');
const VipPlan = require('../models/VipPlan');
const PaymentHistory = require('../models/PaymentHistory');
const Order = require('../models/Order');
const RefundRecord = require('../models/RefundRecord');
const ReconcileReview = require('../models/ReconcileReview');
const Setting = require('../models/Setting');
const MovieSeries = require('../models/MovieSeries');
const ShortVideo = require('../models/ShortVideo');

// L74：与 gateway-refunds 的 18130 错开，端口可覆盖。
const PORT = Number(process.env.L28_API_PORT || 18132);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l28_vip');
const CLIENT_KEY = 'l28-client-key';

let child = null;
let conn = null;

function clientHeaders(token) {
  return token
    ? { key: CLIENT_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    : { key: CLIENT_KEY, 'Content-Type': 'application/json' };
}

async function register(email) {
  const res = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ name: 'VIP User', email, password: 'L28-Passw0rd!' }),
  });
  return { status: res.status, body: await res.json() };
}

function uniqueEmail(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
}

// ---------- 单元：期限计算 ----------

test('computeVipExpiry：月/年叠加月末收敛，日叠加精确，保留时刻', () => {
  // 闰年 1/31 + 1 个月 → 2/29
  assert.equal(
    computeVipExpiry({ validity: 1, validityType: 'month' }, new Date('2024-01-31T10:20:30.400Z')).toISOString(),
    '2024-02-29T10:20:30.400Z'
  );
  // 平年 1/31 + 1 个月 → 2/28
  assert.equal(
    computeVipExpiry({ validity: 1, validityType: 'month' }, new Date('2026-01-31T10:20:30.400Z')).toISOString(),
    '2026-02-28T10:20:30.400Z'
  );
  // 3/31 + 1 个月 → 4/30
  assert.equal(
    computeVipExpiry({ validity: 1, validityType: 'month' }, new Date('2026-03-31T00:00:00Z')).toISOString(),
    '2026-04-30T00:00:00.000Z'
  );
  // 闰日 + 1 年 → 次年 2/28（不溢出到 3/1）
  assert.equal(
    computeVipExpiry({ validity: 1, validityType: 'year' }, new Date('2024-02-29T08:00:00Z')).toISOString(),
    '2025-02-28T08:00:00.000Z'
  );
  // 日叠加按 24h
  const day = computeVipExpiry({ validity: 7, validityType: 'day' }, new Date('2026-01-15T00:00:00Z'));
  assert.equal(day.getTime() - Date.parse('2026-01-15T00:00:00Z'), 7 * DAY_MS);
  // 非法有效期必须拒绝
  assert.throws(() => computeVipExpiry({ validity: 0, validityType: 'month' }), /validity/);
});

test('vipStatus / isExpired 与 playback-policy.isVipActive 同口径', () => {
  const now = new Date('2026-12-09T00:00:00Z');
  const cases = [
    {},
    { plan: 'vip', planExpiry: null },
    { plan: 'vip', planExpiry: new Date('2026-12-08T23:59:59Z') },
    { plan: 'vip', planExpiry: new Date('2026-12-09T00:00:00Z') },
    { plan: 'vip', planExpiry: new Date('2026-12-10T00:00:00Z') },
  ];
  for (const user of cases) {
    assert.equal(vipStatus(user, now).active, isVipActive(user, now), `口径不一致：${JSON.stringify(user.planExpiry)}`);
    assert.equal(isExpired(user, now), !isVipActive(user, now));
  }
  const active = vipStatus({ plan: 'vip', planExpiry: new Date('2026-12-20T00:00:00Z') }, now);
  assert.equal(active.active, true);
  assert.equal(active.isVip, true);
  assert.equal(active.daysRemaining, 11);
});

// ---------- 隔离集成（self-boot） ----------

before(async () => {
  if (process.env.VIP_TERM_SELF_BOOT !== '1') return;
  // L70：本文件在测试进程内直接调用 applyRefund，需与子进程一致的受控网关。
  process.env.PAYMENT_ADAPTER = 'sandbox';
  conn = await connectTestMongoose(MONGO_URI);
  await dropGuarded(conn);
  child = await startTestApi({
    PORT,
    MONGO_URI,
    CLIENT_KEY,
    ADMIN_KEY: 'l28-admin-key',
    JWT_SECRET: 'l28-jwt-secret',
    PAYMENT_ADAPTER: 'sandbox',
  });
});

after(async () => {
  await stopTestApiAndDropDb(child, conn);
});

let monthly;
let seriesMember;

beforeEach(async () => {
  if (!conn || conn.readyState !== 1) return;
  await Promise.all([
    User.deleteMany({}),
    VipPlan.deleteMany({}),
    PaymentHistory.deleteMany({}),
    Order.deleteMany({}),
    RefundRecord.deleteMany({}),
    ReconcileReview.deleteMany({}),
    Setting.deleteMany({}),
    MovieSeries.deleteMany({}),
    ShortVideo.deleteMany({}),
  ]);
  await Setting.create({
    siteName: 'Lume Drama',
    stripeSwitch: true,
    freeEpisodesForNonVip: 2,
    currency: { name: 'US Dollar', symbol: '$', countryCode: 'USA', currencyCode: 'USD', isDefault: true },
  });
  monthly = await VipPlan.create({ validity: 1, validityType: 'month', price: 19.99, offerPrice: 0, tags: 'vip', isActive: true });
  seriesMember = await MovieSeries.create({ name: '会员剧', isActive: true, vipUnlock: true });
  await ShortVideo.create({
    movieSeries: { _id: seriesMember._id, name: seriesMember.name },
    episodeNumber: 1,
    coin: 10,
    isLocked: true,
    videoUrl: '/member-1.mp4',
  });
});

async function seedVipOrder({ userId, intentId, amountMinor = 1999 }) {
  const order = await createPendingOrder({
    userId,
    productType: 'vip',
    productId: String(monthly._id),
    currencyCode: 'USD',
    amountMinor,
    offerAmountMinor: amountMinor,
    gateway: 'sandbox',
  });
  await Order.updateOne(
    { _id: order._id },
    { $set: { paymentIntentId: intentId, status: 'success', chargedAmountMinor: amountMinor } }
  );
  return Order.findById(order._id).lean();
}

test('集成：沙箱开通返回期限，消费者可在套餐页与资料页确认期限和价格', async (t) => {
  if (!testDatabaseReady(t, conn, process.env.VIP_TERM_SELF_BOOT === '1')) return;
  const reg = await register(uniqueEmail('l28-open'));
  assert.equal(reg.status, 200);
  const token = reg.body.data.token;
  const userId = reg.body.data.user._id;

  const plansRes = await fetch(`${BASE}/api/client/vipPlan/fetchVipPlanByUser`, { headers: clientHeaders() });
  const plans = await plansRes.json();
  assert.equal(plans.status, true);
  assert.ok(Array.isArray(plans.vipPlan));
  const row = plans.vipPlan.find((p) => String(p._id) === String(monthly._id));
  assert.ok(row, '应能查到月卡套餐');
  assert.equal(row.validity, 1);
  assert.equal(row.validityType, 'month');
  assert.ok(Number(row.price) > 0, '价格必须可见');

  const payRes = await fetch(`${BASE}/api/client/vipPlan/processStripeVipPayment`, {
    method: 'POST',
    headers: clientHeaders(token),
    body: JSON.stringify({ vipPlanId: String(monthly._id), token: 'tok_visa', currency: 'usd' }),
  });
  assert.equal(payRes.status, 200);
  const paid = await payRes.json();
  assert.equal(paid.status, true);
  const expiry = new Date(paid.data.planExpiry);
  assert.ok(!Number.isNaN(expiry.getTime()), '响应必须给出到期时间');
  const deltaDays = (expiry.getTime() - Date.now()) / DAY_MS;
  assert.ok(deltaDays > 26 && deltaDays < 32, `月卡应约 30 天，实际 ${deltaDays}`);

  const profileRes = await fetch(`${BASE}/api/client/user/fetchProfile`, { headers: clientHeaders(token) });
  const profile = await profileRes.json();
  assert.equal(profile.data.isVip, true);
  assert.equal(new Date(profile.data.planExpiry).getTime(), expiry.getTime());
});

test('集成：未到期续购在原到期日上叠加，历史流水各留一条', async (t) => {
  if (!testDatabaseReady(t, conn, process.env.VIP_TERM_SELF_BOOT === '1')) return;
  const user = await User.create({ name: 'Stack', email: uniqueEmail('l28-stack'), password: 'x' });

  const first = await grantVip({ userId: user._id, plan: monthly, paymentIntentId: 'pi_l28_stack_1' });
  assert.equal(first.duplicate, false);
  assert.equal(first.stacked, false);

  const second = await grantVip({ userId: user._id, plan: monthly, paymentIntentId: 'pi_l28_stack_2' });
  assert.equal(second.duplicate, false);
  assert.equal(second.stacked, true, '未到期续购应叠加');
  assert.ok(
    second.planExpiry.getTime() > first.planExpiry.getTime(),
    '续购到期日必须晚于原到期日'
  );

  const history = await PaymentHistory.find({ user: user._id, planType: 'vip' }).lean();
  assert.equal(history.length, 2, '两次不同意图各留一条流水');
  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.planExpiry.getTime(), second.planExpiry.getTime());
});

test('集成：同一账号并发开通时，重复支付号只记一次，不同支付号都累计期限', async (t) => {
  if (!testDatabaseReady(t, conn, process.env.VIP_TERM_SELF_BOOT === '1')) return;
  const user = await User.create({ name: 'Concurrent', email: uniqueEmail('l28-concurrent'), password: 'x' });
  const buy = (paymentIntentId) => grantVip({
    userId: user._id, plan: { _id: monthly._id, validityType: 'day', validity: 1 },
    from: new Date('2040-03-01T00:00:00Z'), paymentIntentId,
  });
  const results = await Promise.all([buy('pi_l28_a1'), buy('pi_l28_a1'), buy('pi_l28_a2')]);
  assert.equal(results.filter((r) => r.duplicate).length, 1);
  const history = await PaymentHistory.find({ user: user._id }).lean();
  assert.deepEqual(history.map((row) => row.uniqueId).sort(), ['pi_l28_a1', 'pi_l28_a2']);
  assert.equal((await User.findById(user._id).lean()).planExpiry.toISOString(), '2040-03-03T00:00:00.000Z');
});

test('集成：账单校验失败不发放会员，同一支付号修正后可以重试', async (t) => {
  if (!testDatabaseReady(t, conn, process.env.VIP_TERM_SELF_BOOT === '1')) return;
  const user = await User.create({ name: 'Retry', email: uniqueEmail('l28-retry'), password: 'x' });
  const buy = (_id) => grantVip({
    userId: user._id, plan: { _id, validityType: 'day', validity: 1 },
    from: new Date('2040-03-01T00:00:00Z'), paymentIntentId: 'pi_l28_retry',
  });
  await assert.rejects(buy('invalid-plan-id'), { name: 'ValidationError' });
  const prior = await User.findById(user._id).lean();
  assert.equal(prior.isVip, false);
  assert.equal(prior.planExpiry, null);
  assert.equal(await PaymentHistory.countDocuments({ user: user._id }), 0);
  assert.equal((await buy(monthly._id)).planExpiry.toISOString(), '2040-03-02T00:00:00.000Z');
  assert.equal(await PaymentHistory.countDocuments({ user: user._id }), 1);
});

test('集成：同一支付意图重放不叠加（grantVip 幂等）', async (t) => {
  if (!testDatabaseReady(t, conn, process.env.VIP_TERM_SELF_BOOT === '1')) return;
  const user = await User.create({ name: 'Idem', email: uniqueEmail('l28-idem'), password: 'x' });

  const first = await grantVip({ userId: user._id, plan: monthly, paymentIntentId: 'pi_l28_same' });
  const replay = await grantVip({ userId: user._id, plan: monthly, paymentIntentId: 'pi_l28_same' });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.planExpiry.getTime(), first.planExpiry.getTime(), '重放不得顺延到期日');
  assert.equal(await PaymentHistory.countDocuments({ user: user._id, uniqueId: 'pi_l28_same' }), 1);
});

test('集成：已到期后再次购买从当前时间重新起算', async (t) => {
  if (!testDatabaseReady(t, conn, process.env.VIP_TERM_SELF_BOOT === '1')) return;
  const user = await User.create({ name: 'Rebirth', email: uniqueEmail('l28-rebirth'), password: 'x' });
  await User.updateOne(
    { _id: user._id },
    { $set: { plan: 'vip', planExpiry: new Date('2020-01-31T00:00:00Z'), isVip: false, vipPlanEndDate: null } }
  );

  const granted = await grantVip({ userId: user._id, plan: monthly, paymentIntentId: 'pi_l28_rebirth' });
  assert.equal(granted.stacked, false, '已过期不得叠加');
  const deltaDays = (granted.planExpiry.getTime() - Date.now()) / DAY_MS;
  assert.ok(deltaDays > 26 && deltaDays < 32, `应从当前起算约 30 天，实际 ${deltaDays}`);
  assert.notEqual(granted.planExpiry.toISOString(), '2020-02-29T00:00:00.000Z');
});

test('集成：月末规则在真实数据上收敛（1/31 → 2/28）', async (t) => {
  if (!testDatabaseReady(t, conn, process.env.VIP_TERM_SELF_BOOT === '1')) return;
  const user = await User.create({ name: 'Monthend', email: uniqueEmail('l28-monthend'), password: 'x' });
  await User.updateOne(
    { _id: user._id },
    { $set: { plan: 'vip', planExpiry: new Date('2027-01-31T12:34:56.000Z'), isVip: true } }
  );

  const granted = await grantVip({ userId: user._id, plan: monthly, paymentIntentId: 'pi_l28_monthend' });
  assert.equal(granted.stacked, true);
  assert.equal(granted.planExpiry.toISOString(), '2027-02-28T12:34:56.000Z');
});

test('集成：全额退款清空唯一授予并留复核记录', async (t) => {
  if (!testDatabaseReady(t, conn, process.env.VIP_TERM_SELF_BOOT === '1')) return;
  const user = await User.create({ name: 'Revoke', email: uniqueEmail('l28-revoke'), password: 'x' });
  await grantVip({ userId: user._id, plan: monthly, paymentIntentId: 'pi_l28_revoke' });
  const order = await seedVipOrder({ userId: user._id, intentId: 'pi_l28_revoke', amountMinor: 1999 });

  const result = await applyRefund({ order, amountMinor: 1999, operator: 'ops', idempotencyKey: 'k-revoke' });
  assert.equal(result.refund.benefitReversed, 'vip-revoked');
  const after = await User.findById(user._id).lean();
  assert.equal(after.isVip, false);
  assert.equal(after.planExpiry, null);
  const review = await ReconcileReview.findOne({ subjectType: 'order', subjectId: String(order._id) }).lean();
  assert.ok(review, '撤权必须留痕');
});

test('集成：退款按授予链回滚（退最新授予恢复到剩余最晚到期日，退光才清空）', async (t) => {
  if (!testDatabaseReady(t, conn, process.env.VIP_TERM_SELF_BOOT === '1')) return;
  const user = await User.create({ name: 'Chain', email: uniqueEmail('l28-chain'), password: 'x' });

  const a = await grantVip({ userId: user._id, plan: monthly, paymentIntentId: 'pi_l28_a' });
  const b = await grantVip({ userId: user._id, plan: monthly, paymentIntentId: 'pi_l28_b' });
  assert.ok(b.planExpiry.getTime() > a.planExpiry.getTime());

  const orderB = await seedVipOrder({ userId: user._id, intentId: 'pi_l28_b', amountMinor: 1999 });
  const refundB = await applyRefund({ order: orderB, amountMinor: 1999, operator: 'ops', idempotencyKey: 'k-b' });
  assert.equal(refundB.refund.benefitReversed, 'vip-revoked');
  let fresh = await User.findById(user._id).lean();
  assert.equal(fresh.isVip, true, '仍有更早的有效授予，不得清空');
  assert.equal(fresh.planExpiry.getTime(), a.planExpiry.getTime(), '应恢复到 A 的到期日');

  const orderA = await seedVipOrder({ userId: user._id, intentId: 'pi_l28_a', amountMinor: 1999 });
  await applyRefund({ order: orderA, amountMinor: 1999, operator: 'ops', idempotencyKey: 'k-a' });
  fresh = await User.findById(user._id).lean();
  assert.equal(fresh.isVip, false);
  assert.equal(fresh.planExpiry, null);
});

test('集成：部分 VIP 退款只登记复核，不撤权', async (t) => {
  if (!testDatabaseReady(t, conn, process.env.VIP_TERM_SELF_BOOT === '1')) return;
  const user = await User.create({ name: 'Partial', email: uniqueEmail('l28-partial'), password: 'x' });
  await grantVip({ userId: user._id, plan: monthly, paymentIntentId: 'pi_l28_partial' });
  const order = await seedVipOrder({ userId: user._id, intentId: 'pi_l28_partial', amountMinor: 1999 });

  const result = await applyRefund({ order, amountMinor: 500, operator: 'ops', idempotencyKey: 'k-partial' });
  assert.equal(result.refund.benefitReversed, 'vip-review');
  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.isVip, true, '部分退款不得撤权');
  const review = await ReconcileReview.findOne({ subjectType: 'order', subjectId: String(order._id) }).lean();
  assert.match(review.note, /manual/i);
  const totals = await refundableAmount(order);
  assert.equal(totals.remainingMinor, 1499);
  assert.equal(order.status, 'success');
});

test('集成：过期旧记录的展示状态不再挂真（User 保存钩子）', async (t) => {
  if (!testDatabaseReady(t, conn, process.env.VIP_TERM_SELF_BOOT === '1')) return;
  const user = await User.create({
    name: 'Stale',
    email: uniqueEmail('l28-stale'),
    password: 'x',
    plan: 'vip',
    planExpiry: new Date(Date.now() - DAY_MS),
  });
  const fresh = await User.findById(user._id).lean();
  assert.equal(fresh.isVip, false, '过期记录保存后不得继续是 VIP');
  assert.equal(fresh.vipPlanEndDate, null);
});

test('集成：播放列表 isVip 与会员剧授权和 vipStatus 同口径', async (t) => {
  if (!testDatabaseReady(t, conn, process.env.VIP_TERM_SELF_BOOT === '1')) return;
  const user = await User.create({
    name: 'Watch',
    email: uniqueEmail('l28-watch'),
    password: 'x',
    plan: 'vip',
    planExpiry: new Date(Date.now() + 30 * DAY_MS),
  });

  // L67：私有投影只绑定有效会话；直接建库的用户也需签发匹配 JWT_SECRET 的客户端 token。
  const token = signClientToken(
    { _id: user._id, sessionVersion: user.sessionVersion ?? 0 },
    { JWT_SECRET: 'l28-jwt-secret' }
  );
  const url = `${BASE}/api/client/shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=${seriesMember._id}&userId=${user._id}`;
  const active = await (await fetch(url, { headers: clientHeaders(token) })).json();
  assert.equal(active.userInfo.isVip, true);
  assert.equal(active.data.videos[0].videoUrl, '/member-1.mp4', '有效 VIP 应看到会员剧地址');

  await User.updateOne(
    { _id: user._id },
    { $set: { planExpiry: new Date(Date.now() - DAY_MS), isVip: false, vipPlanEndDate: null } }
  );
  const expired = await (await fetch(url, { headers: clientHeaders(token) })).json();
  assert.equal(expired.userInfo.isVip, false);
  assert.equal(expired.data.videos[0].videoUrl, '', '过期后不得继续拿到会员剧地址');

  const fresh = await User.findById(user._id).lean();
  assert.equal(vipStatus(fresh).active, false);
});
