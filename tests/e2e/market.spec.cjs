'use strict';

/**
 * L53 市场/多币种端到端矩阵（V53）。
 *
 * 覆盖：站点报价币种换算（USD/JPY 零小数位/未知 XYZ）、历史流水证据口径、
 * 地区可售策略、市场目录约束，以及移动端/RTL 页面外壳。
 *
 * 市场目录索引与地区策略直接验证模型和策略模块，站点报价与历史流水走 HTTP。
 * 市场与报价维护接口另见 api/test/market-admin.test.js。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

// 隔离进程内也启用受控沙箱适配器，用于真实策略分支断言（非生产）
process.env.PAYMENT_ADAPTER = 'sandbox';
process.env.NODE_ENV = 'test';

const { boot, KEYS, PROFILES, requireFromApi } = require('./harness.cjs');

const STACK = PROFILES.market;
let stack = null;
let adminToken = null;

const PASSWORD = 'L53-Market-Passw0rd!';
const SUFFIX = Date.now().toString(36);

const CURRENCIES = {
  USD: { name: 'US Dollar', symbol: '$', countryCode: 'USA', currencyCode: 'USD', isDefault: true },
  JPY: { name: 'Japanese Yen', symbol: '¥', countryCode: 'JPN', currencyCode: 'JPY', isDefault: true },
  XYZ: { name: 'Unknown Points', symbol: '◆', countryCode: 'ZZZ', currencyCode: 'XYZ', isDefault: true },
};

async function db() {
  // 必须使用本次运行解析后的隔离库 URI（E2EStack 构造时补 RUN_TOKEN），
  // 否则会读到共享裸名库，与实际 API 写入的库不一致。
  assert.ok(stack && stack.mongoUri, 'E2E stack 尚未启动');
  const mongoose = requireFromApi('mongoose');
  if (mongoose.connection.readyState !== 1) {
    await mongoose.connect(stack.mongoUri);
  }
  return mongoose;
}

async function ensureAdmin() {
  const email = `madmin-${SUFFIX}@example.test`;
  const login = await stack.admin('POST', '/admin/login', { body: { email, password: PASSWORD } });
  if (login.json.status === true && login.json.token) return login.json.token;
  const created = await stack.admin('POST', '/admin/create', {
    body: { name: 'Market Admin', email, password: PASSWORD },
  });
  assert.equal(created.json.status, true, `创建管理员失败：${created.text}`);
  const tokenLogin = await stack.admin('POST', '/admin/login', {
    body: { email, password: PASSWORD },
  });
  assert.equal(tokenLogin.json.status, true, tokenLogin.text);
  return tokenLogin.json.token;
}

function adminFetch(method, requestPath, options = {}) {
  return stack.request('api', method, `/api/admin${requestPath}`, {
    key: KEYS.ADMIN_KEY,
    headers: { ...(options.headers || {}), Authorization: adminToken },
    ...options,
  });
}

async function setCurrency(currency) {
  const res = await adminFetch('PUT', '/setting/updateSetting', {
    body: { currency },
  });
  assert.equal(res.json.status, true, `切换币种失败：${res.text}`);
}

async function enableStripe() {
  const res = await adminFetch('PUT', '/setting/handleSwitch', {
    body: { type: 'stripeSwitch', value: true },
  });
  assert.equal(res.json.status, true, `开启沙箱支付失败：${res.text}`);
}

async function measureViewport({ width, height, locale, path }) {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.E2E_CHROMIUM_EXECUTABLE || undefined,
  });
  try {
    const page = await browser.newPage({ locale, viewport: { width, height } });
    const response = await page.goto(stack.bases.frontend + '/' + locale + path, { waitUntil: 'networkidle' });
    assert.equal(response.status(), 200);
    assert.equal(new URL(page.url()).pathname, '/' + locale + path);
    await page.evaluate(() => document.fonts.ready);
    return await page.evaluate(() => ({
      url: location.href,
      lang: document.documentElement.lang,
      dir: document.documentElement.dir,
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      textLength: document.body.innerText.length,
      cjkCount: (document.body.innerText.match(/[\u4e00-\u9fff]/g) || []).length,
    }));
  } finally {
    await browser.close();
  }
}

test.before(async () => {
  stack = await boot('market');
  adminToken = await ensureAdmin();
  const seeded = await adminFetch('GET', '/setting/fetchSettingByAdmin');
  assert.equal(seeded.json.status, true, seeded.text);
  await setCurrency(CURRENCIES.USD);
  await enableStripe();
});

test.after(async () => {
  try {
    const mongoose = requireFromApi('mongoose');
    await Promise.all(Object.values(mongoose.connections).map((conn) => conn.close(true)));
  } finally {
    if (stack) await stack.stop();
  }
});

test('多币种报价口径：USD、JPY 零小数位与未知 XYZ', async (t) => {
  t.after(() => setCurrency(CURRENCIES.USD));
  const plan = await adminFetch('POST', '/coinPlan/store', {
    body: { coin: 100, bonusCoin: 10, price: 9.99, offerPrice: 7.99, isActive: true },
  });
  assert.equal(plan.json.status, true, plan.text);
  const planId = plan.json.data._id;

  const fetchPlan = async (id = planId) => {
    const res = await stack.client('GET', '/coinplan/fetchCoinplanByUser');
    assert.equal(res.status, 200, res.text);
    const row = res.json.data.find((item) => String(item._id) === String(id));
    assert.ok(row, '报价列表缺少测试套餐');
    return row;
  };

  await setCurrency(CURRENCIES.USD);
  const usdRow = await fetchPlan();
  assert.equal(usdRow.currencyCode, 'USD');
  assert.equal(usdRow.currencySymbol, '$');
  assert.equal(usdRow.amountMinor, 999);
  assert.equal(usdRow.offerAmountMinor, 799);

  await setCurrency(CURRENCIES.JPY);
  // 换币种不能把旧的小数价格直接四舍五入后出售。
  const incompatible = await fetchPlan();
  assert.equal(incompatible.currencyCode, 'JPY');
  assert.equal(incompatible.available, false);
  assert.equal(incompatible.amountMinor, null);
  assert.equal(incompatible.offerAmountMinor, null);
  const buyer = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'JPY Buyer', email: `jpy-${SUFFIX}@example.test`, password: PASSWORD },
  });
  assert.equal(buyer.json.status, true);
  const rejected = await stack.client('POST', '/coinplan/processStripePayment', {
    token: buyer.json.data.token,
    body: { coinPlanId: planId, token: 'tok_test', currency: 'jpy' },
  });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.json.code, 'CHECKOUT_NOT_ALLOWED');
  await db();
  const Order = requireFromApi('./models/Order');
  assert.equal(await Order.countDocuments({ user: buyer.json.data.user._id }), 0);

  const jpyPlan = await adminFetch('POST', '/coinPlan/store', {
    body: { coin: 100, bonusCoin: 10, priceCurrency: 'JPY', price: 10, offerPrice: 8, isActive: true },
  });
  assert.equal(jpyPlan.json.status, true);
  const jpyRow = await fetchPlan(jpyPlan.json.data._id);
  assert.equal(jpyRow.available, true);
  assert.equal(jpyRow.currencyCode, 'JPY');
  assert.equal(jpyRow.currencySymbol, '¥');
  // 零小数位币种不做 100 倍放大
  assert.equal(jpyRow.amountMinor, 10);
  assert.equal(jpyRow.offerAmountMinor, 8);

  await setCurrency(CURRENCIES.XYZ);
  const xyzRow = await fetchPlan();
  assert.equal(xyzRow.currencyCode, 'XYZ');
  assert.equal(xyzRow.amountMinor, 999);
  assert.equal(xyzRow.offerAmountMinor, 799);
  const settings = await stack.client('GET', '/setting/retrieveSettingsForUser');
  assert.equal(settings.json.setting.currency.currencyCode, 'XYZ', '站点币种未切换');
});

test('历史流水证据口径：快照优先，未知币种不被归为 USD', async () => {
  const email = `mbuyer-${SUFFIX}@example.test`;
  const register = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'Market Buyer', email, password: PASSWORD },
  });
  const token = register.json.data.token;
  const plan = await adminFetch('POST', '/coinPlan/store', {
    body: { coin: 50, bonusCoin: 5, price: 9.99, offerPrice: 7.99, isActive: true },
  });
  assert.equal(plan.json.status, true, plan.text);
  const paid = await stack.client('POST', '/coinplan/processStripePayment', {
    token,
    body: { coinPlanId: plan.json.data._id, token: 'tok_test', currency: 'usd' },
  });
  assert.equal(paid.json.status, true, paid.text);

  const mongoose = await db();
  const User = requireFromApi('./models/User');
  const Order = requireFromApi('./models/Order');
  const PaymentHistory = requireFromApi('./models/PaymentHistory');
  const user = await User.findOne({ email });

  // 有订单快照：沿用快照币种
  const intentId = paid.json.data.paymentIntent.id;
  const snapshotOrder = await Order.findOne({ paymentIntentId: intentId }).lean();

  // 既有未知币种记录：保留 XYZ，proven=false
  const legacyOrder = await Order.create({
    user: user._id,
    productType: 'coin',
    productId: 'legacy-plan',
    currencyCode: 'XYZ',
    amountMinor: 0,
    offerAmountMinor: 0,
    status: 'success',
    uniqueId: `M-LEGACY-${SUFFIX}`,
    currencyProven: false,
    provenance: { currencyProven: false, source: 'legacy-payment-history' },
  });
  await PaymentHistory.create({
    user: user._id,
    planType: 'coin',
    price: 5,
    offerPrice: 5,
    coin: 20,
    uniqueId: legacyOrder.uniqueId,
    date: '2026-01-01',
    status: 'success',
  });
  // 无快照：回退站点币种，但仍标记未证明
  await PaymentHistory.create({
    user: user._id,
    planType: 'coin',
    price: 1,
    offerPrice: 1,
    coin: 5,
    uniqueId: '',
    date: '2026-01-02',
    status: 'success',
  });

  const history = await stack.client('GET', '/coinplan/historyOfUser?start=1&limit=10', { token });
  assert.equal(history.status, 200, history.text);
  const rows = history.json.data;
  const snapshotRow = rows.find((row) => row.uniqueId === intentId);
  const legacyRow = rows.find((row) => row.uniqueId === legacyOrder.uniqueId);
  const fallbackRow = rows.find((row) => !row.uniqueId);
  assert.ok(snapshotRow && legacyRow && fallbackRow, '历史流水缺少目标行');
  assert.equal(snapshotRow.displayCurrency.code, snapshotOrder.currencyCode);
  assert.equal(snapshotRow.displayCurrency.proven, !!snapshotOrder.currencyProven);
  assert.equal(legacyRow.displayCurrency.code, 'XYZ', '未知快照币种被改写');
  assert.equal(legacyRow.displayCurrency.proven, false);
  assert.equal(fallbackRow.displayCurrency.code, 'USD', '无快照记录应回退站点币种');
  assert.equal(fallbackRow.displayCurrency.proven, false, '回退币种不得标记为已证明');
  void mongoose;
});

test('地区可售策略：跨币种请求拒绝，同市场放行', async () => {
  const { assertCheckoutAllowed } = requireFromApi('./lib/checkout-policy');
  const setting = {
    stripeSwitch: true,
    currency: { currencyCode: 'USD', countryCode: 'USA' },
  };
  const plan = { isActive: true, coin: 100, price: 9.99 };

  const cross = assertCheckoutAllowed({ setting, plan, kind: 'coin', currency: 'jpy' });
  assert.equal(cross.ok, false, '跨币种请求应被拒绝');
  assert.equal(cross.status, 400);
  assert.match(cross.message, /region/i);

  const same = assertCheckoutAllowed({ setting, plan, kind: 'coin', currency: 'usd' });
  assert.equal(same.ok, true, '同市场币种应放行');
  assert.equal(same.adapter.type, 'sandbox');
  assert.equal(same.amount, 999);
});

test('市场目录约束：同一国家和语言组合唯一（真实模型索引）', async () => {
  const mongoose = await db();
  const Market = requireFromApi('./models/Market');
  const marketFields = {
    countryCode: 'US',
    name: 'United States',
    settlementCurrencyCode: 'USD',
    quoteCurrencyCode: 'USD',
    isActive: true,
  };
  await Market.create(marketFields);
  await assert.rejects(
    () => Market.create({ ...marketFields, name: 'Duplicate' }),
    (err) => err.code === 11000
  );
  const markets = await Market.countDocuments({ countryCode: 'US' });
  assert.equal(markets, 1);
  const translated = await Market.create({ ...marketFields, languageTag: 'es-US' });
  assert.equal(translated.languageTag, 'es-US');
  void mongoose;
});

test('移动端与 RTL 页面外壳', { timeout: 120000 }, async () => {
  const mobile = await measureViewport({
    width: 390,
    height: 844,
    locale: 'en-US',
    path: '/account/vip',
  });
  assert.ok(mobile.textLength > 0);
  assert.equal(mobile.lang, 'en-US');
  assert.equal(mobile.dir, 'ltr');
  assert.equal(mobile.innerWidth, 390);
  assert.ok(mobile.scrollWidth <= mobile.innerWidth + 1, `移动端出现横向滚动：${mobile.scrollWidth}`);
  assert.equal(mobile.cjkCount, 0, '英文页面出现中文字符');

  const rtl = await measureViewport({
    width: 1280,
    height: 720,
    locale: 'ar-SA',
    path: '/account/vip',
  });
  assert.ok(rtl.textLength > 0);
  assert.equal(rtl.lang, 'ar-SA');
  assert.equal(rtl.dir, 'rtl');
  assert.equal(rtl.innerWidth, 1280);
  assert.ok(rtl.scrollWidth <= rtl.innerWidth + 1, `RTL 桌面出现横向滚动：${rtl.scrollWidth}`);
});
