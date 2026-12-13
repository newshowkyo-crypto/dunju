'use strict';

/**
 * L14 账户只读范围回归。
 *
 * 单元层：分页限长、日期窗口校验（格式/合法性/跨度）、ObjectId 校验。
 * 集成层：真实服务上做三类身份矩阵——匿名被拒、本人正常、携带他人 userId 时
 * 仍只返回本人数据；覆盖本人资料/余额、金币流水、支付历史、解锁历史、片单、
 * 观看历史、广告观看次数；并验证分页上限与日期窗口实际生效。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('./helpers/test-db');
const bcrypt = require('bcryptjs');

const { parsePage, parseDateWindow, dateRangeFilter, validId } = require('../lib/read-policy');

// ===== 单元层 =====

test('分页：start 至少为 1，limit 收敛到 [1, maxLimit]', () => {
  assert.deepEqual(parsePage({}, {}), { start: 1, limit: 50 });
  assert.deepEqual(parsePage({ start: '0', limit: '-5' }, {}), { start: 1, limit: 50 });
  assert.deepEqual(parsePage({ start: '3', limit: '100000' }, { defaultLimit: 50, maxLimit: 100 }), {
    start: 3,
    limit: 100,
  });
  assert.deepEqual(parsePage({ start: 'abc', limit: '' }, { defaultLimit: 20, maxLimit: 40 }), {
    start: 1,
    limit: 20,
  });
  assert.equal(validId(new mongoose.Types.ObjectId().toHexString()), true);
  assert.equal(validId('not-an-id'), false);
});

test('日期窗口：All 直通；单侧缺失/非法格式/非法日期/倒序/跨度过大均拒绝', () => {
  assert.deepEqual(parseDateWindow({ startDate: 'All', endDate: 'All' }), {
    ok: true,
    startAt: null,
    endAt: null,
  });
  assert.equal(parseDateWindow({ startDate: '', endDate: '' }).ok, true);

  assert.equal(parseDateWindow({ startDate: '2026-12-01', endDate: 'All' }).ok, false);
  assert.equal(parseDateWindow({ startDate: '2026/12/01', endDate: '2026-12-31' }).ok, false);
  assert.equal(parseDateWindow({ startDate: '2026-02-31', endDate: '2026-03-01' }).ok, false);
  assert.equal(parseDateWindow({ startDate: '2026-12-31', endDate: '2026-12-01' }).ok, false);
  const tooWide = parseDateWindow({ startDate: '2026-01-01', endDate: '2026-12-31' });
  assert.equal(tooWide.ok, false);
  assert.match(tooWide.error, /跨度/);
  const ok = parseDateWindow({ startDate: '2026-12-01', endDate: '2026-12-31' });
  assert.equal(ok.ok, true);
  assert.equal(ok.startAt.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(ok.endAt.toISOString(), '2026-12-31T00:00:00.000Z');
  assert.equal(dateRangeFilter(ok).$lt.toISOString(), '2027-01-01T00:00:00.000Z');
});

// ===== 集成层 =====

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L14_API_PORT || 18114);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l14_read');
const CLIENT_KEY = 'l14-client-key';
const PASSWORD = 'ReadPolicyPassw0rd!14';
const JWT_SECRET = 'l14-integration-secret-0123456789';

let child = null;
let userA;
let userB;
let watchAId;
let watchBId;

before(async () => {
  const conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
    const userRows = await conn.db.collection('users').insertMany([
      {
        name: 'Owner A',
        email: 'owner-a@example.test',
        password: bcrypt.hashSync(PASSWORD, 10),
        coins: 111,
        isBlocked: false,
        sessionVersion: 0,
        adWatchDate: new Date().toISOString().split('T')[0],
        adWatchCount: 7,
      },
      {
        name: 'Owner B',
        email: 'owner-b@example.test',
        password: bcrypt.hashSync(PASSWORD, 10),
        coins: 222,
        isBlocked: false,
        sessionVersion: 0,
        adWatchDate: new Date().toISOString().split('T')[0],
        adWatchCount: 2,
      },
    ]);
    userA = userRows.insertedIds[0];
    userB = userRows.insertedIds[1];

    const series = await conn.db.collection('movieseries').insertMany([
      { name: 'Series A', type: 2 },
      { name: 'Series B', type: 2 },
    ]);
    const seriesA = series.insertedIds[0];
    const seriesB = series.insertedIds[1];

    const videoA = new mongoose.Types.ObjectId();
    const videoB = new mongoose.Types.ObjectId();
    const watchRows = await conn.db.collection('watchhistories').insertMany([
      { user: userA, shortVideo: videoA, watchedAt: new Date() },
      { user: userB, shortVideo: videoB, watchedAt: new Date() },
    ]);
    watchAId = watchRows.insertedIds[0];
    watchBId = watchRows.insertedIds[1];

    const coinRows = [
      { userId: userA, coin: 10, type: 3, createdAt: new Date('2026-11-01T10:00:00Z') },
      { userId: userA, coin: 20, type: 1, createdAt: new Date('2026-12-01T09:00:00Z') },
      { userId: userA, coin: 30, type: 2, bizKey: 'internal', memo: 'private', createdAt: new Date('2026-12-05T09:00:00Z') },
      { userId: userB, coin: 99, type: 3, createdAt: new Date('2026-12-03T09:00:00Z') },
    ];
    for (let i = 0; i < 105; i += 1) {
      coinRows.push({
        userId: userA,
        coin: 1,
        type: 2,
        createdAt: new Date(`2026-12-${10 + Math.floor(i / 100)}T00:00:0${i % 10}Z`),
      });
    }
    await conn.db.collection('coinhistories').insertMany(coinRows);

    await conn.db.collection('paymenthistories').insertMany([
      { user: userA, planType: 'coin', price: 99, createdAt: new Date() },
      { user: userB, planType: 'vip', price: 999, createdAt: new Date() },
    ]);
    await conn.db.collection('unlockhistories').insertMany([
      { user: userA, coinSpent: -5, uniqueId: 'UA', createdAt: new Date() },
      { user: userB, coinSpent: -7, uniqueId: 'UB', createdAt: new Date() },
    ]);
    await conn.db.collection('uservideolists').insertMany([
      { user: userA, movieSeries: seriesA },
      { user: userB, movieSeries: seriesB },
    ]);
  } finally {
    await conn.close();
  }

  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      NODE_ENV: 'test',
      CLIENT_KEY,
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
  const conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }
});

async function login(email) {
  const res = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const body = await res.json();
  assert.equal(body.status, true, `${email} 登录失败`);
  return body.data.token;
}

function authHeaders(token) {
  return { key: CLIENT_KEY, Authorization: `Bearer ${token}` };
}

const PRIVATE_ROUTES = [
  '/api/client/user/fetchProfile',
  '/api/client/history/fetchCoinHistoryByUser?startDate=All&endDate=All',
  '/api/client/history/fetchCoinplanHistoryOfUser',
  '/api/client/history/getEpisodeUnlockHistory',
  '/api/client/userVideoList/getAllVideosAddedToMyListByUser',
  '/api/client/watchHistory/getWatchHistory',
  '/api/client/adRewardCoin/getAdRewardByUser',
];

test('集成：匿名访问全部私有只读接口一律 401', async () => {
  for (const route of PRIVATE_ROUTES) {
    const res = await fetch(`${BASE}${route}`, { headers: { key: CLIENT_KEY } });
    assert.equal(res.status, 401, `${route} 未拒绝匿名访问`);
  }
});

test('集成：本人资料与余额以会话为准（携带他人 userId 仍返回本人）', async () => {
  const tokenA = await login('owner-a@example.test');
  const tokenB = await login('owner-b@example.test');

  const self = await fetch(`${BASE}/api/client/user/fetchProfile`, {
    headers: authHeaders(tokenA),
  });
  assert.equal(self.status, 200);
  const selfBody = await self.json();
  assert.equal(selfBody.data.email, 'owner-a@example.test');
  assert.equal(selfBody.data.coins, 111);

  // 旧前端链接形态：query 传入他人 id 也必须被忽略
  const spoof = await fetch(`${BASE}/api/client/user/fetchProfile?userId=${userB}`, {
    headers: authHeaders(tokenA),
  });
  const spoofBody = await spoof.json();
  assert.equal(spoofBody.data.email, 'owner-a@example.test');
  assert.equal(spoofBody.data.coins, 111);
  assert.notEqual(spoofBody.data.email, 'owner-b@example.test');

  const bSelf = await fetch(`${BASE}/api/client/user/fetchProfile?userId=${userA}`, {
    headers: authHeaders(tokenB),
  });
  const bBody = await bSelf.json();
  assert.equal(bBody.data.email, 'owner-b@example.test');
  assert.equal(bBody.data.coins, 222);
});

test('集成：金币流水只返回本人，日期窗口生效且拒绝超宽窗口', async () => {
  const tokenA = await login('owner-a@example.test');
  const tokenB = await login('owner-b@example.test');

  const all = await fetch(
    `${BASE}/api/client/history/fetchCoinHistoryByUser?startDate=All&endDate=All&start=1&limit=10`,
    { headers: authHeaders(tokenA) }
  );
  const allBody = await all.json();
  assert.equal(allBody.status, true);
  assert.ok(allBody.data.length <= 10);
  assert.ok(allBody.data.every((row) => String(row.userId) === String(userA)));

  const spoof = await fetch(
    `${BASE}/api/client/history/fetchCoinHistoryByUser?userId=${userB}&startDate=All&endDate=All`,
    { headers: authHeaders(tokenA) }
  );
  const spoofBody = await spoof.json();
  assert.ok(spoofBody.data.every((row) => String(row.userId) === String(userA)));

  const december = await fetch(
    `${BASE}/api/client/history/fetchCoinHistoryByUser?startDate=2026-12-01&endDate=2026-12-31&limit=1000`,
    { headers: authHeaders(tokenA) }
  );
  const decBody = await december.json();
  assert.equal(decBody.status, true);
  // 12 月记录超过 100 条（12-01、12-05 + 批量 105 条），上限 100 生效
  assert.equal(decBody.data.length, 100);
  assert.ok(
    decBody.data.every((row) => {
      const t = new Date(row.createdAt).getTime();
      return t >= new Date('2026-12-01T00:00:00Z').getTime() && t <= new Date('2026-12-31T00:00:00Z').getTime();
    })
  );

  const narrow = await fetch(
    `${BASE}/api/client/history/fetchCoinHistoryByUser?startDate=2026-12-04&endDate=2026-12-06`,
    { headers: authHeaders(tokenA) }
  );
  const narrowBody = await narrow.json();
  assert.equal(narrowBody.data.filter((r) => r.coin === 30).length, 1);
  assert.equal(narrowBody.data[0].type, 2);
  assert.equal(narrowBody.data[0].bizKey, undefined);
  assert.equal(narrowBody.data[0].memo, undefined);

  const tooWide = await fetch(
    `${BASE}/api/client/history/fetchCoinHistoryByUser?startDate=2026-01-01&endDate=2026-12-31`,
    { headers: authHeaders(tokenA) }
  );
  assert.equal(tooWide.status, 400);

  const badFormat = await fetch(
    `${BASE}/api/client/history/fetchCoinHistoryByUser?startDate=2026/12/01&endDate=2026-12-31`,
    { headers: authHeaders(tokenA) }
  );
  assert.equal(badFormat.status, 400);

  const bCoin = await fetch(
    `${BASE}/api/client/history/fetchCoinHistoryByUser?userId=${userA}&startDate=All&endDate=All`,
    { headers: authHeaders(tokenB) }
  );
  const bBody = await bCoin.json();
  assert.ok(bBody.data.every((row) => String(row.userId) === String(userB)));
});

test('集成：支付与解锁历史只返回本人', async () => {
  const tokenA = await login('owner-a@example.test');
  const tokenB = await login('owner-b@example.test');

  const payA = await (
    await fetch(`${BASE}/api/client/history/fetchCoinplanHistoryOfUser?userId=${userB}`, {
      headers: authHeaders(tokenA),
    })
  ).json();
  assert.equal(payA.status, true);
  assert.equal(payA.data.length, 1);
  assert.equal(payA.data[0].price, 99);

  const payB = await (
    await fetch(`${BASE}/api/client/history/fetchCoinplanHistoryOfUser?userId=${userA}`, {
      headers: authHeaders(tokenB),
    })
  ).json();
  assert.equal(payB.data.length, 1);
  assert.equal(payB.data[0].price, 999);

  const unlockA = await (
    await fetch(`${BASE}/api/client/history/getEpisodeUnlockHistory?userId=${userB}`, {
      headers: authHeaders(tokenA),
    })
  ).json();
  assert.equal(unlockA.data.length, 1);
  assert.equal(unlockA.data[0].uniqueId, 'UA');

  const unlockB = await (
    await fetch(`${BASE}/api/client/history/getEpisodeUnlockHistory?userId=${userA}`, {
      headers: authHeaders(tokenB),
    })
  ).json();
  assert.equal(unlockB.data.length, 1);
  assert.equal(unlockB.data[0].uniqueId, 'UB');
});

test('集成：片单、观看历史、广告次数均以本人为准', async () => {
  const tokenA = await login('owner-a@example.test');
  const tokenB = await login('owner-b@example.test');

  const listA = await (
    await fetch(`${BASE}/api/client/userVideoList/getAllVideosAddedToMyListByUser?userId=${userB}`, {
      headers: authHeaders(tokenA),
    })
  ).json();
  assert.equal(listA.status, true);
  assert.equal(listA.data.length, 1);
  assert.equal(listA.data[0].name, 'Series A');

  const listB = await (
    await fetch(`${BASE}/api/client/userVideoList/getAllVideosAddedToMyListByUser?userId=${userA}`, {
      headers: authHeaders(tokenB),
    })
  ).json();
  assert.equal(listB.data.length, 1);
  assert.equal(listB.data[0].name, 'Series B');

  const watchA = await (
    await fetch(`${BASE}/api/client/watchHistory/getWatchHistory?userId=${userB}&limit=50`, {
      headers: authHeaders(tokenA),
    })
  ).json();
  assert.equal(watchA.status, true);
  assert.equal(watchA.data.length, 1);
  assert.equal(String(watchA.data[0]._id), String(watchAId));
  assert.notEqual(String(watchA.data[0]._id), String(watchBId));

  const watchB = await (
    await fetch(`${BASE}/api/client/watchHistory/getWatchHistory?limit=50`, {
      headers: authHeaders(tokenB),
    })
  ).json();
  const watchAIds = watchA.data.map((r) => String(r._id)).sort();
  const watchBIds = watchB.data.map((r) => String(r._id)).sort();
  assert.notDeepEqual(watchAIds, watchBIds);

  const adA = await (
    await fetch(`${BASE}/api/client/adRewardCoin/getAdRewardByUser?userId=${userB}`, {
      headers: authHeaders(tokenA),
    })
  ).json();
  assert.equal(adA.userWatchAds.count, 7);

  const adB = await (
    await fetch(`${BASE}/api/client/adRewardCoin/getAdRewardByUser?userId=${userA}`, {
      headers: authHeaders(tokenB),
    })
  ).json();
  assert.equal(adB.userWatchAds.count, 2);
});


test('片单操作按目标状态重试不会反向切换，且忽略传入的另一账号', async () => {
  const a = await login('owner-a@example.test');
  const b = await login('owner-b@example.test');
  const list = async (token) => (await (await fetch(BASE + '/api/client/userVideoList/getAllVideosAddedToMyListByUser',
    { headers: authHeaders(token) })).json()).data;
  const [film] = await list(b);
  for (const inList of [true, true, false, false]) {
    const result = await fetch(BASE + '/api/client/userVideoList/videoAddedToMyListByUser?movieSeriesId=' + film._id + '&userId=' + userB, {
      method: 'POST', headers: { ...authHeaders(a), 'Content-Type': 'application/json' },
      body: JSON.stringify({ inList }),
    });
    assert.equal((await result.json()).data.inList, inList);
    const matches = (rows) => rows.filter((item) => item._id === film._id).length;
    assert.equal(matches(await list(a)), inList ? 1 : 0);
    assert.equal(matches(await list(b)), 1);
  }
});
