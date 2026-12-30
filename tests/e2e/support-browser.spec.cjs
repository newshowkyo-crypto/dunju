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


async function episodeAccessFlow(page, { seriesId, userId }) {
  const zh = require('../../frontend/lib/i18nData.json').zh;
  const requests = [];
  let statuses = ['region_blocked', 'unpublished', 'takedown', 'locked'];
  let allowPurchase = false;
  await page.addInitScript((key) => localStorage.setItem(key, 'true'), `LumeDrama_auto_unlock_${userId}_${seriesId}`);
  await page.route(/loadMovieSeriesVideosForUser/, (route) => route.fulfill({ json: {
    status: true, userInfo: { coin: 100, isVip: false },
    data: { _id: seriesId, movieSeriesName: '测试剧', vipUnlock: statuses[0] === 'vip_required',
      videos: statuses.map((playbackStatus, i) => ({
        _id: String(i + 1).padStart(24, '0'), episodeNumber: i + 1, playbackStatus,
        isLocked: playbackStatus !== 'unlocked', coin: 10, videoUrl: playbackStatus === 'unlocked' ? '/fixture.mp4' : '',
      })) },
  } }));
  await page.route(/deductCoinForVideoView|viewAdToUnlockVideo/, (route) => {
    requests.push(route.request().postDataJSON().shortVideoId);
    if (allowPurchase && route.request().url().includes('deductCoinForVideoView')) {
      statuses[3] = 'unlocked';
      return route.fulfill({ json: { status: true, userCoin: 90, data: { newlyUnlocked: true } } });
    }
    return route.fulfill({ json: { status: false } });
  });
  const open = () => page.goto('/zh-CN/episodes/episode-1-' + seriesId, { waitUntil: 'networkidle' });
  await open();
  const lock = page.locator('.ep-lock');
  const select = async (n) => {
    const chips = page.locator('.ep-strip button[aria-label]:visible, .episode-chip:visible');
    await chips.nth(n - 1).click();
    await page.waitForURL(new RegExp('/episode-' + n + '-'));
  };
  for (const n of [1, 2, 3]) {
    if (n > 1) await select(n);
    assert.equal(await lock.locator('button').count(), 0, '不可播放集不提供购买入口');
    assert.ok((await lock.innerText()).includes(zh.playback.unavailable));
    assert.equal(await page.locator('#unlock-title').count(), 0);
    assert.deepEqual(requests, []);
  }
  await select(4);
  assert.deepEqual(requests, [String(4).padStart(24, '0')], '已启用自动解锁时只对普通付费集扣币');
  assert.equal(await lock.locator('button').innerText(), zh.episode.unlockNow);
  allowPurchase = true;
  await page.locator('.ep-strip [aria-current="step"]:visible, .episode-chip-active:visible').click();
  await lock.waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(requests, Array(2).fill(String(4).padStart(24, '0')), '重选当前集只再请求一次，成功后立即解除付费墙');

  statuses = ['unlocked', 'locked'];
  await open();
  let finishPurchase;
  const pendingPurchase = new Promise((resolve) => { finishPurchase = resolve; });
  await page.route(/deductCoinForVideoView/, async (route) => {
    requests.push(route.request().postDataJSON().shortVideoId);
    await pendingPurchase;
    statuses[1] = 'unlocked';
    return route.fulfill({ json: { status: true, userCoin: 80, data: { newlyUnlocked: true } } });
  }, { times: 1 });
  await page.route(/likeOrDislikeOfVideo/, (route) => route.fulfill({ json: { status: true } }));
  try {
    await Promise.all([
      page.waitForRequest(/deductCoinForVideoView/),
      page.locator('.ep-strip button[aria-label]:visible, .episode-chip:visible').nth(1).click(),
    ]);
    const [refresh] = await Promise.all([
      page.waitForResponse(/loadMovieSeriesVideosForUser/),
      page.getByRole('button', { name: zh.episode.like, exact: true }).first().click(),
    ]);
    await refresh.finished();
  } finally {
    finishPurchase();
  }
  await page.waitForURL(/\/episode-2-/, { timeout: 5000 });
  await lock.waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(requests.slice(2), [String(2).padStart(24, '0')], '点赞刷新不取消或重复自动解锁');

  statuses = ['vip_required'];
  await page.route(/\/user\/fetchProfile/, (route) => route.fulfill({ json: {
    status: true, data: { _id: userId, isVip: true, coins: 100 },
  } }));
  await open();
  assert.equal(await lock.locator('button').innerText(), zh.episode.vipRequiredCta, '许可结果优先于旧的会员状态');

  // A 的自动解锁仍在途时切换到 B，旧响应不能驱动 B 切集或显示解锁错误。
  statuses = ['region_blocked', 'locked'];
  await open();
  const originalUrl = page.url();
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(/deductCoinForVideoView/, async (route) => {
    await held;
    return route.fulfill({ json: { status: true, userCoin: 90, data: { newlyUnlocked: true } } });
  });
  await Promise.all([
    page.waitForRequest(/deductCoinForVideoView/),
    page.locator('.ep-strip button[aria-label]:visible, .episode-chip:visible').nth(1).click(),
  ]);
  const other = '290000000000000000000088';
  // B 使用合成会话，片单与清晰度请求也要使用夹具，避免真实鉴权失败把 B 退回访客状态。
  await page.route(/getAllVideosAddedToMyListByUser/, (route) => route.fulfill({ json: { status: true, data: [] } }));
  await page.route('**/api/client/media/renditions**', (route) => route.fulfill({
    json: { status: true, data: { renditions: [] } },
  }));
  await page.route(/\/user\/fetchProfile/, (route) => route.fulfill({ json: {
    status: true, data: { _id: other, coins: 25 },
  } }));
  const switched = page.waitForResponse((res) => res.url().includes('loadMovieSeriesVideosForUser') &&
    res.request().headers().authorization === 'Bearer session-b');
  await page.evaluate((id) => {
    localStorage.setItem('user_token', 'session-b');
    localStorage.setItem('userId', id);
    localStorage.setItem('user', JSON.stringify({ _id: id, coins: 25 }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'user_token' }));
  }, other);
  await switched;
  const response = page.waitForResponse(/deductCoinForVideoView/);
  release();
  await (await response).finished();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForLoadState('networkidle');
  assert.equal(await page.evaluate(() => localStorage.getItem('user_token')), 'session-b', '切换后的账号必须保持登录');
  assert.equal(page.url(), originalUrl, '切换账号后保留当前集');
  assert.equal(await page.getByText(zh.episode.unlockFailed, { exact: true }).count(), 0);
}

test('播放页只对可付费的锁集展示解锁入口和触发自动扣币', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    for (const width of [390, 1366]) {
      const page = await browser.newPage({ baseURL: stack.bases.frontend, locale: 'zh-CN', viewport: { width, height: 844 } });
      await page.addInitScript(initScript, { token: seeded.userToken, userId: seeded.userId });
      await episodeAccessFlow(page, seeded);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

async function collectionNavigationFlow(page, { seriesId }, delayedRead = false) {
  const movie = { _id: seriesId, name: '跨页收藏测试剧' };
  let releaseWrite;
  let releaseRead;
  const write = new Promise((resolve) => { releaseWrite = resolve; });
  const read = new Promise((resolve) => { releaseRead = resolve; });
  let saving = false;
  let saved = false;
  let reads = 0;
  await page.route(/getContentBySearch/, (route) => route.fulfill({
    json: { status: true, searchData: [movie], total: 1 },
  }));
  await page.route(/getAllVideosAddedToMyListByUser/, async (route) => {
    const data = saved ? [movie] : [];
    if (saving && ++reads === 1 && delayedRead) await read;
    await route.fulfill({ json: { status: true, data } });
  });
  await page.route(/videoAddedToMyListByUser/, async (route) => {
    saving = true;
    await write;
    saved = route.request().postDataJSON().inList;
    await route.fulfill({ json: { status: true, data: { inList: saved } } });
  });
  try {
    await page.goto('/zh-CN/search?keyword=collection', { waitUntil: 'networkidle' });
    const sent = page.waitForRequest(/videoAddedToMyListByUser/);
    await page.locator('.search-page-results .film-save').first().click();
    await sent;
    const loading = page.waitForRequest(/getAllVideosAddedToMyListByUser/);
    await page.locator('a[href$="/my-list"]:visible').first().click();
    await loading;
    if (!delayedRead) await page.locator('.library-page .catalog-empty h2').waitFor();
    releaseWrite();
    const title = page.locator('.library-grid h2');
    await title.waitFor({ timeout: 5000 });
    releaseRead();
    await page.waitForLoadState('networkidle');
    assert.equal(await title.innerText(), movie.name);
    assert.equal(reads, 2, '切页后仅补读一次，过期的列表不能覆盖已完成的收藏');
  } finally {
    releaseWrite();
    releaseRead();
  }
}

test('收藏未完成时切换到我的列表，旧列表先到或后到都能显示新收藏', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    for (const delayed of [false, true]) {
      const page = await browser.newPage({ baseURL: stack.bases.frontend, locale: 'zh-CN', viewport: { width: 1366, height: 844 } });
      await page.addInitScript(initScript, { token: seeded.userToken, userId: seeded.userId });
      await collectionNavigationFlow(page, seeded, delayed);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

async function historyResumeFlow(page, { seriesId, userId, videoId }) {
  const zh = require('../../frontend/lib/i18nData.json').zh;
  const key = 'LumeDrama_resume:' + userId;
  const historyKey = 'LumeDrama_watch_history:' + userId;
  const movedId = '290000000000000000000034';
  const otherSeries = '290000000000000000000035';
  const deletedId = '290000000000000000000036';
  const stale = {
    _id: seriesId, name: '测试剧', currentEpisode: 3, videoId: movedId,
    movieSeries: { _id: seriesId, name: '测试剧' }, watchedAt: '2026-12-11T10:02:00Z',
  };
  await page.addInitScript(({ historyKey, stale }) => {
    if (location.pathname.endsWith('/genres')) localStorage.setItem(historyKey, JSON.stringify([stale]));
  }, { historyKey, stale });
  const resume = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '[]'), key);
  let seconds = 18;
  await page.route(/movieSeries\/fetchMediaCollection.*userId=/, (route) => route.fulfill({ json: {
    status: true, removedVideoIds: [deletedId], videos: [{
      _id: otherSeries, name: '新归属剧', currentEpisode: 2, videoId: movedId,
      currentWatchTime: 4, watchedAt: '2026-12-11T10:03:00Z',
    }, {
      _id: seriesId, name: '测试剧', currentEpisode: 1, videoId,
      currentWatchTime: seconds, watchedAt: '2026-12-11T10:01:00Z',
    }],
  } }));
  await page.goto('/zh-CN/genres', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: zh.navigation.history, exact: true }).click();
  const quick = page.locator('#quick-library .quick-title');
  await quick.filter({ hasText: '新归属剧' }).waitFor();
  assert.equal(await quick.count(), 2);
  assert.match(await quick.first().getAttribute('href'), new RegExp('/episode-2-.*-' + otherSeries + '$'));
  assert.match(await quick.last().getAttribute('href'), new RegExp('/episode-1-.*-' + seriesId + '$'), '原剧保留有效集数');
  await quick.last().click();
  await page.waitForURL(/\/episode-1-/);
  await page.locator('.episode-chip:visible').first().waitFor();
  assert.deepEqual(await resume(), [{ videoId, seconds }], '顶栏历史从云端断点续播');
  await page.goto('/zh-CN/genres', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: zh.navigation.history, exact: true }).click();
  await quick.filter({ hasText: '新归属剧' }).waitFor();
  // 另一标签页在顶栏打开后重新观看同一集，较新的断点也可能比原断点小。
  await page.evaluate(({ historyKey, stale, key, videoId }) => {
    localStorage.setItem(historyKey, JSON.stringify([{ ...stale, videoId, currentEpisode: 1, watchedAt: '2026-12-11T10:05:00Z' }]));
    localStorage.setItem(key, JSON.stringify([{ videoId, seconds: 7 }]));
  }, { historyKey, stale, key, videoId });
  await quick.last().click();
  await page.waitForURL(/\/episode-1-/);
  await page.locator('.episode-chip:visible').first().waitFor();
  assert.deepEqual(await resume(), [{ videoId, seconds: 7 }], '点击旧历史不能回写覆盖另一标签页刚保存的断点');
  seconds = 0;
  const newer = { videoId: movedId, seconds: 23 };
  await page.evaluate(({ historyKey, stale, key, newer }) => {
    localStorage.setItem(historyKey, JSON.stringify([{ ...stale, watchedAt: '2026-12-11T10:04:00Z' }]));
    localStorage.setItem(key, JSON.stringify([newer, ...JSON.parse(localStorage.getItem(key))]));
  }, { historyKey, stale, key, newer });
  await page.goto('/zh-CN/my-list?tab=history', { waitUntil: 'networkidle' });
  const cards = page.locator('.library-link');
  assert.equal(await cards.count(), 2);
  assert.match(await cards.first().getAttribute('href'), new RegExp('/episode-2-.*-' + otherSeries + '$'));
  assert.match(await cards.first().innerText(), /0:23/, '修正归属时保留本机更新的断点');
  await cards.last().click();
  await page.waitForURL(/\/episode-1-/);
  await page.locator('.episode-chip:visible').first().waitFor();
  assert.deepEqual(await resume(), [newer], '已看完的历史只清除对应视频的断点');

  const localRecord = { ...stale, videoId: deletedId, watchedAt: '2026-12-11T10:05:00Z' };
  await page.evaluate(([k, row]) => localStorage.setItem(k, JSON.stringify([row])), [historyKey, localRecord]);
  await page.goto('/zh-CN/my-list?tab=history', { waitUntil: 'networkidle' });
  const original = cards.filter({ hasText: '测试剧' });
  assert.match(await original.getAttribute('href'), /\/episode-1-/, '已删集不能覆盖同剧仍可播放的历史');
  const offline = { ...localRecord, videoId: '290000000000000000000037', currentEpisode: 4 };
  await page.evaluate(([k, row]) => localStorage.setItem(k, JSON.stringify([row])), [historyKey, offline]);
  await page.reload({ waitUntil: 'networkidle' });
  assert.match(await original.getAttribute('href'), /\/episode-4-/, '未同步的本机新进度仍可续播');
}

test('顶栏和我的列表使用同一账号的最近观看断点', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    const page = await browser.newPage({ baseURL: stack.bases.frontend, locale: 'zh-CN', viewport: { width: 1366, height: 844 } });
    await page.addInitScript(initScript, { token: seeded.userToken, userId: seeded.userId });
    await historyResumeFlow(page, seeded);
  } finally {
    await browser.close();
  }
});

async function walletFlow(page) {
  let reads = 0;
  const rows = Array.from({ length: 21 }, (_, i) => ({
    _id: String(i), planType: i ? 'coin' : 'vip', coin: 100, price: 14.99, amountMinor: 799,
    ...(i < 2 ? { bonusCoin: 10 } : {}),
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
  assert.equal(await articles.nth(0).locator('dd').last().textContent(), '+100', '会员交易不叠加金币套餐赠币');
  assert.equal(await articles.nth(1).locator('dd').last().textContent(), '+110', '金币套餐显示实收金币');
  assert.equal(await articles.nth(2).locator('dd').last().textContent(), '+100', '兼容没有赠币的历史订单');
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

async function rewardFlow(page, { userId }, referral, switchAccount) {
  const otherId = '290000000000000000000088';
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(/\/api\/client\//, (route) => route.fulfill({ json: { status: true, data: [] } }));
  await page.route(/retrieveSettingsForUser/, (route) => route.fulfill({ json: {
    status: true, setting: { referralRewardSwitch: true, referralRewardCoins: 5 },
  } }));
  await page.route(/\/user\/fetchProfile/, async (route) => {
    if (new URL(route.request().url()).searchParams.has('userId')) {
      if (referral && switchAccount) await held;
      return route.fulfill({ json: { status: false } });
    }
    const other = route.request().headers().authorization === 'Bearer session-b';
    const coins = other ? 20 : 10;
    return route.fulfill({ json: { status: true, data: {
      _id: other ? otherId : String(userId), loginType: 1, coin: coins, coins,
    } } });
  });
  await page.route(/getDailyRewardCoinByUser/, (route) => route.fulfill({ json: {
    status: true, day: 1, streak: 0, claimed: false, data: [{ day: 1, reward: 5 }],
  } }));
  await page.route(/handleDailyCheckInReward|validateAndApplyReferralCode/, async (route) => {
    if (!referral && switchAccount) await held;
    return route.fulfill({ json: { status: true, data: { coins: 15, reward: 5, streak: 1 } } });
  });
  await page.goto(referral ? '/zh-CN/share?ref=INVITE' : '/zh-CN/rewards', { waitUntil: 'networkidle' });
  const submit = page.locator(referral ? '.invite-page form button' : '.checkin-board .benefit-primary');
  const profile = /\/user\/fetchProfile\?userId=/;
  if (!switchAccount) {
    const refreshed = page.waitForResponse(profile);
    await submit.click();
    await refreshed;
    await page.locator(referral ? '.invite-page [role=status] a' : '.benefits-content header a').click();
    assert.equal(await page.locator('.wallet-stats strong').first().textContent(), '15', '资料刷新失败仍展示发奖接口返回的余额');
    return;
  }

  const delayed = referral ? profile : /handleDailyCheckInReward/;
  await Promise.all([page.waitForRequest(delayed), submit.click()]);
  if (referral) await page.locator('.invite-page [role=status] a').waitFor();
  await page.evaluate((id) => {
    localStorage.setItem('user_token', 'session-b');
    localStorage.setItem('userId', id);
    localStorage.setItem('user', JSON.stringify({ _id: id, coins: 20 }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'user_token' }));
  }, otherId);
  if (referral) await page.locator('#invite-code').fill('SECOND');
  else await page.locator('.benefits-content header a').filter({ hasText: '20' }).waitFor();
  await submit.waitFor();
  const available = await submit.isEnabled();
  const response = page.waitForResponse(delayed);
  release();
  await (await response).finished();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (referral) assert.equal(await page.locator('#invite-code').inputValue(), 'SECOND', '迟到的资料响应不清空新账号输入');
  assert.ok(available, '新账号的操作不等待旧账号返回');
  assert.equal(await page.locator('.reward-message').count(), 0);
}

test('签到、邀请发奖后余额保持一致，切换账号时互不阻塞', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    for (const referral of [false, true]) {
      for (const switchAccount of [false, true]) {
        const page = await browser.newPage({
          baseURL: stack.bases.frontend, locale: 'zh-CN', viewport: { width: 390, height: 844 },
        });
        await page.addInitScript(initScript, { token: seeded.userToken, userId: seeded.userId });
        await rewardFlow(page, seeded, referral, switchAccount);
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
});

async function walletRefundFlow(page, { userId }, delayedRestore = false) {
  const key = 'pendingCheckout.' + userId;
  const wallet = require('../../frontend/lib/i18nData.json').zh.wallet;
  await page.addInitScript((k) => localStorage.setItem(k, 'abcdef0123456789abcdef0123456789'), key);
  let refunded = false;
  let reads = 0;
  let release;
  const restore = new Promise((resolve) => { release = resolve; });
  await page.route(/\/user\/fetchProfile/, async (route) => {
    const coins = refunded ? 0 : 110;
    if (delayedRestore && !new URL(route.request().url()).searchParams.has('userId')) await restore;
    return route.fulfill({ json: {
      status: true, data: { _id: String(userId), name: '测试用户', coins, loginType: 1 },
    } });
  });
  await page.route(/fetchCoinplanHistoryOfUser/, (route) => {
    reads++;
    return route.fulfill({ json: { status: true, hasMore: false, data: [{
      _id: 'refund', planType: 'coin', coin: 100, bonusCoin: 10, amountMinor: 799,
      displayCurrency: { proven: true, code: 'USD', symbol: '$' },
      refundedAmountMinor: refunded ? 799 : 0, refundStatus: refunded ? 'full' : 'none',
    }] } });
  });
  await page.route(/fetchPaymentStatus/, (route) => {
    refunded = true;
    return route.fulfill({ json: { status: true, data: { state: 'refunded', productType: 'coin' } } });
  });
  await page.goto('/zh-CN/account/wallet', { waitUntil: delayedRestore ? 'domcontentloaded' : 'networkidle' });
  const balance = page.locator('.wallet-stats strong').first();
  assert.equal(await balance.textContent(), delayedRestore ? '100' : '110');
  await page.locator('.wallet-history article').waitFor();
  assert.equal(await page.locator('.wallet-refund').count(), 0);
  await page.locator('.payment-notice.pending button').first().click();
  await page.getByText(wallet.refunded, { exact: true }).waitFor();
  await page.locator('.wallet-refund').waitFor();
  await page.waitForFunction(() => document.querySelector('.wallet-stats strong')?.textContent === '0');
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), key), null);
  assert.equal(await balance.textContent(), '0', '退款确认后余额应立即更新');
  assert.equal(reads, 2, '查单后重新获取最新流水');
  assert.equal(await page.locator('.wallet-refund dt').textContent(), wallet.full);
  assert.equal(await page.locator('.wallet-refund dd').textContent(), '$7.99');
  if (delayedRestore) {
    const response = page.waitForResponse(/\/user\/fetchProfile$/);
    release();
    await (await response).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await balance.textContent(), '0', '较早发起的登录恢复不能覆盖已确认退款后的余额');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('user')).coins), 0);
  }
}

test('钱包查单确认退款后刷新余额和交易记录', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    for (const delayedRestore of [false, true]) {
      const page = await browser.newPage({
        baseURL: stack.bases.frontend, locale: 'zh-CN', viewport: { width: 390, height: 844 },
      });
      await page.addInitScript(initScript, { token: seeded.userToken, userId: seeded.userId });
      await walletRefundFlow(page, seeded, delayedRestore);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

async function checkoutSessionFlow(page, { userId }) {
  const otherId = '290000000000000000000088';
  const key = 'pendingCheckout.' + userId;
  const otherKey = 'pendingCheckout.' + otherId;
  const first = 'a'.repeat(32);
  const second = 'b'.repeat(32);
  const newer = 'c'.repeat(32);
  await page.addInitScript(([k, value]) => localStorage.setItem(k, value), [key, first]);
  await page.route(/\/api\/client\//, (route) => route.fulfill({ json: { status: true, data: [] } }));
  await page.route(/\/user\/fetchProfile/, (route) => {
    const other = route.request().headers().authorization === 'Bearer session-b';
    return route.fulfill({ json: { status: true, data: {
      _id: other ? otherId : String(userId), coins: other ? 222 : 111, loginType: 1,
    } } });
  });
  let releaseA, releaseB;
  const heldA = new Promise((resolve) => { releaseA = resolve; });
  const heldB = new Promise((resolve) => { releaseB = resolve; });
  await page.route(/fetchPaymentStatus/, async (route) => {
    const attempt = new URL(route.request().url()).searchParams.get('checkoutAttempt');
    await (attempt === first ? heldA : heldB);
    return route.fulfill({ json: { status: true, data: { state: 'canceled', productType: 'coin' } } });
  });
  await page.goto('/zh-CN/account/wallet', { waitUntil: 'networkidle' });
  const check = page.locator('.payment-notice.pending button').first();
  const start = (attempt) => Promise.all([page.waitForRequest('**/fetchPaymentStatus?checkoutAttempt=' + attempt), check.click()]);
  await start(first);
  await page.evaluate(({ otherId, key, newer, otherKey, second }) => {
    localStorage.setItem(key, newer);
    localStorage.setItem(otherKey, second);
    localStorage.setItem('user_token', 'session-b');
    localStorage.setItem('userId', otherId);
    localStorage.setItem('user', JSON.stringify({ _id: otherId, coins: 200 }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'user_token' }));
  }, { otherId, key, newer, otherKey, second });
  await page.waitForFunction(() => document.querySelector('.wallet-stats strong')?.textContent === '222');
  assert.ok(await check.isEnabled(), '新账号可以独立查单');
  await start(second);
  const response = page.waitForResponse('**/fetchPaymentStatus?checkoutAttempt=' + first);
  releaseA();
  await (await response).finished();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), key), newer, '旧结果不得清除新请求号');
  assert.ok(await check.isDisabled(), '旧账号返回不能释放当前账号的查单锁');
  releaseB();
  await page.locator('.payment-notice.error').waitFor();
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), otherKey), null);
}

test('切换账号时两个待确认订单的查询状态独立', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    const page = await browser.newPage({
      baseURL: stack.bases.frontend, locale: 'zh-CN', viewport: { width: 390, height: 844 },
    });
    await page.addInitScript(initScript, { token: seeded.userToken, userId: seeded.userId });
    await checkoutSessionFlow(page, seeded);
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
  let unavailable = false;
  const offered = (rows) => unavailable
    ? rows.map((row) => ({ ...row, available: false, amountMinor: null, offerAmountMinor: null })) : rows;
  let submitted = 0;
  const rejectedAttempts = new Set();
  let confirmedPrice;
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
  await page.route(/fetchCoinplanByUser/, (route) => route.fulfill({ json: { status: true, data: offered(coins) } }));
  await page.route(/fetchVipPlanByUser/, (route) => missing
    ? route.abort() : route.fulfill({ json: { status: true, vipPlan: offered(plans) } }));
  await page.route(/processStripe(Vip)?Payment/, (route) => {
    const payload = route.request().postDataJSON();
    assert.equal(payload.token, 'pm_offline');
    assert.match(payload.checkoutAttempt, /^[0-9a-f]{32}$/);
    assert.ok(!rejectedAttempts.has(payload.checkoutAttempt), '明确拒绝后须生成新的请求号');
    if (rejectedAttempts.size < 2) {
      rejectedAttempts.add(payload.checkoutAttempt);
      const selected = [...coins, ...plans].find((row) => row._id === (payload.coinPlanId || payload.vipPlanId));
      confirmedPrice = { expected: selected.offerAmountMinor || selected.amountMinor, sent: payload.expectedAmountMinor };
      if (rejectedAttempts.size === 2) {
        return route.fulfill({ status: 409, json: { status: false, code: 'CHECKOUT_PRICE_CHANGED' } });
      }
      return route.fulfill({ status: 400, json: { status: false, code: 'CHECKOUT_NOT_ALLOWED' } });
    }
    submitted++;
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
  assert.equal(await page.locator('.pk[aria-pressed=true]').count(), 1);
  missing = false;
  unavailable = true;
  await page.locator('.offer-notice button').click();
  await page.locator('.offer-notice[role=status]').waitFor();
  assert.equal(await page.locator('.pk,.paymem__plan,.shop-pay').count(), 0, '无报价时不展示套餐或付款入口');
  unavailable = false;
  await page.locator('.offer-notice button').click();
  await page.locator('.paymem__plan').first().waitFor();
  assert.equal(await page.locator('.paymem__plan').count(), plans.length);
  assert.equal(await page.locator('.pk[aria-pressed=true]').count(), 1, '重试恢复时保留金币购买类型');
  // 旧 VIP 响应可能带 bonusCoin，会员只授予期限，金币套餐仍展示所赠金币。
  await page.locator('.paymem__plan').first().click();
  const perks = await page.locator('.paymem__perks').innerText();
  assert.equal(await page.locator('.pk__bonus').count(), coins.length);
  await page.locator('.pk--best').click();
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
      createPaymentMethod: async () => {
        if (window.holdMethod) await new Promise((resolve) => { window.releaseMethod = resolve; });
        return { paymentMethod: { id: 'pm_offline' } };
      },
      confirmCardPayment: async () => ({ paymentIntent: { status: 'succeeded' } }),
    });
  });
  await page.locator('.shop-stripe [role=alert] button').click();
  await page.waitForFunction(() => document.querySelector('.shop-stripe .btn-primary')?.disabled === false);

  // 两个标签页同时准备付款，另一个页面先拿到请求号。
  const other = await page.context().newPage();
  await other.route('**/pending-sync', (route) => route.fulfill({ contentType: 'text/html', body: '<title>sync</title>' }));
  await other.goto('/pending-sync');
  await page.bringToFront();
  const key = await page.evaluate(() => 'pendingCheckout.' + localStorage.getItem('userId'));
  const earlier = '9'.repeat(32);
  await page.evaluate(() => { window.holdMethod = true; });
  await pay.click();
  await page.waitForFunction(() => !!window.releaseMethod);
  await other.evaluate(([k, id]) => localStorage.setItem(k, id), [key, earlier]);
  await page.evaluate(() => { window.holdMethod = false; window.releaseMethod(); });
  await page.locator('.payment-notice').waitFor();
  assert.equal(rejectedAttempts.size, 0, '已有待查订单时，迟到的支付方式不能再次发起付款');
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), key), earlier);
  await page.locator('.payment-notice.pending button:enabled').first().waitFor();
  assert.ok(await pay.isDisabled());
  await other.evaluate((k) => localStorage.removeItem(k), key);
  await page.locator('.payment-notice.pending').waitFor({ state: 'hidden' });
  await other.evaluate(([k, id]) => localStorage.setItem(k, id), [key, earlier]);
  await page.locator('.payment-notice.pending').waitFor();
  assert.ok(await pay.isDisabled(), '空闲页也同步另一标签页新增的待确认订单');
  await other.evaluate((k) => localStorage.removeItem(k), key);
  await page.locator('.payment-notice.pending').waitFor({ state: 'hidden' });
  await other.close();
  assert.ok(await pay.isEnabled());

  await pay.click();
  await page.locator('.payment-notice.error').waitFor();
  assert.equal(confirmedPrice.sent, confirmedPrice.expected, '提交确认的价格应与页面显示一致');
  assert.equal(await page.evaluate(() => localStorage.getItem('pendingCheckout.' + localStorage.getItem('userId'))), null);
  assert.ok(await pay.isEnabled(), '报价被明确拒绝后不留下待确认订单');
  await pay.click();
  const priceChanged = require('../../frontend/lib/i18nData.json').zh.wallet.priceChanged;
  await page.getByText(priceChanged, { exact: true }).waitFor();
  assert.equal(await page.locator('.payment-notice.pending').count(), 0);
  assert.equal(submitted, 0, '价格冲突后不自动重试');
  await pay.evaluate((node) => { node.click(); node.click(); });
  await page.locator('.payment-notice.pending').waitFor();
  assert.equal(submitted, 1);
  assert.ok(await pay.isDisabled());
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.payment-notice.pending').waitFor();
  pending = false;
  // 查单确认成功后单独模拟资料刷新失败，不允许重新提交同一笔购买。
  await page.route(/\/user\/fetchProfile\?userId=/, (route) => route.abort(), { times: 1 });
  await page.locator('.payment-notice button').first().click();
  const profilePending = require('../../frontend/lib/i18nData.json').zh.wallet.profilePending;
  await page.getByText(profilePending, { exact: true }).waitFor();
  assert.equal(await page.locator('.payment-notice.success').count(), 1);
  assert.ok(await page.locator('.shop-pay').isDisabled());
  await page.locator('.shop-pay').evaluate((node) => node.click());
  assert.equal(await page.locator('.shop-stripe').count(), 0);
  assert.equal(submitted, 1);
  await page.goto('/account/vip', { waitUntil: 'networkidle' });
  await page.locator('.mplan--hero').waitFor();
  assert.equal(await page.locator('.mplan--hero .mplan__save').count(), 0);
  const offers = await page.locator('.mplan,.mbpay').allInnerTexts();
  assert.doesNotMatch([perks, ...offers].join('\n'), /赠送\s*\d+\s*币|套餐赠送金币/, '会员页面和结算摘要不得承诺未发放的赠币');
  await page.locator('.mbpay .paychannel').waitFor();
  assert.equal(await page.locator('.orderline__total').innerText(), '$10.00');
  await page.locator('.mplan').nth(1).click();
  assert.equal(await page.locator('.orderline__total').innerText(), '$26.00');

  // 旧版套餐仅提供主单位金额，卡片、均价和付款摘要须使用同一价格。
  await page.route(/fetchVipPlanByUser/, (route) => route.fulfill({ json: { status: true, vipPlan: [
    { _id: 'month', validity: 1, validityType: 'month', price: 12, offerPrice: 9.99 },
    { _id: 'year', validity: 1, validityType: 'year', price: 120 },
  ] } }));
  await page.route(/fetchCoinplanByUser/, (route) => route.fulfill({ json: { status: true, data: [
    { _id: 'legacy', coin: 120, price: 4.99, amountMinor: null, offerAmountMinor: null },
  ] } }));
  await page.reload({ waitUntil: 'networkidle' });
  assert.match(await page.locator('.mplan--hero .mplan__price').innerText(), /\$9\.99/);
  assert.equal(await page.locator('.orderline__total').innerText(), '$9.99');
  assert.match(await page.locator('.mbpay .paybtn').innerText(), /\$9\.99/);
  assert.match(await page.locator('.paybtn').last().innerText(), /\$4\.99/);
  await page.goto('/shopping', { waitUntil: 'networkidle' });
  assert.match(await page.locator('.paymem__sub').last().innerText(), /\$10\.00/);
  assert.match(await page.locator('.pk').first().innerText(), /\$4\.99/);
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

async function planActivationFlow(page) {
  await page.addInitScript(() => {
    sessionStorage.setItem('isAuth', 'true');
    localStorage.setItem('admin_token', 'plan-test-only');
  });
  let currency;
  let sent;
  const row = { _id: 'plan-id', productKey: 'test-plan', price: 10, coin: 100,
    validity: 1, validityType: 'month', tags: '月卡', isActive: false };
  await page.route('**/api/admin/**', (route) => {
    const req = route.request();
    if (req.method() === 'PUT') {
      sent = req.postDataJSON();
      return route.fulfill({ status: 409, json: { status: false, message: 'Currency changed' } });
    }
    if (req.url().includes('fetchCurrency')) {
      return route.fulfill({ json: { status: true, site: { currencyCode: currency }, scale: currency === 'USD' ? 2 : 0 } });
    }
    return route.fulfill({ json: { status: true, total: 1, data: [row] } });
  });
  for (const path of ['/coinPlan', '/vipPlan']) {
    currency = 'USD';
    sent = null;
    await page.goto(path, { waitUntil: 'networkidle' });
    const toggle = page.getByRole('checkbox', { name: /test-plan/ });
    await toggle.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText(/USD 10\.00/).waitFor();
    currency = 'JPY';
    await dialog.locator('[type=submit]').click();
    await page.getByText(/站点币种已变化/).waitFor();
    assert.deepEqual(sent, { isActive: true, priceCurrency: 'USD' });
    await page.locator('.user-table').getByText('JPY 10', { exact: true }).first().waitFor();
    assert.equal(await toggle.isChecked(), false);
  }
}

test('后台启用套餐携带确认时的币种，站点切币后提示复核并刷新', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    await planActivationFlow(await browser.newPage({ baseURL: stack.bases.admin }));
  } finally {
    await browser.close();
  }
});

test('后台修改金币或会员套餐时保留另一位运营刚停用的状态和新售价', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    const page = await browser.newPage({ baseURL: stack.bases.admin });
    page.setDefaultTimeout(10000);
    page.on('dialog', (dialog) => dialog.accept());
    await page.addInitScript((token) => {
      sessionStorage.setItem('isAuth', 'true');
      localStorage.setItem('admin_token', token);
    }, adminToken);
    for (const vip of [false, true]) {
      const base = vip ? '/vipPlan' : '/coinPlan';
      const productKey = vip ? 'vip-edit' : 'coin-edit';
      const original = { productKey, isActive: true, price: 10, offerPrice: 8,
        ...(vip ? { validity: 1, validityType: 'month', tags: '月卡' } : { coin: 100, bonusCoin: 0 }) };
      const created = await adminFetch('POST', base + (vip ? '/storeVipPlan' : '/store'), { body: original });
      assert.equal(created.json.status, true);
      const id = created.json.data._id;
      const update = base + (vip ? '/updateVipPlan/' : '/update/') + id;
      await page.goto(base);
      const edit = page.getByRole('button', { name: productKey, exact: true });
      const dialog = page.getByRole('dialog');
      const save = async () => {
        const [response] = await Promise.all([
          page.waitForResponse((res) => res.url().endsWith(update) && res.request().method() === 'PUT'),
          dialog.locator('[type=submit]').click(),
        ]);
        assert.equal((await response.json()).status, true);
        await page.locator('.ops-result').waitFor();
        return response.request().postDataJSON();
      };
      await edit.click();
      const field = vip ? 'tags' : 'bonusCoin';
      const value = vip ? '会员月卡' : 10;
      await dialog.locator('[name=' + field + ']').fill(String(value));
      const other = await adminFetch('PUT', update, { body: { isActive: false, price: 20, offerPrice: 15 } });
      assert.equal(other.json.status, true);
      const sent = await save();
      const current = (await adminFetch('GET', base + '/getById/' + id)).json.data;
      assert.equal(current.isActive, false);
      assert.equal(current.price, 20);
      assert.equal(current.offerPrice, 15);
      assert.equal(current[field], value);
      assert.deepEqual(sent, { priceCurrency: 'USD', [field]: value });
      await edit.click();
      const active = dialog.locator('[name=isActive]');
      assert.equal(await active.isChecked(), false);
      await active.check();
      assert.deepEqual(await save(), { priceCurrency: 'USD', isActive: true });
      assert.equal((await adminFetch('GET', base + '/getById/' + id)).json.data.isActive, true);
      assert.equal((await adminFetch('DELETE', base + '/delete/' + id)).json.status, true);
    }
  } finally {
    await browser.close();
  }
});

test('后台分类改名保留停用状态和译名，横幅编辑停用保留新图', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    const page = await browser.newPage({ baseURL: stack.bases.admin });
    page.setDefaultTimeout(10000);
    await page.addInitScript((token) => {
      sessionStorage.setItem('isAuth', 'true');
      localStorage.setItem('admin_token', token);
    }, adminToken);
    const dialog = page.getByRole('dialog');
    const save = async (endpoint) => {
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith(endpoint) && r.request().method() !== 'OPTIONS'),
        dialog.locator('[form=catalog-editor]').click(),
      ]);
      assert.equal((await response.json()).status, true);
      await dialog.waitFor({ state: 'hidden' });
      return response.request().postDataJSON();
    };
    const name = '分类编辑测试';
    const category = await adminFetch('POST', '/category/createCategory', { body: { name } });
    const categoryId = category.json.data._id;
    const update = '/category/updateCategory?categoryId=' + categoryId;
    await page.goto('/filmCategory');
    await page.getByRole('button', { name: '编辑 · ' + name }).click();
    await dialog.locator('input[name=name]').fill('分类已改名');
    const other = await adminFetch('PUT', update, {
      body: { name, nameLocalized: { 'en-US': 'Latest translation' }, isActive: false },
    });
    assert.equal(other.json.status, true);
    const sent = await save(update);
    const saved = (await adminFetch('GET', '/category/getById/' + categoryId)).json.data;
    assert.equal(saved.isActive, false);
    assert.equal(saved.name, '分类已改名');
    assert.equal(saved.nameLocalized['en-US'], 'Latest translation');
    assert.deepEqual(sent, { name: saved.name });

    await page.getByRole('button', { name: '编辑 · ' + saved.name }).click();
    await dialog.locator('input[name=translated]').fill(' Revised translation ');
    const renamed = await adminFetch('PUT', update, { body: {
      name: '第二次改名', isActive: true, nameLocalized: { 'ja-JP': '日本語', 'en-US': 'Latest translation' },
    } });
    assert.equal(renamed.json.status, true);
    assert.deepEqual(await save(update), { nameLocalizedPatch: { 'en-US': 'Revised translation' } });
    const translated = (await adminFetch('GET', '/category/getById/' + categoryId)).json.data;
    assert.equal(translated.isActive, true);
    assert.equal(translated.name, '第二次改名');
    assert.equal(translated.nameLocalized['ja-JP'], '日本語');
    assert.equal(translated.nameLocalized['en-US'], 'Revised translation');

    const original = stack.bases.admin + '/images/mainLogo.png';
    const replacement = stack.bases.admin + '/images/login.png';
    const banner = await adminFetch('POST', '/banner/createBanner', { body: { image: original } });
    const bannerId = banner.json.data._id;
    const patch = '/banner/updateBanner?bannerId=' + bannerId;
    await page.goto('/banner');
    await page.getByRole('button', { name: '编辑 · #' + bannerId.slice(-6) }).click();
    await dialog.getByRole('switch').uncheck();
    assert.equal((await adminFetch('PATCH', patch, { body: { image: replacement } })).json.status, true);
    assert.deepEqual(await save(patch), { isActive: false });
    const rows = (await adminFetch('GET', '/banner/getBanner')).json.data;
    const row = rows.find((item) => item._id === bannerId);
    assert.equal(row.image, replacement);
    assert.equal(row.isActive, false);
  } finally {
    await browser.close();
  }
});

async function marketStatusFlow(page) {
  await page.addInitScript(() => {
    sessionStorage.setItem('isAuth', 'true');
    localStorage.setItem('admin_token', 'market-test-only');
  });
  const market = { _id: 'market-id', countryCode: 'JP', languageTag: 'ja-JP', quoteCurrencyCode: 'JPY',
    settlementCurrencyCode: 'USD', isActive: true, approved: true, selected: true, liveCount: 1 };
  let sent;
  await page.route('**/api/admin/market/overview', (route) => route.fulfill({
    json: { status: true, data: { markets: [market], offers: [], coin: [], vip: [] } },
  }));
  await page.route('**/api/admin/market/update/market-id', (route) => {
    sent = route.request().postDataJSON();
    Object.assign(market, sent);
    return route.fulfill({ json: { status: true, data: market } });
  });
  await page.goto('/market', { waitUntil: 'networkidle' });
  const toggle = page.getByRole('checkbox', { name: /ja-JP/ });
  await toggle.click();
  market.settlementCurrencyCode = 'EUR'; // 另一个页面已完成编辑
  await page.getByRole('dialog').locator('[type=submit]').click();
  await page.locator('.ops-result').waitFor();
  assert.deepEqual(sent, { isActive: false });
  assert.equal(await toggle.isChecked(), false);
  await page.locator('.user-table').getByText('EUR', { exact: true }).first().waitFor();
}

test('后台停用市场只修改状态并回读其他页面刚更新的结算币种', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    await marketStatusFlow(await browser.newPage({ baseURL: stack.bases.admin }));
  } finally {
    await browser.close();
  }
});

async function offerEditFlow(page) {
  await page.addInitScript(() => {
    sessionStorage.setItem('isAuth', 'true');
    localStorage.setItem('admin_token', 'offer-test-only');
  });
  page.on('dialog', (dialog) => dialog.accept());
  const market = { _id: 'market-id', countryCode: 'JP', languageTag: 'ja-JP', quoteCurrencyCode: 'JPY',
    settlementCurrencyCode: 'USD', scale: 0, isActive: true, approved: true, selected: true, liveCount: 1 };
  const first = '2026-12-11T10:00:01.100Z';
  const offer = { _id: 'offer-id', market: market._id, productType: 'coin', productId: 'coin-id', currencyCode: 'JPY',
    amountMinor: 1200, offerAmountMinor: 1000, priceVersion: 1, scale: 0, isActive: true, state: 'live', updatedAt: first };
  const coin = [{ _id: offer.productId, productKey: 'coinA', isActive: true }];
  await page.route('**/api/admin/market/overview', (route) => route.fulfill({
    json: { status: true, data: { markets: [market], offers: [offer], coin, vip: [] } },
  }));
  await page.route('**/api/admin/market/offer/update/offer-id', (route) => route.fulfill({
    status: 409, json: { status: false, code: 'EDIT_CONFLICT' },
  }));
  await page.goto('/market?tab=offers', { waitUntil: 'networkidle' });
  await page.locator('.action-button button').first().click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('[name=amount]').fill('1300');
  Object.assign(offer, { isActive: false, state: 'inactive', updatedAt: '2026-12-11T10:01:02.123Z' });
  const [request] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith('/offer/update/offer-id') && r.method() === 'PUT'),
    dialog.locator('[type=submit]').click(),
  ]);
  assert.equal(request.postDataJSON().expectedUpdatedAt, first, '编辑时携带打开报价时的版本');
  await page.locator('.ops-result').filter({ hasText: /已更新|changed/i }).waitFor();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('checkbox', { name: /coinA.*v1/ }).isChecked(), false);
}

test('后台旧报价保存冲突后刷新列表并展示其他运营的停用结果', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    await offerEditFlow(await browser.newPage({ baseURL: stack.bases.admin }));
  } finally {
    await browser.close();
  }
});

async function orderRefreshFlow(page) {
  await page.addInitScript(() => {
    sessionStorage.setItem('isAuth', 'true');
    localStorage.setItem('admin_token', 'order-test-only');
  });
  const references = [];
  await page.route('**/api/admin/finance/orders?**', (route) => {
    references.push(new URL(route.request().url()).searchParams.get('reference'));
    const refunded = references.length === 3;
    const amounts = { currencyCode: 'USD', scale: 2, grossMinor: 799,
      refundedMinor: refunded ? 799 : 0, disputedMinor: 0, netMinor: refunded ? 0 : 799 };
    return route.fulfill({ json: { status: true, data: {
      total: 1, unverified: 0, totals: [{ ...amounts, count: 1 }],
      rows: [{ ...amounts, _id: 'order-id', uniqueId: references.at(-1) || 'other-order', recognized: true, settled: true,
        productType: 'coin', status: refunded ? 'refunded' : 'success' }],
    } } });
  });
  await page.goto('/orderHistory', { waitUntil: 'networkidle' });
  await page.locator('.txn-reference input').fill('order-123');
  const submit = page.locator('.txn-filters [type=submit]');
  await submit.click();
  await page.waitForURL(/reference=order-123/);
  await page.locator('.txn-list').getByText('order-123', { exact: true }).first().waitFor();
  await submit.click();
  await page.locator('.txn-list [data-status=refunded]').first().waitFor({ timeout: 5000 });
  assert.deepEqual(references, [null, 'order-123', 'order-123']);
  assert.equal(await page.locator('.txn-summaries strong').innerText(), '0.00');
  await page.locator('.txn-list .txn-open').first().click();
  await page.locator('.txn-detail [data-status=refunded]').waitFor();
  assert.equal(await page.locator('.txn-detail dd').last().innerText(), 'USD 0.00');
}

test('后台同一订单再次查询会更新退款状态、汇总及详情', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    await orderRefreshFlow(await browser.newPage({ baseURL: stack.bases.admin }));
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

async function accountSessionFlow(page, { userId }, mode = 'delete') {
  const first = { _id: userId, email: 'one@example.test', name: '账号甲', emailVerified: false };
  const profile = mode === 'verify' || mode === 'nickname';
  const second = mode === 'export' || profile ? first : { _id: '290000000000000000000088', email: 'two@example.test', name: '账号乙' };
  const main = page.locator('.viewer-body');
  const button = (name) => main.getByRole('button', { name, exact: true });
  const routePattern = {
    export: /requestDataExport/, lookup: /deletionStatus/, delete: /deleteUserAccount/,
    verify: /resendVerificationEmail/, nickname: /profile\/name/,
  }[mode];
  await page.route(/\/user\/fetchProfile/, (route) => route.fulfill({ json: {
    status: true, data: route.request().headers().authorization === 'Bearer account-renewed' ? second : first,
  } }));
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(routePattern, async (route) => {
    await held;
    const data = {
      export: { snapshot: {}, pageInfo: {} }, verify: { delivered: true }, nickname: { ...first, name: '旧昵称' },
    }[mode] || { requestId: 'old-receipt', status: 'completed' };
    return route.fulfill({ json: { status: true, data } });
  });
  let downloaded = false;
  page.on('download', () => { downloaded = true; });
  await page.goto('/zh-CN/account/' + (profile ? 'profile' : mode === 'export' ? 'settings' : 'delete'), { waitUntil: 'networkidle' });
  const exportButton = main.getByRole('button', { name: /导出我的数据/ });
  if (mode === 'delete') await button('删除账户').click();
  if (mode === 'nickname') {
    await button('编辑昵称').click();
    await main.locator('input[name=nickname]').fill('旧昵称');
  }
  if (mode === 'lookup') {
    await main.locator('input').first().fill('old-receipt');
    await main.locator('input').last().fill(first.email);
  }
  const submit = mode === 'export' ? exportButton
    : button({ verify: '重新发送验证邮件', nickname: '保存', lookup: '查询进度', delete: '永久删除' }[mode]);
  const response = page.waitForResponse(routePattern);
  try {
    await Promise.all([page.waitForRequest(routePattern), submit.click()]);
    const switched = page.waitForResponse((res) => res.url().includes('/user/fetchProfile') &&
      res.request().headers().authorization === 'Bearer account-renewed');
    await page.evaluate((next) => {
      localStorage.setItem('user_token', 'account-renewed');
      localStorage.setItem('userId', next._id);
      localStorage.setItem('user', JSON.stringify(next));
      window.dispatchEvent(new StorageEvent('storage', { key: 'user_token' }));
    }, second);
    await (await switched).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const ready = profile ? button('编辑昵称') : mode === 'export' ? exportButton : button('删除账户');
    assert.equal(await ready.isVisible() && await ready.isEnabled(), true, '新会话不等待旧请求');
  } finally {
    release();
  }
  await (await response).finished();
  await page.waitForLoadState('networkidle');
  assert.equal(await page.evaluate(() => localStorage.getItem('user_token')), 'account-renewed');
  assert.equal(await main.locator('[role=alert]').count(), 0);
  if (profile) {
    assert.equal(await main.locator('.viewer-id [role=status], input[name=nickname]').count(), 0);
    assert.equal(await main.getByRole('heading', { name: first.name, exact: true }).count(), 1);
  } else if (mode === 'export') {
    assert.equal(downloaded, false, '旧会话不能在重新登录后导出数据');
  } else {
    assert.deepEqual(await main.locator('input').evaluateAll((items) => items.map((item) => item.value)), ['', '']);
    assert.equal(await main.getByText(/删除已完成/).count(), 0);
    assert.equal(await main.getByText(second.email, { exact: true }).count(), 1);
  }
}

test('切换账号或同账号重登后，旧注销、查询、导出和资料请求不干扰当前页面', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    for (const mode of ['delete', 'lookup', 'export', 'verify', 'nickname']) {
      const page = await browser.newPage({ baseURL: stack.bases.frontend, viewport: { width: 390, height: 844 } });
      await page.addInitScript(initScript, { token: seeded.userToken, userId: seeded.userId });
      await accountSessionFlow(page, seeded, mode);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

async function guestReceiptFlow(page, { userId }) {
  const main = page.locator('.viewer-delete');
  const account = { _id: userId, name: '回执测试', email: 'guest-lookup@example.test' };
  await page.route(/\/user\/fetchProfile/, (route) => route.fulfill({ json: { status: true, data: account } }));
  await page.goto('/zh-CN/account/delete', { waitUntil: 'networkidle' });
  const switchSession = async (user) => {
    await page.evaluate((next) => {
      if (next) {
        localStorage.setItem('user', JSON.stringify(next));
        localStorage.setItem('user_token', 'receipt-session');
        localStorage.setItem('userId', next._id);
      } else {
        for (const key of ['user', 'user_token', 'userId']) localStorage.removeItem(key);
      }
      window.dispatchEvent(new StorageEvent('storage', { key: 'user_token' }));
    }, user);
    await (user ? main.getByText(account.email, { exact: true }) : main.locator('a[href*="login"]')).waitFor();
  };
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  await page.route(/deletionStatus/, async (route) => {
    const { requestId } = route.request().postDataJSON();
    if (requestId === 'first') await pending;
    return route.fulfill({ json: { status: true, data: { requestId, status: requestId === 'first' ? 'completed' : 'processing' } } });
  });
  const lookup = async (id) => {
    await main.locator('input').first().fill(id);
    await main.locator('input').last().fill(account.email);
    await Promise.all([page.waitForRequest(/deletionStatus/), main.locator('[type=submit]').click()]);
  };
  await switchSession(null);
  const first = page.waitForResponse((r) => r.url().includes('deletionStatus') && r.request().postDataJSON()?.requestId === 'first');
  try {
    await lookup('first');
    await switchSession(account);
    await switchSession(null);
    await lookup('second');
    await main.locator('form [role=status]').waitFor();
  } finally {
    release();
  }
  await (await first).finished();
  await page.waitForLoadState('networkidle');
  assert.equal(await main.locator('input').first().inputValue(), 'second');
  assert.equal(await main.getByText(/删除已完成/).count(), 0, '访客登录后再次退出，之前的查询不能覆盖新回执的状态');
}

test('两次访客会话的注销回执互相隔离', async () => {
  const browser = await launchChromium(loadPlaywright());
  try {
    const page = await browser.newPage({ baseURL: stack.bases.frontend, viewport: { width: 390, height: 844 } });
    await page.addInitScript(initScript, { token: seeded.userToken, userId: seeded.userId });
    await guestReceiptFlow(page, seeded);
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

async function filmMembershipFlow(page, categoryId) {
  const title = '专属测试-' + Date.now();
  let filmId;
  const row = page.locator('.catalog-list article').filter({ hasText: title });
  const dialog = page.getByRole('dialog');
  const vip = dialog.getByRole('checkbox', { name: '会员专属', exact: true });
  const badge = row.getByText('会员专属', { exact: true });
  const edit = () => row.getByRole('button', { name: '编辑', exact: true }).click();
  const save = async (endpoint) => {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/movieSeries/' + endpoint) && r.request().method() !== 'OPTIONS'),
      dialog.getByRole('button', { name: '提交', exact: true }).click(),
    ]);
    const result = await response.json();
    assert.equal(result.status, true);
    if (endpoint === 'createContent') filmId = result.data._id;
    await dialog.waitFor({ state: 'hidden' });
    return response.request().postDataJSON();
  };

  await page.goto('/filmList');
  await page.locator('.ops-heading button.catalog-primary').click();
  await dialog.waitFor();
  assert.equal(await vip.count(), 1, '新增影片应显示会员专属开关');
  assert.equal(await vip.isChecked(), false);
  await dialog.locator('#category').selectOption(categoryId);
  await dialog.locator('[name=name]').fill(title);
  await dialog.locator('[name=description]').fill('会员剧权限测试');
  await dialog.locator('[name=maxAdsForFreeView]').fill('0');
  await vip.check();
  await dialog.getByText(/已解锁/).waitFor();
  assert.equal((await save('createContent')).vipUnlock, true);
  await badge.waitFor();

  await edit();
  assert.equal(await vip.isChecked(), true);
  // 另一名运营在旧编辑框打开期间撤片并调整后续排期和发行地区。
  const withdrawn = await adminFetch('PUT', '/movieSeries/updateContent', { body: {
    movieWebseriesId: filmId, takedownStatus: 'takedown', allowedRegions: ['JP'], publishAt: '2099-03-04T05:06:07.000Z',
    isTrending: true, isAutoAnimateBanner: true,
  } });
  assert.equal(withdrawn.json.status, true);
  const read = async () => (await adminFetch('GET', '/movieSeries/getById/' + filmId)).json.data;
  await dialog.locator('[name=name]').fill(title + '-改名');
  const rename = await save('updateContent');
  const renamed = await read();
  assert.equal(renamed.takedownStatus, 'takedown', '旧表单改名不能恢复已撤下的影片');
  assert.equal(renamed.takedownAt, withdrawn.json.data.takedownAt);
  assert.deepEqual(renamed.allowedRegions, ['jp']);
  assert.equal(renamed.publishAt, withdrawn.json.data.publishAt);
  assert.equal(renamed.isTrending, true);
  assert.equal(renamed.isAutoAnimateBanner, true);
  for (const field of ['vipUnlock', 'takedownStatus', 'allowedRegions', 'publishAt', 'isTrending', 'isAutoAnimateBanner']) {
    assert.equal(Object.hasOwn(rename, field), false, field);
  }
  await row.getByText(title + '-改名', { exact: true }).waitFor();
  await badge.waitFor();

  await edit();
  await vip.uncheck();
  assert.equal(await dialog.locator('#takedown').inputValue(), 'takedown');
  await dialog.locator('#takedown').selectOption('published');
  await dialog.locator('[name=allowedRegions]').fill('JP，SG');
  await dialog.locator('[name=publishAt]').fill('');
  assert.equal((await save('updateContent')).vipUnlock, false);
  const restored = await read();
  assert.equal(restored.takedownStatus, 'published');
  assert.equal(restored.takedownAt, null);
  assert.equal(restored.publishAt, null);
  assert.deepEqual(restored.allowedRegions, ['jp', 'sg']);
  await page.reload();
  await row.waitFor();
  assert.equal(await badge.count(), 0);
}

test('后台影片会员专属可创建、回填和关闭，改名不覆盖观看权限', async () => {
  const category = await adminFetch('POST', '/category/createCategory', { body: { name: '会员剧测试分类' } });
  assert.equal(category.json.status, true);
  const browser = await launchChromium(loadPlaywright());
  try {
    const page = await browser.newPage({ baseURL: stack.bases.admin, viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(10000);
    await page.goto('/login');
    await page.locator('#loginEmail').fill(seeded.adminEmail);
    await page.getByLabel('密码', { exact: true }).fill(PASSWORD);
    await page.getByLabel('密码', { exact: true }).press('Enter');
    await page.waitForURL('**/dashboard');
    await filmMembershipFlow(page, category.json.data._id);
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
