'use strict';

/**
 * L69 后台市场与报价维护（回归）。
 *
 * 单元：输入校验（国家/币种代码、整数最小单位、生效窗口、版本、报价币种必须与
 * 市场报价币种一致）。
 * 隔离集成：真实 Express 路由 + adminAuth，覆盖 Market/OfferPrice CRUD、重复市场
 * 拒绝、缺报价产品不可售、删除保护。库 lumedrama_l69_market_admin，端口 18170。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('./helpers/test-db');

const {
  validateMarketInput,
  validateOfferInput,
} = require('../routes/market');

// ---------- 单元 ----------

test('市场校验：接受两位国家码与三位币种码并归一为大写', () => {
  const r = validateMarketInput({
    countryCode: 'us',
    languageTag: 'en-US',
    quoteCurrencyCode: 'usd',
    settlementCurrencyCode: 'usd',
  });
  assert.equal(r.ok, true);
  assert.equal(r.data.countryCode, 'US');
  assert.equal(r.data.quoteCurrencyCode, 'USD');
  assert.equal(r.data.settlementCurrencyCode, 'USD');
});

test('市场校验：拒绝非法国家码/币种码/缺失结算币种', () => {
  assert.equal(
    validateMarketInput({
      countryCode: 'USA',
      quoteCurrencyCode: 'USD',
      settlementCurrencyCode: 'USD',
    }).ok,
    false
  );
  assert.equal(
    validateMarketInput({
      countryCode: 'US',
      quoteCurrencyCode: 'US',
      settlementCurrencyCode: 'USD',
    }).ok,
    false
  );
  assert.equal(
    validateMarketInput({
      countryCode: 'US',
      quoteCurrencyCode: 'USD',
    }).ok,
    false
  );
});

test('报价校验：金额必须为非负整数最小单位且优惠价不得高于标价', () => {
  const market = { _id: new mongoose.Types.ObjectId(), quoteCurrencyCode: 'JPY' };
  const base = {
    productType: 'coin',
    productId: 'plan-1',
    currencyCode: 'jpy',
    amountMinor: 1000,
    offerAmountMinor: 0,
    priceVersion: 2,
  };

  const ok = validateOfferInput(base, market);
  assert.equal(ok.ok, true);
  assert.equal(ok.data.currencyCode, 'JPY');
  assert.equal(ok.data.amountMinor, 1000);

  assert.equal(validateOfferInput({ ...base, amountMinor: 10.5 }, market).ok, false);
  assert.equal(validateOfferInput({ ...base, amountMinor: -1 }, market).ok, false);
  assert.equal(validateOfferInput({ ...base, offerAmountMinor: 1200 }, market).ok, false);
  assert.equal(validateOfferInput({ ...base, priceVersion: 0 }, market).ok, false);
  assert.equal(validateOfferInput({ ...base, productType: 'gift' }, market).ok, false);
});

test('报价校验：报价币种必须等于市场报价币种，且生效窗口方向合法', () => {
  const market = { _id: new mongoose.Types.ObjectId(), quoteCurrencyCode: 'USD' };
  const base = {
    productType: 'vip',
    productId: 'vip-1',
    currencyCode: 'USD',
    amountMinor: 1999,
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    effectiveTo: '2026-02-01T00:00:00.000Z',
  };

  assert.equal(validateOfferInput({ ...base, currencyCode: 'EUR' }, market).ok, false);
  assert.equal(
    validateOfferInput(
      {
        ...base,
        effectiveFrom: '2026-03-01T00:00:00.000Z',
        effectiveTo: '2026-02-01T00:00:00.000Z',
      },
      market
    ).ok,
    false
  );
  assert.equal(
    validateOfferInput({ ...base, effectiveFrom: 'not-a-date' }, market).ok,
    false
  );
});

// ---------- 隔离集成（self-boot） ----------

const API_DIR = path.resolve(__dirname, '..');
const ADMIN_KEY = 'l69-market-admin-key';
const JWT_SECRET = 'l69-market-admin-jwt';
const PORT = 18170;
const URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l69_market_admin');

let child = null;
let conn = null;

async function dropDb() {
  const c = await createTestConnection(URI);
  try {
    await dropGuarded(c);
  } finally {
    await c.close();
  }
}

async function waitReady(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no attempt';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/health`);
      if (res.ok) return;
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`API ${PORT} 未就绪：${last}`);
}

before(async () => {
  if (process.env.MARKET_ADMIN_SELF_BOOT !== '1') return;
  await dropDb();
  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI: URI,
      CLIENT_KEY: 'l69-market-client-key',
      ADMIN_KEY,
      JWT_SECRET,
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api:err] ${chunk}`));
  await waitReady();

  conn = await createTestConnection(URI);
  const adminId = new mongoose.Types.ObjectId();
  await conn.db.collection('admins').insertOne({
    _id: adminId,
    name: 'L69 Admin',
    email: 'admin-l69@example.test',
    isActive: true,
    sessionVersion: 0,
  });

  const { signAdminToken } = require(path.join(API_DIR, 'lib', 'session'));
  global.__L69_ADMIN_TOKEN = signAdminToken(
    { _id: adminId, name: 'L69 Admin', email: 'admin-l69@example.test', image: '' },
    { JWT_SECRET, JWT_EXPIRE: '1h' }
  );
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  if (conn) {
    await dropGuarded(conn);
    await conn.close();
  }
});

function guard(t) {
  if (!conn || conn.readyState !== 1) return t.skip('需要隔离库');
}

function adminHeaders(extra = {}) {
  return {
    'Content-Type': 'application/json',
    key: ADMIN_KEY,
    Authorization: global.__L69_ADMIN_TOKEN,
    ...extra,
  };
}

test('后台：拒绝缺失 key/token 的维护请求', async (t) => {
  guard(t);
  const res = await fetch(`http://127.0.0.1:${PORT}/api/admin/market/get`);
  assert.equal(res.status, 401);
  const json = await res.json();
  assert.equal(json.status, false);
});

test('后台：Market/OfferPrice CRUD 与报价币种一致性', async (t) => {
  guard(t);

  const storeRes = await fetch(`http://127.0.0.1:${PORT}/api/admin/market/store`, {
    method: 'POST',
    headers: adminHeaders(),
    body: JSON.stringify({
      countryCode: 'jp',
      languageTag: 'ja-JP',
      quoteCurrencyCode: 'jpy',
      settlementCurrencyCode: 'usd',
    }),
  });
  assert.equal(storeRes.status, 200);
  const storeJson = await storeRes.json();
  assert.equal(storeJson.status, true);
  const marketId = storeJson.data._id;
  assert.equal(storeJson.data.countryCode, 'JP');
  assert.equal(storeJson.data.quoteCurrencyCode, 'JPY');

  const dupRes = await fetch(`http://127.0.0.1:${PORT}/api/admin/market/store`, {
    method: 'POST',
    headers: adminHeaders(),
    body: JSON.stringify({
      countryCode: 'JP',
      languageTag: 'ja-JP',
      quoteCurrencyCode: 'JPY',
      settlementCurrencyCode: 'USD',
    }),
  });
  assert.equal(dupRes.status, 409, '同国家+语言的市场不得重复创建');

  const offerRes = await fetch(`http://127.0.0.1:${PORT}/api/admin/market/offer/store`, {
    method: 'POST',
    headers: adminHeaders(),
    body: JSON.stringify({
      market: marketId,
      productType: 'coin',
      productId: 'coin-plan-1',
      currencyCode: 'JPY',
      amountMinor: 1200,
      offerAmountMinor: 1000,
      priceVersion: 1,
    }),
  });
  assert.equal(offerRes.status, 200);
  const offerJson = await offerRes.json();
  assert.equal(offerJson.status, true);
  const offerId = offerJson.data._id;
  assert.equal(offerJson.data.amountMinor, 1200);
  assert.equal(offerJson.data.offerAmountMinor, 1000);

  const badCurrency = await fetch(`http://127.0.0.1:${PORT}/api/admin/market/offer/store`, {
    method: 'POST',
    headers: adminHeaders(),
    body: JSON.stringify({
      market: marketId,
      productType: 'coin',
      productId: 'coin-plan-1',
      currencyCode: 'USD',
      amountMinor: 1200,
    }),
  });
  assert.equal(badCurrency.status, 400, '报价币种必须等于市场报价币种');

  const listRes = await fetch(`http://127.0.0.1:${PORT}/api/admin/market/offer/get`, {
    headers: adminHeaders(),
  });
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.status, true);
  assert.equal(listJson.data.length, 1);
  assert.equal(listJson.data[0]._id, offerId);

  const deleteMarketRes = await fetch(
    `http://127.0.0.1:${PORT}/api/admin/market/delete/${marketId}`,
    { method: 'DELETE', headers: adminHeaders() }
  );
  assert.equal(deleteMarketRes.status, 409, '仍被报价引用的市场不得删除');

  const deleteOfferRes = await fetch(
    `http://127.0.0.1:${PORT}/api/admin/market/offer/delete/${offerId}`,
    { method: 'DELETE', headers: adminHeaders() }
  );
  assert.equal(deleteOfferRes.status, 200);

  const deleteMarketOk = await fetch(
    `http://127.0.0.1:${PORT}/api/admin/market/delete/${marketId}`,
    { method: 'DELETE', headers: adminHeaders() }
  );
  assert.equal(deleteMarketOk.status, 200);
});

test('后台：撤销市场后展示显式不可售且不回退伪造金额', async (t) => {
  guard(t);
  const storeRes = await fetch(`http://127.0.0.1:${PORT}/api/admin/market/store`, {
    method: 'POST',
    headers: adminHeaders(),
    body: JSON.stringify({
      countryCode: 'vn',
      languageTag: 'vi-VN',
      quoteCurrencyCode: 'vnd',
      settlementCurrencyCode: 'usd',
      isActive: true,
    }),
  });
  assert.equal(storeRes.status, 200);
  const { data: market } = await storeRes.json();

  const planId = new mongoose.Types.ObjectId();
  await conn.db.collection('coinplans').insertOne({
    _id: planId,
    coin: 100,
    bonusCoin: 10,
    price: 9.99,
    offerPrice: 7.99,
    isActive: true,
  });

  const offerRes = await fetch(`http://127.0.0.1:${PORT}/api/admin/market/offer/store`, {
    method: 'POST',
    headers: adminHeaders(),
    body: JSON.stringify({
      market: market._id,
      productType: 'coin',
      productId: planId.toString(),
      currencyCode: 'VND',
      amountMinor: 23000,
    }),
  });
  assert.equal(offerRes.status, 200);

  await conn.db.collection('settings').updateOne(
    {},
    {
      $set: {
        siteName: 'Lume Drama',
        stripeSwitch: true,
        currency: {
          name: 'US Dollar',
          symbol: '$',
          countryCode: 'USA',
          currencyCode: 'USD',
          isDefault: true,
        },
      },
    },
    { upsert: true }
  );

  const show = async () => {
    const res = await fetch(
      `http://127.0.0.1:${PORT}/api/client/coinplan/fetchCoinplanByUser?region=vn`,
      { headers: { key: 'l69-market-client-key' } }
    );
    const json = await res.json();
    assert.equal(json.status, true);
    return json.data.find((row) => String(row._id) === planId.toString());
  };

  const activeRow = await show();
  assert.equal(activeRow.currencyCode, 'VND');
  assert.equal(activeRow.amountMinor, 23000);
  assert.equal(activeRow.available, true);

  const base = `http://127.0.0.1:${PORT}/api/admin/market`;
  const headers = adminHeaders();
  const overview = async () => (await (await fetch(base + '/overview', { headers })).json()).data;
  const initial = await overview();
  const firstOffer = initial.offers.find((v) => v.productId === String(planId));
  assert.equal(firstOffer.state, 'live');
  assert.equal(firstOffer.scale, 0);
  const conflict = await fetch(base + '/update/' + market._id, {
    method: 'PUT', headers, body: JSON.stringify({ ...market, quoteCurrencyCode: 'USD' }),
  });
  assert.equal(conflict.status, 409);
  const next = await fetch(base + '/offer/store', {
    method: 'POST', headers, body: JSON.stringify({
      market: market._id, productType: 'coin', productId: String(planId), currencyCode: 'VND',
      amountMinor: 25000, priceVersion: 2, effectiveTo: new Date(Date.now() + 86400000),
    }),
  });
  const newest = (await next.json()).data;
  assert.equal((await show()).amountMinor, 25000);
  const latest = await overview();
  assert.equal(latest.offers.find((v) => v._id === firstOffer._id).state, 'superseded');
  assert.equal(latest.markets.find((v) => v._id === market._id).liveCount, 1);
  const cleared = await fetch(base + '/offer/update/' + newest._id, {
    method: 'PUT', headers, body: JSON.stringify({ effectiveTo: '' }),
  });
  assert.equal((await cleared.json()).data.effectiveTo, null);
  await conn.db.collection('offerprices').updateOne({ _id: new mongoose.Types.ObjectId(newest._id) },
    { $set: { currencyCode: 'USD' } });
  assert.equal((await show()).available, false);
  assert.equal((await overview()).offers.find((v) => v._id === newest._id).state, 'mismatch');

  const toggle = await fetch(
    `http://127.0.0.1:${PORT}/api/admin/market/handleSwitch/${market._id}`,
    { method: 'PUT', headers: adminHeaders() }
  );
  assert.equal(toggle.status, 200);
  const toggleJson = await toggle.json();
  assert.equal(toggleJson.status, true);
  assert.equal(toggleJson.data.isActive, false);

  const revokedRow = await show();
  assert.equal(revokedRow.available, false);
  assert.equal(revokedRow.amountMinor, null);
  assert.equal(revokedRow.offerAmountMinor, null);
});

test('站点报价币种切换同步套餐，优惠价可为零，错误配置不改生效值', async (t) => {
  guard(t);
  const request = async (method, path, values) => {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/admin/${path}`, {
      method, headers: adminHeaders(), body: JSON.stringify(values),
    });
    return { status: res.status, body: await res.json() };
  };
  const jpy = await request('POST', 'currency/create', {
    name: 'JPY', symbol: '¥', currencyCode: 'jpy', countryCode: 'JP',
  });
  const id = jpy.body.data._id;
  assert.equal((await request('PUT', 'currency/setdefault?currencyId=' + id)).status, 200);
  assert.equal((await request('PUT', 'currency/setdefault/' + new mongoose.Types.ObjectId())).status, 400);
  const active = await request('GET', 'currency/fetchCurrency');
  assert.equal(active.body.site.currencyCode, 'JPY');
  assert.equal(active.body.scale, 0);
  assert.equal(active.body.data.find((v) => v._id === id).isDefault, true);
  assert.equal((await request('DELETE', 'currency/delete/' + id)).status, 409);
  const plan = { price: 500, offerPrice: 0, coin: 100, bonusCoin: 0, priceCurrency: 'JPY' };
  for (const change of [{ price: 1.2 }, { coin: -1 }, { bonusCoin: 1.5 }, { offerPrice: 501 }]) {
    assert.equal((await request('POST', 'coinPlan/store', { ...plan, ...change })).status, 400);
  }
  assert.equal((await request('POST', 'coinPlan/store', { ...plan, priceCurrency: 'USD' })).status, 409);
  const created = await request('POST', 'coinPlan/store', plan);
  assert.equal(created.status, 200);
  const planId = created.body.data._id;
  const display = async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/client/coinplan/fetchCoinplanByUser`, {
      headers: { key: 'l69-market-client-key' },
    });
    return (await res.json()).data.find((v) => v._id === planId);
  };
  const visible = await display();
  assert.equal(visible.currencyCode, 'JPY');
  assert.equal(visible.offerAmountMinor, 500);
  for (let i = 0; i < 2; i += 1) {
    const disabled = await request('PUT', 'coinPlan/update/' + planId, { isActive: false });
    assert.equal(disabled.body.data.isActive, false);
  }
  assert.equal(await display(), undefined);
  const vip = { price: 800, offerPrice: 700, validity: 1, validityType: 'month' };
  assert.equal((await request('POST', 'vipPlan/storeVipPlan', { ...vip, validity: 0 })).status, 400);
  const createdVip = await request('POST', 'vipPlan/storeVipPlan', { ...vip, bonusCoin: 30 });
  assert.equal(createdVip.status, 200);
  const publicVip = await fetch(`http://127.0.0.1:${PORT}/api/client/vipPlan/fetchVipPlanByUser`, {
    headers: { key: 'l69-market-client-key' },
  });
  const published = (await publicVip.json()).vipPlan.find((v) => v._id === createdVip.body.data._id);
  assert.equal(published.validity, 1);
  assert.equal(published.bonusCoin, undefined, '只发会员时长时不对外承诺额外金币');
});
