'use strict';

/**
 * L67 私有状态公开投影（隔离库集成回归）。
 *
 * 验收：匿名仅见公开字段，本人既有体验通过，私有字段不进入公开 HTML、JSON 或缓存。
 * - loadMovieSeriesVideosForUser：私有投影只绑定有效会话；请求里的 userId 一律忽略；
 *   匿名响应不得含 userInfo / isAddedToList / 已解锁地址。
 * - getVideosGroupedByMovieSeries：点赞、片单、解锁态只来自会话用户；匿名退回公开投影。
 * - fetchMediaCollection?userId=：观看历史必须由有效会话取回，且只取会话主体自己。
 * - fetchNewReleasesForUser：用户维度接口必须持有有效会话。
 * - 所有随会话变化的响应禁止共享缓存（Cache-Control: no-store + Vary: Authorization）。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const { signClientToken } = require('../lib/session');

const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l67_projection', 'PROJECTION_MONGO_URI');
const CLIENT_KEY = 'l67-client-key-0123456789';
const JWT_SECRET = 'l67-jwt-secret-0123456789abcdef';
const API_DIR = path.resolve(__dirname, '..');

const SERIES_A = new mongoose.Types.ObjectId('6670400000000000000000a1');
const SERIES_B = new mongoose.Types.ObjectId('6670400000000000000000b1');
const USER_1 = new mongoose.Types.ObjectId('6670400000000000000000c1');
const USER_2 = new mongoose.Types.ObjectId('6670400000000000000000c2');

const PAST = new Date('2026-10-01T00:00:00.000Z');
const FUTURE_VIP = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

let app;
let server;
let base;

before(async () => {
  process.env.CLIENT_KEY = CLIENT_KEY;
  process.env.JWT_SECRET = JWT_SECRET;
  await connectTestMongoose(MONGO_URI, { serverSelectionTimeoutMS: 10000 });
  const db = mongoose.connection.db;
  await dropGuarded(db);

  const MovieSeries = require('../models/MovieSeries');
  const ShortVideo = require('../models/ShortVideo');
  const User = require('../models/User');
  const UserVideoList = require('../models/UserVideoList');
  const UnlockHistory = require('../models/UnlockHistory');
  const WatchHistory = require('../models/WatchHistory');
  const Setting = require('../models/Setting');

  await Setting.create({ freeEpisodesForNonVip: 2 });
  await MovieSeries.create([
    {
      _id: SERIES_A,
      name: '玫瑰荆棘',
      description: '旧简介',
      thumbnail: '/media/a.jpg',
      category: '都市情感',
      isActive: true,
      releaseDate: PAST,
      publishAt: PAST,
      totalShortVideos: 3,
      views: 10,
    },
    {
      _id: SERIES_B,
      name: '会员剧',
      isActive: true,
      vipUnlock: true,
      releaseDate: PAST,
      publishAt: PAST,
      totalShortVideos: 1,
      views: 5,
    },
  ]);

  const [a1, a2, a3, b1] = await ShortVideo.create([
    { movieSeries: { _id: SERIES_A, name: '玫瑰荆棘' }, episodeNumber: 1, coin: 10, isLocked: false, videoUrl: '/media/a1.mp4', videoImage: '/media/a1.jpg' },
    { movieSeries: { _id: SERIES_A, name: '玫瑰荆棘' }, episodeNumber: 2, coin: 10, isLocked: true, videoUrl: '/media/a2.mp4', videoImage: '/media/a2.jpg' },
    { movieSeries: { _id: SERIES_A, name: '玫瑰荆棘' }, episodeNumber: 3, coin: 10, isLocked: true, videoUrl: '/media/a3.mp4', videoImage: '/media/a3.jpg' },
    { movieSeries: { _id: SERIES_B, name: '会员剧' }, episodeNumber: 1, coin: 10, isLocked: true, videoUrl: '/media/b1.mp4', videoImage: '/media/b1.jpg' },
  ]);

  await User.create([
    {
      _id: USER_1,
      name: 'User One',
      email: 'u1@example.test',
      password: 'L67-Passw0rd!',
      coins: 500,
      sessionVersion: 0,
    },
    {
      _id: USER_2,
      name: 'User Two',
      email: 'u2@example.test',
      password: 'L67-Passw0rd!',
      coins: 1200,
      plan: 'vip',
      planExpiry: FUTURE_VIP,
      sessionVersion: 7,
    },
  ]);

  // USER_1 的私有状态：已解锁第 3 集、加入片单、点赞第 1 集、有观看历史。
  await UnlockHistory.create({
    user: USER_1,
    shortVideo: a3._id,
    coinSpent: 10,
    unlockType: 'coin',
    bizKey: 'l67-u1-a3',
  });
  await UserVideoList.create({ user: USER_1, movieSeries: SERIES_A, shortVideo: a3._id });
  await User.updateOne(
    { _id: USER_1 },
    { $set: { likedVideos: [{ shortVideo: a1._id }] } }
  );
  await WatchHistory.create([
    { user: USER_1, shortVideo: a1._id, movieSeries: SERIES_A, watchedAt: new Date('2026-12-01T00:00:00Z') },
    { user: USER_2, shortVideo: a2._id, movieSeries: SERIES_A, watchedAt: new Date('2026-12-02T00:00:00Z') },
  ]);

  app = express();
  app.use(express.json());
  app.use('/api/client/movieSeries', require('../routes/client/movieSeries'));
  app.use('/api/client/shortVideo', require('../routes/client/shortVideo'));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  try {
    await dropGuarded(mongoose.connection);
  } catch {}
  await mongoose.disconnect();
});

function tokenFor(userId, sessionVersion = 0) {
  return signClientToken({ _id: userId, sessionVersion }, { JWT_SECRET });
}

async function get(apiPath, { token, headers = {} } = {}) {
  const h = { key: CLIENT_KEY, ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${apiPath}`, { headers: h });
  const body = await res.json().catch(() => null);
  return { status: res.status, body, headers: res.headers };
}

function detail(seriesId, extra = '') {
  return `/api/client/shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=${seriesId}&region=us${extra}`;
}

function byEpisode(body, n) {
  return (body.data.videos || []).find((v) => Number(v.episodeNumber) === n);
}

test('详情：匿名即使伪造 userId 也只能拿到公开投影', async () => {
  const { status, body } = await get(detail(SERIES_A, `&userId=${USER_1}`));
  assert.equal(status, 200);
  assert.equal(body.status, true);
  assert.equal(body.userInfo, null, '匿名响应不得携带余额/VIP/广告额度');
  assert.equal(byEpisode(body, 1).isLike, false);
  assert.equal(byEpisode(body, 1).playbackStatus, 'free_preview');
  assert.equal(body.data.isAddedToList, false, '匿名不得看到他人片单状态');
  assert.equal(byEpisode(body, 3).isLocked, true, '未授权付费集保持锁定');
  assert.equal(byEpisode(body, 3).videoUrl, '', '未授权付费集不得泄露地址');
  assert.equal(byEpisode(body, 1).videoUrl, '/media/a1.mp4', '公开试看集仍可播放');
});

test('详情：无效或已撤销会话按公开投影处理', async () => {
  const bad = await get(detail(SERIES_A, `&userId=${USER_1}`), { token: 'not-a-token' });
  assert.equal(bad.status, 200);
  assert.equal(bad.body.userInfo, null);
  assert.equal(bad.body.data.isAddedToList, false);
  assert.equal(byEpisode(bad.body, 3).videoUrl, '');

  const revoked = await get(detail(SERIES_A, `&userId=${USER_1}`), {
    token: tokenFor(USER_1, 999),
  });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.userInfo, null);
  assert.equal(byEpisode(revoked.body, 3).videoUrl, '');
});

test('详情：有效会话返回本人私有投影，且忽略请求传入的 userId', async () => {
  const own = await get(detail(SERIES_A, `&userId=${USER_2}`), {
    token: tokenFor(USER_1, 0),
  });
  assert.equal(own.status, 200);
  assert.equal(own.body.data.isAddedToList, true);
  assert.equal(byEpisode(own.body, 1).isLike, true);
  assert.equal(own.body.userInfo.coin, 500);
  assert.equal(byEpisode(own.body, 3).isLocked, false, '本人已解锁集应可播');
  assert.equal(byEpisode(own.body, 3).videoUrl, '/media/a3.mp4');

  const other = await get(detail(SERIES_A, `&userId=${USER_1}`), {
    token: tokenFor(USER_2, 7),
  });
  assert.equal(other.body.data.isAddedToList, false, '不得借用请求 userId 看到他人片单');
  assert.notEqual(other.body.userInfo.coin, 500, '不得返回他人余额');
  assert.equal(other.body.userInfo.isVip, true, '本人 VIP 状态正常');
  // USER_2 是 VIP：地址可见属本人既有体验；关键是未继承 USER_1 的片单/余额。

  // 本人 VIP 既有体验：会员剧地址可见
  const vip = await get(detail(SERIES_B), { token: tokenFor(USER_2, 7) });
  assert.equal(byEpisode(vip.body, 1).isLocked, false);
  assert.equal(byEpisode(vip.body, 1).videoUrl, '/media/b1.mp4');
});

test('推荐分组：匿名/伪造 userId 只能得到公开投影', async () => {
  const url = `/api/client/shortVideo/getVideosGroupedByMovieSeries?start=1&limit=10&userId=${USER_1}`;
  const { status, body } = await get(url);
  assert.equal(status, 200);
  const rowA = body.data.find((s) => String(s._id) === String(SERIES_A));
  assert.ok(rowA);
  assert.equal(rowA.isAddedList, false, '匿名不得看到他人片单状态');
  assert.equal(rowA.videos.isLike, false, '匿名不得看到他人点赞状态');
  assert.equal(rowA.totalLockedVideos, 1, '匿名锁定数必须按公开授权口径');
  assert.equal(rowA.videos.videoUrl, '/media/a1.mp4', '免费集仍可播放');
  const rowB = body.data.find((s) => String(s._id) === String(SERIES_B));
  assert.equal(rowB.videos.isLocked, true);
  assert.equal(rowB.videos.videoUrl, '', '会员剧对非 VIP 不得给出地址');
});

test('推荐分组：有效会话返回本人状态，伪造 userId 被忽略', async () => {
  const own = await get(
    `/api/client/shortVideo/getVideosGroupedByMovieSeries?start=1&limit=10&userId=${USER_2}`,
    { token: tokenFor(USER_1, 0) }
  );
  const ownRow = own.body.data.find((s) => String(s._id) === String(SERIES_A));
  assert.equal(ownRow.isAddedList, true);
  assert.equal(ownRow.videos.isLike, true);
  assert.equal(ownRow.totalLockedVideos, 0, '本人已解锁集不计入锁定');

  const other = await get(
    `/api/client/shortVideo/getVideosGroupedByMovieSeries?start=1&limit=10&userId=${USER_1}`,
    { token: tokenFor(USER_2, 7) }
  );
  const otherRow = other.body.data.find((s) => String(s._id) === String(SERIES_A));
  assert.equal(otherRow.isAddedList, false, '不得用请求 userId 伪装成他人');
  assert.equal(otherRow.videos.isLike, false);
});

test('推荐分页在跳过空剧、预告、撤下、排期和地区限制之后按偏移量返回', async () => {
  const MovieSeries = require('../models/MovieSeries');
  const ShortVideo = require('../models/ShortVideo');
  const docs = await MovieSeries.create([
    { name: '空剧' }, { name: '预告' }, { name: '撤下', takedownStatus: 'takedown' },
    { name: '排期', publishAt: new Date(Date.now() + 86400000) }, { name: '授权', allowedRegions: ['JP'] },
    { name: '新剧', nameLocalized: { 'en-US': 'New show' } },
  ]);
  const ids = docs.map((v) => v._id);
  try {
    await ShortVideo.create(docs.slice(1).map((doc, i) => ({
      movieSeries: { _id: doc._id }, episodeNumber: i ? 1 : 0, videoUrl: '/media/a1.mp4',
    })));
    const list = async (start) => (await get('/api/client/shortVideo/getVideosGroupedByMovieSeries?limit=2&locale=en-US&region=US&start=' + start)).body;
    const a = await list(1);
    assert.equal(a.nextStart, 3);
    const b = await list(a.nextStart);
    assert.equal(b.nextStart, null);
    const all = [...a.data, ...b.data];
    assert.deepEqual(all.map((v) => v._id).sort(), [SERIES_A, SERIES_B, docs[5]._id].map(String).sort());
    assert.equal(all.find((v) => v._id === String(docs[5]._id)).movieSeriesName, 'New show');
  } finally {
    await ShortVideo.deleteMany({ 'movieSeries._id': { $in: ids } });
    await MovieSeries.deleteMany({ _id: { $in: ids } });
  }
});

test('媒体合集：观看历史必须持有效会话且只取本人', async () => {
  const anon = await get(`/api/client/movieSeries/fetchMediaCollection?userId=${USER_1}`);
  assert.equal(anon.status, 401, '匿名不得读取观看历史');
  assert.ok(!Array.isArray(anon.body?.videos), '匿名历史响应不得含数据');

  const own = await get(`/api/client/movieSeries/fetchMediaCollection?userId=${USER_2}`, {
    token: tokenFor(USER_1, 0),
  });
  assert.equal(own.status, 200);
  assert.equal(own.body.status, true);
  assert.equal(own.body.videos.length, 1);
  assert.equal(Number(own.body.videos[0].currentEpisode), 1, '应返回 USER_1 自己的第 1 集记录');

  const two = await get(`/api/client/movieSeries/fetchMediaCollection?userId=${USER_1}`, {
    token: tokenFor(USER_2, 7),
  });
  assert.equal(two.body.videos.length, 1);
  assert.equal(Number(two.body.videos[0].currentEpisode), 2, '应返回 USER_2 自己的第 2 集记录');
});

test('新用户上架接口：必须持有效会话', async () => {
  const anon = await get(`/api/client/movieSeries/fetchNewReleasesForUser?userId=${USER_1}`);
  assert.equal(anon.status, 401);

  const own = await get(`/api/client/movieSeries/fetchNewReleasesForUser?userId=${USER_2}`, {
    token: tokenFor(USER_1, 0),
  });
  assert.equal(own.status, 200);
  assert.equal(own.body.status, true);
  assert.ok(Array.isArray(own.body.videos));
});

test('缓存边界：随会话变化的响应禁止共享缓存', async () => {
  const anon = await get(detail(SERIES_A));
  assert.match(anon.headers.get('cache-control') || '', /no-store/);
  assert.match((anon.headers.get('vary') || '').toLowerCase(), /authorization/);

  const own = await get(detail(SERIES_A), { token: tokenFor(USER_1, 0) });
  assert.match(own.headers.get('cache-control') || '', /no-store/);
  assert.match((own.headers.get('vary') || '').toLowerCase(), /authorization/);

  const history = await get(`/api/client/movieSeries/fetchMediaCollection?userId=${USER_1}`, {
    token: tokenFor(USER_1, 0),
  });
  assert.match(history.headers.get('cache-control') || '', /no-store/);

  const feed = await get(
    `/api/client/shortVideo/getVideosGroupedByMovieSeries?start=1&limit=5`,
    { token: tokenFor(USER_1, 0) }
  );
  assert.match(feed.headers.get('cache-control') || '', /no-store/);
});


test('观看历史按剧取最近一集，返回断点和时间', async () => {
  const WatchHistory = require('../models/WatchHistory');
  const second = await WatchHistory.findOne({ user: USER_2 }).lean();
  const row = await WatchHistory.create({
    user: USER_1, shortVideo: second.shortVideo, movieSeries: SERIES_A,
    watchedAt: new Date('2026-12-03T12:30:00Z'), currentWatchTime: 18,
  });
  try {
    const { body } = await get('/api/client/movieSeries/fetchMediaCollection?userId=' + USER_1, { token: tokenFor(USER_1, 0) });
    assert.equal(body.videos.length, 1);
    assert.equal(body.videos[0].currentEpisode, 2);
    assert.equal(body.videos[0].currentWatchTime, 18);
    assert.equal(body.videos[0].watchedAt, row.watchedAt.toISOString());
    assert.equal(body.videos[0].videoId, String(second.shortVideo));
  } finally {
    await WatchHistory.deleteOne({ _id: row._id });
  }
});

test('观看历史按视频当前所属剧合并，最近一集已删除时保留上一条有效断点', async () => {
  const WatchHistory = require('../models/WatchHistory');
  const ShortVideo = require('../models/ShortVideo');
  const moved = await ShortVideo.findOne({ 'movieSeries._id': SERIES_B }).lean();
  const rows = await WatchHistory.create([
    { user: USER_1, shortVideo: moved._id, movieSeries: SERIES_A,
      watchedAt: new Date('2026-12-04T00:00:00Z'), currentWatchTime: 23 },
    { user: USER_1, shortVideo: new mongoose.Types.ObjectId(), movieSeries: SERIES_A,
      watchedAt: new Date('2026-12-05T00:00:00Z'), currentWatchTime: 33 },
  ]);
  try {
    const { body } = await get('/api/client/movieSeries/fetchMediaCollection?userId=' + USER_1, { token: tokenFor(USER_1) });
    assert.deepEqual(body.videos.map((v) => v._id), [String(SERIES_B), String(SERIES_A)]);
    assert.equal(body.videos[0].videoId, String(moved._id));
    assert.equal(body.videos[0].currentWatchTime, 23);
    assert.equal(body.videos[1].currentEpisode, 1);
    assert.deepEqual(body.removedVideoIds, [String(rows[1].shortVideo)], '仅标识服务端确认已经删除的历史视频');
    const other = await get('/api/client/movieSeries/fetchMediaCollection?userId=' + USER_1, { token: tokenFor(USER_2, 7) });
    assert.deepEqual(other.body.removedVideoIds, [], '已删除视频信息也只取当前登录账号');
  } finally {
    await WatchHistory.deleteMany({ _id: { $in: rows.map((row) => row._id) } });
  }
});
