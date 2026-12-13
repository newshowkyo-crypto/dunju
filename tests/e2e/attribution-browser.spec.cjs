'use strict';

/**
 * L83 浏览器归因载荷与同意口径端到端（隔离矩阵 profile=attribution：api 18194 / admin 18195 / web 18196）。
 *
 * HTTP 层（必跑）：
 * - landing/play/paywall/order 真实 HTTP 被接收，ts 由服务端写入；
 * - 客户端携带 ts 字段被拒绝。
 *
 * 浏览器层（无 Playwright 时 skip）：
 * - EU（region=de）未授权零请求；默认地区（region=us）landing 请求发出且载荷不含 ts；
 * - 撤回（Reject optional）后队列与标记立即清空，reload 零请求；
 * - 过期队列不复活；故障 503 留队、恢复后幂等补发（同 eventId 仅一条）；
 * - 切换账号后 A 桶条目不被 B 发送，切回后可补发。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const harness = require('./harness.cjs');
const { boot, KEYS, ROOT, createTestConnection } = harness;

const CONSENT_KEY = 'LumeDrama_consent_v1';
const QUEUE_PREFIX = 'LumeDrama_analytics_queue_v1';
const LANDING_KEY = 'LumeDrama_landing_reported_v1';
const CHANNEL_KEY = 'LumeDrama_attribution_channel_v1';
const SEEN_KEY = 'LumeDrama_seen_before_v1';
const CONSENT_VERSION = '2026-12-10.1';

let stack;
let conn;

before(async () => {
  stack = await boot('attribution');
  conn = await createTestConnection(stack.mongoUri);
});

after(async () => {
  if (conn) await conn.close().catch(() => {});
  if (stack) await stack.stop();
});

function consentRecord(analytics) {
  return JSON.stringify({
    version: CONSENT_VERSION,
    policyVersion: '',
    purposes: { necessary: true, analytics: !!analytics, ads: false },
    updatedAt: new Date().toISOString(),
    events: [],
  });
}

function loadPlaywright() {
  const candidates = [
    process.env.E2E_PLAYWRIGHT_PATH,
    path.join(ROOT, '_tmp_pw', 'node_modules', 'playwright'),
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

/** 优先后续 headless shell；显式 E2E_CHROMIUM_EXECUTABLE 时直接复用本机缓存；再回退 channel=chromium。 */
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

/** 统计页面发出的归因事件请求及其载荷。 */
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

async function seedStorage(page, { analytics = true, userId = '', queueKey = '', queue = [], clearSeen = false }) {
  await page.evaluate(
    ({ consentKey, consentValue, queueKey, queue, userId, landingKey, seenKey, clearSeen }) => {
      localStorage.setItem(consentKey, consentValue);
      if (userId) localStorage.setItem('userId', userId);
      else localStorage.removeItem('userId');
      sessionStorage.setItem(landingKey, '1');
      localStorage.setItem(queueKey, JSON.stringify(queue));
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

async function queueSnapshot(page) {
  return page.evaluate((prefix) => {
    const out = {};
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) out[key] = JSON.parse(localStorage.getItem(key) || '[]');
    }
    return out;
  }, QUEUE_PREFIX);
}

async function storageMarks(page) {
  return page.evaluate(
    ({ consentKey, channelKey, landingKey, seenKey }) => ({
      consent: localStorage.getItem(consentKey),
      channel: sessionStorage.getItem(channelKey),
      landing: sessionStorage.getItem(landingKey),
      seen: localStorage.getItem(seenKey),
    }),
    { consentKey: CONSENT_KEY, channelKey: CHANNEL_KEY, landingKey: LANDING_KEY, seenKey: SEEN_KEY }
  );
}

test('L83 浏览器事件经真实 HTTP 接收且 ts 只由服务端写入', async () => {
  const types = ['landing', 'retention', 'detail', 'play', 'paywall', 'unlock', 'order'];
  const ids = [];
  for (const type of types) {
    const eventId = `evt_l83_http_${Date.now()}_${type}`;
    ids.push(eventId);
    const res = await stack.client('POST', '/attribution/event', {
      body: { eventId, type, channel: { source: 'e2e', medium: 'test', campaign: 'l83' } },
    });
    assert.equal(res.json.status, true, JSON.stringify(res.json));
    assert.equal(res.json.data.stored, true, `${type} 必须实际落库`);
  }

  const rows = await conn
    .collection('attributionevents')
    .find({ eventId: { $in: ids } })
    .toArray();
  assert.deepEqual(rows.map((r) => r.type).sort(), types.slice().sort(), '每类事件均应各落一条');
  const now = Date.now();
  for (const row of rows) {
    assert.ok(row.ts instanceof Date, 'ts 必须由服务端写入');
    assert.ok(Math.abs(now - row.ts.getTime()) < 60_000, 'ts 应接近当前时间');
  }

  const withClientTs = await stack.client('POST', '/attribution/event', {
    body: {
      eventId: `evt_l83_http_${Date.now()}_ts`,
      type: 'play',
      ts: new Date().toISOString(),
    },
  });
  assert.equal(withClientTs.status, 400, '客户端自带时间字段必须被拒绝');
});

test('L83 浏览器同意口径：EU 零采集、授权载荷、撤回即清、过期不复活与幂等补发', async (t) => {
  const playwright = loadPlaywright();
  if (!playwright) {
    t.skip('未提供 Playwright（E2E_PLAYWRIGHT_PATH 或 _tmp_pw），跳过真机验收');
    return;
  }

  const artifactDir = path.join(__dirname, '.artifacts');
  fs.mkdirSync(artifactDir, { recursive: true });
  const browser = await launchChromium(playwright);
  try {
    const context = await browser.newContext({ baseURL: stack.bases.frontend });

    // ===== A. EU opt-in 地区：无记录时零请求、零队列 =====
    const eu = await context.newPage();
    const euSeen = trackAttributionRequests(eu);
    await eu.goto('/?region=de');
    await eu.waitForTimeout(1500);
    assert.equal(euSeen.count, 0, 'EU 未授权不得产生归因请求');
    assert.deepEqual(await queueSnapshot(eu), {}, 'EU 未授权不得写归因队列');

    // ===== B. 默认地区：landing 实际发出，载荷白名单且渠道捕获 =====
    const us = await context.newPage();
    const usSeen = trackAttributionRequests(us);
    await us.goto('/?region=us&utm_source=e2e&utm_medium=test&utm_campaign=l83');
    await us
      .waitForRequest((req) => req.url().includes('/api/client/attribution/event'), {
        timeout: 15000,
      })
      .catch(() => null);
    await us.waitForTimeout(800);
    assert.ok(usSeen.count >= 1, '授权地区必须实际发出 landing 请求');
    const landingPayload = usSeen.payloads.find((p) => p && p.type === 'landing') ||
      usSeen.payloads[0];
    assert.ok(landingPayload, '必须捕获 landing 载荷');
    assert.deepEqual(
      Object.keys(landingPayload).sort(),
      ['channel', 'eventId', 'type'],
      '载荷必须只有白名单字段'
    );
    assert.equal(landingPayload.channel.source, 'e2e', 'UTM 渠道应被捕获');
    assert.ok(!Object.prototype.hasOwnProperty.call(landingPayload, 'ts'), '载荷不得含 ts');

    const dbLanding = await conn
      .collection('attributionevents')
      .findOne({ eventId: landingPayload.eventId });
    assert.ok(dbLanding, 'landing 必须已落库');
    assert.equal(dbLanding.channel.source, 'e2e');
    assert.ok(dbLanding.ts instanceof Date, '服务端必须写入 ts');
    await us.screenshot({ path: path.join(artifactDir, 'l83-us-landing.png') });

    const initialSessionCount = usSeen.count;
    await us.reload({ waitUntil: 'networkidle' });
    assert.equal(usSeen.count, initialSessionCount, '刷新本会话不增加落地或回访次数');
    const returning = await context.newPage();
    const returnRequests = trackAttributionRequests(returning);
    await returning.goto('/?region=us', { waitUntil: 'networkidle' });
    assert.deepEqual(returnRequests.payloads.map((p) => p.type).sort(), ['landing', 'retention']);
    await returning.close();

    // ===== C. 撤回即时清除非必要状态，reload 后零请求 =====
    const beforeWithdraw = usSeen.count;
    await us
      .locator('button')
      .filter({ hasText: /Privacy Preferences|隐私偏好/ })
      .last()
      .click();
    await us.waitForSelector('[role="dialog"]', { timeout: 5000 });
    await us.locator('button').filter({ hasText: /Reject optional|拒绝可选/ }).first().click();
    await us.waitForTimeout(800);

    const marks = await storageMarks(us);
    const withdrawn = marks.consent ? JSON.parse(marks.consent) : null;
    assert.ok(withdrawn, '本地应保留撤回记录');
    assert.equal(withdrawn.purposes.analytics, false);
    assert.equal(marks.channel, null, '渠道标记必须清除');
    assert.equal(marks.landing, null, '落地标记必须清除');
    assert.equal(marks.seen, null, '留存标记必须清除');
    assert.deepEqual(await queueSnapshot(us), {}, '队列必须清空');
    await us.screenshot({ path: path.join(artifactDir, 'l83-withdrawn.png') });

    await us.reload();
    await us.waitForTimeout(1500);
    assert.equal(usSeen.count, beforeWithdraw, '撤回后 reload 不得再发归因请求');
    assert.deepEqual(await queueSnapshot(us), {}, '撤回后不得复活队列');

    // ===== D. 过期不复活 + 503 留队 + 恢复幂等补发 =====
    const retryEventId = `evt_l83_retry_${Date.now()}`;
    const staleEventId = `evt_l83_stale_${Date.now()}`;
    const guestQueueKey = `${QUEUE_PREFIX}:guest`;
    const nowMs = Date.now();
    // 先让服务端已存在同 eventId（模拟重复投递），页面补发时必须命中幂等
    const preseed = await stack.client('POST', '/attribution/event', {
      body: { eventId: retryEventId, type: 'play', channel: { source: 'preseed' } },
    });
    assert.equal(preseed.json.status, true, JSON.stringify(preseed.json));

    // L96 起跨标签页 storage 同步生效：关闭不再使用的页面，
    // 避免其历史同意状态经 storage 事件清理共享存储中的受控队列。
    await us.close();
    await eu.close();

    const flaky = await context.newPage();
    // 首次加载会写 LANDING/SEEN 标记；随后注入受控存储（清除 SEEN 以避免留存事件干扰断言）
    await flaky.goto('/?region=us');
    await seedStorage(flaky, {
      analytics: true,
      userId: '',
      queueKey: guestQueueKey,
      clearSeen: true,
      queue: [
        {
          eventId: staleEventId,
          type: 'landing',
          channel: { source: 'stale', medium: '', campaign: '' },
          ownerBucket: 'guest',
          enqueuedAt: nowMs - 8 * 24 * 60 * 60 * 1000,
          attempts: 0,
        },
        {
          eventId: retryEventId,
          type: 'play',
          channel: { source: 'retry', medium: '', campaign: '' },
          ownerBucket: 'guest',
          enqueuedAt: nowMs,
          attempts: 0,
        },
      ],
    });

    let intercepted = 0;
    await flaky.route('**/api/client/attribution/event', (route) => {
      intercepted += 1;
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ status: false, message: 'unavailable' }),
      });
    });

    const flakySeen = trackAttributionRequests(flaky);
    await flaky.goto('/?region=us');
    await flaky.waitForTimeout(1500);
    assert.equal(intercepted, 1, '503 拦截应收到底层重试');
    const duringOutage = await queueSnapshot(flaky);
    const duringQueue = duringOutage[guestQueueKey] || [];
    assert.equal(duringQueue.length, 1, '过期条目应被清除，只留可重试条目');
    assert.equal(duringQueue[0].eventId, retryEventId);
    assert.equal(duringQueue[0].attempts, 1, '失败必须计入尝试次数');

    await flaky.unroute('**/api/client/attribution/event');
    await flaky.reload();
    await flaky
      .waitForRequest((req) => req.url().includes('/api/client/attribution/event'), {
        timeout: 15000,
      })
      .catch(() => null);
    await flaky.waitForTimeout(800);
    const recoveredQueue = (await queueSnapshot(flaky))[guestQueueKey] || [];
    assert.equal(recoveredQueue.length, 0, '补发成功后队列必须清空');
    const storedRetry = await conn
      .collection('attributionevents')
      .countDocuments({ eventId: retryEventId });
    assert.equal(storedRetry, 1, '同 eventId 补发不得产生第二条记录');
    const storedStale = await conn
      .collection('attributionevents')
      .countDocuments({ eventId: staleEventId });
    assert.equal(storedStale, 0, '过期条目不得复活入库');
    await flaky.screenshot({ path: path.join(artifactDir, 'l83-recovered.png') });

    // ===== E. 账号桶隔离：A 的待上报条目不得在切换到 B 后发出 =====
    // L96 起跨标签页 storage 同步生效；E 段使用独立浏览器上下文，
    // 避免 D 段页面经 storage 事件清理本段受控队列。
    const switchContext = await browser.newContext({ baseURL: stack.bases.frontend });
    const ownerEventId = `evt_l83_owner_a_${Date.now()}`;
    const aQueueKey = `${QUEUE_PREFIX}:u_A`;
    const switcher = await switchContext.newPage();
    const switcherSeen = trackAttributionRequests(switcher);
    await switcher.goto('/?region=us');
    await seedStorage(switcher, {
      analytics: true,
      userId: 'A',
      queueKey: aQueueKey,
      clearSeen: true,
      queue: [
        {
          eventId: ownerEventId,
          type: 'play',
          channel: { source: 'owner-a', medium: '', campaign: '' },
          ownerBucket: 'u_A',
          enqueuedAt: Date.now(),
          attempts: 0,
        },
      ],
    });
    await switcher.evaluate(() => localStorage.setItem('userId', 'B'));
    await switcher.reload();
    await switcher.waitForTimeout(1500);
    assert.equal(
      switcherSeen.payloads.filter((p) => p && p.eventId === ownerEventId).length,
      0,
      'B 不得发送 A 桶的待上报事件'
    );
    const kept = (await queueSnapshot(switcher))[aQueueKey] || [];
    assert.equal(kept.length, 1, 'A 桶条目必须保留而非丢弃');
    assert.equal(kept[0].eventId, ownerEventId);

    // 切回 A 后应正常补发
    await switcher.evaluate(() => localStorage.setItem('userId', 'A'));
    await switcher.reload();
    await switcher
      .waitForRequest(
        (req) =>
          req.url().includes('/api/client/attribution/event') &&
          String(req.postData() || '').includes(ownerEventId),
        { timeout: 15000 }
      )
      .catch(() => null);
    await switcher.waitForTimeout(800);
    assert.ok(
      switcherSeen.payloads.some((p) => p && p.eventId === ownerEventId),
      '切回 A 后必须补发原队列'
    );
    const ownerStored = await conn
      .collection('attributionevents')
      .findOne({ eventId: ownerEventId });
    assert.ok(ownerStored, 'A 桶事件最终应归属 A 并落库');

    await flaky.close();
    await switcher.close();
    await switchContext.close();
    await context.close();
  } finally {
    await browser.close();
  }
});
