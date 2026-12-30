/**
 * L83/L96 归因载荷与同意口径单元回归（真实执行 ESM，注入浏览器存储/网络桩）。
 *
 * 由同目录 attribution-consent.test.cjs 通过 node --experimental-loader 调起；
 * 覆盖：未授权零请求、载荷统一（无 ts/无多余字段）、服务端时间来源、
 * 撤回即清状态、过期队列不复活、账号桶隔离、失败分类重试；
 * L96 新增：在途补发被撤回/跨标签页同步中止且迟到响应不复活，
 * 无 JSON 错误按 HTTP 状态分类，响应期间账号切换不得写错桶。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

const QUEUE_PREFIX = 'LumeDrama_analytics_queue_v1';
const CONSENT_VERSION = '2026-12-10.1';

function memoryStorage(seed = {}) {
  // 模拟真实 Storage：数据为可枚举自身属性，方法不可枚举（供 Object.keys 遍历）
  const store = Object.create(null);
  Object.assign(store, seed);
  const api = {
    getItem: (k) => (k in store ? String(store[k]) : null),
    setItem: (k, v) => {
      store[String(k)] = String(v);
    },
    removeItem: (k) => {
      delete store[String(k)];
    },
    clear: () => {
      Object.keys(store).forEach((k) => delete store[k]);
    },
    key: (i) => Object.keys(store)[i] || null,
    get length() {
      return Object.keys(store).length;
    },
    entries: () => Object.keys(store).map((k) => [k, store[k]]),
  };
  for (const [name, value] of Object.entries(api)) {
    Object.defineProperty(store, name, { value, enumerable: false, configurable: true });
  }
  return store;
}

let caseSeq = 0;

/** 每个用例装载全新 analytics 模块实例（booted/处理器重置），同意模块保持共享。 */
async function loadModules({
  search = '',
  pathname = '/',
  consentRecord = null,
  localSeed = {},
  brokenStorage = false,
} = {}) {
  caseSeq += 1;
  const local = memoryStorage({
    ...(consentRecord ? { LumeDrama_consent_v1: consentRecord } : {}),
    ...localSeed,
  });
  const session = memoryStorage();
  const requests = [];
  const state = { failNext: false, status: 200, noJson: [], gate: false, pending: [] };
  const listeners = new Map();
  globalThis.window = {
    location: { pathname, search },
    crypto: globalThis.crypto,
    addEventListener(type, cb) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(cb);
    },
    removeEventListener(type, cb) {
      const list = listeners.get(type) || [];
      const idx = list.indexOf(cb);
      if (idx >= 0) list.splice(idx, 1);
    },
  };
  // brokenStorage：模拟隐私模式/存储被禁用，读取 Storage 即抛错（ consent/analytics 均需 fail-closed）
  if (brokenStorage) {
    Object.defineProperty(globalThis.window, 'localStorage', {
      get() {
        throw new Error('SecurityError: storage disabled');
      },
      configurable: true,
    });
    Object.defineProperty(globalThis.window, 'sessionStorage', {
      get() {
        throw new Error('SecurityError: storage disabled');
      },
      configurable: true,
    });
  } else {
    Object.defineProperty(globalThis.window, 'localStorage', { value: local, configurable: true });
    Object.defineProperty(globalThis.window, 'sessionStorage', { value: session, configurable: true });
  }
  globalThis.document = { cookie: '' };
  // api.js 的 getToken/setToken 直接引用裸 localStorage/sessionStorage（浏览器全局）
  globalThis.localStorage = local;
  globalThis.sessionStorage = session;

  function fakeResponse(entry, statusOverride) {
    const status = statusOverride ?? state.status;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (state.noJson.includes(status)) throw new Error('response is not json');
        return { status: status === 200, message: status === 200 ? 'ok' : 'bad' };
      },
    };
  }

  globalThis.fetch = (url, opts) => {
    const entry = {
      url: String(url),
      body: opts && opts.body ? JSON.parse(opts.body) : null,
      signal: opts && opts.signal ? opts.signal : null,
      aborted: false,
    };
    requests.push(entry);
    if (state.failNext) {
      state.failNext = false;
      return Promise.resolve(fakeResponse(entry, 503));
    }
    if (state.gate) {
      return new Promise((resolve, reject) => {
        entry.resolve = () => resolve(fakeResponse(entry));
        entry.reject = () => reject(new TypeError('NetworkError'));
        state.pending.push(entry);
        if (entry.signal) {
          if (entry.signal.aborted) {
            entry.aborted = true;
            reject(new Error('aborted'));
            return;
          }
          entry.signal.addEventListener(
            'abort',
            () => {
              entry.aborted = true;
              reject(new Error('aborted'));
            },
            { once: true }
          );
        }
      });
    }
    return Promise.resolve(fakeResponse(entry));
  };

  const consent = await import('../lib/consent.js');
  // analytics 每次带查询串重新装载；其静态依赖 ./consent 仍解析到同一规范实例。
  const analytics = await import(`../lib/analytics.js?l83=${caseSeq}`);
  return {
    consent,
    analytics,
    local,
    session,
    requests,
    state,
    fireStorage(key) {
      for (const cb of listeners.get('storage') || []) cb({ key });
    },
    releasePending(mode = 'reject') {
      const list = state.pending.splice(0, state.pending.length);
      for (const entry of list) {
        if (mode === 'resolve') entry.resolve();
        else entry.reject();
      }
      return list.length;
    },
  };
}

function grantRecord() {
  return JSON.stringify({
    version: CONSENT_VERSION,
    policyVersion: '',
    purposes: { necessary: true, analytics: true, ads: false },
    updatedAt: new Date().toISOString(),
    events: [],
  });
}

function queueKeys(local) {
  return local.entries().filter(([k]) => k.startsWith(QUEUE_PREFIX)).map(([k]) => k);
}

// 让同意处理器触发的异步会话启动（resume → track → fetch 桩）完成一个宏任务周期。
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('L83 未授权时零非必要请求且不留标记；授权后四类事件被接收且载荷统一', async () => {
  // opt-in 地区（DE）且无同意记录 → 默认关闭
  const off = await loadModules({ search: '?region=de' });
  await off.analytics.initAnalytics();
  assert.equal(off.requests.length, 0, '未授权不得产生任何归因请求');
  assert.equal(off.local.getItem('LumeDrama_seen_before_v1'), null, '未授权不得写留存标记');
  assert.equal(await off.analytics.trackOrderEvent('order_x'), null);

  // 新模块实例：授权后 landing/play/paywall/order 实际 HTTP 接收
  const on = await loadModules({ search: '?region=us' });
  on.consent.setConsentPurposes({ analytics: true }, { source: 'settings', region: 'us' });
  await on.analytics.initAnalytics();
  await on.analytics.trackAnalytics('play', { videoId: 'should-be-dropped' });
  await on.analytics.trackAnalytics('paywall', { seriesId: 'should-be-dropped' });
  await on.analytics.trackOrderEvent('order_1');
  const posted = on.requests.filter((r) => r.url.includes('/attribution/event'));
  assert.ok(posted.length >= 4, `应有 landing/play/paywall/order 请求，实际 ${posted.length}`);
  for (const req of posted) {
    const keys = Object.keys(req.body).sort();
    const expectedKeys =
      req.body.type === 'order'
        ? ['channel', 'eventId', 'orderId', 'type']
        : ['channel', 'eventId', 'type'];
    assert.deepEqual(keys, expectedKeys, `载荷必须只含白名单字段，实际 ${keys}`);
    assert.equal('ts' in req.body, false, 'ts 由服务端写入，客户端不得携带');
  }
  const types = posted.map((r) => r.body.type).sort();
  assert.deepEqual(types, ['landing', 'order', 'paywall', 'play']);
});

test('L83 撤回立即清除队列与标记，随后零请求', async () => {
  const ctx = await loadModules({ search: '?region=us' });
  ctx.consent.setConsentPurposes({ analytics: true }, { source: 'settings', region: 'us' });
  await ctx.analytics.trackAnalytics('landing');
  assert.ok(ctx.requests.length >= 1);

  ctx.consent.withdrawConsent({ source: 'settings', region: 'us' });
  assert.equal(queueKeys(ctx.local).length, 0, '撤回必须清空待上报队列');
  assert.equal(ctx.local.getItem('LumeDrama_seen_before_v1'), null, '撤回必须清除留存标记');

  const before = ctx.requests.length;
  await ctx.analytics.flushAnalyticsQueue();
  assert.equal(ctx.requests.length, before, '撤回后不得再发出任何归因请求');
});

test('L83 过期队列不复活；5xx 保留重试，4xx/非法丢弃', async () => {
  const ctx = await loadModules({ search: '?region=us', consentRecord: grantRecord() });
  const expired = {
    eventId: 'evt_expired_case',
    type: 'landing',
    channel: { source: 'direct', medium: '', campaign: '' },
    ownerBucket: 'guest',
    enqueuedAt: Date.now() - 8 * 24 * 60 * 60 * 1000,
    attempts: 0,
  };
  const queueKey = `${QUEUE_PREFIX}:guest`;
  ctx.local.setItem(queueKey, JSON.stringify([expired]));
  await ctx.analytics.flushAnalyticsQueue();
  assert.equal(ctx.requests.length, 0, '过期队列不得复活发送');
  assert.deepEqual(JSON.parse(ctx.local.getItem(queueKey)), [], '过期条目应被清理');

  // 5xx 重试保留；下一次成功补发
  ctx.state.failNext = true;
  await ctx.analytics.trackAnalytics('play');
  assert.equal(ctx.requests.length, 1, '首次请求已发生');
  assert.equal(
    JSON.parse(ctx.local.getItem(queueKey) || '[]').length,
    1,
    '5xx 后应保留待补发'
  );
  await ctx.analytics.flushAnalyticsQueue();
  assert.equal(ctx.requests.length, 2, '恢复后应幂等补发');
  assert.equal(
    JSON.parse(ctx.local.getItem(queueKey) || '[]').length,
    0,
    '补发成功后出队'
  );

  // 400 非法载荷直接丢弃
  ctx.state.status = 400;
  await ctx.analytics.trackAnalytics('order', { orderId: 'ord_drop' });
  assert.equal(
    JSON.parse(ctx.local.getItem(queueKey) || '[]').length,
    0,
    '4xx 应直接丢弃'
  );
});

test('L83 账号切换隔离待上报队列（不跨账号归属）', async () => {
  const ctx = await loadModules({
    search: '?region=us',
    consentRecord: grantRecord(),
    localSeed: { userId: 'user_A' },
  });
  ctx.state.failNext = true; // 让事件留在 A 的桶中
  await ctx.analytics.trackAnalytics('landing');
  const keyA = `${QUEUE_PREFIX}:u_user_A`;
  assert.equal(JSON.parse(ctx.local.getItem(keyA) || '[]').length, 1);

  // 切换账号后旧桶不得在当前上下文发送
  ctx.local.setItem('userId', 'user_B');
  const before = ctx.requests.length;
  await ctx.analytics.flushAnalyticsQueue();
  assert.equal(ctx.requests.length, before, '不得把 A 的队列在 B 身份下发出');
  assert.equal(JSON.parse(ctx.local.getItem(keyA) || '[]').length, 1, 'A 的队列仍保留在其桶内');
});

test('L96 在途补发被撤回中止：迟到失败不复活、不再发下一条', async () => {
  const ctx = await loadModules({
    search: '?region=us',
    consentRecord: grantRecord(),
    localSeed: { userId: 'user_l96_revoke' },
  });
  const bucket = `${QUEUE_PREFIX}:u_user_l96_revoke`;
  const now = Date.now();
  ctx.local.setItem(
    bucket,
    JSON.stringify([
      {
        eventId: 'evt_l96_first',
        type: 'play',
        channel: { source: 'l96', medium: '', campaign: '' },
        ownerBucket: 'u_user_l96_revoke',
        enqueuedAt: now,
        attempts: 0,
      },
      {
        eventId: 'evt_l96_second',
        type: 'paywall',
        channel: { source: 'l96', medium: '', campaign: '' },
        ownerBucket: 'u_user_l96_revoke',
        enqueuedAt: now,
        attempts: 0,
      },
    ])
  );

  ctx.state.gate = true;
  const flushing = ctx.analytics.flushAnalyticsQueue();
  assert.equal(ctx.requests.length, 1, '首条应已发出并挂起');
  const first = ctx.requests[0];
  assert.ok(first.signal, '请求必须携带撤销信号');

  ctx.consent.withdrawConsent({ source: 'settings', region: 'us' });
  assert.equal(first.signal.aborted, true, '撤回必须取消在途请求');
  assert.deepEqual(JSON.parse(ctx.local.getItem(bucket) || '[]'), [], '撤回必须立即清空队列');

  ctx.releasePending('reject');
  await flushing;
  assert.equal(ctx.requests.length, 1, '撤回后不得再发出第二条');
  assert.deepEqual(JSON.parse(ctx.local.getItem(bucket) || '[]'), [], '迟到响应不得恢复已清队列');

  await ctx.analytics.flushAnalyticsQueue();
  assert.equal(ctx.requests.length, 1, '清理后再次补发仍须零请求');
});

test('L96 跨标签页撤回同步：作废旧补发并清空本地状态', async () => {
  const ctx = await loadModules({
    search: '?region=us',
    consentRecord: grantRecord(),
    localSeed: { userId: 'user_l96_cross' },
  });
  const bucket = `${QUEUE_PREFIX}:u_user_l96_cross`;
  ctx.local.setItem(
    bucket,
    JSON.stringify([
      {
        eventId: 'evt_l96_cross',
        type: 'play',
        channel: { source: 'cross', medium: '', campaign: '' },
        ownerBucket: 'u_user_l96_cross',
        enqueuedAt: Date.now(),
        attempts: 0,
      },
    ])
  );

  ctx.state.gate = true;
  const flushing = ctx.analytics.flushAnalyticsQueue();
  assert.equal(ctx.requests.length, 1, '首条应已发出并挂起');
  const first = ctx.requests[0];

  ctx.fireStorage(bucket);
  assert.equal(first.signal.aborted, false, '另一标签页正常写入队列不会撤销同意');
  assert.ok(JSON.parse(ctx.local.getItem(bucket)).length > 0);
  // 另一标签页删除同意键，本标签页必须立即收敛
  ctx.fireStorage('LumeDrama_consent_v1');
  assert.equal(first.signal.aborted, true, '跨标签页变化必须中止在途请求');
  assert.deepEqual(JSON.parse(ctx.local.getItem(bucket) || '[]'), [], '跨标签页同步必须清空队列');

  ctx.releasePending('reject');
  await flushing;
  assert.equal(ctx.requests.length, 1, '跨标签页撤回后不得再发请求');
  assert.deepEqual(JSON.parse(ctx.local.getItem(bucket) || '[]'), [], '迟到响应不得复活队列');
});

test('L96 无 JSON 错误按 HTTP 状态分类，去重与重试上限保持', async () => {
  const ctx = await loadModules({
    search: '?region=us',
    consentRecord: grantRecord(),
    localSeed: { userId: 'user_l96_json' },
  });
  const bucket = `${QUEUE_PREFIX}:u_user_l96_json`;
  ctx.state.noJson = [429, 503, 400];

  ctx.state.status = 429;
  await ctx.analytics.trackAnalytics('play');
  assert.equal(ctx.requests.length, 1, '429 必须实际出网');
  let queue = JSON.parse(ctx.local.getItem(bucket) || '[]');
  assert.equal(queue.length, 1, '429 无 JSON 必须留队补发');
  assert.equal(queue[0].attempts, 1, '限流失败必须计入尝试次数');

  ctx.state.status = 400;
  await ctx.analytics.trackAnalytics('order', { orderId: 'ord_l96_bad' });
  queue = JSON.parse(ctx.local.getItem(bucket) || '[]');
  assert.equal(queue.filter((item) => item.type === 'order').length, 0, '400 无 JSON 必须丢弃');
  assert.equal(queue.length, 1, '丢弃非法事件不得影响既有待补条目');

  ctx.state.status = 200;
  await ctx.analytics.flushAnalyticsQueue();
  assert.equal(ctx.requests.length, 3, '恢复后应补发留队条目');
  assert.equal(JSON.parse(ctx.local.getItem(bucket) || '[]').length, 0, '补发成功后队列清空');
});

test('L96 响应期间切换账号：不得写错桶，切回后可补发', async () => {
  const ctx = await loadModules({
    search: '?region=us',
    consentRecord: grantRecord(),
    localSeed: { userId: 'user_l96_a' },
  });
  const keyA = `${QUEUE_PREFIX}:u_user_l96_a`;
  ctx.state.gate = true;
  const tracking = ctx.analytics.trackAnalytics('landing');
  assert.equal(ctx.requests.length, 1, '首条应已发出并挂起');

  ctx.local.setItem('userId', 'user_l96_b');
  ctx.state.gate = false; // 网络恢复，但首条仍在途
  ctx.releasePending('resolve');
  await tracking;

  assert.equal(ctx.requests.length, 1, '在途切换不得额外发请求');
  assert.equal(JSON.parse(ctx.local.getItem(keyA) || '[]').length, 1, 'A 桶条目不得被 B 身份删除');
  assert.equal(ctx.local.getItem(`${QUEUE_PREFIX}:u_user_l96_b`), null, '不得把结果写进 B 桶');

  ctx.local.setItem('userId', 'user_l96_a');
  await ctx.analytics.flushAnalyticsQueue();
  assert.equal(ctx.requests.length, 2, '切回 A 后应补发原事件');
  assert.equal(JSON.parse(ctx.local.getItem(keyA) || '[]').length, 0, '补发后 A 桶清空');
});

test('L96 回访落地响应期间换号，不得用新账号上报上一账号的留存', async () => {
  for (const switchUser of [false, true]) {
    const ctx = await loadModules({
      search: '?region=us',
      consentRecord: grantRecord(),
      localSeed: { userId: 'return_a', user_token: 'token_a', LumeDrama_seen_before_v1: '1' },
    });
    ctx.state.gate = true;
    const pending = ctx.analytics.initAnalytics();
    assert.equal(ctx.requests[0].body.type, 'landing');
    if (switchUser) {
      ctx.local.setItem('userId', 'return_b');
      ctx.local.setItem('user_token', 'token_b');
    }
    ctx.state.gate = false;
    ctx.releasePending('resolve');
    await pending;
    assert.deepEqual(ctx.requests.map((r) => r.body.type), switchUser ? ['landing'] : ['landing', 'retention']);
  }
});

test('L97 落地响应前撤回并重新授权，旧回访不得借新会话标记上报留存', async () => {
  const ctx = await loadModules({
    search: '?region=us',
    consentRecord: grantRecord(),
    localSeed: { LumeDrama_seen_before_v1: '1' },
  });
  ctx.state.gate = true;
  const pending = ctx.analytics.initAnalytics();
  assert.equal(ctx.requests[0].body.type, 'landing');
  ctx.consent.withdrawConsent({ source: 'settings', region: 'us' });
  ctx.state.gate = false;
  ctx.consent.setConsentPurposes({ analytics: true }, { source: 'settings', region: 'us' });
  ctx.releasePending('resolve');
  await pending;
  await tick();
  assert.deepEqual(ctx.requests.map((r) => r.body.type), ['landing', 'landing']);
});

test('L97 同页首次授权：DE 未授权零请求，开启分析后同页启动会话事件', async () => {
  const ctx = await loadModules({ search: '?region=de' });
  await ctx.analytics.initAnalytics();
  assert.equal(ctx.requests.length, 0, 'opt-in 地区未授权不得产生任何归因请求');
  assert.equal(ctx.local.getItem('LumeDrama_landing_reported_v1'), null, '未授权不得写会话标记');

  // 同页面板只开启分析并保存：不刷新、不重启应用
  const record = ctx.consent.setConsentPurposes({ analytics: true }, { source: 'settings', region: 'de' });
  assert.ok(record && record.purposes.analytics === true, '偏好必须已保存');
  await tick();

  const landings = ctx.requests.filter((r) => r.body && r.body.type === 'landing');
  assert.equal(landings.length, 1, '同页授权后应恰好发出一条 landing');
  assert.ok(ctx.session.getItem('LumeDrama_landing_reported_v1'), '会话落地标记须写入');
  assert.equal(
    ctx.requests.filter((r) => r.body && r.body.type === 'retention').length,
    0,
    '首次访问不得发送留存事件'
  );

  // 重复恢复不得重发本会话事件
  await ctx.analytics.resumeAnalyticsAfterConsent();
  await tick();
  assert.equal(
    ctx.requests.filter((r) => r.body && r.body.type === 'landing').length,
    1,
    '同会话不得重复发送 landing'
  );
});

test('L97 撤回后重新授权：只发新事件，旧队列与旧标记不复活', async () => {
  const ctx = await loadModules({
    search: '?region=us',
    consentRecord: grantRecord(),
    localSeed: { userId: 'l97_reauth' },
  });
  const bucket = `${QUEUE_PREFIX}:u_l97_reauth`;
  ctx.local.setItem(
    bucket,
    JSON.stringify([
      {
        eventId: 'evt_l97_old',
        type: 'play',
        channel: { source: 'old', medium: '', campaign: '' },
        ownerBucket: 'u_l97_reauth',
        enqueuedAt: Date.now(),
        attempts: 0,
      },
    ])
  );
  await ctx.analytics.flushAnalyticsQueue();
  const baseline = ctx.requests.length;
  assert.equal(baseline, 1, '基线：旧事件应被补发一次');

  ctx.consent.withdrawConsent({ source: 'settings', region: 'us' });
  await tick();
  assert.deepEqual(JSON.parse(ctx.local.getItem(bucket) || '[]'), [], '撤回必须清空队列');
  assert.equal(ctx.local.getItem('LumeDrama_landing_reported_v1'), null, '撤回必须清除会话标记');
  assert.equal(ctx.requests.length, baseline, '撤回不得再发任何请求');

  ctx.consent.setConsentPurposes({ analytics: true }, { source: 'settings', region: 'us' });
  await tick();
  const fresh = ctx.requests.slice(baseline);
  assert.equal(fresh.length, 1, '重新授权只能发送一条新会话事件');
  assert.equal(fresh[0].body.type, 'landing', '重新授权应发送新的 landing');
  assert.notEqual(fresh[0].body.eventId, 'evt_l97_old', '不得复活旧事件');
  assert.equal(
    ctx.requests.filter((r) => r.body && r.body.eventId === 'evt_l97_old').length,
    1,
    '旧事件不得被再次发送'
  );
});

test('L97 未知/缺失地区：默认用途保守关闭且零请求', async () => {
  const zz = await loadModules({ search: '?region=zz' });
  assert.deepEqual(
    zz.consent.resolvePurposes('zz'),
    { necessary: true, analytics: false, ads: false },
    '无法确认的地区必须失败关闭'
  );
  await zz.analytics.initAnalytics();
  await zz.analytics.trackAnalytics('play');
  assert.equal(zz.requests.length, 0, '未知地区不得产生任何归因请求');
  assert.equal(zz.local.getItem('LumeDrama_landing_reported_v1'), null);
  assert.equal(zz.local.getItem('LumeDrama_seen_before_v1'), null);

  const none = await loadModules({ search: '' });
  await none.analytics.initAnalytics();
  assert.equal(none.requests.length, 0, '缺失地区同样零请求');
});

test('L97 凭证页始终零归因：含语言前缀路径', async () => {
  for (const pathname of ['/verify-email', '/zh-CN/reset-password']) {
    const ctx = await loadModules({ search: '?region=us', pathname, consentRecord: grantRecord() });
    await ctx.analytics.initAnalytics();
    await ctx.analytics.resumeAnalyticsAfterConsent();
    await tick();
    assert.equal(ctx.requests.length, 0, `${pathname} 不得产生任何归因请求`);
    assert.equal(ctx.session.getItem('LumeDrama_landing_reported_v1'), null, `${pathname} 不得写会话标记`);
  }
});

test('L97 存储不可用：采集失败关闭，面板保存明确失败', async () => {
  const ctx = await loadModules({ search: '?region=us', brokenStorage: true });
  await ctx.analytics.initAnalytics();
  await ctx.analytics.trackAnalytics('play');
  assert.equal(ctx.requests.length, 0, '存储不可用不得发送任何归因请求');
  assert.equal(
    ctx.consent.setConsentPurposes({ analytics: true }, { source: 'settings', region: 'us' }),
    null,
    '偏好不可保存必须明确失败而非假装成功'
  );
});
