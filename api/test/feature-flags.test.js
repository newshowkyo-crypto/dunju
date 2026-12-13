'use strict';

/**
 * G4/G8 可选能力开关回归。
 *
 * 单元层：默认全关、严格布尔门控、展示模型状态语义、policy 白名单与非法拒绝。
 * 集成层：后台 fetchSettingByAdmin 能看到嵌套开关；handleSwitch 只改单一叶子
 *         不破坏兄弟开关；客户端公开下发仅包含归一化后的布尔开关。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, createTestConnection, dropGuarded } = require('./helpers/test-db');

const {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_KEYS,
  normalizeFeatureFlags,
  isFeatureEnabled,
  describeFeatureFlags,
} = require('../lib/feature-flags');
const { pickSettingUpdate, SETTING_BOOLEAN_SWITCHES } = require('../lib/setting-policy');
const { toPublicSetting } = require('../lib/public-settings');

test('默认全部关闭且键集合稳定', () => {
  assert.deepEqual(Object.keys(DEFAULT_FEATURE_FLAGS).sort(), [...FEATURE_FLAG_KEYS].sort());
  for (const key of FEATURE_FLAG_KEYS) {
    assert.equal(DEFAULT_FEATURE_FLAGS[key], false);
    assert.equal(normalizeFeatureFlags(null)[key], false);
    assert.equal(isFeatureEnabled(null, key), false);
    assert.equal(describeFeatureFlags(null)[key].status, 'pending_approval');
    assert.equal(describeFeatureFlags(null)[key].enabled, false);
  }
});

test('严格布尔门控：truthy 字符串/数字/未知键都不算启用', () => {
  const setting = { featureFlags: { subscriptions: 1, socialLogin: 'true', rewardedAds: {} } };
  for (const key of ['subscriptions', 'socialLogin', 'rewardedAds']) {
    assert.equal(isFeatureEnabled(setting, key), false);
    assert.equal(normalizeFeatureFlags(setting)[key], false);
  }
  assert.equal(isFeatureEnabled({ featureFlags: { subscriptions: true } }, 'bogus'), false);
  assert.equal(isFeatureEnabled({ featureFlags: { subscriptions: true } }, 'subscriptions'), true);
});

test('policy：已知键白名单 + 布尔类型 + 嵌套开关进入 handleSwitch 白名单', () => {
  assert.ok(!pickSettingUpdate({ featureFlags: { notAThing: true } }).ok);
  assert.ok(!pickSettingUpdate({ featureFlags: { subscriptions: 'yes' } }).ok);
  assert.ok(!pickSettingUpdate({ featureFlags: {} }).ok);
  const accepted = pickSettingUpdate({ featureFlags: { socialLogin: true } });
  assert.ok(accepted.ok);
  assert.deepEqual(accepted.update.featureFlags, { socialLogin: true });
  for (const key of FEATURE_FLAG_KEYS) {
    assert.ok(SETTING_BOOLEAN_SWITCHES.has(`featureFlags.${key}`));
  }
});

test('公开投影包含 featureFlags，且值已归一化为布尔', () => {
  const projected = toPublicSetting({
    siteName: 'LumeDrama',
    stripeSecretKey: 'sk_live_should_not_leak',
    featureFlags: { subscriptions: 1, dubbing: true },
  });
  assert.ok(projected.featureFlags);
  assert.equal(projected.featureFlags.subscriptions, 1); // 原值透传由公开路由再归一化
  assert.equal(projected.featureFlags.dubbing, true);
  assert.ok(!('stripeSecretKey' in projected));
});

// ===== 集成层 =====

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.FF_API_PORT || 18201);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_g8_feature_flags');
const CLIENT_KEY = 'g8-client-key';
const ADMIN_KEY = 'g8-admin-key-0123456789';
const JWT_SECRET = 'g8-jwt-secret-0123456789';
const ACCOUNT = { name: 'G8 Admin', email: 'g8-admin@example.test', password: 'G8-Passw0rd!' };

let child = null;
let adminToken = null;

before(async () => {
  const conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
    await conn.close();
  } catch {
    await conn.close();
  }
  await connectTestMongoose(MONGO_URI);
  const Setting = require(path.join(API_DIR, 'models', 'Setting'));
  await Setting.create({
    featureFlags: { subscriptions: true, dubbing: true },
  });
  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  await Admin.create({ ...ACCOUNT });

  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      NODE_ENV: 'test',
      CLIENT_KEY,
      ADMIN_KEY,
      JWT_SECRET,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api] ${chunk}`));

  const deadline = Date.now() + 30000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      /* retry */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.ok(ready, `API 未在 30s 内就绪（端口 ${PORT} 可能被其他实例占用）`);

  const login = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: ACCOUNT.email, password: ACCOUNT.password }),
  });
  const loginBody = await login.json();
  assert.equal(login.status, 200);
  adminToken = loginBody.token;
});

after(async () => {
  if (child && child.exitCode === null && !child.killed) {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  await mongoose.disconnect();
  const conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }
});

async function adminPut(url, body) {
  return fetch(`${BASE}${url}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY, Authorization: adminToken },
    body: JSON.stringify(body),
  });
}

test('集成：后台读取嵌套开关且 handleSwitch 只改目标叶子', async () => {
  const res = await fetch(`${BASE}/api/admin/setting/fetchSettingByAdmin`, {
    headers: { key: ADMIN_KEY, Authorization: adminToken },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.data.featureFlags.subscriptions, true);
  assert.equal(body.data.featureFlags.socialLogin, false);

  const switched = await adminPut('/api/admin/setting/handleSwitch', {
    type: 'featureFlags.socialLogin',
    value: true,
  });
  assert.equal(switched.status, 200);
  const after = await switched.json();
  assert.equal(after.data.featureFlags.socialLogin, true);
  assert.equal(after.data.featureFlags.subscriptions, true, '切换单个叶子不得破坏兄弟开关');
  assert.equal(after.data.featureFlags.dubbing, true);
});

test('集成：非法可选能力键与非法取值被拒绝', async () => {
  const badKey = await adminPut('/api/admin/setting/handleSwitch', {
    type: 'featureFlags.notAThing',
    value: true,
  });
  assert.equal(badKey.status, 400);

  const badValue = await adminPut('/api/admin/setting/handleSwitch', {
    type: 'featureFlags.rewardedAds',
    value: 'true',
  });
  assert.equal(badValue.status, 400);

  const unknownTop = await adminPut('/api/admin/setting/updateSetting', {
    featureFlags: { notAThing: true },
  });
  assert.equal(unknownTop.status, 400);
});

test('集成：客户端公开下发为严格布尔且默认关闭项存在', async () => {
  const res = await fetch(`${BASE}/api/client/setting/retrieveSettingsForUser`, {
    headers: { key: CLIENT_KEY },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.setting.featureFlags);
  for (const key of FEATURE_FLAG_KEYS) {
    assert.equal(typeof body.setting.featureFlags[key], 'boolean');
  }
  assert.equal(body.setting.featureFlags.subscriptions, true);
  assert.equal(body.setting.featureFlags.additionalMarkets, false);
});


test('下载配置校验官方商店域名，可独立清空，外部客服地址仅接受 HTTPS', () => {
  const links = {
    appStoreUrl: 'https://apps.apple.com/app/id123',
    googlePlayUrl: 'https://play.google.com/store/apps/details?id=example.test',
  };
  const result = pickSettingUpdate(links);
  assert.equal(result.ok, true);
  assert.deepEqual(require('../lib/public-settings').toPublicSetting(result.update, {}), links);
  assert.equal(pickSettingUpdate({ appStoreUrl: '', tgChannelUrl: '' }).ok, true);
  for (const appStoreUrl of ['http://apps.apple.com/app/id123', 'https://apps.apple.com.example.org/a', 'https://apps.apple.com/', links.googlePlayUrl]) {
    assert.equal(pickSettingUpdate({ appStoreUrl }).ok, false);
  }
  assert.equal(pickSettingUpdate({ tgSupportUrl: 'javascript:void(0)' }).ok, false);
  assert.equal(pickSettingUpdate({ waSupportUrl: 'https://wa.me/123' }).ok, true);
});


test('语言菜单按目录校验并合并旧代码，空列表仍表示默认全量', () => {
  const { toPublicSetting } = require('../lib/public-settings');
  const enabledLocales = ['zh', 'en-US', 'en', 'ar-SA', 'zht'];
  const tags = ['zh-CN', 'en-US', 'ar-SA', 'zh-Hant'];
  assert.deepEqual(pickSettingUpdate({ enabledLocales }).update.enabledLocales, tags);
  assert.equal(pickSettingUpdate({ enabledLocales: ['en-US', 'unknown'] }).ok, false);
  assert.deepEqual(toPublicSetting({ enabledLocales: [...enabledLocales, 'unknown'] }, {}).enabledLocales, tags);
  assert.deepEqual(toPublicSetting({ enabledLocales: [] }, {}).enabledLocales, []);
  assert.equal(pickSettingUpdate({ enabledLocales: [] }).ok, true);
});
