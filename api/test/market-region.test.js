'use strict';

/**
 * L68 统一地区授权与语言偏好来源（隔离库集成回归）。
 *
 * 口径：
 * - 语言（locale）只决定展示文案，不得推导版权地区；
 * - 地区只来自显式市场信号（?region= / ?market= / x-region 头）或部署批准的默认市场；
 * - MARKET_REGIONS 是部署批准的市场白名单，未批准地区按未知处理；
 * - 目录、详情、解锁、媒体凭证与静态分发使用同一解析结果；
 * - 未知地区在「声明了 allowedRegions」的内容上保守拒绝。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const {
  normalizeRegion,
  parseApprovedMarkets,
  resolveMarketRegion,
  resolveRequestMarketRegion,
} = require('../services/market-region');
const {
  parseUploadsPath,
  authorizeStoredMedia,
} = require('../services/media-storage');
const { signClientToken } = require('../lib/session');

const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l68_region', 'MARKET_REGION_MONGO_URI');
const CLIENT_KEY = 'l68-client-key-0123456789';
const JWT_SECRET = 'l68-jwt-secret-0123456789abcdef';
const API_DIR = path.resolve(__dirname, '..');

const OPEN = new mongoose.Types.ObjectId('6680400000000000000000a1');
const SA_ONLY = new mongoose.Types.ObjectId('6680400000000000000000b1');
const US_SA = new mongoose.Types.ObjectId('6680400000000000000000c1');
const PAID_SA = new mongoose.Types.ObjectId('6680400000000000000000d1');
const USER = new mongoose.Types.ObjectId('6680400000000000000000e1');

const PAST = new Date('2026-10-01T00:00:00.000Z');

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
  const Setting = require('../models/Setting');

  await Setting.create({ freeEpisodesForNonVip: 2 });
  await MovieSeries.create([
    { _id: OPEN, name: '全域剧', isActive: true, releaseDate: PAST, publishAt: PAST, views: 3, totalShortVideos: 1 },
    { _id: SA_ONLY, name: '沙特专属', isActive: true, allowedRegions: ['sa'], releaseDate: PAST, publishAt: PAST, views: 2, totalShortVideos: 1 },
    { _id: US_SA, name: '美沙双语区', isActive: true, allowedRegions: ['us', 'sa'], releaseDate: PAST, publishAt: PAST, views: 1, totalShortVideos: 1 },
    { _id: PAID_SA, name: '沙特付费剧', isActive: true, allowedRegions: ['sa'], releaseDate: PAST, publishAt: PAST, views: 0, totalShortVideos: 1 },
  ]);
  await ShortVideo.create([
    { _id: new mongoose.Types.ObjectId('6680400000000000000001a1'), movieSeries: { _id: OPEN, name: '全域剧' }, episodeNumber: 1, coin: 0, isLocked: false, videoUrl: '/uploads/open-free.mp4', videoImage: '/media/open.jpg' },
    { _id: new mongoose.Types.ObjectId('6680400000000000000001b1'), movieSeries: { _id: SA_ONLY, name: '沙特专属' }, episodeNumber: 1, coin: 0, isLocked: false, videoUrl: '/uploads/sa-free.mp4', videoImage: '/media/sa.jpg' },
    { _id: new mongoose.Types.ObjectId('6680400000000000000001c1'), movieSeries: { _id: US_SA, name: '美沙双语区' }, episodeNumber: 1, coin: 0, isLocked: false, videoUrl: '/uploads/us-sa-free.mp4', videoImage: '/media/us-sa.jpg' },
    { _id: new mongoose.Types.ObjectId('6680400000000000000001d1'), movieSeries: { _id: PAID_SA, name: '沙特付费剧' }, episodeNumber: 1, coin: 10, isLocked: true, videoUrl: '/uploads/sa-paid.mp4', videoImage: '/media/sa-paid.jpg' },
  ]);
  await User.create({
    _id: USER,
    name: 'Region User',
    email: 'region@example.test',
    password: 'L68-Passw0rd!',
    coins: 500,
    sessionVersion: 0,
  });

  app = express();
  app.use(express.json());
  app.use('/api/client/movieSeries', require('../routes/client/movieSeries'));
  app.use('/api/client/shortVideo', require('../routes/client/shortVideo'));
  app.use('/api/client/media', require('../routes/client/media'));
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

async function post(apiPath, { token, body = {}, headers = {} } = {}) {
  const h = { key: CLIENT_KEY, 'content-type': 'application/json', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${apiPath}`, {
    method: 'POST',
    headers: h,
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json, headers: res.headers };
}

function ids(rows) {
  return (rows || []).map((r) => String(r._id)).sort();
}

// ---- 纯函数：地区来源与批准市场 ----

test('单元：批准市场白名单归一化并去重', () => {
  const parsed = parseApprovedMarkets(' sa, US ,,, mx ');
  assert.equal(parsed.configured, true);
  assert.deepEqual(parsed.regions, ['sa', 'us', 'mx']);
  assert.deepEqual(parseApprovedMarkets('   '), { configured: false, regions: [] });
});

test('单元：地区只取显式信号，绝不从 locale 推导', () => {
  const req = {
    query: { locale: 'ar-SA', region: 'gb' },
    headers: { 'x-locale': 'en-US', 'x-region': 'sa' },
  };
  assert.equal(resolveMarketRegion({ req }).region, 'gb', 'query.region 优先于 header 与 locale');
  assert.equal(
    resolveMarketRegion({ req: { query: {}, headers: { 'x-locale': 'ar-SA' } } }).region,
    null,
    '只有 locale 时不得推导出地区'
  );
  assert.equal(
    resolveMarketRegion({
      req: { query: {}, headers: { 'x-region': 'SA' } },
    }).region,
    'sa',
    'x-region 头归一化为小写'
  );
  assert.equal(
    resolveMarketRegion({
      req: { query: { market: 'us' }, headers: {} },
      explicitRegion: 'ca',
    }).region,
    'ca',
    '显式参数优先于请求信号'
  );
});

test('单元：未批准地区按未知处理，默认市场来自部署信号', () => {
  const approved = parseApprovedMarkets('sa,mx');
  assert.deepEqual(
    resolveMarketRegion({ req: { query: { region: 'us' }, headers: {} }, approved }),
    { region: null, source: 'unapproved-market', approved: false, requested: null }
  );
  assert.equal(
    resolveMarketRegion({ req: { query: {}, headers: {} }, approved, defaultRegion: 'SA' }).region,
    'sa',
    '部署默认市场可用'
  );
  assert.equal(
    resolveMarketRegion({
      req: { query: {}, headers: {} },
      approved,
      defaultRegion: 'us',
    }).region,
    null,
    '默认市场不在批准清单时不得生效'
  );
});

test('单元：请求级解析读取部署批准信号', () => {
  const prev = process.env.MARKET_REGIONS;
  process.env.MARKET_REGIONS = 'sa';
  try {
    assert.equal(resolveRequestMarketRegion({ query: { region: 'us' }, headers: {} }).region, null);
    assert.equal(resolveRequestMarketRegion({ query: { region: 'SA' }, headers: {} }).region, 'sa');
  } finally {
    if (prev === undefined) delete process.env.MARKET_REGIONS;
    else process.env.MARKET_REGIONS = prev;
  }
});

// ---- 单元：旧上传地址与外部源站 ----

test('单元：仅受信任 UPLOAD_BASE 下的绝对地址视为本地上传，其余为外部源', () => {
  const prev = process.env.UPLOAD_BASE;
  process.env.UPLOAD_BASE = 'https://uploads.example.test';
  try {
    assert.equal(parseUploadsPath('https://uploads.example.test/uploads/a.mp4'), 'a.mp4');
    assert.equal(parseUploadsPath('/uploads/b.mp4'), 'b.mp4');
    assert.equal(parseUploadsPath('https://cdn.other.test/uploads/a.mp4'), null);
    assert.equal(parseUploadsPath('https://uploads.example.test.evil.test/uploads/a.mp4'), null);
  } finally {
    if (prev === undefined) delete process.env.UPLOAD_BASE;
    else process.env.UPLOAD_BASE = prev;
  }
});

// ---- HTTP：同一口径贯穿目录 / 详情 / 解锁 / 凭证 / 静态分发 ----

test('目录：未知地区保守隐藏声明地区的内容，且不随语言变化', async () => {
  const en = await get('/api/client/movieSeries/getFilterContent?limit=50&categories=ALL&locale=en-US');
  const ar = await get('/api/client/movieSeries/getFilterContent?limit=50&categories=ALL&locale=ar-SA');
  assert.equal(en.status, 200);
  assert.deepEqual(ids(en.body.filterData), ids(ar.body.filterData), '切换语言不得改变可见内容');
  assert.deepEqual(ids(en.body.filterData), [String(OPEN)], '未知地区只保留不限地区内容');

  const sa = await get('/api/client/movieSeries/getFilterContent?limit=50&categories=ALL&region=sa');
  assert.deepEqual(
    ids(sa.body.filterData),
    [String(OPEN), String(SA_ONLY), String(PAID_SA), String(US_SA)].sort(),
    '授权地区恢复声明地区的内容（含付费剧），但仍按地区而非语言过滤'
  );

  const us = await get('/api/client/movieSeries/getFilterContent?limit=50&categories=ALL', {
    headers: { 'x-region': 'us' },
  });
  assert.deepEqual(ids(us.body.filterData), [String(OPEN), String(US_SA)].sort());
});

test('详情：授权地区可播，未授权/未知地区锁定且清空地址', async () => {
  const sa = await get(`/api/client/shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=${SA_ONLY}&region=sa`);
  assert.equal(sa.body.data.videos[0].isLocked, false);
  assert.equal(sa.body.data.videos[0].videoUrl, '/uploads/sa-free.mp4');

  const us = await get(`/api/client/shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=${SA_ONLY}&region=us`);
  assert.equal(us.body.data.videos[0].isLocked, true);
  assert.equal(us.body.data.videos[0].videoUrl, '');

  const unknown = await get(
    `/api/client/shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=${SA_ONLY}`,
    { headers: { 'x-locale': 'ar-SA' } }
  );
  assert.equal(unknown.body.data.videos[0].isLocked, true, '语言不得替代地区授权');
  assert.equal(unknown.body.data.videos[0].videoUrl, '');
});

test('解锁：地区不符不得用金币绕过版权门', async () => {
  const blocked = await post(
    `/api/client/shortVideo/deductCoinForVideoView?shortVideoId=${new mongoose.Types.ObjectId('6680400000000000000001d1')}`,
    { token: tokenFor(USER), body: { shortVideoId: '6680400000000000000001d1' } }
  );
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.playbackStatus, 'region_blocked');

  const allowed = await post(
    `/api/client/shortVideo/deductCoinForVideoView?shortVideoId=${new mongoose.Types.ObjectId('6680400000000000000001d1')}&region=sa`,
    { token: tokenFor(USER), body: { shortVideoId: '6680400000000000000001d1' } }
  );
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.status, true);
});

test('凭证：媒体 token 使用同一地区口径，语言头不构成授权', async () => {
  const sa = await get(
    `/api/client/media/token?path=${encodeURIComponent('/uploads/sa-free.mp4')}&region=sa`,
    { token: tokenFor(USER) }
  );
  assert.equal(sa.status, 200);
  assert.ok(sa.body.data.token, '授权地区应签发短时凭证');

  const us = await get(
    `/api/client/media/token?path=${encodeURIComponent('/uploads/sa-free.mp4')}&region=us`,
    { token: tokenFor(USER) }
  );
  assert.equal(us.status, 403);

  const langOnly = await get(
    `/api/client/media/token?path=${encodeURIComponent('/uploads/sa-free.mp4')}`,
    { token: tokenFor(USER), headers: { 'x-locale': 'ar-SA' } }
  );
  assert.equal(langOnly.status, 403, '仅切换语言不得获得媒体权限');
});

test('静态分发：匿名直链按同一地区口径授权免费样片', async () => {
  const models = {
    ShortVideo: require('../models/ShortVideo'),
    MovieSeries: require('../models/MovieSeries'),
    Setting: require('../models/Setting'),
    UnlockHistory: require('../models/UnlockHistory'),
  };
  const allowed = await authorizeStoredMedia(models, {
    storagePath: '/uploads/sa-free.mp4',
    user: null,
    region: 'sa',
  });
  assert.equal(allowed.allowed, true);

  const blocked = await authorizeStoredMedia(models, {
    storagePath: '/uploads/sa-free.mp4',
    user: null,
    region: 'us',
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.status, 'region_blocked');

  const unknown = await authorizeStoredMedia(models, {
    storagePath: '/uploads/sa-free.mp4',
    user: null,
  });
  assert.equal(unknown.allowed, false, '未知地区按权利策略拒绝');
});
