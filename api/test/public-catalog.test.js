'use strict';

/**
 * L40 公开目录与详情本地化输出（隔离库集成回归）。
 *
 * 验收：站点地图的数据源只包含「允许公开」的剧集；详情页 SSR/分享预览取到本地化标题。
 * - GET /api/client/movieSeries/publicCatalog 仅返回 isActive + 未撤下 + 已发布 + 不限地区的剧集；
 * - 输出带 localized 字段，按请求 locale 回退；
 * - loadMovieSeriesVideosForUser 的 data.localized 同步输出本地化标题/简介/封面。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l40_public', 'PUBLIC_CATALOG_MONGO_URI');
const CLIENT_KEY = 'l40-client-key-0123456789';
const API_DIR = path.resolve(__dirname, '..');

const PUB_A = new mongoose.Types.ObjectId('6660400000000000000000a1');
const PUB_B = new mongoose.Types.ObjectId('6660400000000000000000a2');
const FUTURE = new mongoose.Types.ObjectId('6660400000000000000000b1');
const TAKEDOWN = new mongoose.Types.ObjectId('6660400000000000000000b2');
const INACTIVE = new mongoose.Types.ObjectId('6660400000000000000000b3');
const REGIONAL = new mongoose.Types.ObjectId('6660400000000000000000b4');

const PAST = new Date('2026-10-01T00:00:00.000Z');
const FUTURE_DATE = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

let app;
let server;
let base;

before(async () => {
  process.env.CLIENT_KEY = CLIENT_KEY;
  await connectTestMongoose(MONGO_URI, { serverSelectionTimeoutMS: 10000 });
  const db = mongoose.connection.db;
  await dropGuarded(db);

  const MovieSeries = require('../models/MovieSeries');
  const docs = [
    {
      _id: PUB_A,
      name: '玫瑰荆棘',
      description: '旧简介',
      thumbnail: '/media/pub-a.jpg',
      nameLocalized: { 'zh-CN': '玫瑰荆棘', 'en-US': 'Rose & Thorns' },
      category: '都市情感',
      isActive: true,
      releaseDate: PAST,
      publishAt: PAST,
      views: 10,
      totalShortVideos: 2,
    },
    {
      // 无 publishAt 时按 releaseDate 判定已发布
      _id: PUB_B,
      name: '战神归来',
      description: '战神系列',
      nameLocalized: { 'zh-CN': '战神归来', 'zh-Hant': '戰神歸來' },
      category: '成长逆袭',
      isActive: true,
      releaseDate: PAST,
      views: 9,
      totalShortVideos: 1,
    },
    { _id: FUTURE, name: '未来剧', isActive: true, releaseDate: FUTURE_DATE, views: 1 },
    { _id: TAKEDOWN, name: '已撤下', isActive: true, takedownStatus: 'takedown', releaseDate: PAST, views: 1 },
    { _id: INACTIVE, name: '已停用', isActive: false, releaseDate: PAST, views: 1 },
    { _id: REGIONAL, name: '限地区', isActive: true, allowedRegions: ['sa'], releaseDate: PAST, views: 1 },
  ];
  for (const doc of docs) {
    await MovieSeries.create(doc);
  }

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

async function get(apiPath, headers = {}) {
  const res = await fetch(`${base}${apiPath}`, { headers: { key: CLIENT_KEY, ...headers } });
  return { status: res.status, body: await res.json() };
}

function ids(rows) {
  return rows.map((r) => String(r._id)).sort();
}

test('publicCatalog：只含允许公开的剧集，排除未来/撤下/停用/限地区', async () => {
  const { status, body } = await get('/api/client/movieSeries/publicCatalog?limit=100');
  assert.equal(status, 200);
  assert.equal(body.status, true);
  assert.deepEqual(ids(body.data), [String(PUB_A), String(PUB_B)].sort());
});

test('publicCatalog：按请求 locale 输出 localized 标题', async () => {
  const { body } = await get(
    '/api/client/movieSeries/publicCatalog?limit=100',
    { 'x-locale': 'en-US' }
  );
  const a = body.data.find((r) => String(r._id) === String(PUB_A));
  assert.equal(a.localized.name, 'Rose & Thorns');
  assert.equal(a.localized.description, '旧简介'); // 无该语言简介时回退标量
  assert.equal(a.localized.thumbnail, '/media/pub-a.jpg');
});

test('publicCatalog：无对应语言时按 L36 回退链取值（en-US → zh-CN）', async () => {
  const { body } = await get(
    '/api/client/movieSeries/publicCatalog?limit=100',
    { 'x-locale': 'fr-FR' }
  );
  // PUB_A 只录了 zh-CN / en-US：fr-FR 走同主语言失败后命中 en-US
  const a = body.data.find((r) => String(r._id) === String(PUB_A));
  assert.equal(a.localized.name, 'Rose & Thorns');
  // PUB_B 没有英文条目：继续回退到默认语言 zh-CN
  const b = body.data.find((r) => String(r._id) === String(PUB_B));
  assert.equal(b.localized.name, '战神归来');
});

// ===== L73：公开目录分页 / 语言版本 / 发布可见性标记 =====

test('L73 publicCatalog：offset 分页返回剩余条目并给出总数', async () => {
  const first = await get('/api/client/movieSeries/publicCatalog?limit=1&offset=0');
  assert.equal(first.body.status, true);
  assert.equal(first.body.data.length, 1);
  assert.equal(first.body.total, 2);

  const second = await get('/api/client/movieSeries/publicCatalog?limit=1&offset=1');
  assert.equal(second.body.data.length, 1);
  const firstId = String(first.body.data[0]._id);
  const secondId = String(second.body.data[0]._id);
  assert.notEqual(firstId, secondId);
  assert.deepEqual([firstId, secondId].sort(), [String(PUB_A), String(PUB_B)].sort());
});

test('L73 publicCatalog：逐条回传派生语言版本（供 hreflang 精确互链）', async () => {
  const { body } = await get('/api/client/movieSeries/publicCatalog?limit=100');
  const a = body.data.find((r) => String(r._id) === String(PUB_A));
  const b = body.data.find((r) => String(r._id) === String(PUB_B));
  assert.deepEqual(a.languages, ['en-US', 'zh-CN']);
  assert.deepEqual(b.languages, ['zh-CN', 'zh-Hant']);
});

test('L73 loadMovieSeriesVideosForUser：publicAccess 区分发布/撤下/停用/限地区', async () => {
  const open = await get(`/api/client/shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=${PUB_A}`);
  assert.equal(open.body.status, true);
  assert.equal(open.body.data.publicAccess.published, true);
  assert.equal(open.body.data.publicAccess.listed, true);
  assert.deepEqual(open.body.data.languages, ['en-US', 'zh-CN']);

  const takedown = await get(
    `/api/client/shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=${TAKEDOWN}`
  );
  assert.equal(takedown.body.data.publicAccess.published, false);
  assert.equal(takedown.body.data.publicAccess.listed, false);

  const inactive = await get(
    `/api/client/shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=${INACTIVE}`
  );
  assert.equal(inactive.body.data.publicAccess.published, false);

  const future = await get(
    `/api/client/shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=${FUTURE}`
  );
  assert.equal(future.body.data.publicAccess.published, false);

  const regional = await get(
    `/api/client/shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=${REGIONAL}`
  );
  assert.equal(regional.body.data.publicAccess.published, true);
  assert.equal(regional.body.data.publicAccess.listed, false);
});

test('loadMovieSeriesVideosForUser：data.localized 输出本地化标题', async () => {
  const { status, body } = await get(
    `/api/client/shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=${PUB_A}&region=us`,
    { 'x-locale': 'en-US' }
  );
  assert.equal(status, 200);
  assert.equal(body.status, true);
  assert.ok(body.data, '应返回详情数据');
  assert.equal(body.data.localized.name, 'Rose & Thorns');
  assert.equal(body.data.movieSeriesName, '玫瑰荆棘'); // 旧标量键保持不变
});
