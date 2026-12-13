// L45 契约测试：推广隐私同意（必要/分析/广告用途、版本化偏好与最小事件字段）
const { test } = require('node:test');
const assert = require('node:assert/strict');

const STORAGE_KEY = 'LumeDrama_consent_v1';
const LEGACY_KEY = 'LumeDrama_adConsent';

function installStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  global.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
    },
  };
  return store;
}

function loadModule() {
  // 每次安装存储后重新加载，避免模块级缓存与用例互相污染
  delete require.cache[require.resolve('../../frontend/lib/consent')];
  return require('../../frontend/lib/consent');
}

test('用途划分：必要恒开；广告默认拒绝；分析在严格隐私地区默认拒绝、一般地区默认可用', () => {
  installStorage();
  const { defaultPurposes, isPurposeGranted } = loadModule();

  const us = defaultPurposes('en-US');
  assert.equal(us.necessary, true);
  assert.equal(us.analytics, true, '一般地区分析用途可默认开启（无第三方 SDK 时仍不加载）');
  assert.equal(us.ads, false, '广告第三方请求一律显式同意后才可开启');

  for (const region of ['de-DE', 'fr-FR', 'gb-UK', 'ch-CH', 'no-NO']) {
    const purposes = defaultPurposes(region);
    assert.equal(purposes.analytics, false, `${region} 属严格隐私地区，分析默认关闭`);
    assert.equal(purposes.ads, false);
  }

  assert.equal(isPurposeGranted('necessary', 'de-DE'), true);
  assert.equal(isPurposeGranted('ads', 'en-US'), false);
  assert.equal(isPurposeGranted('analytics', 'de-DE'), false);
  assert.equal(isPurposeGranted('analytics', 'en-US'), true);
});

test('保存偏好：记录当前版本与用途快照，事件只含最小字段', () => {
  const store = installStorage();
  const { setConsentPurposes, readConsentRecord, getConsentEvents, CONSENT_VERSION } = loadModule();

  const record = setConsentPurposes({ analytics: true, ads: true }, { source: 'settings' });
  assert.equal(record.version, CONSENT_VERSION);
  assert.equal(record.purposes.necessary, true);
  assert.equal(record.purposes.analytics, true);
  assert.equal(record.purposes.ads, true);
  assert.ok(new Date(record.updatedAt).toString() !== 'Invalid Date');

  const events = getConsentEvents();
  assert.equal(events.length, 1);
  const event = events[0];
  assert.equal(event.type, 'updated');
  assert.equal(event.version, CONSENT_VERSION);
  assert.deepEqual(event.purposes, record.purposes);
  assert.ok(event.ts);
  assert.equal(event.source, 'settings');
  const serialized = JSON.stringify(events);
  for (const forbidden of ['email', 'userId', 'user_id', 'ip', 'device', 'agent']) {
    assert.equal(serialized.toLowerCase().includes(forbidden), false, `事件不得含 ${forbidden}`);
  }
  assert.equal(store.get(STORAGE_KEY).includes('password'), false);
});

test('部分更新保留既有用途；必要用途不可关闭', () => {
  installStorage();
  const { setConsentPurposes, readConsentRecord } = loadModule();

  setConsentPurposes({ analytics: true, ads: true }, { source: 'banner' });
  const next = setConsentPurposes({ ads: false, necessary: false }, { source: 'settings' });
  assert.equal(next.purposes.necessary, true, '必要用途不可关闭');
  assert.equal(next.purposes.analytics, true, '未提供的用途应保留');
  assert.equal(next.purposes.ads, false);
});

test('撤回：非必要用途全部关闭并记录 withdrawn 事件', () => {
  installStorage();
  const { setConsentPurposes, withdrawConsent, readConsentRecord, getConsentEvents, isPurposeGranted } =
    loadModule();

  setConsentPurposes({ analytics: true, ads: true }, { source: 'settings' });
  const withdrawn = withdrawConsent({ source: 'settings' });
  assert.equal(withdrawn.purposes.necessary, true);
  assert.equal(withdrawn.purposes.analytics, false, '撤回后分析必须关闭');
  assert.equal(withdrawn.purposes.ads, false, '撤回后广告必须关闭');
  assert.equal(isPurposeGranted('analytics', 'en-US'), false);
  assert.equal(isPurposeGranted('ads', 'en-US'), false);

  const last = getConsentEvents()[getConsentEvents().length - 1];
  assert.equal(last.type, 'withdrawn');
  assert.equal(readConsentRecord().version, withdrawn.version);
});

test('广告适配器门：同意后才 true，撤回后回 false', () => {
  installStorage();
  const { hasAdConsent, setAdConsent, withdrawConsent } = loadModule();

  assert.equal(hasAdConsent(), false, '默认不得加载广告 SDK');
  setAdConsent(true);
  assert.equal(hasAdConsent(), true);
  setAdConsent(false);
  assert.equal(hasAdConsent(), false);
  setAdConsent(true);
  withdrawConsent();
  assert.equal(hasAdConsent(), false, '撤回后不得再发起点亮广告请求');
});

test('匿名访客可直接改写偏好（本地记录，无需登录令牌或账户字段）', () => {
  const store = installStorage();
  const { setConsentPurposes, readConsentRecord } = loadModule();

  setConsentPurposes({ ads: true }, { source: 'anonymous-banner' });
  const raw = store.get(STORAGE_KEY);
  assert.ok(raw);
  assert.equal(raw.includes('token'), false);
  assert.equal(raw.includes('userId'), false);
  assert.equal(readConsentRecord().purposes.ads, true);
});

test('旧布尔同意迁移到版本化记录，并保留来源事件', () => {
  installStorage({ [LEGACY_KEY]: 'granted' });
  const { readConsentRecord, getConsentEvents, hasAdConsent } = loadModule();

  const record = readConsentRecord();
  assert.ok(record, '旧 granted 应迁移为版本化记录');
  assert.equal(record.purposes.ads, true);
  assert.equal(record.purposes.analytics, false, '迁移采取保守口径，分析不随旧布尔一起放开');
  assert.equal(hasAdConsent(), true);
  const first = getConsentEvents()[0];
  assert.equal(first.type, 'migrated');
  assert.equal(first.source, 'legacy-ad-consent');
});

test('损坏记录 fail-closed：回退默认值且不抛错', () => {
  installStorage({ [STORAGE_KEY]: '{broken-json' });
  const { readConsentRecord, isPurposeGranted } = loadModule();
  assert.equal(readConsentRecord(), null);
  assert.equal(isPurposeGranted('ads', 'en-US'), false);
  assert.equal(isPurposeGranted('analytics', 'de-DE'), false);
});
