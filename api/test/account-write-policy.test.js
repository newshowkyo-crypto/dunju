'use strict';

/**
 * L15 账户写入与严格校验回归。
 *
 * 单元层：后台设置白名单（未知字段/数值范围/布尔/存储/货币/旧扁平字段映射）。
 * 集成层（隔离库 lumedrama_l15_write、端口 18115）：
 *   - 匿名访问全部写接口一律 401；
 *   - 主体绑定：携带他人 userId 时点赞/签到/广告奖励/举报仍作用于会话本人，
 *     且奖励金额只取服务端配置；
 *   - 非法输入稳定 4xx：视频 ID、批量数组、自动解锁 type、举报字段/枚举/长度、
 *     注册邮箱/姓名、推荐码长度；
 *   - 原有正常功能：登录/注册、点赞切换、看广告解锁、扣币解锁、批量自动解锁、
 *     推荐码、后台登录与资料/封禁/删除、后台设置合法更新。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('./helpers/test-db');
const bcrypt = require('bcryptjs');

const { pickSettingUpdate, STORAGE_TYPES, SETTING_BOOLEAN_SWITCHES } = require('../lib/setting-policy');
const { validId } = require('../lib/read-policy');

// ===== 单元层 =====

test('设置白名单：拒绝未知字段与非法取值', () => {
  const unknown = pickSettingUpdate({ evilField: 1 });
  assert.equal(unknown.ok, false);
  assert.match(unknown.message, /不允许的字段/);

  assert.match(pickSettingUpdate({ maxAdPerDay: 0 }).message, /超出允许范围/);
  assert.match(pickSettingUpdate({ maxAdPerDay: 'abc' }).message, /必须为数字/);
  assert.match(pickSettingUpdate({ subtitleSwitch: 'true' }).message, /必须为布尔值/);
  // 支付/商店类开关只能走 handleSwitch，不经 updateSetting 写入
  assert.match(pickSettingUpdate({ stripeSwitch: true }).message, /不允许的字段/);
  assert.match(pickSettingUpdate({ storage: { local: 'yes' } }).message, /必须为布尔值/);
  assert.match(pickSettingUpdate({ currency: 'USD' }).message, /currency 必须为对象/);
  assert.match(pickSettingUpdate({}).message, /没有可更新/);
  assert.match(pickSettingUpdate({ settingId: '64b7f0000000000000000000' }).message, /没有可更新/);
});

test('设置白名单：旧后台扁平字段映射到 android/ios.google', () => {
  const picked = pickSettingUpdate({
    androidGoogleReward: 'legacy-reward',
    androidGoogleNative: 'legacy-native',
    iosGoogleReward: 'ios-reward',
  });
  assert.equal(picked.ok, true);
  assert.equal(picked.update.android.google.reward, 'legacy-reward');
  assert.equal(picked.update.android.google.native, 'legacy-native');
  assert.equal(picked.update.ios.google.reward, 'ios-reward');
  assert.equal(picked.update.androidGoogleReward, undefined);
});

test('常量：存储类型与布尔开关集合符合合约', () => {
  assert.deepEqual([...STORAGE_TYPES].sort(), ['awsS3', 'digitalOcean', 'local']);
  for (const field of ['googlePlaySwitch', 'stripeSwitch', 'razorPaySwitch', 'flutterWaveSwitch']) {
    assert.equal(SETTING_BOOLEAN_SWITCHES.has(field), true);
  }
  assert.equal(validId('not-an-id'), false);
});

// ===== 集成层 =====

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L15_API_PORT || 18115);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l15_write');
const CLIENT_KEY = 'l15-client-key';
const ADMIN_KEY = 'l15-admin-key';
const PASSWORD = 'WritePolicyPassw0rd!15';
const JWT_SECRET = 'l15-integration-secret-0123456789';

let child = null;
let conn = null;
let userA;
let userB;
let userC;
let adminId;
let settingId;
let videoLike;
let videoDeduct;
let videoAuto1;
let videoAuto2;
let videoAd;

before(async () => {
  conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
    const userRows = await conn.db.collection('users').insertMany([
      {
        name: 'Writer A',
        email: 'writer-a@example.test',
        password: bcrypt.hashSync(PASSWORD, 10),
        coins: 1000,
        coin: 1000,
        isBlocked: false,
        sessionVersion: 0,
        referralCode: '',
        likedVideos: [],
        dailyCheckIn: { lastDate: '', streak: 0 },
      },
      {
        name: 'Writer B',
        email: 'writer-b@example.test',
        password: bcrypt.hashSync(PASSWORD, 10),
        coins: 1000,
        coin: 1000,
        isBlocked: false,
        sessionVersion: 0,
        referralCode: 'REFB',
        likedVideos: [],
        dailyCheckIn: { lastDate: '', streak: 0 },
      },
      {
        name: 'Writer C',
        email: 'writer-c@example.test',
        password: bcrypt.hashSync(PASSWORD, 10),
        coins: 1,
        coin: 1,
        isBlocked: false,
        sessionVersion: 0,
        likedVideos: [],
      },
    ]);
    userA = userRows.insertedIds[0];
    userB = userRows.insertedIds[1];
    userC = userRows.insertedIds[2];

    const adminRows = await conn.db.collection('admins').insertOne({
      name: 'Boss',
      email: 'boss@example.test',
      password: bcrypt.hashSync(PASSWORD, 10),
      isActive: true,
      sessionVersion: 0,
    });
    adminId = adminRows.insertedId;

    const settingRows = await conn.db.collection('settings').insertOne({
      siteName: 'Lume Drama',
      currency: { name: 'USD', symbol: '$', countryCode: 'USA', currencyCode: 'USD', isDefault: true },
      storage: { local: true, awsS3: false, digitalOcean: false },
      android: { google: { interstitial: 'a-i', native: 'a-n', reward: 'a-r' } },
      ios: { google: { interstitial: 'i-i', native: 'i-n', reward: 'i-r' } },
      googlePlaySwitch: false,
      stripeSwitch: false,
      razorPaySwitch: false,
      flutterWaveSwitch: false,
      subtitleSwitch: true,
      baiduSubtitleSwitch: true,
      maxAdPerDay: 6,
      // L19：广告奖励/解锁开关（测试显式开启，验证开关打开时的合法路径）
      adRewardSwitch: true,
      adUnlockSwitch: true,
      referralRewardCoins: 40,
      // L20：本文件聚焦付费解锁/广告写入路径，显式关闭试看集以避免授权口径干扰断言
      freeEpisodesForNonVip: 0,
      durationOfShorts: 720,
    });
    settingId = settingRows.insertedId;

    const rewardRows = await conn.db.collection('dailyrewards').insertMany(
      [10, 20, 30, 40, 50, 60, 70].map((amount, index) => ({
        day: index + 1,
        dailyRewardCoin: amount,
      }))
    );
    assert.equal(rewardRows.insertedCount, 7);

    await conn.db.collection('adrewards').insertOne({
      adLabel: 'reward-1',
      adDisplayInterval: 30,
      coinEarnedFromAd: 5,
    });

    const videoSpecs = [
      { key: 'like', coin: 10, isLocked: true },
      { key: 'deduct', coin: 10, isLocked: true },
      { key: 'auto1', coin: 10, isLocked: true },
      { key: 'auto2', coin: 10, isLocked: true },
      { key: 'ad', coin: 10, isLocked: true },
    ];
    const ids = {};
    for (const spec of videoSpecs) {
      const row = await conn.db.collection('shortvideos').insertOne({
        episodeNumber: 1,
        coin: spec.coin,
        isLocked: spec.isLocked,
        totalLikes: 0,
      });
      ids[spec.key] = row.insertedId;
    }
    videoLike = ids.like;
    videoDeduct = ids.deduct;
    videoAuto1 = ids.auto1;
    videoAuto2 = ids.auto2;
    videoAd = ids.ad;
  } catch (err) {
    await conn.close();
    throw err;
  }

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
      RATE_LIMIT_MAX: '100000',
      AUTH_RATE_LIMIT_MAX: '10000',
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
  assert.ok(ready, `API 未在 ${PORT} 就绪`);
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
  if (conn) {
    await dropGuarded(conn);
    await conn.close();
  }
});

async function clientLogin(email) {
  const res = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const body = await res.json();
  assert.equal(body.status, true, `${email} 登录失败`);
  return body.data.token;
}

async function adminLogin() {
  const res = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: 'boss@example.test', password: PASSWORD }),
  });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.status, true, '管理员登录失败');
  return body.token;
}

function clientHeaders(token) {
  return { key: CLIENT_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

function adminHeaders(token) {
  return { key: ADMIN_KEY, Authorization: token, 'Content-Type': 'application/json' };
}

async function dbUser(id) {
  return conn.db.collection('users').findOne({ _id: id });
}

async function dbSetting() {
  return conn.db.collection('settings').findOne({ _id: settingId });
}

const ANONYMOUS_WRITE_ROUTES = [
  { method: 'PATCH', url: '/api/client/user/profile/name' },
  { method: 'POST', url: '/api/client/shortVideo/likeOrDislikeOfVideo' },
  { method: 'POST', url: '/api/client/shortVideo/deductCoinForVideoView' },
  { method: 'POST', url: '/api/client/shortVideo/viewAdToUnlockVideo' },
  { method: 'POST', url: '/api/client/shortVideo/unlockEpisodesAutomatically' },
  { method: 'PATCH', url: '/api/client/shortVideo/unlockEpisodesAuto?type=true' },
  { method: 'POST', url: '/api/client/report/reportByUser?type=video&reportReason=spam' },
  { method: 'POST', url: '/api/client/dailyCoinReward/handleDailyCheckInReward' },
  { method: 'POST', url: '/api/client/user/handleAdWatchReward' },
];

test('集成：匿名访问全部写接口一律 401', async () => {
  for (const route of ANONYMOUS_WRITE_ROUTES) {
    const res = await fetch(`${BASE}${route.url}`, {
      method: route.method,
      headers: { key: CLIENT_KEY, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(res.status, 401, `${route.method} ${route.url} 未拒绝匿名访问`);
  }
});

test('显式登录不创建账号，显式注册不覆盖账号，新密码与找回规则一致', async (t) => {
  t.after(async () => {
    const record = await conn.db.collection('users').findOne({ email: 'intent@example.test' });
    if (!record) return;
    await conn.db.collection('coinhistories').deleteMany({ userId: record._id });
    await conn.db.collection('users').deleteOne({ _id: record._id });
  });
  const account = async (intent, password, path = 'loginOrSignUp') => {
    const res = await fetch(BASE + '/api/client/user/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
      body: JSON.stringify({ name: 'Viewer', email: 'intent@example.test', password, intent }),
    });
    return res.json();
  };
  assert.equal((await account('login', PASSWORD)).code, 'INVALID_CREDENTIALS');
  for (const path of ['loginOrSignUp', 'authenticateOrRegister']) {
    assert.equal((await account('register', 'short', path)).code, 'INVALID_DETAILS');
    assert.equal((await account('register', '字'.repeat(25), path)).code, 'INVALID_DETAILS');
  }
  const first = await account('register', PASSWORD);
  assert.equal(first.status, true);
  assert.equal((await account('register', PASSWORD)).code, 'INVALID_CREDENTIALS');
  const again = await account('login', PASSWORD);
  assert.equal(again.data.user._id, first.data.user._id);
  assert.equal(again.data.user.coins, first.data.user.coins);
  const rename = async (name) => (await fetch(BASE + '/api/client/user/profile/name', {
    method: 'PATCH', headers: clientHeaders(again.data.token),
    body: JSON.stringify({ name, email: 'other@example.test', userId: userA, coins: 123456 }),
  })).json();
  assert.equal((await rename('   ')).code, 'NAME_INVALID');
  const updated = (await rename(' New Name ')).data;
  assert.equal(updated._id, first.data.user._id);
  assert.equal(updated.email, 'intent@example.test');
  assert.equal(updated.coins, first.data.user.coins);
  assert.equal(updated.name, 'New Name');
  assert.equal(updated.password, undefined);
});

test('集成：登录/注册原有功能与凭据校验', async () => {
  const tokenA = await clientLogin('writer-a@example.test');
  assert.ok(tokenA);

  // 新注册需要 name；邮箱/密码非法稳定 400
  const badEmail = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ name: 'X', email: 'not-an-email', password: 'pass' }),
  });
  assert.equal(badEmail.status, 400);
  assert.equal((await badEmail.json()).message, 'Please provide a valid email');

  const noPassword = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ name: 'X', email: 'new-user@example.test' }),
  });
  assert.equal(noPassword.status, 400);

  const noName = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ email: 'new-user@example.test', password: 'ValidPassw0rd!15' }),
  });
  assert.equal(noName.status, 400);
  assert.equal((await noName.json()).message, 'Name is required');

  const longName = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({
      name: 'N'.repeat(61),
      email: 'long-name@example.test',
      password: 'ValidPassw0rd!15',
    }),
  });
  assert.equal(longName.status, 400);

  const created = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({
      name: 'New User',
      email: 'new-user@example.test',
      password: 'ValidPassw0rd!15',
    }),
  });
  assert.equal(created.status, 200);
  assert.equal((await created.json()).status, true);
  const inDb = await conn.db.collection('users').findOne({ email: 'new-user@example.test' });
  assert.equal(inDb.name, 'New User');
});

test('集成：点赞主体固定为会话用户（携带他人 userId 无效）', async () => {
  const tokenA = await clientLogin('writer-a@example.test');
  const tokenB = await clientLogin('writer-b@example.test');

  const like = await fetch(
    `${BASE}/api/client/shortVideo/likeOrDislikeOfVideo?userId=${userB}&videoId=${videoLike}`,
    { method: 'POST', headers: clientHeaders(tokenA) }
  );
  assert.equal(like.status, 200);
  const likeBody = await like.json();
  assert.equal(likeBody.status, true);
  assert.equal(likeBody.data.isLike, true);

  const a = await dbUser(userA);
  const b = await dbUser(userB);
  assert.equal(a.likedVideos.length, 1);
  assert.equal(String(a.likedVideos[0].shortVideo), String(videoLike));
  assert.equal(b.likedVideos.length, 0);

  // B 反向操作不影响 A 的点赞
  const unlikeByB = await fetch(
    `${BASE}/api/client/shortVideo/likeOrDislikeOfVideo?userId=${userA}&videoId=${videoLike}`,
    { method: 'POST', headers: clientHeaders(tokenB) }
  );
  assert.equal(unlikeByB.status, 200);
  const aAfter = await dbUser(userA);
  assert.equal(aAfter.likedVideos.length, 1);
  const bAfter = await dbUser(userB);
  assert.equal(bAfter.likedVideos.length, 1);
  assert.equal(String(bAfter.likedVideos[0].shortVideo), String(videoLike));
});

test('集成：签到奖励由服务端规则决定，忽略请求金额与 userId', async () => {
  const tokenA = await clientLogin('writer-a@example.test');
  const before = await dbUser(userA);
  assert.equal(before.coins, 1000);

  const res = await fetch(
    `${BASE}/api/client/dailyCoinReward/handleDailyCheckInReward?userId=${userB}&dailyRewardCoin=99999`,
    { method: 'POST', headers: clientHeaders(tokenA) }
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, true);
  assert.equal(body.data.reward, 10); // day 1 规则，而非 99999

  const a = await dbUser(userA);
  const b = await dbUser(userB);
  assert.equal(a.coins, 1010);
  assert.equal(b.coins, 1000);
  assert.equal(a.dailyCheckIn.streak, 1);

  const again = await fetch(`${BASE}/api/client/dailyCoinReward/handleDailyCheckInReward`, {
    method: 'PATCH',
    headers: clientHeaders(tokenA),
  });
  assert.equal(again.status, 400);
  assert.match((await again.json()).message, /Already checked in today/);
});

test('集成：广告奖励金额只取 AdReward 配置，必须提供 adLabel', async () => {
  const tokenA = await clientLogin('writer-a@example.test');

  const missingLabel = await fetch(
    `${BASE}/api/client/user/handleAdWatchReward?userId=${userB}&coinEarnedFromAd=99999`,
    { method: 'PATCH', headers: clientHeaders(tokenA) }
  );
  assert.equal(missingLabel.status, 400);
  assert.equal((await missingLabel.json()).message, 'Oops! Invalid details!');

  const unknownLabel = await fetch(
    `${BASE}/api/client/user/handleAdWatchReward?adLabel=ghost-label`,
    { method: 'PATCH', headers: clientHeaders(tokenA) }
  );
  assert.equal(unknownLabel.status, 400);

  const res = await fetch(
    `${BASE}/api/client/user/handleAdWatchReward?userId=${userB}&coinEarnedFromAd=99999&adLabel=reward-1`,
    { method: 'PATCH', headers: clientHeaders(tokenA) }
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, true);
  assert.equal(body.data.earned, 5); // AdReward.coinEarnedFromAd，而非 99999

  const a = await dbUser(userA);
  const b = await dbUser(userB);
  assert.equal(a.coins, 1015);
  assert.equal(a.adWatchCount, 1);
  assert.equal(b.coins, 1000);
});

test('集成：视频类非法输入稳定 400', async () => {
  const tokenA = await clientLogin('writer-a@example.test');

  const badVideoId = await fetch(`${BASE}/api/client/shortVideo/deductCoinForVideoView`, {
    method: 'POST',
    headers: clientHeaders(tokenA),
    body: JSON.stringify({ shortVideoId: 'not-an-id' }),
  });
  assert.equal(badVideoId.status, 400);
  assert.equal((await badVideoId.json()).message, 'Oops! Invalid details.');

  const badArray = await fetch(`${BASE}/api/client/shortVideo/unlockEpisodesAutomatically`, {
    method: 'POST',
    headers: clientHeaders(tokenA),
    body: JSON.stringify({ shortVideoIds: 'x' }),
  });
  assert.equal(badArray.status, 400);
  assert.match((await badArray.json()).message, /shortVideoIds/);

  const mixedArray = await fetch(`${BASE}/api/client/shortVideo/unlockEpisodesAutomatically`, {
    method: 'POST',
    headers: clientHeaders(tokenA),
    body: JSON.stringify({ shortVideoIds: [String(videoAuto1), 'bad'] }),
  });
  assert.equal(mixedArray.status, 400);

  const emptyArray = await fetch(`${BASE}/api/client/shortVideo/unlockEpisodesAutomatically`, {
    method: 'POST',
    headers: clientHeaders(tokenA),
    body: JSON.stringify({ shortVideoIds: [] }),
  });
  assert.equal(emptyArray.status, 400);

  const badType = await fetch(`${BASE}/api/client/shortVideo/unlockEpisodesAuto?type=yes`, {
    method: 'PATCH',
    headers: clientHeaders(tokenA),
  });
  assert.equal(badType.status, 400);
  assert.equal((await badType.json()).message, 'type 必须为 true/false');

  const badSeries = await fetch(
    `${BASE}/api/client/shortVideo/unlockEpisodesAuto?type=true&movieWebseriesId=zzz`,
    { method: 'PATCH', headers: clientHeaders(tokenA) }
  );
  assert.equal(badSeries.status, 400);
  assert.equal((await badSeries.json()).message, 'Invalid movieWebseriesId !');
});

test('集成：举报字段白名单与枚举/长度校验；合法举报主体为本人', async () => {
  const tokenA = await clientLogin('writer-a@example.test');
  const postReport = (payload) => fetch(`${BASE}/api/client/report/reportByUser`, {
    method: 'POST',
    headers: clientHeaders(tokenA),
    body: JSON.stringify(payload),
  });

  // L87：正文只走 JSON body，URL 查询参数一律忽略。
  const extra = await postReport({ type: 'video', reportReason: 'spam', evil: 1 });
  assert.equal(extra.status, 400);
  assert.match((await extra.json()).message, /不允许的字段/);

  const badType = await postReport({ type: 'audio', reportReason: 'spam' });
  assert.equal(badType.status, 400);
  assert.equal((await badType.json()).message, 'Unsupported report type !');

  const emptyReason = await postReport({ type: 'video', reportReason: '  ' });
  assert.equal(emptyReason.status, 400);

  const longReason = await postReport({ type: 'video', reportReason: 'r'.repeat(501) });
  assert.equal(longReason.status, 400);

  const badVideo = await postReport({ type: 'video', reportReason: 'spam', videoId: 'zzz' });
  assert.equal(badVideo.status, 400);
  assert.equal((await badVideo.json()).message, 'Invalid videoId !');

  // 仅带查询串、无 JSON 正文：不得据 URL 创建举报（防正文外泄）。
  const queryOnly = await fetch(
    `${BASE}/api/client/report/reportByUser?type=video&reportReason=spam&videoId=${videoLike}`,
    { method: 'POST', headers: clientHeaders(tokenA), body: '{}' }
  );
  assert.equal(queryOnly.status, 400);

  const ok = await postReport({
    userId: userB, type: 'video', reportReason: 'spam', videoId: videoLike,
  });
  assert.equal(ok.status, 200);
  const okBody = await ok.json();
  assert.equal(okBody.status, true);
  assert.equal(okBody.data.userId, String(userA));
});

test('集成：正常解锁流程与余额不足分支', async () => {
  const tokenA = await clientLogin('writer-a@example.test');

  const deduct = await fetch(`${BASE}/api/client/shortVideo/deductCoinForVideoView`, {
    method: 'POST',
    headers: clientHeaders(tokenA),
    body: JSON.stringify({ shortVideoId: String(videoDeduct) }),
  });
  assert.equal(deduct.status, 200);
  assert.equal((await deduct.json()).message, 'Unlocked');
  assert.equal((await dbUser(userA)).coins, 1005);

  const insufficientToken = await clientLogin('writer-c@example.test');
  const insufficient = await fetch(`${BASE}/api/client/shortVideo/deductCoinForVideoView`, {
    method: 'POST',
    headers: clientHeaders(insufficientToken),
    body: JSON.stringify({ shortVideoId: String(videoDeduct) }),
  });
  assert.equal(insufficient.status, 400);
  assert.equal((await insufficient.json()).message, 'Insufficient coins');

  const auto = await fetch(`${BASE}/api/client/shortVideo/unlockEpisodesAutomatically`, {
    method: 'POST',
    headers: clientHeaders(tokenA),
    body: JSON.stringify({ shortVideoIds: [String(videoAuto1), String(videoAuto2)] }),
  });
  assert.equal(auto.status, 200);
  assert.equal((await auto.json()).message, 'Unlocked');
  assert.equal((await dbUser(userA)).coins, 985);
  const unlockRows = await conn.db
    .collection('unlockhistories')
    .find({ user: userA, unlockType: 'auto' })
    .toArray();
  assert.equal(unlockRows.length, 2);

  const ad = await fetch(`${BASE}/api/client/shortVideo/viewAdToUnlockVideo`, {
    method: 'POST',
    headers: clientHeaders(tokenA),
    body: JSON.stringify({ shortVideoId: String(videoAd) }),
  });
  assert.equal(ad.status, 200);
  const adRows = await conn.db
    .collection('unlockhistories')
    .find({ user: userA, unlockType: 'ad' })
    .toArray();
  assert.equal(adRows.length, 1);
});

test('集成：推荐码长度/存在性校验与正常推荐', async () => {
  const tokenA = await clientLogin('writer-a@example.test');

  const tooLong = await fetch(
    `${BASE}/api/client/user/validateAndApplyReferralCode?referralCode=${'x'.repeat(65)}`,
    { method: 'PATCH', headers: clientHeaders(tokenA) }
  );
  assert.equal(tooLong.status, 400);
  assert.equal((await tooLong.json()).message, 'Invalid referral code');

  const unknown = await fetch(
    `${BASE}/api/client/user/validateAndApplyReferralCode?referralCode=GHOST-CODE`,
    { method: 'PATCH', headers: clientHeaders(tokenA) }
  );
  assert.equal(unknown.status, 400);

  const ok = await fetch(
    `${BASE}/api/client/user/validateAndApplyReferralCode?userId=${userB}&referralCode=REFB`,
    { method: 'PATCH', headers: clientHeaders(tokenA) }
  );
  assert.equal(ok.status, 200);
  const okBody = await ok.json();
  assert.equal(okBody.status, true);
  assert.equal(okBody.data.reward, 40);
  assert.equal((await dbUser(userA)).coins, 1025);
  assert.equal((await dbUser(userB)).coins, 1040);
});

test('集成：后台用户管理非法参数稳定 400，合法操作可用', async () => {
  const admin = await adminLogin();

  const anon = await fetch(`${BASE}/api/admin/user/getUsersByAdmin`, {
    headers: { key: ADMIN_KEY },
  });
  assert.equal(anon.status, 401);

  const longSearch = await fetch(
    `${BASE}/api/admin/user/getUsersByAdmin?search=${'s'.repeat(101)}`,
    { headers: adminHeaders(admin) }
  );
  assert.equal(longSearch.status, 400);

  const reversedDates = await fetch(
    `${BASE}/api/admin/user/getUsersByAdmin?startDate=2026-12-31&endDate=2026-12-01`,
    { headers: adminHeaders(admin) }
  );
  assert.equal(reversedDates.status, 400);

  const badFormat = await fetch(
    `${BASE}/api/admin/user/getUsersByAdmin?startDate=2026/12/01&endDate=2026-12-31`,
    { headers: adminHeaders(admin) }
  );
  assert.equal(badFormat.status, 400);

  const list = await fetch(
    `${BASE}/api/admin/user/getUsersByAdmin?start=1&limit=1000&search=All`,
    { headers: adminHeaders(admin) }
  );
  assert.equal(list.status, 200);
  const listBody = await list.json();
  assert.equal(listBody.status, true);
  assert.equal(listBody.data.totalUsers, 4); // A/B/C/new-user
  assert.ok(listBody.data.user.length <= 100);

  await conn.db.collection('users').updateOne({ _id: userA }, {
    $set: { isVip: true, plan: 'expired', planExpiry: new Date(Date.now() - 1000), coin: 1 },
  });
  const exact = await fetch(`${BASE}/api/admin/user/getUsersByAdmin?search=${userA}`, {
    headers: adminHeaders(admin),
  });
  const exactBody = await exact.json();
  assert.equal(exactBody.data.totalUsers, 1);
  assert.equal(exactBody.data.user[0].isVip, false);
  assert.equal(exactBody.data.user[0].coin, (await dbUser(userA)).coins);

  const badProfile = await fetch(`${BASE}/api/admin/user/retriveUserProfile?userId=abc`, {
    headers: adminHeaders(admin),
  });
  assert.equal(badProfile.status, 400);
  assert.equal((await badProfile.json()).message, 'Invalid userId !');

  const profile = await fetch(`${BASE}/api/admin/user/retriveUserProfile?userId=${userA}`, {
    headers: adminHeaders(admin),
  });
  assert.equal(profile.status, 200);
  const info = (await profile.json()).data.userInfo;
  assert.equal(info.email, 'writer-a@example.test');
  assert.equal(info.isVip, false);
  assert.equal(info.coin, (await dbUser(userA)).coins);
  assert.equal(info.loginTypeText, 'EMAIL');
  await conn.db.collection('users').updateOne({ _id: userA }, {
    $set: { isVip: false, plan: '', planExpiry: null, coin: info.coin },
  });

  const badModify = await fetch(`${BASE}/api/admin/user/modifyUserInfo`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({ name: 'X', userId: 'abc' }),
  });
  assert.equal(badModify.status, 400);

  const emptyName = await fetch(`${BASE}/api/admin/user/modifyUserInfo`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({ name: '   ', userId: String(userA) }),
  });
  assert.equal(emptyName.status, 400);

  const modified = await fetch(`${BASE}/api/admin/user/modifyUserInfo`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({ name: 'Renamed A', userId: String(userA) }),
  });
  assert.equal(modified.status, 200);
  assert.equal((await dbUser(userA)).name, 'Renamed A');

  const badBlock = await fetch(`${BASE}/api/admin/user/isBlock?userId=abc`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({}),
  });
  assert.equal(badBlock.status, 400);

  const badExplicit = await fetch(`${BASE}/api/admin/user/isBlock?userId=${userA}`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({ isBlocked: 'yes' }),
  });
  assert.equal(badExplicit.status, 400);

  // 先取 token：封禁后登录接口同样会拒绝该账号
  const tokenA = await clientLogin('writer-a@example.test');

  const block = await fetch(`${BASE}/api/admin/user/isBlock/${userA}`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({}),
  });
  assert.equal(block.status, 200);
  assert.equal((await dbUser(userA)).isBlocked, true);

  const blockedWrite = await fetch(
    `${BASE}/api/client/shortVideo/likeOrDislikeOfVideo?videoId=${videoLike}`,
    { method: 'POST', headers: clientHeaders(tokenA) }
  );
  assert.equal(blockedWrite.status, 403);
  assert.equal((await blockedWrite.json()).message, 'Account blocked');

  const unblock = await fetch(`${BASE}/api/admin/user/isBlock?userId=${userA}`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({ isBlocked: false }),
  });
  assert.equal(unblock.status, 200);
  assert.equal((await dbUser(userA)).isBlocked, false);

  const badDelete = await fetch(`${BASE}/api/admin/user/delete/abc`, {
    method: 'DELETE',
    headers: adminHeaders(admin),
  });
  assert.equal(badDelete.status, 400);

  const newUser = await conn.db.collection('users').insertOne({
    name: 'Temp D',
    email: 'temp-d@example.test',
    password: bcrypt.hashSync(PASSWORD, 10),
    coins: 0,
    coin: 0,
    isBlocked: false,
    sessionVersion: 0,
  });
  const deleted = await fetch(`${BASE}/api/admin/user/delete/${newUser.insertedId}`, {
    method: 'DELETE',
    headers: adminHeaders(admin),
  });
  assert.equal(deleted.status, 200);
  assert.equal(await conn.db.collection('users').countDocuments({ _id: newUser.insertedId }), 0);
});

test('集成：后台设置白名单生效且合法更新可用', async () => {
  const admin = await adminLogin();

  const cases = [
    [{ evilField: 1 }, /不允许的字段/],
    [{ maxAdPerDay: 0 }, /超出允许范围/],
    [{ maxAdPerDay: 'abc' }, /必须为数字/],
    [{ subtitleSwitch: 'true' }, /必须为布尔值/],
    [{ stripeSwitch: true }, /不允许的字段/],
    [{ storage: { local: 'yes' } }, /必须为布尔值/],
    [{ currency: 'USD' }, /currency 必须为对象/],
    [{}, /没有可更新/],
  ];
  for (const [body, pattern] of cases) {
    const res = await fetch(`${BASE}/api/admin/setting/updateSetting`, {
      method: 'PUT',
      headers: adminHeaders(admin),
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match((await res.json()).message, pattern);
  }

  const badSettingId = await fetch(`${BASE}/api/admin/setting/updateSetting?settingId=abc`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({ siteName: 'X' }),
  });
  assert.equal(badSettingId.status, 400);
  assert.equal((await badSettingId.json()).message, 'Invalid settingId !');

  const legal = await fetch(`${BASE}/api/admin/setting/updateSetting`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({ siteName: 'Renamed Site', freeEpisodesForNonVip: 3 }),
  });
  assert.equal(legal.status, 200);
  const stored = await dbSetting();
  assert.equal(stored.siteName, 'Renamed Site');
  assert.equal(stored.freeEpisodesForNonVip, 3);

  const legacy = await fetch(`${BASE}/api/admin/setting/updateSetting?settingId=${settingId}`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({
      androidGoogleReward: 'legacy-reward',
      androidGoogleNative: 'legacy-native',
      iosGoogleReward: 'legacy-ios',
    }),
  });
  assert.equal(legacy.status, 200);
  const afterLegacy = await dbSetting();
  assert.equal(afterLegacy.android.google.reward, 'legacy-reward');
  assert.equal(afterLegacy.android.google.native, 'legacy-native');
  assert.equal(afterLegacy.ios.google.reward, 'legacy-ios');

  const badSwitch = await fetch(`${BASE}/api/admin/setting/handleSwitch`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({ field: 'evilSwitch' }),
  });
  assert.equal(badSwitch.status, 400);
  assert.equal((await badSwitch.json()).message, 'Unsupported switch field !');

  const badValue = await fetch(`${BASE}/api/admin/setting/handleSwitch`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({ field: 'googlePlaySwitch', value: 'yes' }),
  });
  assert.equal(badValue.status, 400);
  assert.equal((await badValue.json()).message, 'Switch value must be boolean !');

  const switchOn = await fetch(`${BASE}/api/admin/setting/handleSwitch`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({ field: 'googlePlaySwitch', value: true }),
  });
  assert.equal(switchOn.status, 200);
  assert.equal((await dbSetting()).googlePlaySwitch, true);

  const toggle = await fetch(`${BASE}/api/admin/setting/handleSwitch`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({ field: 'stripeSwitch' }),
  });
  assert.equal(toggle.status, 200);
  assert.equal((await dbSetting()).stripeSwitch, true);

  const badStorageType = await fetch(`${BASE}/api/admin/setting/handleStorageSwitch`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({ type: 'ftp' }),
  });
  assert.equal(badStorageType.status, 400);
  assert.equal((await badStorageType.json()).message, 'Unsupported storage type !');

  const badStorageCombo = await fetch(`${BASE}/api/admin/setting/handleStorageSwitch`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({ awsS3: true, digitalOcean: true, local: false }),
  });
  assert.equal(badStorageCombo.status, 400);
  assert.equal((await badStorageCombo.json()).message, '存储方式必须三选一');

  const storageOk = await fetch(`${BASE}/api/admin/setting/handleStorageSwitch`, {
    method: 'PUT',
    headers: adminHeaders(admin),
    body: JSON.stringify({ type: 'digitalOcean' }),
  });
  assert.equal(storageOk.status, 200);
  const storage = (await dbSetting()).storage;
  assert.deepEqual(storage, { local: false, awsS3: false, digitalOcean: true });

  const fetched = await fetch(`${BASE}/api/admin/setting/fetchSettingByAdmin`, {
    headers: adminHeaders(admin),
  });
  assert.equal(fetched.status, 200);
  assert.equal((await fetched.json()).status, true);
});

test('运营撤片、停用和定时发布状态阻止所有解锁且不扣币', async () => {
  const headers = clientHeaders(await clientLogin('writer-a@example.test'));
  const before = (await dbUser(userA)).coins;
  const series = await conn.db.collection('movieseries').insertOne({ name: '排期验收', isActive: true });
  const video = await conn.db.collection('shortvideos').insertOne({
    movieSeries: { _id: series.insertedId }, episodeNumber: 8, coin: 5, isLocked: true, releaseDate: new Date(0),
  });
  const id = String(video.insertedId);
  for (const state of [
    { takedownStatus: 'takedown' },
    { takedownStatus: 'published', isActive: false },
    { isActive: true, publishAt: new Date(Date.now() + 3600_000) },
  ]) {
    await conn.db.collection('movieseries').updateOne({ _id: series.insertedId }, { $set: state });
    for (const path of ['deductCoinForVideoView', 'unlockEpisodesAutomatically', 'viewAdToUnlockVideo']) {
      const response = await fetch(`${BASE}/api/client/shortVideo/${path}`, {
        method: 'POST', headers, body: JSON.stringify({ shortVideoId: id, shortVideoIds: [id] }),
      });
      assert.equal(response.status, 403, path);
      assert.equal((await response.json()).code, 'playback_forbidden', path);
    }
  }
  assert.equal((await dbUser(userA)).coins, before);
  assert.equal(await conn.db.collection('unlockhistories').countDocuments({ shortVideo: video.insertedId }), 0);
});
