'use strict';

/**
 * L24 服务端展示币种（集成回归）。
 *
 * 验收：网关/报价确认页/钱包看到同一口径——计划附带站点报价币种与最小单位金额；
 * 历史流水优先订单快照币种并可追溯，未知旧记录不被归为 USD。
 *
 * 隔离环境：库 lumedrama_l24_money，端口 18124。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startTestApi, stopTestApiAndDropDb } = require('./helpers/selfboot-api');
const { resolveTestMongoUri, connectTestMongoose, createTestConnection, dropGuarded, testDatabaseReady } = require('./helpers/test-db');

const PORT = Number(process.env.L24_API_PORT || 18124);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l24_money', 'L24_MONGO_URI');
const CLIENT_KEY = 'l24-client-key';

const Setting = require('../models/Setting');
const CoinPlan = require('../models/CoinPlan');
const VipPlan = require('../models/VipPlan');
const PaymentHistory = require('../models/PaymentHistory');
const Order = require('../models/Order');

let child = null;
let conn = null;

async function dropDatabase() {
  const conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }
}

test.before(async () => {
  if (process.env.MARKET_DISPLAY_SELF_BOOT !== '1') return;
  await dropDatabase();
  conn = await connectTestMongoose(MONGO_URI);

  await Setting.create({
    siteName: 'Lume Drama',
    currency: { name: 'US Dollar', symbol: '$', countryCode: 'USA', currencyCode: 'USD', isDefault: true },
    stripeSwitch: true,
  });
  await CoinPlan.create({ coin: 100, bonusCoin: 10, price: 9.99, offerPrice: 7.99 });
  await VipPlan.create({ validity: 1, validityType: 'month', price: 19.99, tags: 'vip' });

  child = await startTestApi({
    PORT,
    MONGO_URI,
    CLIENT_KEY,
    ADMIN_KEY: 'l24-admin-key',
    JWT_SECRET: 'l24-jwt-secret',
  });
});

test.after(async () => {
  await stopTestApiAndDropDb(child, conn);
});

function headers(token) {
  return token
    ? { key: CLIENT_KEY, Authorization: `Bearer ${token}` }
    : { key: CLIENT_KEY };
}

async function register(email) {
  const res = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ name: 'L24 User', email, password: 'L24-Passw0rd!' }),
  });
  return res.json();
}

function databaseReady(t) {
  return testDatabaseReady(t, conn, process.env.MARKET_DISPLAY_SELF_BOOT === '1');
}

test('站点币种切换后，无法精确表示的原价或优惠价不展示也不进入结算', async (t) => {
  const { decoratePlanRow } = require('../lib/market-display');
  const { resolveCheckoutQuote } = require('../lib/market-quote');
  const { assertCheckoutAllowed } = require('../lib/checkout-policy');
  const Market = require('../models/Market');
  t.mock.method(Market, 'findOne', () => ({ sort: () => ({ lean: async () => null }) }));
  for (const [code, price, offerPrice, expected] of [
    ['JPY', 9.99, 0.49, null], ['JPY', 500, 0.49, null], ['JPY', 500.5, 400, null],
    ['USD', 9.99, 0.499, null], ['USD', 0, 0, null], ['USD', 9, 10, null],
    ['USD', 9.99, 0.49, 49], ['JPY', 500, 0, 500], ['VND', 23000, 21000, 21000],
  ]) {
    const setting = { stripeSwitch: true, currency: { currencyCode: code, countryCode: 'JP' } };
    const plan = { price, offerPrice, coin: 100, isActive: true };
    const display = await decoratePlanRow(plan, { code });
    const quote = await resolveCheckoutQuote({ setting, plan });
    assert.equal(display.available, expected !== null, `${code} ${price}/${offerPrice}`);
    assert.equal(quote.ok, display.available);
    assert.equal(display.offerAmountMinor, expected);
    if (expected === null) {
      assert.equal(display.amountMinor, null);
      assert.equal(quote.code, 'CHECKOUT_NOT_ALLOWED');
      assert.equal(assertCheckoutAllowed({ setting, plan }).message, 'Invalid plan configuration');
    } else {
      assert.equal(quote.chargeAmountMinor, expected);
      assert.equal(quote.listAmountMinor, display.amountMinor);
    }
  }
});

test('报价接口附带站点币种与最小单位金额', async (t) => {
  if (!databaseReady(t)) return;
  const coinRes = await fetch(`${BASE}/api/client/coinplan/fetchCoinplanByUser`, { headers: headers() });
  const coinJson = await coinRes.json();
  assert.equal(coinRes.status, 200);
  const coin = coinJson.data.find((p) => Number(p.price) === 9.99);
  assert.ok(coin, '应包含测试金币计划');
  assert.equal(coin.currencyCode, 'USD');
  assert.equal(coin.amountMinor, 999);
  assert.equal(coin.offerAmountMinor, 799);

  const vipRes = await fetch(`${BASE}/api/client/vipPlan/fetchVipPlanByUser`, { headers: headers() });
  const vipJson = await vipRes.json();
  const vip = vipJson.vipPlan.find((p) => Number(p.price) === 19.99);
  assert.ok(vip, '应包含测试会员计划');
  assert.equal(vip.currencyCode, 'USD');
  assert.equal(vip.amountMinor, 1999);
});

test('站点币种无法换算时金币和会员套餐均不可售', async (t) => {
  if (!databaseReady(t)) return;
  const setting = await Setting.findOne().lean();
  const currency = (code) => Setting.updateOne({ _id: setting._id }, { 'currency.currencyCode': code });
  await currency('');
  t.after(() => currency(setting.currency.currencyCode));
  for (const [route, key] of [['coinplan/fetchCoinplanByUser', 'data'], ['vipPlan/fetchVipPlanByUser', 'vipPlan']]) {
    const res = await fetch(`${BASE}/api/client/${route}`, { headers: headers() });
    const json = await res.json();
    assert.equal(res.status, 200);
    assert.ok(json[key].length);
    for (const plan of json[key]) {
      assert.equal(plan.available, false, route);
      assert.equal(plan.amountMinor, null);
      assert.equal(plan.offerAmountMinor, null);
    }
  }
});

test('钱包历史：订单快照币种可证明；无快照回退且标记未证明', async (t) => {
  if (!databaseReady(t)) return;
  // 有订单快照（模拟 L23 回填结果）
  const withOrder = await register(`l24-snap-${Date.now()}@example.test`);
  const payment = await PaymentHistory.create({
    user: withOrder.data.user._id,
    planType: 'coin',
    price: 9.99,
    offerPrice: 7.99,
    paymentGateway: 'stripe',
    uniqueId: 'snap-order-1',
    date: '2026-01-01',
    status: 'success',
  });
  await Order.create({
    user: withOrder.data.user._id,
    productType: 'coin',
    productId: 'p1',
    currencyCode: 'USD',
    amountMinor: 999,
    offerAmountMinor: 799,
    priceVersion: 1,
    uniqueId: 'snap-order-1',
    status: 'success',
    currencyProven: true,
    provenance: { currencyProven: true, source: 'payment_history', migratedAt: new Date() },
  });

  const res1 = await fetch(`${BASE}/api/client/coinplan/historyOfUser?start=1&limit=10`, {
    headers: headers(withOrder.data.token),
  });
  const json1 = await res1.json();
  const row1 = json1.data.find((r) => r.uniqueId === 'snap-order-1');
  assert.ok(row1, '应返回该历史流水');
  assert.equal(row1.displayCurrency.code, 'USD');
  assert.equal(row1.displayCurrency.symbol, '$');
  assert.equal(row1.displayCurrency.proven, true, '订单快照 → 可证明');

  // 无订单快照：站点币种兜底但显式未证明
  const noOrder = await register(`l24-nosnap-${Date.now()}@example.test`);
  await PaymentHistory.create({
    user: noOrder.data.user._id,
    planType: 'vip',
    price: 19.99,
    offerPrice: 19.99,
    paymentGateway: 'stripe',
    uniqueId: 'nosnap-order-1',
    date: '2026-01-02',
    status: 'success',
  });
  const res2 = await fetch(`${BASE}/api/client/coinplan/historyOfUser?start=1&limit=10`, {
    headers: headers(noOrder.data.token),
  });
  const json2 = await res2.json();
  const row2 = json2.data.find((r) => r.uniqueId === 'nosnap-order-1');
  assert.ok(row2);
  assert.equal(row2.displayCurrency.code, 'USD');
  assert.equal(row2.displayCurrency.proven, false, '无快照不得声称可证明');
  assert.notEqual(row2.displayCurrency.code, 'UNKNOWN');
});
