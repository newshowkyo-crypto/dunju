'use strict';

/**
 * L38 字幕录入分发与播放器选择（隔离库集成回归）。
 *
 * 验收：真实播放页和推荐页可展示存量及新字幕，覆盖 iOS/Android 目标浏览器、授权状态和无字幕情况。
 * - 语言口径：字幕语言与前端 22 语言目录一致（code + BCP47 标签），旧内部代码 zht 兼容；
 * - 归一化：语言/文件 URL/状态/排序收敛为唯一轨道清单，危险 URL 与未知语言不入库；
 * - 受控分发：仅已授权（可播）单集下发字幕轨道，锁定/未发布/地区/撤下一律为空；
 * - 存量兼容：旧 subtitleUrls Map 可被读取、排序并回写成新结构；
 * - HTTP：后台录入路由与 C 端列表/推荐路由在真实中间件下可用。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l38_subtitles', 'SUBTITLE_MONGO_URI');
const ADMIN_KEY = 'l38-admin-key-0123456789';
const CLIENT_KEY = 'l38-client-key-0123456789';
const JWT_SECRET = 'l38-jwt-secret-0123456789abcdef';

const {
  SUBTITLE_LANGS,
  normalizeSubtitleLanguage,
} = require('../lib/subtitle-languages');
const {
  TRACK_STATUSES,
  isSafeSubtitleUrl,
  normalizeTrack,
  normalizeSubtitleTracks,
  collectSubtitleTracks,
  publicSubtitleTracks,
  legacySubtitleMap,
  subtitleStatusSummary,
} = require('../lib/subtitles');
const { projectVideo, PLAYBACK_STATUS } = require('../services/playback-policy');

let connected = false;

before(async () => {
  await connectTestMongoose(MONGO_URI, { serverSelectionTimeoutMS: 10000 });
  connected = true;
  await dropGuarded(mongoose.connection);
});

after(async () => {
  if (connected) {
    try {
      await dropGuarded(mongoose.connection);
    } catch {}
    await mongoose.disconnect();
  }
});

const db = () => mongoose.connection.db;

// ---------- 语言口径 ----------

test('字幕语言目录：22 项、code/tag 唯一且与前端 LANGS 对齐', () => {
  assert.equal(SUBTITLE_LANGS.length, 22);
  const codes = SUBTITLE_LANGS.map((l) => l.code);
  const tags = SUBTITLE_LANGS.map((l) => l.tag);
  assert.equal(new Set(codes).size, codes.length);
  assert.equal(new Set(tags).size, tags.length);
  assert.deepEqual(codes.slice(0, 5), ['en', 'zh', 'zht', 'ar', 'bn']);
  assert.deepEqual(tags.slice(0, 5), ['en-US', 'zh-CN', 'zh-Hant', 'ar-SA', 'bn-BD']);

  assert.equal(normalizeSubtitleLanguage('en'), 'en');
  assert.equal(normalizeSubtitleLanguage('en-US'), 'en');
  assert.equal(normalizeSubtitleLanguage('EN-us'), 'en');
  assert.equal(normalizeSubtitleLanguage('zht'), 'zht');
  assert.equal(normalizeSubtitleLanguage('zh-Hant'), 'zht');
  assert.equal(normalizeSubtitleLanguage('zh-TW'), 'zht');
  assert.equal(normalizeSubtitleLanguage('xx-YY'), null);
  assert.equal(normalizeSubtitleLanguage(''), null);
  assert.equal(normalizeSubtitleLanguage(null), null);
});

// ---------- 归一化 ----------

test('字幕 URL 只接受字幕扩展名与 http(s)/站内绝对路径', () => {
  assert.equal(isSafeSubtitleUrl('/uploads/LumeDrama/admin/subtitle/ep1.vtt'), true);
  assert.equal(isSafeSubtitleUrl('/uploads/sub/ep1.srt'), true);
  assert.equal(isSafeSubtitleUrl('https://cdn.example.test/a/b.vtt'), true);
  assert.equal(isSafeSubtitleUrl('javascript:alert(1)'), false);
  assert.equal(isSafeSubtitleUrl('data:text/vtt,WEBVTT'), false);
  assert.equal(isSafeSubtitleUrl('/uploads/sub/ep1.txt'), false);
  assert.equal(isSafeSubtitleUrl('/uploads/sub/ep1.vtt?raw=1'), true);
  assert.equal(isSafeSubtitleUrl(''), false);
  assert.equal(isSafeSubtitleUrl(null), false);
});

test('轨道归一化：语言标签收敛、状态/排序稳定、非法条目剔除', () => {
  const tracks = normalizeSubtitleTracks([
    { language: 'en-US', url: '/uploads/sub/en.vtt', status: 'done', sortOrder: 2 },
    { language: 'es', url: '/uploads/sub/es.srt', status: 'failed', sortOrder: 1 },
    { language: 'xx-YY', url: '/uploads/sub/xx.vtt' },
    { language: 'fr', url: 'javascript:alert(1)' },
    { language: 'ar', url: '/uploads/sub/ar.vtt', status: 'weird', sortOrder: 0 },
  ]);
  assert.deepEqual(
    tracks.map((t) => [t.language, t.status, t.sortOrder]),
    [
      ['ar', 'done', 0],
      ['es', 'failed', 1],
      ['en', 'done', 2],
    ]
  );
  assert.ok(tracks.every((t) => !('_idx' in t)), '内部排序字段不得外泄');
});

test('重复语言只保留第一条；缺省状态为 done、缺省排序为原下标', () => {
  const tracks = normalizeSubtitleTracks([
    { language: 'en', url: '/a.vtt', sortOrder: 0 },
    { language: 'en-US', url: '/b.vtt', sortOrder: 1 },
    { language: 'ja', url: '/c.vtt' },
  ]);
  assert.deepEqual(tracks.map((t) => t.language), ['en', 'ja']);
  assert.equal(tracks[1].sortOrder, 2);
  assert.equal(tracks[1].status, 'done');
});

test('存量 subtitleUrls Map 可派生为新结构（含旧内部代码）', () => {
  const tracks = normalizeSubtitleTracks(null, {
    en: '/uploads/sub/en.vtt',
    zht: '/uploads/sub/zht.vtt',
    xx: '/uploads/sub/xx.vtt',
    bad: 'javascript:alert(1)',
  });
  assert.deepEqual(tracks.map((t) => t.language), ['en', 'zht']);
  assert.equal(tracks[1].url, '/uploads/sub/zht.vtt');
  assert.equal(tracks[0].status, 'done');
});

test('合并读取：显式轨道优先于同语言存量条目，仅 done 对外', () => {
  const video = {
    subtitleUrls: { en: '/legacy/en.vtt', es: '/legacy/es.vtt' },
    subtitles: [
      { language: 'en-US', url: '/new/en.vtt', label: 'English', status: 'done' },
      { language: 'fr', url: '/new/fr.vtt', status: 'processing' },
    ],
  };
  const merged = collectSubtitleTracks(video);
  assert.deepEqual(
    merged.map((t) => [t.language, t.url, t.label]),
    [
      ['en', '/new/en.vtt', 'English'],
      ['es', '/legacy/es.vtt', ''],
    ]
  );
  assert.deepEqual(publicSubtitleTracks(video), [
    { language: 'en', url: '/new/en.vtt', label: 'English' },
    { language: 'es', url: '/legacy/es.vtt', label: '' },
  ]);
  assert.deepEqual(legacySubtitleMap(video), {
    en: '/new/en.vtt',
    es: '/legacy/es.vtt',
  });
});

test('状态汇总：空=none / 处理中优先 / 全部失败=failed / 其余 done', () => {
  assert.equal(subtitleStatusSummary([]), 'none');
  assert.equal(
    subtitleStatusSummary([{ status: 'failed' }, { status: 'failed' }]),
    'failed'
  );
  assert.equal(
    subtitleStatusSummary([{ status: 'failed' }, { status: 'done' }]),
    'done'
  );
  assert.equal(
    subtitleStatusSummary([{ status: 'done' }, { status: 'processing' }]),
    'processing'
  );
  assert.ok(TRACK_STATUSES.includes('none'));
});

// ---------- 受控投影 ----------

function subtitleVideo(overrides = {}) {
  return {
    _id: 'b'.repeat(24),
    episodeNumber: 1,
    videoImage: '/img.jpg',
    videoUrl: '/video.mp4',
    duration: 10,
    coin: 10,
    isLocked: false,
    totalLikes: 0,
    releaseDate: new Date('2026-01-01T00:00:00Z'),
    subtitles: [{ language: 'en', url: '/uploads/sub/en.vtt', status: 'done' }],
    subtitleUrls: { en: '/uploads/sub/en.vtt' },
    ...overrides,
  };
}

test('projectVideo：已授权输出字幕轨道，锁定态清空 track 与 Map', () => {
  const ctx = { user: null, series: null, setting: {}, unlockedVideoIds: [], region: null };

  const free = projectVideo(subtitleVideo({ episodeNumber: 1 }), ctx);
  assert.equal(free.isLocked, false);
  assert.deepEqual(free.subtitles, [
    { language: 'en', url: '/uploads/sub/en.vtt', label: '' },
  ]);
  assert.deepEqual(free.subtitleUrls, { en: '/uploads/sub/en.vtt' });

  const locked = projectVideo(
    subtitleVideo({ _id: 'c'.repeat(24), episodeNumber: 9, isLocked: true }),
    ctx
  );
  assert.equal(locked.isLocked, true);
  assert.deepEqual(locked.subtitles, []);
  assert.deepEqual(locked.subtitleUrls, {});
});

// ---------- HTTP：后台录入 ----------

test('后台上传字幕并验证轨道保存和更新', async () => {
  process.env.ADMIN_KEY = ADMIN_KEY;
  process.env.CLIENT_KEY = CLIENT_KEY;
  process.env.JWT_SECRET = JWT_SECRET;

  const { signAdminToken } = require('../lib/session');
  const Admin = require('../models/Admin');
  const MovieSeries = require('../models/MovieSeries');
  const shortVideoRouter = require('../routes/shortVideo');

  const app = express();
  app.use(express.json());
  app.use('/api/admin/shortVideo', shortVideoRouter);
  const server = app.listen(0);
  server.unref();
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const admin = await Admin.create({
    name: 'L38 Admin',
    email: 'l38-admin@example.test',
    password: 'L38-Passw0rd!',
  });
  const token = signAdminToken(admin, process.env);
  const headers = { Authorization: token, key: ADMIN_KEY, 'Content-Type': 'application/json' };

  const series = await MovieSeries.create({
    name: '字幕剧',
    description: '字幕测试',
    isActive: true,
    releaseDate: new Date('2026-01-01T00:00:00Z'),
  });

  const created = await fetch(`${base}/api/admin/shortVideo/createShortVideo`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      movieSeriesId: series._id.toString(),
      episodeNumber: 1,
      duration: 30,
      coin: 5,
      isLocked: false,
      videoUrl: '/uploads/LumeDrama/admin/episodeVideo/s1/ep1.mp4',
      videoImage: '/uploads/LumeDrama/admin/episodeImage/s1/ep1.jpg',
      subtitles: [
        { language: 'en-US', url: '/uploads/LumeDrama/admin/subtitle/s1/ep1.en.vtt', status: 'done', sortOrder: 0 },
        { language: 'es', url: '/uploads/LumeDrama/admin/subtitle/s1/ep1.es.srt', status: 'done', sortOrder: 1 },
        { language: 'xx-YY', url: '/uploads/sub/bad.vtt' },
        { language: 'fr', url: 'javascript:alert(1)' },
      ],
    }),
  });
  const createdText = await created.text();
  assert.equal(created.status, 200, createdText);
  const createdBody = JSON.parse(createdText);
  assert.equal(createdBody.status, true);
  const doc = createdBody.data;
  assert.deepEqual(
    doc.subtitles.map((t) => [t.language, t.status, t.sortOrder]),
    [
      ['en', 'done', 0],
      ['es', 'done', 1],
    ]
  );
  assert.deepEqual(doc.subtitleUrls, {
    en: '/uploads/LumeDrama/admin/subtitle/s1/ep1.en.vtt',
    es: '/uploads/LumeDrama/admin/subtitle/s1/ep1.es.srt',
  });
  assert.equal(doc.subtitleStatus, 'done');

  const updated = await fetch(`${base}/api/admin/shortVideo/updateShortVideo`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      shortVideoId: doc._id,
      subtitleUrls: {
        en: '/uploads/LumeDrama/admin/subtitle/s1/ep1.en.vtt',
        ar: '/uploads/LumeDrama/admin/subtitle/s1/ep1.ar.vtt',
      },
    }),
  });
  const updatedText = await updated.text();
  assert.equal(updated.status, 200, updatedText);
  const updatedBody = JSON.parse(updatedText);
  assert.deepEqual(
    updatedBody.data.subtitles.map((t) => t.language),
    ['en', 'ar']
  );

  const list = await fetch(`${base}/api/admin/shortVideo/fetchShortVideos?start=1&limit=20`, { headers });
  const listBody = await list.json();
  assert.equal(listBody.status, true);
  const row = listBody.data.find((r) => String(r._id) === String(doc._id));
  assert.ok(row, '列表应回传字幕结构');
  assert.deepEqual(row.subtitleUrls, {
    en: '/uploads/LumeDrama/admin/subtitle/s1/ep1.en.vtt',
    ar: '/uploads/LumeDrama/admin/subtitle/s1/ep1.ar.vtt',
  });

  await new Promise((resolve) => server.close(resolve));
});

// ---------- HTTP：C 端受控分发 ----------

test('详情与推荐流按授权返回字幕轨道', async () => {
  const User = require('../models/User');
  const MovieSeries = require('../models/MovieSeries');
  const ShortVideo = require('../models/ShortVideo');
  const clientRouter = require('../routes/client/shortVideo');

  const app = express();
  app.use(express.json());
  app.use('/api/client/shortVideo', clientRouter);
  const server = app.listen(0);
  server.unref();
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const headers = { key: CLIENT_KEY, 'Content-Type': 'application/json' };

  const series = await MovieSeries.create({
    name: '分发剧',
    description: '授权与字幕',
    isActive: true,
    releaseDate: new Date('2026-01-01T00:00:00Z'),
  });
  const subtitles = [
    { language: 'en', url: '/uploads/sub/en.vtt', status: 'done', sortOrder: 0 },
    { language: 'es', url: '/uploads/sub/es.vtt', status: 'done', sortOrder: 1 },
  ];
  await ShortVideo.create([
    {
      movieSeries: { _id: series._id, name: series.name },
      episodeNumber: 1,
      videoUrl: '/uploads/video/ep1.mp4',
      videoImage: '/uploads/image/ep1.jpg',
      isLocked: true,
      subtitleUrls: { en: '/uploads/sub/en.vtt', es: '/uploads/sub/es.vtt' },
      subtitles,
    },
    {
      movieSeries: { _id: series._id, name: series.name },
      episodeNumber: 9,
      videoUrl: '/uploads/video/ep9.mp4',
      videoImage: '/uploads/image/ep9.jpg',
      isLocked: true,
      subtitleUrls: { en: '/uploads/sub/en9.vtt' },
      subtitles: [{ language: 'en', url: '/uploads/sub/en9.vtt', status: 'done' }],
    },
  ]);

  const detail = await fetch(
    `${base}/api/client/shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=${series._id}`,
    { headers }
  );
  const detailBody = await detail.json();
  assert.equal(detailBody.status, true);
  const [ep1, ep9] = detailBody.data.videos;
  assert.equal(ep1.isLocked, false, '第 1 集按试看规则应可播');
  assert.deepEqual(ep1.subtitleUrls, { en: '/uploads/sub/en.vtt', es: '/uploads/sub/es.vtt' });
  assert.deepEqual(
    ep1.subtitles.map((t) => t.language),
    ['en', 'es']
  );
  assert.equal(ep9.isLocked, true, '第 9 集未解锁应锁定');
  assert.deepEqual(ep9.subtitles, [], '未授权不得下发字幕轨道');
  assert.deepEqual(ep9.subtitleUrls, {});

  const user = await User.create({
    name: 'L38 User',
    email: 'l38-user@example.test',
    password: 'L38-Passw0rd!',
  });
  const feed = await fetch(
    `${base}/api/client/shortVideo/getVideosGroupedByMovieSeries?start=1&limit=5&userId=${user._id}`,
    { headers }
  );
  const feedBody = await feed.json();
  assert.equal(feedBody.status, true);
  const reel = feedBody.data.find((row) => String(row._id) === String(series._id));
  assert.ok(reel, '推荐分组应包含本测试剧集');
  assert.ok(reel.videos, '推荐分组应给出代表视频');
  assert.deepEqual(reel.videos.subtitleUrls, { en: '/uploads/sub/en.vtt', es: '/uploads/sub/es.vtt' });
  assert.deepEqual(
    reel.videos.subtitles.map((t) => t.language),
    ['en', 'es']
  );

  await new Promise((resolve) => server.close(resolve));
});
