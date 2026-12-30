'use strict';

/**
 * L53 运营端到端矩阵（V53）。
 *
 * 覆盖：三应用启动、账户与权限、支付沙箱与 webhook 幂等、私有媒体授权与
 * Range、字幕录入分发与回退、语言/货币页面合约、后台内容操作幂等与既有数据。
 *
 * 隔离环境：库 lumedrama_e2e_demo_l53_ops，端口 18161/18162/18163；
 * 仅合成账号/合成素材，不触碰真实支付、生产库或默认端口。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { boot, KEYS, PROFILES, requireFromApi } = require('./harness.cjs');

const STACK = PROFILES.operations;
let stack = null;
let adminToken = null;

const PASSWORD = 'L53-Strong-Passw0rd!';
const SUFFIX = Date.now().toString(36);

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

// 空库首启：优先登录（可重跑），失败则创建唯一管理员
async function ensureAdmin() {
  const email = `admin-${SUFFIX}@example.test`;
  const login = await stack.admin('POST', '/admin/login', {
    body: { email, password: PASSWORD },
  });
  if (login.json.status === true && login.json.token) return login.json.token;
  const created = await stack.admin('POST', '/admin/create', {
    body: { name: 'E2E Admin', email, password: PASSWORD },
  });
  assert.equal(created.status, 200, `创建管理员失败：${created.text}`);
  assert.equal(created.json.status, true, created.text);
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

const USD_CURRENCY = {
  name: 'US Dollar',
  symbol: '$',
  countryCode: 'USA',
  currencyCode: 'USD',
  isDefault: true,
};

async function ensureSetting(extra = {}) {
  const switched = await adminFetch('PUT', '/setting/handleSwitch', {
    body: { type: 'stripeSwitch', value: true },
  });
  assert.equal(switched.json.status, true, `开启沙箱支付失败：${switched.text}`);
  const patched = await adminFetch('PUT', '/setting/updateSetting', {
    body: { currency: USD_CURRENCY, ...extra },
  });
  assert.equal(patched.json.status, true, `更新设置失败：${patched.text}`);
  return patched.json.data;
}

function mp4Sample(tag = '') {
  const ftypBody = Buffer.concat([
    Buffer.from('ftyp', 'latin1'),
    Buffer.from('isom', 'latin1'),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from('isomiso2', 'latin1'),
  ]);
  const ftyp = Buffer.concat([Buffer.from([0, 0, 0, ftypBody.length + 4]), ftypBody]);
  const mdatBody = Buffer.from(`l53-e2e-video-sample-${tag}`);
  const mdat = Buffer.concat([Buffer.from([0, 0, 0, mdatBody.length + 4]), mdatBody]);
  return Buffer.concat([ftyp, mdat]);
}

async function uploadFile(filename, contentType, bytes) {
  const form = new FormData();
  form.append('folderStructure', 'LumeDrama/e2e/l53');
  form.append('keyName', filename);
  form.append('content', new Blob([bytes], { type: contentType }), filename);
  return adminFetch('POST', '/file/upload-file', { body: form });
}

test.before(async () => {
  stack = await boot('operations');
  adminToken = await ensureAdmin();
  // 空库首启：后台读取设置会自动创建默认站点，再固化沙箱支付开关
  const seeded = await adminFetch('GET', '/setting/fetchSettingByAdmin');
  assert.equal(seeded.json.status, true, seeded.text);
  await ensureSetting();
});

test.after(async () => {
  try {
    const mongoose = requireFromApi('mongoose');
    await Promise.all(
      Object.values(mongoose.connections).map((conn) => conn.close(true))
    );
  } finally {
    if (stack) await stack.stop();
  }
});

test('三应用启动：健康检查与前后台页面外壳', async () => {
  const health = await stack.client('GET', '/setting/retrieveSettingsForUser');
  assert.equal(health.status, 200, health.text);
  assert.equal(health.json.status, true, health.text);

  const home = await stack.request('frontend', 'GET', '/en-US/');
  assert.equal(home.status, 200, home.text.slice(0, 200));
  assert.match(home.text, /<html[^>]+lang="en-US"/i);
  assert.match(home.text, /dir="ltr"/i);

  const adminLogin = await stack.request('admin', 'GET', '/login');
  assert.equal(adminLogin.status, 200, adminLogin.text.slice(0, 200));
  assert.match(adminLogin.text, /<html/i);
  const noIndex = /<meta name="robots" content="noindex,nofollow"/i;
  assert.match(adminLogin.text, noIndex);
  assert.match(home.text, noIndex);
  assert.match(home.text, /<title[^>]*>LumeDrama<\/title>/);
  assert.equal((home.text.match(/hreflang=/gi) || []).length, 23);
  for (const path of ['/en-US/account/settings', '/en-US/watch', '/en-US/messages']) {
    const response = await stack.request('frontend', 'GET', path);
    assert.equal(response.status, 200);
    assert.match(response.text, noIndex);
    assert.match(response.text, /<title[^>]*>[^<]+ · LumeDrama<\/title>/);
  }
});

test('账户与会话权限矩阵', async () => {
  const email = `user-${SUFFIX}@example.test`;
  const register = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'E2E User', email, password: PASSWORD },
  });
  assert.equal(register.status, 200, register.text);
  assert.equal(register.json.status, true, register.text);
  const token = register.json.data.token;
  const userId = register.json.data.user._id;
  assert.ok(token && userId, '注册响应缺少 token/userId');

  const profile = await stack.client('GET', '/user/fetchProfile', { token });
  assert.equal(profile.status, 200, profile.text);
  assert.equal(profile.json.data.email, email);

  // 前台客户端 key 不得访问后台接口
  const forbidden = await stack.request('api', 'GET', '/api/admin/setting/fetchSettingByAdmin', {
    key: KEYS.CLIENT_KEY,
  });
  assert.equal(forbidden.status, 401, `客户端 key 访问后台应 401：${forbidden.text}`);
  assert.equal(forbidden.json.code, 'UNAUTHORIZED', forbidden.text);

  const adminProfile = await adminFetch('GET', '/admin/getProfile');
  assert.equal(adminProfile.status, 200, adminProfile.text);
  assert.equal(adminProfile.json.status, true, adminProfile.text);

  // 错误客户端 key
  const badKey = await stack.request('api', 'GET', '/api/client/user/fetchProfile', {
    key: 'wrong-client-key',
    token,
  });
  assert.equal(badKey.status, 401, badKey.text);
  assert.equal(badKey.json.code, 'INVALID_KEY', badKey.text);

  // 登出撤销会话
  const logout = await stack.client('POST', '/user/logout', { token });
  assert.equal(logout.json.status, true, logout.text);
  const afterLogout = await stack.client('GET', '/user/fetchProfile', { token });
  assert.equal(afterLogout.status, 401, `旧 token 应失效：${afterLogout.text}`);
});

test('支付沙箱与 webhook 重放幂等履约', async () => {
  await ensureSetting();

  const plan = await adminFetch('POST', '/coinPlan/store', {
    body: { coin: 100, bonusCoin: 10, price: 9.99, offerPrice: 7.99, isActive: true },
  });
  assert.equal(plan.json.status, true, plan.text);
  const planId = plan.json.data._id;

  const email = `buyer-${SUFFIX}@example.test`;
  const register = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'E2E Buyer', email, password: PASSWORD },
  });
  const token = register.json.data.token;
  const coinsBefore = register.json.data.user.coins;

  const paid = await stack.client('POST', '/coinplan/processStripePayment', {
    token,
    body: { coinPlanId: planId, token: 'tok_test', currency: 'usd' },
  });
  assert.equal(paid.status, 200, paid.text);
  assert.equal(paid.json.status, true, paid.text);
  const orderId = paid.json.data.orderId;
  const intentId = paid.json.data.paymentIntent.id;
  const profileAfterPay = await stack.client('GET', '/user/fetchProfile', { token });
  assert.equal(
    profileAfterPay.json.data.coins,
    coinsBefore + 100 + 10,
    '沙箱支付未按套餐面额入账'
  );

  // webhook 重放两次：订单已履约，必须 duplicate 且不重复入账
  const event = {
    id: `evt_l53_${SUFFIX}`,
    type: 'payment_intent.succeeded',
    data: {
      object: {
        id: intentId,
        amount: 799,
        currency: 'usd',
        metadata: { orderId },
      },
    },
  };
  // 首次投递命中已履约订单：事件被受理但结果标记 duplicate
  const first = await stack.webhook(event);
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.result.duplicate, true, first.text);
  // 二次重放：事件已被认领，直接返回 duplicate，不再触碰账本
  const second = await stack.webhook(event);
  assert.equal(second.status, 200, second.text);
  assert.equal(second.json.duplicate, true, second.text);

  const profileFinal = await stack.client('GET', '/user/fetchProfile', { token });
  assert.equal(
    profileFinal.json.data.coins,
    coinsBefore + 110,
    'webhook 重放造成重复入账'
  );

  const mongoose = await db();
  const Order = requireFromApi('./models/Order');
  const orders = await Order.find({ paymentIntentId: intentId });
  assert.equal(orders.length, 1, '同一支付意图产生多笔订单');
  void mongoose;
});

test('私有媒体：授权 Range 读取与越权拒绝', async () => {
  const movie = await adminFetch('POST', '/movieSeries/store', {
    body: { name: `E2E Media ${SUFFIX}`, type: 2, isActive: true },
  });
  assert.equal(movie.json.status, true, movie.text);
  const movieId = movie.json.data._id;

  // 免费集（第 1 集）与付费墙后内容（第 9 集）
  const freeUpload = await uploadFile(
    `e2e-free-${SUFFIX}.mp4`,
    'video/mp4',
    mp4Sample('free')
  );
  assert.equal(freeUpload.json.status, true, freeUpload.text);
  const lockedUpload = await uploadFile(
    `e2e-locked-${SUFFIX}.mp4`,
    'video/mp4',
    mp4Sample('locked')
  );
  assert.equal(lockedUpload.json.status, true, lockedUpload.text);

  const freeEpisode = await adminFetch('POST', '/shortVideo/store', {
    body: {
      movieSeriesId: movieId,
      episodeNumber: 1,
      videoUrl: freeUpload.json.url,
      videoImage: '',
      subtitles: [],
    },
  });
  assert.equal(freeEpisode.json.status, true, freeEpisode.text);
  const lockedEpisode = await adminFetch('POST', '/shortVideo/store', {
    body: {
      movieSeriesId: movieId,
      episodeNumber: 9,
      videoUrl: lockedUpload.json.url,
      videoImage: '',
      subtitles: [],
    },
  });
  assert.equal(lockedEpisode.json.status, true, lockedEpisode.text);

  const register = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'Media Viewer', email: `media-${SUFFIX}@example.test`, password: PASSWORD },
  });
  const token = register.json.data.token;

  // 免费集：可换取凭证并按 Range 读取
  const credential = await stack.client('GET', `/media/token?path=${encodeURIComponent(freeUpload.json.url)}`, {
    token,
  });
  assert.equal(credential.status, 200, credential.text);
  assert.equal(credential.json.status, true, credential.text);
  const streamUrl = credential.json.data.url;
  assert.match(streamUrl, /\/api\/client\/media\/stream\?token=/);

  const range = await stack.request('api', 'GET', streamUrl, {
    headers: { Range: 'bytes=0-9' },
  });
  assert.equal(range.status, 206, `Range 应返回 206：${range.status} ${range.text}`);
  assert.equal(range.text.length, 10, 'Range 只返回请求的 10 字节');
  assert.match(range.text, /ftyp/);

  // 直链私有视频被拒（免费样片也仅允许匿名直读，这里断言受限内容拒绝）
  const directLocked = await stack.request('api', 'GET', lockedUpload.json.url);
  assert.equal(directLocked.status, 403, `受限视频直链应 403：${directLocked.status}`);

  // 受限内容即使登录也不得换凭证
  const deniedCredential = await stack.client(
    'GET',
    `/media/token?path=${encodeURIComponent(lockedUpload.json.url)}`,
    { token }
  );
  assert.equal(deniedCredential.status, 403, `受限内容换凭证应 403：${deniedCredential.text}`);

  // 伪造凭证流读取被拒
  const forged = await stack.request(
    'api',
    'GET',
    `/api/client/media/stream?token=forged&path=${encodeURIComponent(freeUpload.json.url)}`
  );
  assert.equal(forged.status, 401, forged.text);
});

test('字幕录入分发与缺失回退', async () => {
  const vtt = await uploadFile(
    `e2e-${SUFFIX}.vtt`,
    'text/vtt',
    Buffer.from('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello\n', 'utf8')
  );
  assert.equal(vtt.json.status, true, vtt.text);

  const seriesWith = await adminFetch('POST', '/movieSeries/store', {
    body: { name: `E2E Subs ${SUFFIX}`, type: 2, isActive: true },
  });
  await adminFetch('POST', '/shortVideo/store', {
    body: {
      movieSeriesId: seriesWith.json.data._id,
      episodeNumber: 1,
      videoUrl: '',
      videoImage: '',
      subtitles: [
        { language: 'en', url: vtt.json.url, label: 'English', status: 'done', sortOrder: 1 },
      ],
    },
  });

  const seriesWithout = await adminFetch('POST', '/movieSeries/store', {
    body: { name: `E2E NoSubs ${SUFFIX}`, type: 2, isActive: true },
  });
  await adminFetch('POST', '/shortVideo/store', {
    body: {
      movieSeriesId: seriesWithout.json.data._id,
      episodeNumber: 1,
      videoUrl: '',
      videoImage: '',
      subtitles: [],
    },
  });

  const register = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'Subs Viewer', email: `subs-${SUFFIX}@example.test`, password: PASSWORD },
  });
  const userId = register.json.data.user._id;

  const token = register.json.data.token;
  assert.ok(token, '字幕观众登录失败');
  for (const options of [{}, { token }]) {
    const grouped = await stack.client(
      'GET',
      `/shortVideo/getVideosGroupedByMovieSeries?userId=${userId}&start=1&limit=20`,
      options
    );
    assert.equal(grouped.status, 200, grouped.text);
    assert.equal(grouped.json.status, true, grouped.text);
    const withSubs = grouped.json.data.find((item) => item._id === seriesWith.json.data._id);
    const withoutSubs = grouped.json.data.find((item) => item._id === seriesWithout.json.data._id);
    assert.ok(withSubs && withSubs.videos, '缺少带字幕分组');
    assert.equal(withSubs.videos.subtitles[0].language, 'en', '字幕轨道未分发');
    assert.ok(withoutSubs && withoutSubs.videos, '缺少无字幕分组');
    assert.deepEqual(withoutSubs.videos.subtitles || [], [], '无字幕不应出现轨道');
  }

  // 公共字幕直读
  const publicVtt = await stack.request('api', 'GET', vtt.json.url);
  assert.equal(publicVtt.status, 200, publicVtt.text);
  assert.match(publicVtt.text, /WEBVTT/);
});

test('语言与货币页面合约', async () => {
  const en = await stack.request('frontend', 'GET', '/en-US/account/vip');
  assert.equal(en.status, 200, en.text.slice(0, 120));
  assert.match(en.text, /lang="en-US"/i);
  assert.match(en.text, /dir="ltr"/i);

  const zh = await stack.request('frontend', 'GET', '/zh-CN/account/vip');
  assert.equal(zh.status, 200, zh.text.slice(0, 120));
  assert.match(zh.text, /lang="zh-CN"/i);
  assert.match(zh.text, /dir="ltr"/i);

  const ar = await stack.request('frontend', 'GET', '/ar-SA/account/vip');
  assert.equal(ar.status, 200, ar.text.slice(0, 120));
  assert.match(ar.text, /lang="ar-SA"/i);
  assert.match(ar.text, /dir="rtl"/i);

  const setting = await stack.client('GET', '/setting/retrieveSettingsForUser');
  assert.equal(setting.json.setting.currency.currencyCode, 'USD', '站点币种不一致');
  assert.equal(setting.json.setting.payments.stripe.enabled, true, '沙箱支付未启用');
});

test('后台分类显式开关幂等，拒绝无效参数和已删除记录', async () => {
  const category = await adminFetch('POST', '/category/store', {
    body: { name: `E2E Cat ${SUFFIX}` },
  });
  assert.equal(category.json.status, true, category.text);
  const categoryId = category.json.data._id;

  const updated = await adminFetch('PUT', `/category/update/${categoryId}`, {
    body: { name: `E2E Cat Updated ${SUFFIX}` },
  });
  assert.equal(updated.json.data.name, `E2E Cat Updated ${SUFFIX}`, updated.text);

  const toggle1 = await adminFetch('PUT', `/category/modifyActiveState?categoryId=${categoryId}`);
  assert.equal(toggle1.json.data.isActive, false, toggle1.text);
  const toggle2 = await adminFetch('PUT', `/category/modifyActiveState?categoryId=${categoryId}`);
  assert.equal(toggle2.json.data.isActive, true, '两次切换应回到初始状态');

  const path = `/category/modifyActiveState/${categoryId}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const off = await adminFetch('PUT', path, { body: { isActive: false } });
    assert.equal(off.json.data.isActive, false, off.text);
  }
  for (const body of [{}, { isActive: 'true' }]) {
    const invalid = await adminFetch('PUT', path, { body });
    assert.equal(invalid.status, 400, invalid.text);
    assert.equal(invalid.json.status, false);
  }
  const saved = await adminFetch('GET', `/category/getById/${categoryId}`);
  assert.equal(saved.json.data.isActive, false, '无效请求不得改写已保存的状态');
  const badId = await adminFetch('PUT', '/category/modifyActiveState/invalid', { body: { isActive: true } });
  assert.equal(badId.status, 400, badId.text);
  const removed = await adminFetch('DELETE', `/category/deleteCategory?categoryId=${categoryId}`);
  assert.equal(removed.json.status, true, removed.text);
  const missing = await adminFetch('PUT', path, { body: { isActive: true } });
  assert.equal(missing.status, 404, missing.text);
  assert.equal(missing.json.status, false);
});

test('既有未知币种数据', async () => {
  // 既有未知币种订单 + 无快照流水：不得被归为 USD
  await db();
  const PaymentHistory = requireFromApi('./models/PaymentHistory');
  const Order = requireFromApi('./models/Order');
  const login = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'Legacy Buyer', email: `legacy-${SUFFIX}@example.test`, password: PASSWORD },
  });
  assert.equal(login.json.status, true, login.text);
  const user = login.json.data.user;

  const legacyOrder = await Order.create({
    user: user._id,
    productType: 'coin',
    productId: 'legacy-plan',
    currencyCode: 'XYZ',
    amountMinor: 0,
    offerAmountMinor: 0,
    status: 'success',
    uniqueId: `LEGACY-${SUFFIX}`,
    currencyProven: false,
    provenance: { currencyProven: false, source: 'legacy-payment-history' },
  });
  await PaymentHistory.create({
    user: user._id,
    planType: 'coin',
    price: 5,
    offerPrice: 5,
    coin: 50,
    uniqueId: legacyOrder.uniqueId,
    date: '2026-01-01',
    status: 'success',
  });
  await PaymentHistory.create({
    user: user._id,
    planType: 'coin',
    price: 1,
    offerPrice: 1,
    coin: 10,
    uniqueId: '',
    date: '2026-01-02',
    status: 'success',
  });

  const history = await stack.client('GET', '/history/fetchCoinplanHistoryOfUser?start=1&limit=10', {
    token: login.json.data.token,
  });
  assert.equal(history.status, 200, history.text);
  const rows = history.json.data;
  const legacyRow = rows.find((row) => row.uniqueId === legacyOrder.uniqueId);
  const fallbackRow = rows.find((row) => !row.uniqueId);
  assert.ok(legacyRow && fallbackRow, '历史流水缺少目标行');
  assert.equal(legacyRow.displayCurrency.code, 'XYZ', '订单快照币种丢失');
  assert.equal(legacyRow.displayCurrency.proven, false, '未证明币种被标记为已证明');
  assert.equal(fallbackRow.displayCurrency.code, 'USD', '回退币种应为站点币种');
  assert.equal(fallbackRow.displayCurrency.proven, false, '无快照记录应标记未证明');
});
