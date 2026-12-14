'use strict';

/**
 * L88 账号举报与归因的真实浏览器验收（隔离矩阵 profile=support：api 18221 / admin 18222 / web 18223）。
 *
 * 覆盖：
 * - H5 真机点击流提交内容举报 → 隔离库 Report 落账（userId/videoId/status/timeline）；
 * - 后台真机点击流分派 → 结案，timeline 可审计；HTTP 列表复核；
 * - 移动端 390×844 与 RTL（ar-SA）下 For You 举报入口可达且无横向溢出；
 * - 真实身份归因事件经 HTTP 落库且 userId 归属当前登录用户（区别于仅改本地桶标记）；
 * - 沙箱付费订单与本人关联（Order.user / historyOfUser），商城与账户页客服入口一致。
 *
 * 边界（如实声明）：产品当前没有独立的「工单」对象模型，已受理的付费诉求以
 * reportId + 后台 timeline（L42/L87）作为可追踪的受理/处理证据；本用例不伪造工单闭环。
 * 仅 127.0.0.1 与隔离库；合成账号、合成内容、sandbox 支付；真实 Chromium。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const harness = require('./harness.cjs');
const { boot, KEYS, ROOT, requireFromApi, createTestConnection, sanitize } = harness;

const API_DIR = path.join(ROOT, 'api');
const ARTIFACT_DIR = path.join(__dirname, '.artifacts');
const PASSWORD = 'L88-Support-Passw0rd!';
const SUPPORT_EMAIL = 'support-l88@example.test';
const REASONS = ['L88 版权侵权', 'L88 垃圾信息'];
const CONSENT_KEY = 'LumeDrama_consent_v1';
const CONSENT_VERSION = '2026-12-10.1';
const USD_CURRENCY = {
  name: 'US Dollar',
  symbol: '$',
  countryCode: 'USA',
  currencyCode: 'USD',
  isDefault: true,
};

let stack = null;
let conn = null;
let adminToken = null;
let seeded = null;

function log(message) {
  process.stdout.write(`[l88] ${message}\n`);
}

function loadPlaywright() {
  const candidates = [
    process.env.E2E_PLAYWRIGHT_PATH,
    path.join(ROOT, 'tests/e2e/_tmp_pw/node_modules/playwright'),
  ].filter(Boolean);
  for (const base of candidates) {
    try {
      return require(base);
    } catch {
      /* try next */
    }
  }
  try {
    return require('playwright');
  } catch {
    if (process.env.E2E_REQUIRE_BROWSER === '1') {
      throw new Error('CI 要求真实浏览器：未提供 Playwright（E2E_PLAYWRIGHT_PATH / tests/e2e/node_modules）');
    }
    return null;
  }
}

async function launchChromium(playwright) {
  if (process.env.E2E_CHROMIUM_EXECUTABLE) {
    return playwright.chromium.launch({
      headless: true,
      executablePath: process.env.E2E_CHROMIUM_EXECUTABLE,
    });
  }
  try {
    return await playwright.chromium.launch({ headless: true });
  } catch {
    return playwright.chromium.launch({ headless: true, channel: 'chromium' });
  }
}

async function waitFor(label, fn, { timeoutMs = 20_000, intervalMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
      last = 'predicate=false';
    } catch (err) {
      last = err && err.message ? err.message : String(err);
    }
    if (Date.now() > deadline) throw new Error(`等待超时：${label}（最后 ${last}）`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function recordEvidence(name, detail) {
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
  const file = path.join(ARTIFACT_DIR, `${name}.json`);
  const record = {
    schema: 'lumedrama-l88-support-browser/v1',
    generatedAt: new Date().toISOString(),
    stack: stack ? stack.bases : null,
    mongoUri: stack ? stack.mongoUri : null,
    detail: sanitize(detail),
  };
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  log(`evidence: ${file}`);
  return file;
}

async function ensureAdmin() {
  const email = `l88-admin-${Date.now().toString(36)}@example.test`;
  const login = await stack.admin('POST', '/admin/login', { body: { email, password: PASSWORD } });
  if (login.json.status === true && login.json.token) return { token: login.json.token, email };
  const created = await stack.admin('POST', '/admin/create', {
    body: { name: 'L88 Support Admin', email, password: PASSWORD },
  });
  assert.equal(created.json.status, true, `创建后台账号失败：${created.text}`);
  const tokenLogin = await stack.admin('POST', '/admin/login', {
    body: { email, password: PASSWORD },
  });
  assert.equal(tokenLogin.json.status, true, tokenLogin.text);
  return { token: tokenLogin.json.token, email };
}

function adminFetch(method, requestPath, options = {}) {
  return stack.request('api', method, `/api/admin${requestPath}`, {
    key: KEYS.ADMIN_KEY,
    headers: { ...(options.headers || {}), Authorization: adminToken },
    ...options,
  });
}

function initScript({ token, userId, consent }) {
  try {
    localStorage.setItem('user_token', token);
    localStorage.setItem('userId', String(userId));
    localStorage.setItem('isAuth', 'true');
    localStorage.setItem(
      'user',
      JSON.stringify({ _id: String(userId), name: 'L88 用户', coin: 100, isVip: false })
    );
    if (consent) localStorage.setItem('LumeDrama_consent_v1', consent);
  } catch (e) {
    /* ignore */
  }
}

before(async () => {
  stack = await boot('support');
  conn = await createTestConnection(stack.mongoUri);

  const ObjectId = requireFromApi('mongoose').Types.ObjectId;
  for (const [index, title] of REASONS.entries()) {
    await conn.collection('reportreasons').insertOne({
      _id: new ObjectId(),
      title,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      sortOrder: index + 1,
    });
  }

  const admin = await ensureAdmin();
  adminToken = admin.token;

  // 空库首启：读取设置会自动创建默认站点（与 L53 夹具一致）
  const seededSetting = await adminFetch('GET', '/setting/fetchSettingByAdmin');
  assert.equal(seededSetting.json.status, true, seededSetting.text);

  const switched = await adminFetch('PUT', '/setting/handleSwitch', {
    body: { type: 'stripeSwitch', value: true },
  });
  assert.equal(switched.json.status, true, `开启沙箱支付失败：${switched.text}`);
  const patched = await adminFetch('PUT', '/setting/updateSetting', {
    body: { currency: USD_CURRENCY, contactEmail: SUPPORT_EMAIL },
  });
  assert.equal(patched.json.status, true, `更新站点设置失败：${patched.text}`);

  const suffix = Date.now().toString(36);
  const seriesRes = await adminFetch('POST', '/movieSeries/store', {
    body: { name: `L88 系列 ${suffix}`, type: 2, description: 'L88 真机举报夹具', isActive: true },
  });
  assert.equal(seriesRes.json.status, true, seriesRes.text);
  const videoRes = await adminFetch('POST', '/shortVideo/store', {
    body: {
      movieSeriesId: seriesRes.json.data._id,
      episodeNumber: 1,
      videoUrl: '',
      videoImage: '',
      subtitles: [],
    },
  });
  assert.equal(videoRes.json.status, true, videoRes.text);
  const videoId = videoRes.json.data._id || videoRes.json.data?.video?._id;
  assert.ok(videoId, `夹具短剧未返回 _id：${videoRes.text}`);

  const email = `l88-user-${suffix}@example.test`;
  const register = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'L88 用户', email, password: PASSWORD },
  });
  assert.equal(register.json.status, true, register.text);

  seeded = {
    seriesId: seriesRes.json.data._id,
    videoId: String(videoId),
    userId: register.json.data.user._id || register.json.data.userId,
    userEmail: email,
    userToken: register.json.data.token,
    adminEmail: admin.email,
  };
  log(`夹具就绪 user=${seeded.userId} video=${seeded.videoId}`);
});

after(async () => {
  if (conn) await conn.close().catch(() => {});
  if (stack) await stack.stop();
});

test('L88 H5 真机举报提交 → 隔离库落账', async (t) => {
  const playwright = loadPlaywright();
  if (!playwright) return t.skip('未提供 Playwright，跳过真机举报点击流');
  const browser = await launchChromium(playwright);
  let page = null;
  let reportResponses = [];
  try {
    const context = await browser.newContext({
      baseURL: stack.bases.frontend,
      viewport: { width: 1280, height: 720 },
    });
    await context.addInitScript(initScript, { token: seeded.userToken, userId: seeded.userId });
    page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    page.on('response', async (res) => {
      if (res.url().includes('/report/reportByUser')) {
        let body = '';
        try {
          body = await res.text();
        } catch {
          body = '<unreadable>';
        }
        reportResponses.push({ status: res.status(), body: body.slice(0, 400) });
      }
    });

    await page.goto('/for-you', { waitUntil: 'domcontentloaded' });
    const trigger = page.getByRole('button', { name: /Report|举报/ }).first();
    await trigger.waitFor({ timeout: 30_000 });
    await trigger.click();

    // 举报弹层：先出现已播种的理由，选中第一条后提交
    const reasonButton = page.getByRole('button', { name: REASONS[0] });
    await reasonButton.waitFor({ timeout: 15_000 });
    await reasonButton.click();
    const dialog = page.getByRole('dialog', { name: /Report content|举报内容/ });
    assert.equal(await reasonButton.getAttribute('aria-pressed'), 'true');
    assert.equal(await dialog.isVisible(), true);
    await dialog.locator('button').filter({ hasText: /^Report$|^举报$/ }).click();

    const row = await waitFor('举报落账', async () => {
      const found = await conn.collection('reports').findOne({ videoId: seeded.videoId });
      return found || null;
    });
    assert.equal(String(row.userId), String(seeded.userId), '主体必须取会话用户');
    assert.equal(row.status, 'open', '新举报应为 open');
    assert.equal(row.type, 'video');
    assert.equal(row.reason, REASONS[0]);
    assert.ok(Array.isArray(row.timeline) && row.timeline.length >= 1, '缺少审计时间线');
    assert.equal(row.timeline[0].action, 'submit');

    // 弹层应关闭且页面无运行错误
    await dialog.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => null);
    assert.deepEqual(pageErrors, [], `页面运行错误：${JSON.stringify(pageErrors)}`);
    await recordEvidence('l88-h5-report-submitted', {
      userId: String(seeded.userId),
      videoId: seeded.videoId,
      reportId: String(row._id),
      status: row.status,
      reason: row.reason,
      timeline: row.timeline.map((e) => ({ action: e.action, by: e.by })),
    });
    await context.close();
  } catch (err) {
    let snapshot = null;
    if (page) {
      try {
        snapshot = await page.evaluate(() => ({
          url: location.href,
          overlays: document.querySelectorAll('div[class*="z-[10000]"]').length,
          text: document.body.innerText.slice(0, 500),
        }));
      } catch {
        snapshot = null;
      }
    }
    await recordEvidence('l88-h5-report-failed', {
      error: String((err && err.stack) || err),
      reportResponses,
      snapshot,
    });
    throw err;
  } finally {
    await browser.close();
  }
});


async function walletFlow(page) {
  let reads = 0;
  const rows = Array.from({ length: 21 }, (_, i) => ({
    _id: String(i), planType: i ? 'coin' : 'vip', coin: 100, price: 14.99, amountMinor: 799,
    paymentGateway: 'Stripe', uniqueId: 'demo_purchase_wallet_' + i + '-abcdef0123456789',
    displayCurrency: { proven: true, code: 'USD', symbol: '$' },
    refundedAmountMinor: i ? 0 : 300, refundStatus: i ? 'none' : 'partial', createdAt: '2026-12-11T02:00:00.000Z',
  }));
  await page.route(/fetchCoinplanHistoryOfUser/, (route) => {
    reads++;
    const n = Number(new URL(route.request().url()).searchParams.get('start'));
    if (reads === 2) return route.abort();
    return route.fulfill({ json: { status: true, hasMore: n === 1, data: rows.slice((n - 1) * 20, n * 20) } });
  });
  await page.route(/getEpisodeUnlockHistory/, (route) => route.fulfill({ json: { status: true, hasMore: false, data: [] } }));
  await page.goto('/account/wallet', { waitUntil: 'networkidle' });
  const articles = page.locator('.wallet-history article');
  assert.equal(reads, 1);
  assert.equal(await articles.count(), 20);
  const first = await articles.first().innerText();
  assert(first.includes('$7.99') && first.includes('$3.00'));
  await page.locator('.wallet-result button').click();
  await page.locator('.wallet-result [role=alert]').waitFor();
  assert.equal(await articles.count(), 20);
  await page.locator('.wallet-result button').click();
  await articles.nth(20).waitFor();
  assert.equal(await articles.count(), 21);
  await page.locator('.wallet-page nav a').nth(1).click();
  await page.waitForURL('**/wallet?tab=episodes');
  await page.reload({ waitUntil: 'networkidle' });
  assert((await page.locator('.wallet-page nav a[aria-current]').getAttribute('href')).includes('episodes'));
  assert.equal(await articles.count(), 0);
  assert.equal(reads, 3);
  const { COIN_TYPE, EARN_TYPES } = require('../../api/models/CoinHistory');
  const entries = [
    ['LOGIN_REWARD', '注册奖励'], ['REFERRAL', '邀请奖励'], ['COIN_PLAN', '购买金币'],
    ['UNLOCK_VIDEO', '单集解锁'], ['AUTO_UNLOCK', '自动解锁'], ['VIDEO_VIEW_DEDUCT', '观看扣费'],
    ['AD_VIEW', '广告奖励'], ['DAILY_CHECK_IN', '每日签到奖励'],
  ];
  const data = entries.map(([key]) => {
    const type = COIN_TYPE[key];
    return { _id: key, type, coin: EARN_TYPES.includes(type) ? 12 : -12 };
  });
  await page.route(/fetchCoinHistoryByUser/, (route) => route.fulfill({ json: { status: true, hasMore: false, data } }));
  await page.locator('.wallet-page nav a').nth(2).click();
  await articles.last().waitFor();
  assert.deepEqual(await articles.locator('h3').allTextContents(), entries.map(([, label]) => label));
  for (const [i, row] of data.entries()) {
    assert((await articles.nth(i).innerText()).includes(row.coin > 0 ? '+12' : '-12'));
  }
}

test('钱包翻页失败后恢复、深链保留与八种账本收支核对', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    const page = await browser.newPage({
      baseURL: stack.bases.frontend, locale: 'zh-CN', viewport: { width: 320, height: 720 },
    });
    await page.addInitScript(initScript, { token: seeded.userToken, userId: seeded.userId });
    await walletFlow(page);
  } finally {
    await browser.close();
  }
});

// 浏览器在本地模拟支付表单和异步确认，真实订单与幂等性由 payment-intent.test.js 独立校验。
async function checkoutFlow(page) {
  page.setDefaultTimeout(8000);
  const plans = [1, 3, 12].map((n) => ({
    _id: 'vip' + n, validity: n, validityType: 'month', currencyCode: 'USD', price: 10 * n,
    amountMinor: 1000 * n, offerAmountMinor: n === 3 ? 2600 : 0, bonusCoin: n * 10,
  }));
  const coins = [100, 250, 500, 1000].map((n) => ({
    _id: 'coin' + n, coin: n, bonusCoin: n / 10, currencyCode: 'USD', amountMinor: 2 * n, price: n / 50,
  }));
  let missing = true;
  let webEnabled = true;
  let submitted = 0;
  let pending = true;
  let attempt;
  let lastReadAt = '';
  await page.route(/js\.stripe\.com/, (route) => route.abort());
  await page.route(/retrieveSettingsForUser/, (route) => route.fulfill({ json: {
    status: true, setting: { currency: { currencyCode: 'USD', symbol: '$' },
      payments: { stripe: { enabled: true, webEnabled },
        providers: [{ id: 'stripe', name: 'Stripe', state: 'available', purchasable: true }] },
      stripePublishableKey: 'pk_test_offline' },
  } }));
  await page.route(/fetchCoinplanByUser/, (route) => route.fulfill({ json: { status: true, data: coins } }));
  await page.route(/fetchVipPlanByUser/, (route) => missing
    ? route.abort() : route.fulfill({ json: { status: true, vipPlan: plans } }));
  await page.route(/processStripe(Vip)?Payment/, (route) => {
    submitted++;
    const payload = route.request().postDataJSON();
    assert.equal(payload.token, 'pm_offline');
    assert.match(payload.checkoutAttempt, /^[0-9a-f]{32}$/);
    attempt = payload.checkoutAttempt;
    return route.fulfill({ json: { status: true, requires_action: true,
      payment_intent_client_secret: 'demo', data: { orderId: '123456789012345678901234', payment_state: 'requires_action' } } });
  });
  await page.route(/fetchPaymentStatus/, (route) => {
    assert.equal(new URL(route.request().url()).searchParams.get('checkoutAttempt'), attempt);
    return route.fulfill({ json: { status: true, data: { state: pending ? 'processing' : 'succeeded', productType: 'coin' } } });
  });
  await page.goto('/shopping', { waitUntil: 'networkidle' });
  await page.locator('.offer-notice[role=alert]').waitFor();
  missing = false;
  await page.locator('.offer-notice button').click();
  await page.locator('.paymem__plan').first().waitFor();
  assert.equal(await page.locator('.paymem__plan').count(), plans.length);
  await page.locator('.shop-pay').click();
  await page.locator('.shop-stripe [role=alert]').waitFor();
  const pay = page.locator('.shop-stripe .btn-primary');
  assert.ok(await pay.isDisabled());
  await page.evaluate(() => {
    window.Stripe = () => ({
      elements: () => ({ create: () => {
        const handlers = {};
        return { on: (name, handler) => { handlers[name] = handler; }, mount: () => handlers.ready(), destroy() {} };
      } }),
      createPaymentMethod: async () => ({ paymentMethod: { id: 'pm_offline' } }),
      confirmCardPayment: async () => ({ paymentIntent: { status: 'succeeded' } }),
    });
  });
  await page.locator('.shop-stripe [role=alert] button').click();
  await page.waitForFunction(() => document.querySelector('.shop-stripe .btn-primary')?.disabled === false);
  await pay.evaluate((node) => { node.click(); node.click(); });
  await page.locator('.payment-notice.pending').waitFor();
  assert.equal(submitted, 1);
  assert.ok(await pay.isDisabled());
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.payment-notice.pending').waitFor();
  pending = false;
  await page.locator('.payment-notice button').first().click();
  await page.locator('.payment-notice.success').waitFor();
  assert.equal(submitted, 1);
  await page.goto('/account/vip', { waitUntil: 'networkidle' });
  await page.locator('.mplan--hero').waitFor();
  assert.equal(await page.locator('.mplan--hero .mplan__save').count(), 0);
  await page.locator('.mbpay .paychannel').waitFor();
  webEnabled = false;
  for (const path of ['/shopping', '/account/vip']) {
    await page.goto(path, { waitUntil: 'networkidle' });
    await page.locator('.mpage__warn').first().waitFor();
    assert.equal(await page.locator('.paychannel').count(), 0);
    assert.equal(await page.locator('.paybtn:enabled').count(), 0);
    assert.equal(await page.locator('.paybtn:disabled').count(), path === '/shopping' ? 1 : 2);
  }
  const createdAt = '2026-12-11T02:00:00.000Z';
  let inboxFailed = true;
  await page.route(/getInboxMessages/, (route) => {
    lastReadAt = new URL(route.request().url()).searchParams.get('lastReadAt');
    return inboxFailed ? route.abort() : route.fulfill({ json: { status: true, data: [{
      _id: 'message1', title: '本周更新', description: '欢迎查看本周剧集更新。'.repeat(30), createdAt, isUnread: !lastReadAt,
    }] } });
  });
  await page.goto('/messages', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /重新加载|Reload/ }).waitFor();
  inboxFailed = false;
  await page.getByRole('button', { name: /重新加载|Reload/ }).click();
  await page.locator('article button[aria-expanded=false]').waitFor();
  await page.locator('article button').click();
  await page.locator('article button[aria-expanded=true]').waitFor();
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal(lastReadAt, createdAt);
}

test('购买失败恢复、重复点击、延迟确认查单与公告已读', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    const context = await browser.newContext({
      baseURL: stack.bases.frontend, locale: 'zh-CN', viewport: { width: 390, height: 844 },
    });
    await context.addInitScript(initScript, { token: seeded.userToken, userId: seeded.userId });
    await checkoutFlow(await context.newPage());
  } finally {
    await browser.close();
  }
});

test('个人中心仅显示已绑定管理员的入口，新窗口仍需后台登录', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    const provision = require('node:child_process').spawnSync(process.execPath, ['scripts/provision-operator-viewer.js'], {
      cwd: API_DIR, env: { ...process.env, MONGO_URI: stack.mongoUri, OPERATOR_EMAIL: seeded.adminEmail },
      encoding: 'utf8', windowsHide: true,
    });
    assert.equal(provision.status, 0, provision.stderr);
    assert.match(provision.stdout, /viewer: created/);
    const context = await browser.newContext({ baseURL: stack.bases.frontend, viewport: { width: 360, height: 800 } });
    const viewer = await context.newPage();
    const link = viewer.getByRole('link', { name: /进入后台/ });
    await viewer.goto('/zh-CN/account', { waitUntil: 'networkidle' });
    assert.equal(await link.count(), 0);
    await viewer.goto('/zh-CN/login?redirect=/account', { waitUntil: 'networkidle' });
    await viewer.locator('input[name=email]').fill(seeded.adminEmail);
    await viewer.locator('input[name=password]').fill(PASSWORD);
    await viewer.locator('input[name=password]').press('Enter');
    await link.waitFor();
    assert.equal(await link.getAttribute('href'), stack.bases.admin + '/login');
    assert.ok(await viewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const pending = context.waitForEvent('page');
    await link.click();
    const panel = await pending;
    await panel.waitForURL(stack.bases.admin + '/login');
    assert.equal(await panel.evaluate(() => localStorage.getItem('admin_token')), null);
    await panel.locator('#loginEmail').fill(seeded.adminEmail);
    await panel.locator('#loginPassword').fill(PASSWORD);
    await panel.locator('#loginPassword').press('Enter');
    await panel.waitForURL(stack.bases.admin + '/dashboard');
    await panel.getByRole('button', { name: '菜单' }).waitFor();
    assert.equal(await viewer.evaluate(() => localStorage.getItem('admin_token')), null);
    await viewer.reload({ waitUntil: 'networkidle' });
    await link.waitFor();
    const change = (email) => adminFetch('PUT', '/admin/updateProfile', { body: { email } });
    assert.equal((await change(seeded.userEmail)).json.status, false);
    const nextEmail = 'changed-operator@example.test';
    assert.equal((await change(nextEmail)).json.status, true);
    try {
      const login = (email) => stack.client('POST', '/user/loginOrSignUp', { body: { email, password: PASSWORD, intent: 'login' } });
      assert.equal((await login(seeded.adminEmail)).json.status, false);
      assert.equal((await login(nextEmail)).json.data.user.operatorLogin, stack.bases.admin + '/login');
    } finally {
      assert.equal((await change(seeded.adminEmail)).json.status, true);
    }
  } finally {
    await browser.close();
  }
});

test('后台八种界面语言能切换、刷新保留，切换不改变前台配置', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    const page = await browser.newPage({ baseURL: stack.bases.admin, viewport: { width: 360, height: 800 } });
    await page.goto('/login', { waitUntil: 'networkidle' });
    const languages = page.locator('.ops-login select');
    const tags = ['zh-CN', 'en-US', 'ja-JP', 'ko-KR', 'id-ID', 'vi-VN', 'pt-BR', 'es-MX'];
    assert.deepEqual(await languages.locator('option').evaluateAll((options) => options.map((o) => o.lang)), tags);
    const actions = new Set();
    for (const tag of tags) {
      await languages.selectOption(tag.split('-')[0]);
      await page.locator('html[lang="' + tag + '"] .ops-login[lang="' + tag + '"]').waitFor();
      actions.add(await page.locator('button[type=submit]').innerText());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    assert.equal(actions.size, tags.length);
    await page.reload();
    await page.locator('html[lang="es-MX"] .ops-login').waitFor();
    assert.equal(await languages.inputValue(), 'es');
  } finally {
    await browser.close();
  }
});

test('手机后台登录、菜单焦点与设置入口', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    const page = await browser.newPage({
      baseURL: stack.bases.admin,
      viewport: { width: 360, height: 800 },
    });
    await page.goto('/login');
    const email = page.locator('#loginEmail');
    await page.locator('button[type=submit]').click();
    await page.locator('form').getByRole('alert').waitFor();
    assert.equal(await email.getAttribute('aria-describedby'), 'login-email-error');
    assert.ok(await email.evaluate((el) => el === document.activeElement));
    assert.ok((await email.boundingBox()).width >= 280);
    await email.fill(seeded.adminEmail);
    await page.getByLabel('密码', { exact: true }).fill(PASSWORD);
    await page.getByLabel('密码', { exact: true }).press('Enter');
    await page.waitForURL('**/dashboard');
    const menu = page.getByRole('button', { name: '菜单' });
    await menu.click();
    const drawer = page.getByRole('dialog', { name: '菜单' });
    await drawer.waitFor();
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    assert.ok(await menu.evaluate((el) => el === document.activeElement));
    await menu.click();
    await drawer.getByRole('link', { name: '设置', exact: true }).click();
    await page.waitForURL('**/setting');
    const free = page.locator('input[name=freeEpisodesForNonVip]');
    await free.waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const originalLimit = await free.inputValue();
    const save = page.getByRole('button', { name: '保存更改' });
    const languages = page.locator('.cfg-languages');
    await languages.locator('summary').click();
    const checked = languages.locator('input:checked');
    assert.equal(await checked.count(), 22);
    await languages.getByRole('button', { name: '常用 8 国' }).click();
    assert.equal(await checked.count(), 8);
    await page.locator('.ops-top select').selectOption('ja');
    await page.locator('html[lang="ja-JP"]').waitFor();
    assert.equal(await checked.count(), 8);
    await page.locator('.ops-top select').selectOption('zh');
    await save.click();
    await page.getByText('已保存并重新读取').waitFor();
    const site = await browser.newPage({ baseURL: stack.bases.frontend });
    await site.goto('/ja-JP', { waitUntil: 'networkidle' });
    await site.locator('.site-language:visible >button').click();
    const options = site.locator('.site-language-menu button');
    assert.deepEqual(await options.evaluateAll((els) => els.map((el) => el.lang)),
      ['zh-CN', 'en-US', 'ja-JP', 'ko-KR', 'id-ID', 'vi-VN', 'pt-BR', 'es-MX']);
    await site.locator('.site-language-menu [lang="vi-VN"]').click();
    await site.waitForURL('**/vi-VN');
    await site.goto('/vi-VN/account/settings', { waitUntil: 'networkidle' });
    assert.equal(await site.locator('.viewer-settings select option').count(), 8);
    await site.close();
    await page.reload({ waitUntil: 'networkidle' });
    await languages.locator('summary').click();
    assert.equal(await checked.count(), 8);
    await languages.getByRole('button', { name: '全部显示' }).click();
    await save.click();
    await page.getByText('已保存并重新读取').waitFor();
    assert.equal(await checked.count(), 22);
    await languages.locator('summary').click();
    await page.locator('.cfg-scope a[href="/credentials?group=smtp"]').waitFor();
    await page.locator('.cfg-legacy summary').click();
    await page.locator('input[name=resendApiKey]').fill('demo-only-placeholder');
    await save.click();
    await page.getByText('已保存并重新读取').waitFor();
    const secret = page.locator('input[name=resendApiKey]');
    assert.equal(await secret.inputValue(), '');
    await page.locator('label:has(input[name=resendApiKey])').getByText('已配置').waitFor();
    await free.fill('0');
    const sections = page.locator('.cfg-nav select');
    await menu.click();
    page.once('dialog', (dialog) => dialog.dismiss());
    await drawer.locator('a[href="/dashboard"]').click();
    assert.equal(new URL(page.url()).pathname, '/setting');
    await page.keyboard.press('Escape');
    assert.equal(await free.inputValue(), '0');
    page.once('dialog', (dialog) => dialog.dismiss());
    await sections.selectOption('storageSetting');
    assert.equal(await free.inputValue(), '0');
    await page.route('**/setting/updateSetting?*', (route) => route.abort(), { times: 1 });
    await save.click();
    await page.locator('.cfg-actions [role=alert]').waitFor();
    assert.equal(await free.inputValue(), '0');
    const request = page.waitForRequest((r) => r.method() === 'PUT' && r.url().includes('updateSetting'));
    await save.click();
    assert.deepEqual((await request).postDataJSON(), { freeEpisodesForNonVip: 0 });
    await page.getByText('已保存并重新读取').waitFor();
    await page.reload();
    assert.equal(await free.inputValue(), '0');
    await page.locator('.cfg-legacy summary').click();
    await page.locator('label:has(input[name=resendApiKey])').getByText('已配置').waitFor();
    await free.fill(originalLimit);
    await save.click();
    await page.getByText('已保存并重新读取').waitFor();
    await sections.selectOption('subtitleSetting');
    await page.locator('input[name=subtitleSwitch]').waitFor();
    await page.reload();
    await page.locator('input[name=subtitleSwitch]').waitFor();
    assert.equal(await sections.inputValue(), 'subtitleSetting');
    await sections.selectOption('featureFlagsSetting');
    await page.getByRole('heading', { name: '预留配置' }).waitFor();
    await page.locator('.cfg-store-status button').click();
    await page.locator('[name=appStoreUrl]').waitFor();
    assert.equal(await sections.inputValue(), 'channels');
    for (const [tab, group] of [['storageSetting', 'storage'], ['generalSetting', 'smtp']]) {
      await sections.selectOption(tab);
      await page.locator('.cfg-scope a[href="/credentials?group=' + group + '"]').click();
      await page.waitForURL('**/credentials?group=' + group);
      assert.equal(await page.locator('.vault-filter select').inputValue(), group);
      await page.goBack();
      await sections.waitFor();
    }
  } finally {
    await browser.close();
  }
});

test('手机凭证中心按状态筛选、格式测试、启停、轮换与回滚', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    const page = await browser.newPage({ baseURL: stack.bases.admin, viewport: { width: 360, height: 800 } });
    page.setDefaultTimeout(8000);
    await page.goto('/login');
    await page.locator('#loginEmail').fill(seeded.adminEmail);
    await page.getByLabel('密码', { exact: true }).fill(PASSWORD);
    await page.locator('button[type=submit]').click();
    await page.waitForURL('**/dashboard');
    await page.goto('/credentials');
    const search = page.getByRole('searchbox');
    await search.fill('smtpFrom');
    const row = page.locator('.vault-row');
    await row.getByRole('button', { name: '填写' }).click();
    const dialog = page.getByRole('dialog');
    const input = dialog.getByLabel('新值');
    const click = (name) => dialog.getByRole('button', { name, exact: true }).click();
    page.on('dialog', (prompt) => prompt.accept());
    await input.fill('invalid');
    await click('保存草稿');
    await dialog.getByText('已保存为草稿').waitFor();
    const enable = dialog.getByRole('button', { name: '启用', exact: true });
    assert.ok(await enable.isDisabled());
    await click('校验格式');
    await dialog.getByText('格式校验失败').waitFor();
    assert.ok(await enable.isDisabled());
    await click('关闭');
    await page.getByRole('button', { name: /测试异常/ }).click();
    await row.getByRole('button', { name: '管理' }).click();
    await input.fill('ops@dunju.example');
    await click('保存草稿');
    await dialog.getByText('已保存为草稿').waitFor();
    assert.equal(await input.inputValue(), '');
    await click('校验格式');
    await dialog.getByText('格式校验通过').waitFor();
    await enable.click();
    await dialog.locator('.is-active').waitFor();
    await click('停用');
    await dialog.locator('.is-disabled').waitFor();
    await input.fill('ops@other.example.org');
    await click('轮换');
    await dialog.getByText('已保存为草稿').waitFor();
    await click('变更历史');
    await click('回滚 v2');
    await dialog.locator('.vault-meta').filter({ hasText: 'v4' }).waitFor();
    assert.ok(await enable.isDisabled());
    await click('关闭');
    await page.getByRole('button', { name: /待处理/ }).click();
    await row.getByText(/v4.*mple/).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const history = await adminFetch('GET', '/credentials/history?provider=smtp&key=smtpFrom');
    assert.ok(history.json.data.some((entry) => entry.action === 'rollback'));
    assert.ok(!history.text.includes('ops@dunju.example'));
  } finally {
    await browser.close();
  }
});

test('L88 后台真机分派 → 结案 → HTTP 复核', async (t) => {
  const playwright = loadPlaywright();
  if (!playwright) return t.skip('未提供 Playwright，跳过真机后台分派结案');
  const browser = await launchChromium(playwright);
  let page = null;
  let reportResponses = [];
  let directList = null;
  try {
    const context = await browser.newContext({ baseURL: stack.bases.admin });
    page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#loginEmail', { timeout: 20_000 });
    await page.fill('#loginEmail', seeded.adminEmail);
    await page.fill('input[type="password"]', PASSWORD);
    await page.click('button:has-text("Sign in"), button:has-text("登录")');
    await page.waitForFunction(() => sessionStorage.getItem('isAuth') === 'true', null, {
      timeout: 20_000,
    });

    await page.goto('/reports', { waitUntil: 'domcontentloaded' });
    page.on('request', (req) => {
      if (req.url().includes('/api/admin/admin/reports')) {
        reportResponses.push({
          at: new Date().toISOString(),
          kind: 'request',
          method: req.method(),
          url: req.url(),
          hasAuth: !!req.headers()['authorization'],
          hasKey: !!req.headers().key,
        });
      }
    });
    page.on('response', async (res) => {
      if (res.url().includes('/api/admin/admin/reports')) {
        let body = '';
        try {
          body = await res.text();
        } catch {
          body = '<unreadable>';
        }
        reportResponses.push({ at: new Date().toISOString(), kind: 'response', status: res.status(), body: body.slice(0, 600) });
      }
    });
    directList = await adminFetch('GET', '/admin/reports');
    log(`后台列表 HTTP 直查 status=${directList.json.status} count=${(directList.json.data || []).length}`);
    const rowCell = page.getByText(REASONS[0], { exact: false }).first();
    await rowCell.waitFor({ timeout: 20_000 });

    await page.getByRole('button', { name: '分派', exact: true }).first().click();
    const modal = page.locator('.model-body').first();
    await modal.waitFor({ timeout: 10_000 });
    await page.locator('textarea').fill('L88 分派备注');
    const assignConfirm = page.getByRole('button', { name: '确认' });
    await assignConfirm.focus();
    await page.keyboard.press('Enter');
    const assigned = await waitFor('分派状态落库', async () => {
      const found = await conn.collection('reports').findOne({
        videoId: seeded.videoId,
        status: 'assigned',
      });
      return found || null;
    });
    assert.equal(assigned.timeline.filter((e) => e.action === 'assign').length, 1);
    assert.match(
      assigned.timeline.find((e) => e.action === 'assign').note,
      /L88 分派备注/
    );

    await page.getByRole('button', { name: '结案', exact: true }).first().click();
    await page.locator('.model-body').first().waitFor({ timeout: 10_000 });
    await page.locator('textarea').fill('L88 结案备注');
    const closeConfirm = page.getByRole('button', { name: '确认' });
    await closeConfirm.focus();
    await page.keyboard.press('Enter');
    const closed = await waitFor('结案状态落库', async () => {
      const found = await conn.collection('reports').findOne({
        videoId: seeded.videoId,
        status: 'closed',
      });
      return found || null;
    });
    assert.ok(closed.assignee, '结案前必须有分派人');
    assert.deepEqual(
      closed.timeline.map((e) => e.action),
      ['submit', 'assign', 'close'],
      '时间线必须完整保留 submit/assign/close'
    );
    assert.match(closed.timeline.find((e) => e.action === 'close').note, /L88 结案备注/);

    // HTTP 列表复核（脱敏：只输出状态与时间线动作）
    const list = await adminFetch('GET', '/admin/reports?status=closed');
    assert.equal(list.json.status, true, list.text);
    const listed = (list.json.data || []).find((r) => String(r._id) === String(closed._id));
    assert.ok(listed, '后台 HTTP 列表必须能查到已结案举报');
    assert.equal(listed.status, 'closed');

    // 同一队列新增 201 条，窄屏从末页查看举报人并回到原筛选。
    await conn.collection('reports').insertMany(Array.from({ length: 201 }, (_, i) => ({
      userId: closed.userId, type: 'video', videoId: seeded.videoId, reason: '队列回归 ' + i,
      status: 'open', createdAt: new Date(1_700_000_000_000 + i), timeline: [],
    })));
    await page.setViewportSize({ width: 360, height: 844 });
    await page.goto('/reports?status=open&q=队列回归', { waitUntil: 'networkidle' });
    const queue = page.locator('.report-queue');
    await queue.locator('.ops-pagination button').filter({ hasText: /^11$/ }).press('Enter');
    await queue.locator('.ops-pagination button[aria-current=page]').filter({ hasText: /^11$/ }).waitFor();
    assert.equal(await queue.locator('.ops-pagination .next button').isDisabled(), true);
    await page.waitForURL(/page=11/);
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await queue.locator('article').count(), 1);
    await queue.getByText('队列回归 0', { exact: true }).waitFor();
    await queue.getByRole('button', { name: '详情' }).click();
    await page.getByRole('link', { name: '查看举报人' }).click();
    await page.waitForURL(/viewProfile/);
    await page.getByRole('button', { name: '返回' }).click();
    await page.waitForURL(/page=11/);
    await queue.getByText('队列回归 0', { exact: true }).waitFor();
    await page.route('**/admin/admin/reports?*', (route) => route.abort(), { times: 1 });
    await queue.getByRole('button', { name: /已结案/ }).click();
    await queue.getByRole('alert').waitFor();
    assert.equal(await queue.locator('article').count(), 0);
    await queue.getByRole('button', { name: '重试' }).click();
    await queue.getByText('没有符合条件的举报').waitFor();

    assert.deepEqual(pageErrors, [], `后台页面运行错误：${JSON.stringify(pageErrors)}`);
    await recordEvidence('l88-admin-assign-close', {
      reportId: String(closed._id),
      status: closed.status,
      assignee: closed.assignee,
      actions: closed.timeline.map((e) => e.action),
    });
    await context.close();
  } catch (err) {
    let snapshot = null;
    if (page) {
      try {
        snapshot = await page.evaluate(() => ({
          url: location.href,
          dialogs: document.querySelectorAll('[role="dialog"]').length,
          modelBodies: document.querySelectorAll('.model-body').length,
          textareas: document.querySelectorAll('textarea').length,
          text: document.body.innerText.slice(0, 500),
        }));
      } catch {
        snapshot = null;
      }
    }
    await recordEvidence('l88-admin-flow-failed', {
      error: String((err && err.stack) || err),
      snapshot,
      reportResponses,
      directListStatus: directList ? directList.json.status : null,
      directListText: directList ? directList.text.slice(0, 400) : null,
    });
    throw err;
  } finally {
    await browser.close();
  }
});

test('L88 移动端 390×844 与 RTL（ar-SA）举报入口可达', async (t) => {
  const playwright = loadPlaywright();
  if (!playwright) return t.skip('未提供 Playwright，跳过真机移动端/RTL 验收');
  const browser = await launchChromium(playwright);
  try {
    const context = await browser.newContext({
      baseURL: stack.bases.frontend,
      viewport: { width: 390, height: 844 },
      locale: 'ar-SA',
    });
    await context.addInitScript(initScript, { token: seeded.userToken, userId: seeded.userId });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    await page.goto('/ar-SA/for-you', { waitUntil: 'domcontentloaded' });
    const trigger = page.getByRole('button', { name: /Report|举报|بلاغ/ }).first();
    await trigger.waitFor({ timeout: 30_000 });
    const box = await trigger.boundingBox();
    assert.ok(box, '举报入口应有布局盒');
    assert.ok(box.x >= 0 && box.x + box.width <= 391, `举报入口超出移动视口：${JSON.stringify(box)}`);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    assert.ok(overflow <= 1, `RTL 移动页存在横向溢出：${overflow}px`);

    await trigger.click();
    await page.getByRole('button', { name: REASONS[0] }).waitFor({ timeout: 15_000 });
    const dir = await page.evaluate(() => document.documentElement.getAttribute('dir'));
    const lang = await page.evaluate(() => document.documentElement.lang);
    assert.equal(dir, 'rtl', 'ar-SA 页面必须为 rtl');
    assert.equal(lang, 'ar-SA');
    assert.deepEqual(pageErrors, [], `移动端/RTL 页面错误：${JSON.stringify(pageErrors)}`);
    await recordEvidence('l88-mobile-rtl', {
      viewport: '390x844',
      lang,
      dir,
      horizontalOverflowPx: overflow,
      triggerBox: box,
    });
    await context.close();
  } catch (err) {
    await recordEvidence('l88-mobile-rtl-failed', { error: String(err && err.stack || err) });
    throw err;
  } finally {
    await browser.close();
  }
});

test('L88 真实身份归因 + 沙箱付费订单本人关联 + 客服入口一致', async (t) => {
  // ===== HTTP：沙箱付费订单归属本人且可在本人历史流水追溯 =====
  const plan = await adminFetch('POST', '/coinPlan/store', {
    body: { coin: 50, bonusCoin: 5, price: 9.99, offerPrice: 7.99, isActive: true },
  });
  assert.equal(plan.json.status, true, plan.text);
  const paid = await stack.client('POST', '/coinplan/processStripePayment', {
    token: seeded.userToken,
    body: { coinPlanId: plan.json.data._id, token: 'tok_test', currency: 'usd' },
  });
  assert.equal(paid.json.status, true, paid.text);
  const intentId = paid.json.data.paymentIntent.id;
  const order = await conn.collection('orders').findOne({ paymentIntentId: intentId });
  assert.ok(order, '沙箱支付应生成订单');
  assert.equal(String(order.user), String(seeded.userId), '订单必须归属下单本人');
  assert.equal(order.status, 'success');

  const history = await stack.client('GET', '/coinplan/historyOfUser?start=1&limit=10', {
    token: seeded.userToken,
  });
  assert.equal(history.status, 200, history.text);
  const historyRow = (history.json.data || []).find((row) => row.uniqueId === intentId);
  assert.ok(historyRow, '本人历史流水必须可追溯到该订单');
  await recordEvidence('l88-paid-order-owner', {
    orderUniqueId: intentId,
    ownerMatches: String(order.user) === String(seeded.userId),
    historyTraceable: true,
    currency: order.currencyCode,
  });

  const playwright = loadPlaywright();
  if (!playwright) return t.skip('未提供 Playwright，跳过真机归因与客服入口一致性');

  // ===== 浏览器：真实身份（非游客桶）归因事件经 HTTP 落库并归属本人 =====
  const browser = await launchChromium(playwright);
  try {
    const consent = JSON.stringify({
      version: CONSENT_VERSION,
      policyVersion: '',
      purposes: { necessary: true, analytics: true, ads: false },
      updatedAt: new Date().toISOString(),
      events: [],
    });
    const context = await browser.newContext({ baseURL: stack.bases.frontend });
    await context.addInitScript(initScript, {
      token: seeded.userToken,
      userId: seeded.userId,
      consent,
    });
    const page = await context.newPage();
    const seen = { payloads: [] };
    page.on('request', (req) => {
      if (req.url().includes('/api/client/attribution/event')) {
        try {
          seen.payloads.push(JSON.parse(req.postData() || '{}'));
        } catch {
          seen.payloads.push(null);
        }
      }
    });
    await page.goto('/?region=us&utm_source=e2e-l88&utm_medium=test&utm_campaign=l88');
    await page
      .waitForRequest((req) => req.url().includes('/api/client/attribution/event'), {
        timeout: 20_000,
      })
      .catch(() => null);
    await page.waitForTimeout(800);

    const payload = seen.payloads.find((p) => p && p.type === 'landing') || seen.payloads[0];
    assert.ok(payload, '授权地区必须实际发出 landing 归因请求');
    assert.deepEqual(
      Object.keys(payload).sort(),
      ['channel', 'eventId', 'type'],
      '载荷必须只有白名单字段'
    );
    assert.equal(payload.channel.source, 'e2e-l88');
    assert.ok(!Object.prototype.hasOwnProperty.call(payload, 'ts'), '客户端不得携带 ts');
    const stored = await conn.collection('attributionevents').findOne({ eventId: payload.eventId });
    assert.ok(stored, '归因事件必须实际落库');
    assert.equal(String(stored.userId), String(seeded.userId), '真实身份事件必须归属登录用户');

    // ===== 浏览器：商城与账户页客服入口一致（同一 Setting.contactEmail）=====
    const expectedHref = `mailto:${encodeURIComponent(SUPPORT_EMAIL)}`;
    const shopping = await context.newPage();
    await shopping.goto('/shopping', { waitUntil: 'domcontentloaded' });
    const shoppingLink = shopping.locator(`a[href^="mailto:"]`).first();
    await shoppingLink.waitFor({ timeout: 20_000 });
    const shoppingHref = await shoppingLink.getAttribute('href');
    assert.ok(shoppingHref.startsWith(expectedHref), `商城客服入口异常：${shoppingHref}`);
    const visibleEmail = await shoppingLink.textContent();
    assert.equal(visibleEmail.trim(), SUPPORT_EMAIL);

    const vip = await context.newPage();
    await vip.goto('/account/vip', { waitUntil: 'domcontentloaded' });
    const vipLink = vip.locator(`a[href^="mailto:"]`).first();
    await vipLink.waitFor({ timeout: 20_000 });
    const vipHref = await vipLink.getAttribute('href');
    assert.equal(vipHref, shoppingHref, '账户页与商城客服入口必须一致');
    await recordEvidence('l88-attribution-and-support', {
      attributionEventId: payload.eventId,
      attributionUserId: String(stored.userId),
      supportEmail: SUPPORT_EMAIL,
      shoppingHref: shoppingHref.replace(encodeURIComponent(SUPPORT_EMAIL), '<redacted>'),
      vipHrefEqualsShopping: vipHref === shoppingHref,
    });
    await context.close();
  } catch (err) {
    await recordEvidence('l88-attribution-support-failed', {
      error: String(err && err.stack || err),
    });
    throw err;
  } finally {
    await browser.close();
  }
});

test('昵称持久化、501 条跨页导出、取消注销和注销后按回执查询', async () => {
  const email = 'receipt-' + Date.now() + '@example.test';
  const registered = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: '测试账号', email, password: PASSWORD, intent: 'register' },
  });
  assert.equal(registered.json.status, true);
  const { user, token } = registered.json.data;
  assert.equal(user.email, email);
  const ObjectId = requireFromApi('mongoose').Types.ObjectId;
  await conn.collection('searchhistories').insertMany(Array.from({ length: 501 }, (_, i) => ({
    user: new ObjectId(user._id), keyword: 'keyword-' + i, createdAt: new Date(),
  })));
  const browser = await launchChromium(loadPlaywright());
  try {
    const page = await browser.newPage({
      baseURL: stack.bases.frontend, locale: 'zh-CN', viewport: { width: 360, height: 844 },
    });
    page.setDefaultTimeout(10000);
    const main = page.locator('.viewer-body');
    const button = (name) => main.getByRole('button', { name, exact: true });
    await page.goto('/zh-CN/account/profile');
    await page.evaluate(({ user, token }) => {
      localStorage.setItem('user', JSON.stringify(user));
      localStorage.setItem('user_token', token);
      localStorage.setItem('userId', user._id);
    }, { user, token });
    await page.reload();
    await button('编辑昵称').click();
    await main.locator('input[name=nickname]').fill('新昵称');
    await button('保存').click();
    await main.getByRole('heading', { name: '新昵称' }).waitFor();
    await main.locator('a[href$="/account/settings"]').click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      main.getByRole('button', { name: /导出我的数据/ }).click(),
    ]);
    const content = fs.readFileSync(await download.path(), 'utf8');
    await download.delete();
    const snapshot = JSON.parse(content);
    assert.equal(snapshot.profile.name, '新昵称');
    assert.equal(new Set(snapshot.searchHistory.map((r) => r.keyword)).size, 501);
    assert.ok(!content.includes(token) && !content.includes(PASSWORD));
    await main.locator('a[href$="/account/delete"]').click();
    await button('删除账户').click();
    await page.keyboard.press('Escape');
    await main.locator('dialog').waitFor({ state: 'hidden' });
    assert.equal(await conn.collection('users').countDocuments({ email }), 1);
    await button('删除账户').click();
    await button('永久删除').click();
    await main.getByText(/删除已完成/).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('user_token')), null);
    const id = await main.locator('input').first().inputValue();
    assert.ok(id);
    await page.reload();
    await main.locator('input').first().fill(id);
    await main.locator('input').last().fill(email);
    await button('查询进度').click();
    await main.getByText(/删除已完成/).waitFor();
    assert.ok(!page.url().includes(id));
  } finally {
    await browser.close();
  }
});

test('后台预览、发布与下架专题，下载开关与 H5 配置同步', async () => {
  const browser = await launchChromium(loadPlaywright());
  const slug = 'journal-' + Date.now();
  try {
    const page = await browser.newPage({ baseURL: stack.bases.admin, viewport: { width: 360, height: 820 } });
    const reader = await browser.newPage({ baseURL: stack.bases.frontend, viewport: { width: 320, height: 740 } });
    page.setDefaultTimeout(10000);
    reader.setDefaultTimeout(10000);
    await page.goto('/login');
    await page.locator('#loginEmail').fill(seeded.adminEmail);
    await page.getByLabel('密码', { exact: true }).fill(PASSWORD);
    await page.getByLabel('密码', { exact: true }).press('Enter');
    await page.waitForURL('**/dashboard');
    await page.goto('/setting?tab=content');
    const form = page.locator('.cms-manage');
    const row = form.locator('.cms-entry').filter({ hasText: slug });
    const action = (name) => form.getByRole('button', { name, exact: true });
    await form.locator('header button').first().click();
    await form.locator('.cms-info select').first().selectOption('fandom-');
    await form.locator('[name=slug]').fill(slug);
    await form.locator('[name=title]').fill('幕后故事');
    await form.locator('textarea').fill('<p>阅读幕后故事</p>');
    await action('生成预览').click();
    await form.frameLocator('iframe').getByText('阅读幕后故事').waitFor();
    await action('存为草稿').click();
    await row.waitFor();
    await reader.goto('/zh-CN/fandom/' + slug);
    await reader.locator('.reader-notice').waitFor();
    const change = async (status, label) => {
      await row.getByRole('button').click();
      await form.locator('[name=status]').selectOption(status);
      page.once('dialog', (dialog) => dialog.accept());
      await action(label).click();
      await row.waitFor();
      await reader.reload();
    };
    await change('on', '保存并发布');
    await reader.locator('article').getByText('阅读幕后故事').waitFor();
    const direct = await browser.newPage({ baseURL: stack.bases.frontend, locale: 'en-US' });
    const errors = [];
    direct.on('pageerror', (err) => errors.push(err.message));
    await direct.goto('/fandom/' + slug, { waitUntil: 'networkidle' });
    await direct.waitForURL('**/en-US/fandom/' + slug);
    assert.deepEqual(errors, []);
    await direct.close();
    const gap = await reader.evaluate(() => document.querySelector('.reader-page nav a').getBoundingClientRect().top
      - document.getElementById('site-header').getBoundingClientRect().bottom);
    assert.ok(gap >= 0);
    await change('off', '保存并下架');
    await reader.locator('.reader-notice').waitFor();
    await page.locator('.cfg-nav select').selectOption('channels');
    const storeUrl = 'https://apps.apple.com/app/id123';
    await page.locator('[name=appStoreUrl]').fill(storeUrl);
    await page.getByRole('button', { name: '保存更改', exact: true }).click();
    await page.getByText('已保存并重新读取').waitFor();
    await reader.goto('/zh-CN/mobile');
    await reader.getByText(/应用暂未开放/).waitFor();
    const toggle = page.locator('[name="featureFlags.nativeApps"]');
    const switchApp = async () => {
      page.once('dialog', (dialog) => dialog.accept());
      await toggle.click();
      await page.getByRole('status').filter({ hasText: '已保存并重新读取' }).waitFor();
      await toggle.waitFor();
      await reader.reload();
    };
    await switchApp();
    const storeLinks = reader.locator('.mobile-stores a');
    await storeLinks.first().waitFor();
    assert.equal(await storeLinks.count(), 1);
    assert.equal(await storeLinks.first().getAttribute('href'), storeUrl);
    await switchApp();
    await reader.getByText(/应用暂未开放/).waitFor();
    assert.equal(await storeLinks.count(), 0);
  } finally {
    await browser.close();
  }
});
