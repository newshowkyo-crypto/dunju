'use strict';

/**
 * L96 归因补发生命周期端到端（隔离矩阵 profile=attribution：api 18194 / admin 18195 / web 18196）。
 *
 * 浏览器层（无 Playwright 时 skip）：
 * - 首条补发在途时执行正常撤回（隐私面板 Reject optional），释放首条为网络失败，
 *   断言首条零入库、第二条零出网、队列清空且不复活；
 * - 跨标签页撤回同步中止本页在途补发；
 * - 合成账号真实登录/退出切换后，landing 入库 userId 与有效身份对应（游客为 null），
 *   且 guest 桶遗留条目不得在 A 身份下发出。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const harness = require('./harness.cjs');
const { boot, ROOT, createTestConnection } = harness;

const CONSENT_KEY = 'LumeDrama_consent_v1';
const QUEUE_PREFIX = 'LumeDrama_analytics_queue_v1';
const LANDING_KEY = 'LumeDrama_landing_reported_v1';
const SEEN_KEY = 'LumeDrama_seen_before_v1';
const CONSENT_VERSION = '2026-12-10.1';
const PASSWORD = 'Test1234!';

let stack;
let conn;
let playwright;

before(async () => {
  stack = await boot('attribution');
  conn = await createTestConnection(stack.mongoUri);
  playwright = loadPlaywright();
});

after(async () => {
  if (conn) await conn.close().catch(() => {});
  if (stack) await stack.stop();
});

function loadPlaywright() {
  const candidates = [
    process.env.E2E_PLAYWRIGHT_PATH,
    path.join(ROOT, 'tests', 'e2e', '_tmp_pw', 'node_modules', 'playwright'),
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
    // L88：发布 CI 显式安装 Chromium；缺失浏览器视为未验收而非静默跳过。
    if (process.env.E2E_REQUIRE_BROWSER === '1') {
      throw new Error('CI 要求真实浏览器：未提供 Playwright（E2E_PLAYWRIGHT_PATH / tests/e2e/node_modules）');
    }
    return null;
  }
}

async function launchChromium() {
  assert.ok(playwright, '缺少 Playwright');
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

function trackAttributionRequests(page) {
  const state = { count: 0, payloads: [] };
  page.on('request', (req) => {
    if (req.url().includes('/api/client/attribution/event')) {
      state.count += 1;
      try {
        state.payloads.push(JSON.parse(req.postData() || '{}'));
      } catch {
        state.payloads.push(null);
      }
    }
  });
  return state;
}

function consentRecord(analytics) {
  return JSON.stringify({
    version: CONSENT_VERSION,
    policyVersion: '',
    purposes: { necessary: true, analytics: !!analytics, ads: false },
    updatedAt: new Date().toISOString(),
    events: [],
  });
}

async function seedStorage(page, { analytics = true, userId = '', queueKey = '', queue = [], clearSeen = true }) {
  await page.evaluate(
    ({ consentKey, consentValue, queueKey, queue, userId, landingKey, seenKey, clearSeen }) => {
      localStorage.setItem(consentKey, consentValue);
      if (userId) localStorage.setItem('userId', userId);
      else localStorage.removeItem('userId');
      sessionStorage.setItem(landingKey, '1');
      if (queueKey) localStorage.setItem(queueKey, JSON.stringify(queue));
      if (clearSeen) localStorage.removeItem(seenKey);
    },
    {
      consentKey: CONSENT_KEY,
      consentValue: consentRecord(analytics),
      queueKey,
      queue,
      userId,
      landingKey: LANDING_KEY,
      seenKey: SEEN_KEY,
      clearSeen
    }
  );
}

async function setIdentity(page, { token = '', userId = '' } = {}) {
  await page.evaluate(({ token, userId }) => {
    if (token) {
      localStorage.setItem('user_token', token);
      localStorage.setItem('userId', userId);
      localStorage.setItem('isAuth', 'true');
      localStorage.setItem('user', JSON.stringify({ _id: userId }));
    } else {
      ['user_token', 'userId', 'user', 'isAuth', 'anonymousUser', 'isAnonymous'].forEach((key) =>
        localStorage.removeItem(key)
      );
    }
  }, { token, userId });
}

async function queueSnapshot(page) {
  return page.evaluate((prefix) => {
    const out = {};
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) out[key] = JSON.parse(localStorage.getItem(key) || '[]');
    }
    return out;
  }, QUEUE_PREFIX);
}

/** 按按钮文本真实点击；元素受布局/水合影响不可见时回退 DOM click。 */
async function clickButtonByText(page, pattern) {
  try {
    await page.locator('button').filter({ hasText: pattern }).last().click({ timeout: 5000 });
    return;
  } catch {
    /* 回退到 DOM 点击，保证仍是真实用户路径 */
  }
  await page.evaluate((source) => {
    const re = new RegExp(source);
    const button = [...document.querySelectorAll('button')]
      .reverse()
      .find((el) => re.test(el.textContent || ''));
    if (!button) throw new Error(`未找到按钮：${source}`);
    button.click();
  }, pattern.source);
}

/** 打开隐私面板并执行 Reject optional（真实撤回路径）。 */
async function rejectOptional(page) {
  await clickButtonByText(page, /Privacy Preferences|隐私偏好/);
  await page.waitForSelector('[role="dialog"]', { timeout: 5000 });
  await clickButtonByText(page, /Reject optional|拒绝可选/);
  await page.waitForTimeout(600);
}

/** 首个归因请求保持挂起，返回可 abort 的 route；其余放行真实链路。 */
async function holdFirstAttributionRequest(page) {
  let heldResolve;
  const heldReady = new Promise((resolve) => {
    heldResolve = resolve;
  });
  let intercepted = 0;
  await page.route('**/api/client/attribution/event', (route) => {
    intercepted += 1;
    if (intercepted === 1) {
      heldResolve(route);
      return;
    }
    route.continue();
  });
  const timeout = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('首个归因请求未在 15s 内发出')), 15000)
  );
  return { held: Promise.race([heldReady, timeout]), intercepted: () => intercepted };
}

/** 挂起页面全部归因请求（不 fulfill/不 continue），供他页做纯本地撤回。 */
async function holdAllAttributionRequests(page) {
  const routes = [];
  await page.route('**/api/client/attribution/event', (route) => {
    routes.push(route);
  });
  return {
    count: () => routes.length,
    async abortAll() {
      for (const route of routes.splice(0, routes.length)) {
        try {
          await route.abort();
        } catch {
          /* 已结束的请求忽略 */
        }
      }
    },
  };
}

async function waitAttributionResponse(page, timeout = 15000) {
  return page
    .waitForResponse((res) => res.url().includes('/api/client/attribution/event'), { timeout })
    .catch(() => null);
}

test('L96 首条在途时撤回：迟到失败不复活、第二条不出网、库内零入库', async (t) => {
  if (!playwright) {
    t.skip('未提供 Playwright，跳过真机验收');
    return;
  }
  const browser = await launchChromium();
  try {
    const context = await browser.newContext({ baseURL: stack.bases.frontend });
    const page = await context.newPage();
    const seen = trackAttributionRequests(page);
    await page.goto('/?region=us', { waitUntil: 'networkidle' });

    const firstId = `evt_l96_e2e_first_${Date.now()}`;
    const secondId = `evt_l96_e2e_second_${Date.now()}`;
    const guestKey = `${QUEUE_PREFIX}:guest`;
    const now = Date.now();
    await seedStorage(page, {
      analytics: true,
      userId: '',
      queueKey: guestKey,
      queue: [
        {
          eventId: firstId,
          type: 'play',
          channel: { source: 'l96e2e', medium: '', campaign: '' },
          ownerBucket: 'guest',
          enqueuedAt: now,
          attempts: 0,
        },
        {
          eventId: secondId,
          type: 'paywall',
          channel: { source: 'l96e2e', medium: '', campaign: '' },
          ownerBucket: 'guest',
          enqueuedAt: now,
          attempts: 0,
        },
      ],
    });

    const baseline = seen.count; // 初始加载已发出的 landing 不计入本用例断言
    const gate = await holdFirstAttributionRequest(page);
    await page.reload();
    const heldRoute = await gate.held;
    assert.equal(gate.intercepted(), 1, '首条补发应已发出并挂起');
    assert.equal(seen.count - baseline, 1, '挂起期间只应发出首条补发请求');

    await rejectOptional(page);
    assert.equal(
      await conn.collection('attributionevents').countDocuments({ eventId: firstId }),
      0,
      '首条被挂起期间不得已入库'
    );
    assert.deepEqual(await queueSnapshot(page), {}, '撤回必须立即清空队列');
    assert.equal(seen.count - baseline, 1, '撤回不得触发第二条请求');

    await heldRoute.abort(); // 迟到网络失败
    await page.waitForTimeout(800);
    assert.equal(seen.count - baseline, 1, '迟到失败不得再发请求');
    assert.equal(
      await conn.collection('attributionevents').countDocuments({ eventId: firstId }),
      0,
      '迟到失败响应不得补写入库'
    );
    assert.equal(
      await conn.collection('attributionevents').countDocuments({ eventId: secondId }),
      0,
      '第二条不得入库'
    );
    assert.deepEqual(await queueSnapshot(page), {}, '迟到响应不得复活队列');

    await page.unroute('**/api/client/attribution/event');
    await page.reload();
    await page.waitForTimeout(1500);
    assert.equal(seen.count - baseline, 1, 'reload 后仍须零归因请求');
  } finally {
    await browser.close();
  }
});

test('L96 跨标签页撤回同步：他页撤回中止本页在途补发', async (t) => {
  if (!playwright) {
    t.skip('未提供 Playwright，跳过真机验收');
    return;
  }
  const browser = await launchChromium();
  try {
    const context = await browser.newContext({ baseURL: stack.bases.frontend });
    const page = await context.newPage();
    const seen = trackAttributionRequests(page);
    await page.goto('/?region=us', { waitUntil: 'networkidle' });

    const heldId = `evt_l96_e2e_cross_${Date.now()}`;
    const guestKey = `${QUEUE_PREFIX}:guest`;
    await seedStorage(page, {
      analytics: true,
      userId: '',
      queueKey: guestKey,
      queue: [
        {
          eventId: heldId,
          type: 'play',
          channel: { source: 'cross', medium: '', campaign: '' },
          ownerBucket: 'guest',
          enqueuedAt: Date.now(),
          attempts: 0,
        },
      ],
    });

    const baseline = seen.count;
    const gate = await holdFirstAttributionRequest(page);
    await page.reload();
    const heldRoute = await gate.held;
    assert.equal(heldRoute.request().postDataJSON().eventId, heldId, '必须挂起指定的补发事件');
    assert.equal(gate.intercepted(), 1, '本页首条补发应已发出并挂起');
    assert.equal(seen.count - baseline, 1, '挂起期间只应发出首条补发请求');

    // 其他标签页同样能读到队列，必须挂起其全部归因请求，避免它抢先补发；
    // 本用例只让它执行真实的本地撤回（写同意键），从而触发本页 storage 事件。
    const other = await context.newPage();
    const otherGate = await holdAllAttributionRequests(other);
    await other.goto('/?region=us');
    await other.waitForTimeout(1500);
    assert.ok(otherGate.count() >= 1, '其他标签页应产生归因请求（已被挂起，不会真实发出）');
    await rejectOptional(other); // 其他标签页写同意键，触发本页 storage 事件

    await page.waitForTimeout(800);
    assert.equal(gate.intercepted(), 1, '跨标签页撤回不得让本页继续发送');
    assert.deepEqual(await queueSnapshot(page), {}, '跨标签页同步必须清空本页队列');
    assert.equal(
      await conn.collection('attributionevents').countDocuments({ eventId: heldId }),
      0,
      '跨标签页撤回前不得入库'
    );

    await heldRoute.abort();
    await page.waitForTimeout(800);
    assert.equal(seen.count - baseline, 1, '迟到失败不得再发请求');
    assert.equal(
      await conn.collection('attributionevents').countDocuments({ eventId: heldId }),
      0,
      '迟到失败不得复活入库'
    );
    assert.deepEqual(await queueSnapshot(page), {}, '迟到响应不得恢复队列');
    await otherGate.abortAll();
  } finally {
    await browser.close();
  }
});

test('L96 真实登录/退出切换：入库 userId 跟随有效身份，guest 桶不跨账号发送', async (t) => {
  if (!playwright) {
    t.skip('未提供 Playwright，跳过真机验收');
    return;
  }

  const ts = Date.now();
  const regA = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'L96 A', email: `l96_a_${ts}@example.test`, password: PASSWORD },
  });
  const regB = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'L96 B', email: `l96_b_${ts}@example.test`, password: PASSWORD },
  });
  assert.equal(regA.json.status, true, JSON.stringify(regA.json));
  assert.equal(regB.json.status, true, JSON.stringify(regB.json));
  const tokenA = regA.json.data.token;
  const idA = regA.json.data.user._id;
  const tokenB = regB.json.data.token;
  const idB = regB.json.data.user._id;
  assert.ok(idA && idB && idA !== idB, '两个合成账号必须不同');

  const browser = await launchChromium();
  try {
    const context = await browser.newContext({ baseURL: stack.bases.frontend });
    const page = await context.newPage();
    const seen = trackAttributionRequests(page);

    // 1) 游客落地：无凭证、无本地记录（us 默认授权）→ userId 必须为 null
    await page.goto('/?region=us');
    await waitAttributionResponse(page);
    const guestOne = seen.payloads.find((p) => p && p.type === 'landing');
    assert.ok(guestOne, '游客必须产生 landing 请求');

    // 2) 登录 A：注入 guest 桶遗留条目，reload 后不得被 A 发送
    const heldGuestId = `evt_l96_e2e_held_guest_${ts}`;
    await page.evaluate(
      ({ guestKey, heldGuestId, now }) => {
        localStorage.setItem(
          guestKey,
          JSON.stringify([
            {
              eventId: heldGuestId,
              type: 'retention',
              channel: { source: 'held', medium: '', campaign: '' },
              ownerBucket: 'guest',
              enqueuedAt: now,
              attempts: 0,
            },
          ])
        );
      },
      { guestKey: `${QUEUE_PREFIX}:guest`, heldGuestId, now: Date.now() }
    );
    await setIdentity(page, { token: tokenA, userId: idA });
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await waitAttributionResponse(page);
    await page.waitForTimeout(500);

    const guestAfterLogin = (await queueSnapshot(page))[`${QUEUE_PREFIX}:guest`] || [];
    assert.equal(guestAfterLogin.length, 1, 'guest 桶条目必须保留');
    assert.equal(
      await conn.collection('attributionevents').countDocuments({ eventId: heldGuestId }),
      0,
      'guest 桶条目不得在 A 身份下发出或入库'
    );

    // 3) 退出登录：回到游客身份
    await setIdentity(page, {});
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await waitAttributionResponse(page);
    await page.waitForTimeout(500);

    // 4) 登录 B：新身份落地
    await setIdentity(page, { token: tokenB, userId: idB });
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await waitAttributionResponse(page);
    await page.waitForTimeout(500);

    const landingIds = seen.payloads.filter((p) => p && p.type === 'landing').map((p) => p.eventId);
    assert.ok(landingIds.length >= 4, `应捕获至少 4 条 landing，实际 ${landingIds.length}`);
    const rows = await conn
      .collection('attributionevents')
      .find({ eventId: { $in: landingIds } })
      .toArray();
    const byId = new Map(rows.map((row) => [row.eventId, row.userId ? String(row.userId) : null]));
    assert.equal(byId.get(landingIds[0]), null, '游客落地 userId 必须为 null');
    assert.equal(byId.get(landingIds[1]), String(idA), 'A 登录后 userId 必须归属 A');
    assert.equal(byId.get(landingIds[2]), null, '退出后 userId 必须回到 null');
    assert.equal(byId.get(landingIds[3]), String(idB), 'B 登录后 userId 必须归属 B');
  } finally {
    await browser.close();
  }
});

/** L97：隐私面板只开启分析并保存（不刷新页面）。 */
async function enableAnalyticsOnly(page) {
  await clickButtonByText(page, /Privacy Preferences|隐私偏好/);
  await page.waitForSelector('[role="dialog"]', { timeout: 5000 });
  const switches = page.locator('[role="switch"]');
  const analyticsSwitch = switches.nth(1); // 0=必要（锁定），1=分析，2=广告
  const checked = await analyticsSwitch.getAttribute('aria-checked');
  if (checked !== 'true') await analyticsSwitch.click();
  await clickButtonByText(page, /^Save preferences$|^保存偏好$/);
  await page.waitForTimeout(600);
}

test('L97 同页首次授权：DE 冷启动零请求，面板开启分析后同页 landing 入库', async (t) => {
  if (!playwright) {
    t.skip('未提供 Playwright，跳过真机验收');
    return;
  }
  const browser = await launchChromium();
  try {
    const context = await browser.newContext({ baseURL: stack.bases.frontend });
    const page = await context.newPage();
    const seen = trackAttributionRequests(page);
    const dbBefore = await conn.collection('attributionevents').countDocuments({});
    await page.goto('/?region=de');
    await page.waitForTimeout(1500);
    assert.equal(seen.count, 0, 'DE 未授权冷启动不得产生任何归因请求');
    assert.equal(
      await conn.collection('attributionevents').countDocuments({}),
      dbBefore,
      'DE 未授权冷启动不得新增库内事件'
    );

    await enableAnalyticsOnly(page);
    await waitAttributionResponse(page);
    await page.waitForTimeout(800);
    const landings = seen.payloads.filter((p) => p && p.type === 'landing');
    assert.equal(landings.length, 1, '同页授权后应恰好发出一条 landing');
    const stored = await conn
      .collection('attributionevents')
      .findOne({ eventId: landings[0].eventId });
    assert.ok(stored, '同页授权产生的 landing 必须落库');

    // reload 不得重复本会话 landing（留存事件按口径可另行发送）
    const landingBefore = seen.payloads.filter((p) => p && p.type === 'landing').length;
    await page.reload();
    await page.waitForTimeout(1500);
    const landingAfter = seen.payloads.filter((p) => p && p.type === 'landing').length;
    assert.equal(landingAfter, landingBefore, 'reload 不得重复发送本会话 landing');
  } finally {
    await browser.close();
  }
});

test('L97 无法确认地区：新会话默认零请求零入库', async (t) => {
  if (!playwright) {
    t.skip('未提供 Playwright，跳过真机验收');
    return;
  }
  const browser = await launchChromium();
  try {
    const context = await browser.newContext({ baseURL: stack.bases.frontend });
    const page = await context.newPage();
    const seen = trackAttributionRequests(page);
    const dbBefore = await conn.collection('attributionevents').countDocuments({});
    await page.goto('/?region=zz');
    await page.waitForTimeout(1500);
    assert.equal(seen.count, 0, '未知地区不得产生任何归因请求');
    assert.equal(
      await conn.collection('attributionevents').countDocuments({}),
      dbBefore,
      '未知地区不得新增库内事件'
    );
    const stored = await page.evaluate(() => ({
      landing: sessionStorage.getItem('LumeDrama_landing_reported_v1'),
      seen: localStorage.getItem('LumeDrama_seen_before_v1'),
    }));
    assert.equal(stored.landing, null, '未知地区不得写会话落地标记');
    assert.equal(stored.seen, null, '未知地区不得写留存标记');
  } finally {
    await browser.close();
  }
});

test('L97 撤回后同页重新授权：只发新 landing，旧事件不复活', async (t) => {
  if (!playwright) {
    t.skip('未提供 Playwright，跳过真机验收');
    return;
  }
  const browser = await launchChromium();
  try {
    const context = await browser.newContext({ baseURL: stack.bases.frontend });
    const page = await context.newPage();
    const seen = trackAttributionRequests(page);
    await page.goto('/?region=us');
    await waitAttributionResponse(page);
    const firstLanding = seen.payloads.find((p) => p && p.type === 'landing');
    assert.ok(firstLanding, '首次授权会话必须先产生 landing');

    await rejectOptional(page); // 撤回：清队列与标记
    assert.deepEqual(await queueSnapshot(page), {}, '撤回必须清空队列');
    const afterWithdraw = seen.count;

    await enableAnalyticsOnly(page); // 同页重新授权
    await page.waitForTimeout(1200);
    const landings = seen.payloads.filter((p) => p && p.type === 'landing');
    assert.equal(landings.length, 2, '重新授权只能新增一条 landing');
    const second = landings[1];
    assert.notEqual(second.eventId, firstLanding.eventId, '不得复用旧事件 ID');
    assert.equal(seen.count, afterWithdraw + 1, '重新授权后不得有多余请求');
    const rows = await conn
      .collection('attributionevents')
      .find({ eventId: { $in: [firstLanding.eventId, second.eventId] } })
      .toArray();
    assert.equal(rows.length, 2, '两条新事件均须落库，且旧队列无残留复活');
  } finally {
    await browser.close();
  }
});
