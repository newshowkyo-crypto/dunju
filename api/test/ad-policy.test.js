'use strict';

// L75：测试库守卫（先于库名常量初始化）。
const { resolveTestMongoUri, connectTestMongoose } = require('./helpers/test-db');

/**
 * L19 关闭生产模拟广告奖励和解锁（回归）。
 *
 * 验收：广告关闭时无第三方请求、发奖、解锁或模拟成功；无填充时不给奖励；
 * 金币与 VIP 线路正常。服务端可验证部分：
 *  - 默认（开关关闭）看广告发奖/解锁一律 400，且不产生任何余额/流水/解锁写入；
 *  - 公开设置同步 ads 布尔状态；
 *  - 后台开关打开后合法路径恢复（发奖、幂等解锁）；
 *  - 单元断言新开关进入 L15 白名单。
 * 「无填充不给奖励 / 不发起第三方请求」由前端 lib/ad.js 的同意门与真实平台门保证，
 * 见 V19 影响面说明（无浏览器测试装具，标未验证项）。
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const { spawn } = require('node:child_process');

const BASE = process.env.API_TEST_BASE || 'http://127.0.0.1:18120';
const REPO_ROOT = path.join(__dirname, '..', '..');
const CLIENT_KEY = process.env.AD_POLICY_CLIENT_KEY || 'l19-ad-policy-client-key';
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l19_ad', 'AD_POLICY_MONGO_URI');

const mongoose = require('mongoose');
const User = require('../models/User');
const Setting = require('../models/Setting');
const AdReward = require('../models/AdReward');
const ShortVideo = require('../models/ShortVideo');
const CoinHistory = require('../models/CoinHistory');
const UnlockHistory = require('../models/UnlockHistory');
const { SETTING_BOOLEAN_SWITCHES } = require('../lib/setting-policy');

let child;

function log(...args) {
  console.log('[ad-policy]', ...args);
}

function clientHeaders(token) {
  return token
    ? { key: CLIENT_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    : { key: CLIENT_KEY, 'Content-Type': 'application/json' };
}

async function register(email) {
  const res = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ name: 'Ad Policy User', email, password: 'test-password-123' }),
  });
  return { status: res.status, body: await res.json() };
}

function uniqueEmail(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
}

test.before(async () => {
  if (process.env.AD_POLICY_SELF_BOOT !== '1') return;
  const port = Number(process.env.AD_POLICY_PORT || 18120);
  const root = path.join(REPO_ROOT, '.l19-ad-api');
  fs.mkdirSync(root, { recursive: true });
  child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'test',
      MONGO_URI,
      CLIENT_KEY,
      JWT_SECRET: 'l19-ad-policy-jwt-secret-0123456789',
      ADMIN_KEY: 'l19-ad-policy-admin-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => log('[api]', String(d).trim()));
  child.stderr.on('data', (d) => log('[api:err]', String(d).trim()));

  for (let i = 0; i < 80; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }

  await connectTestMongoose(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
});

test.after(async () => {
  try {
    await mongoose.disconnect();
  } catch {}
  if (child) {
    child.kill();
    await new Promise((r) => setTimeout(r, 300));
  }
});

test.beforeEach(async () => {
  if (!mongoose.connection || mongoose.connection.readyState !== 1) return;
  await Promise.all([
    User.deleteMany({}),
    Setting.deleteMany({}),
    AdReward.deleteMany({}),
    ShortVideo.deleteMany({}),
    CoinHistory.deleteMany({}),
    UnlockHistory.deleteMany({}),
  ]);
  // L19：默认关闭（schema 默认值），本用例先显式写 false 固定语义
  await Setting.create({ adRewardSwitch: false, adUnlockSwitch: false, loginRewardCoins: 0 });
  await AdReward.create({ adLabel: 'reward-1', adDisplayInterval: 30, coinEarnedFromAd: 5 });
});

test('L15 白名单：广告开关可通过后台 handleSwitch/updateSetting 写入', () => {
  assert.ok(SETTING_BOOLEAN_SWITCHES.has('adRewardSwitch'));
  assert.ok(SETTING_BOOLEAN_SWITCHES.has('adUnlockSwitch'));
});

test('默认关闭：看广告发奖 400 且零写入；公开设置同步 ads=false', async (t) => {
  if (!mongoose.connection || mongoose.connection.readyState !== 1) return t.skip('需要隔离库');
  const reg = await register(uniqueEmail('ad-off'));
  assert.equal(reg.status, 200);
  const token = reg.body.data.token;
  const userId = reg.body.data.user._id;

  const pub = await fetch(`${BASE}/api/client/setting/retrieveSettingsForUser`, {
    headers: clientHeaders(),
  });
  assert.equal(pub.status, 200);
  const pubBody = await pub.json();
  assert.deepEqual(pubBody.setting.ads, { rewardEnabled: false, unlockEnabled: false });

  const before = await User.findById(userId).lean();
  const reward = await fetch(
    `${BASE}/api/client/user/handleAdWatchReward?userId=${userId}&adLabel=reward-1`,
    { method: 'PATCH', headers: clientHeaders(token) }
  );
  assert.equal(reward.status, 400);
  assert.equal((await reward.json()).message, 'Ads are disabled');

  const after = await User.findById(userId).lean();
  assert.equal(after.coins, before.coins);
  assert.equal(after.adWatchCount, 0);
  assert.equal(
    await CoinHistory.countDocuments({ userId, type: CoinHistory.COIN_TYPE.AD_VIEW }),
    0
  );
});

test('默认关闭：看广告解锁 400 且不产生解锁记录', async (t) => {
  if (!mongoose.connection || mongoose.connection.readyState !== 1) return t.skip('需要隔离库');
  const reg = await register(uniqueEmail('unlock-off'));
  assert.equal(reg.status, 200);
  const token = reg.body.data.token;
  const video = await ShortVideo.create({ episodeNumber: 1, isLocked: true, coin: 10 });

  const res = await fetch(`${BASE}/api/client/shortVideo/viewAdToUnlockVideo`, {
    method: 'POST',
    headers: clientHeaders(token),
    body: JSON.stringify({ shortVideoId: String(video._id) }),
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).message, 'Ads are disabled');
  assert.equal(
    await UnlockHistory.countDocuments({ shortVideo: video._id, unlockType: 'ad' }),
    0
  );
});

test('开关打开：发奖/解锁恢复且金额取配置、重复解锁幂等', async (t) => {
  if (!mongoose.connection || mongoose.connection.readyState !== 1) return t.skip('需要隔离库');
  await Setting.updateOne({}, { $set: { adRewardSwitch: true, adUnlockSwitch: true } });

  const pub = await fetch(`${BASE}/api/client/setting/retrieveSettingsForUser`, {
    headers: clientHeaders(),
  });
  const pubBody = await pub.json();
  assert.deepEqual(pubBody.setting.ads, { rewardEnabled: true, unlockEnabled: true });

  const reg = await register(uniqueEmail('ad-on'));
  const token = reg.body.data.token;
  const userId = reg.body.data.user._id;
  const video = await ShortVideo.create({ episodeNumber: 1, isLocked: true, coin: 10 });

  const before = await User.findById(userId).lean();
  const reward = await fetch(
    `${BASE}/api/client/user/handleAdWatchReward?userId=${userId}&adLabel=reward-1&coinEarnedFromAd=99999`,
    { method: 'PATCH', headers: clientHeaders(token) }
  );
  assert.equal(reward.status, 200);
  assert.equal((await reward.json()).data.earned, 5); // 恒为 AdReward 配置值

  let user = await User.findById(userId).lean();
  assert.equal(user.coins, before.coins + 5);
  assert.equal(user.adWatchCount, 1);

  const unlock = await fetch(`${BASE}/api/client/shortVideo/viewAdToUnlockVideo`, {
    method: 'POST',
    headers: clientHeaders(token),
    body: JSON.stringify({ shortVideoId: String(video._id) }),
  });
  assert.equal(unlock.status, 200);
  const again = await fetch(`${BASE}/api/client/shortVideo/viewAdToUnlockVideo`, {
    method: 'POST',
    headers: clientHeaders(token),
    body: JSON.stringify({ shortVideoId: String(video._id) }),
  });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).data.newlyUnlocked, false);
  assert.equal(
    await UnlockHistory.countDocuments({ shortVideo: video._id, unlockType: 'ad' }),
    1
  );

  // 金币与 VIP 线路不受广告开关影响：扣币解锁仍可用（余额足够时）
  // L20：避开试看集（默认前 2 集免费），确保本用例走真实扣币分支
  const coinVideo = await ShortVideo.create({ episodeNumber: 3, isLocked: true, coin: 1 });
  await User.updateOne({ _id: userId }, { $set: { coins: 100, coin: 100 } });
  const coinUnlock = await fetch(`${BASE}/api/client/shortVideo/deductCoinForVideoView`, {
    method: 'POST',
    headers: clientHeaders(token),
    body: JSON.stringify({ shortVideoId: String(coinVideo._id) }),
  });
  assert.equal(coinUnlock.status, 200);
  assert.equal((await coinUnlock.json()).data.newlyUnlocked, true);
  const repeated = await fetch(`${BASE}/api/client/shortVideo/deductCoinForVideoView`, {
    method: 'POST', headers: clientHeaders(token),
    body: JSON.stringify({ shortVideoId: String(coinVideo._id) }),
  });
  assert.equal((await repeated.json()).data.newlyUnlocked, false);
  user = await User.findById(userId).lean();
  assert.equal(user.coins, 99);
});
