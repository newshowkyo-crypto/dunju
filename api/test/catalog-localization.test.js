'use strict';

/**
 * L36 剧集 / 分类 / CMS 本地化与地区发布（隔离库集成回归）。
 *
 * 验收：旧片单可读取；同一剧能分语言录入，后台可预览；地区状态与播放权限共用规则。
 * - 迁移脚本：预览不写、回填幂等、可回退、备份恢复保型；
 * - 服务层：allowedRegions/takedown/publishAt 与 playback-policy 共用同一条口径；
 * - HTTP：后台预览接口与 C 端本地化输出在真实路由上可用。
 */

const { test, before, after } = require('node:test');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const express = require('express');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, createTestConnection, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l36_catalog', 'CATALOG_MONGO_URI');
const SCRIPT = path.join(API_DIR, 'scripts', 'localize-catalog.js');

const {
  previewLocalization,
  applyLocalization,
  rollbackLocalization,
} = require(SCRIPT);
const { backupToFile, restoreFromFile } = require(path.join(API_DIR, 'scripts', 'migrate.js'));
const {
  resolveRegionGate,
  resolveCatalogRegionGate,
} = require('../services/region-policy');
const {
  PLAYBACK_STATUS,
  resolvePlayback,
} = require('../services/playback-policy');
const {
  pickLocalized,
  coerceLocalizedMap,
  normalizeLocale,
} = require('../lib/localized');

let connection;

before(async () => {
  connection = await createTestConnection(MONGO_URI, {
    serverSelectionTimeoutMS: 10000,
  });
  await dropGuarded(connection);
});

async function dropAndClose(conn) {
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close(true);
  }
}

after(async () => {
  if (connection) await dropAndClose(connection);
});

const db = () => connection.db;

async function seedLegacyFixtures() {
  const database = db();
  await database.collection('movieseries').insertOne({
    _id: new mongoose.Types.ObjectId('665f36000000000000000001'),
    name: '玫瑰荆棘',
    description: '旧简介',
    thumbnail: '/legacy/poster.jpg',
    banner: '/legacy/banner.jpg',
    releaseDate: new Date('2026-10-01T00:00:00.000Z'),
    isActive: true,
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    updatedAt: new Date('2026-10-01T00:00:00.000Z'),
  });
  await database.collection('categories').insertOne({
    _id: new mongoose.Types.ObjectId('665f3600000000000000000a'),
    name: '都市情感',
    uniqueId: '#CAT360001',
    isActive: true,
    totalMovies: 1,
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    updatedAt: new Date('2026-10-01T00:00:00.000Z'),
  });
  await database.collection('contentpages').insertOne({
    _id: new mongoose.Types.ObjectId('665f3600000000000000000b'),
    name: 'Contact',
    title: '联系我们',
    description: '<p>旧客服</p>',
    sortOrder: 0,
    isActive: true,
    createdAt: new Date('2026-11-13T17:13:21.571Z'),
    updatedAt: new Date('2026-11-13T17:13:21.571Z'),
  });
}

// ---- 迁移脚本 ----

test('localize-catalog.js 导出纯函数且 CLI 预览退出 0、不写库', async () => {
  assert.equal(typeof previewLocalization, 'function');
  assert.equal(typeof applyLocalization, 'function');
  assert.equal(typeof rollbackLocalization, 'function');

  await seedLegacyFixtures();
  const beforeCount = await db().collection('movieseries').countDocuments({ nameLocalized: { $exists: true } });
  assert.equal(beforeCount, 0, '夹具应为迁移前形状');

  const result = spawnSync(
    process.execPath,
    [SCRIPT, '--preview'],
    {
      cwd: API_DIR,
      env: { ...process.env, MONGO_URI },
      encoding: 'utf8',
      timeout: 30000,
    }
  );
  assert.equal(result.status, 0, `CLI 预览失败：${result.stderr}`);
  assert.match(result.stdout, /preview|movieseries|categories|contentpages/i);

  const afterCount = await db().collection('movieseries').countDocuments({ nameLocalized: { $exists: true } });
  assert.equal(afterCount, 0, '预览不得写库');
});

test('回填迁移：中文数据写入默认语言并补齐发布/地区/撤下字段', async () => {
  const report = await applyLocalization(db());
  assert.ok(report.movieseries >= 1, '应回填至少 1 部剧集');
  assert.ok(report.categories >= 1, '应回填至少 1 个分类');
  assert.ok(report.contentpages >= 1, '应回填至少 1 个 CMS 页');

  const series = await db().collection('movieseries').findOne({
    _id: new mongoose.Types.ObjectId('665f36000000000000000001'),
  });
  assert.equal(series.nameLocalized['zh-CN'], '玫瑰荆棘');
  assert.equal(series.descriptionLocalized['zh-CN'], '旧简介');
  assert.equal(series.thumbnailLocalized['zh-CN'], '/legacy/poster.jpg');
  assert.equal(series.bannerLocalized['zh-CN'], '/legacy/banner.jpg');
  assert.deepEqual(series.aliasesLocalized['zh-CN'], []);
  assert.ok(series.publishAt instanceof Date, 'publishAt 应为 Date');
  assert.deepEqual(series.publishAt, new Date('2026-10-01T00:00:00.000Z'));
  assert.deepEqual(series.allowedRegions, []);
  assert.equal(series.takedownStatus, 'published');

  const category = await db().collection('categories').findOne({
    _id: new mongoose.Types.ObjectId('665f3600000000000000000a'),
  });
  assert.equal(category.nameLocalized['zh-CN'], '都市情感');

  const page = await db().collection('contentpages').findOne({
    _id: new mongoose.Types.ObjectId('665f3600000000000000000b'),
  });
  assert.equal(page.titleLocalized['zh-CN'], '联系我们');
  assert.equal(page.descriptionLocalized['zh-CN'], '<p>旧客服</p>');
});

test('回填幂等：重复执行不再产生变更，也不覆盖运营已录入的语种', async () => {
  // 模拟运营已录入英文
  await db().collection('movieseries').updateOne(
    { _id: new mongoose.Types.ObjectId('665f36000000000000000001') },
    { $set: { 'nameLocalized.en-US': 'Rose & Thorns' } }
  );
  const second = await applyLocalization(db());
  assert.equal(second.movieseries, 0, '重复执行不应再改写剧集');
  const series = await db().collection('movieseries').findOne({
    _id: new mongoose.Types.ObjectId('665f36000000000000000001'),
  });
  assert.equal(series.nameLocalized['en-US'], 'Rose & Thorns');
  assert.equal(series.nameLocalized['zh-CN'], '玫瑰荆棘');
});

test('回滚仅移除本次写入字段，随后可再次前滚', async () => {
  const rolled = await rollbackLocalization(db());
  assert.ok(rolled.movieseries >= 1, '应回滚剧集');

  const series = await db().collection('movieseries').findOne({
    _id: new mongoose.Types.ObjectId('665f36000000000000000001'),
  });
  assert.equal(series.nameLocalized, undefined, '回滚后不应残留 nameLocalized');
  assert.equal(series.publishAt, undefined);
  assert.equal(series.allowedRegions, undefined);
  assert.equal(series.takedownStatus, undefined);
  assert.equal(series.name, '玫瑰荆棘', '标量字段不受迁移影响');

  const reApplied = await applyLocalization(db());
  assert.ok(reApplied.movieseries >= 1, '回滚后应可再次前滚');
  const again = await db().collection('movieseries').findOne({
    _id: new mongoose.Types.ObjectId('665f36000000000000000001'),
  });
  assert.equal(again.nameLocalized['zh-CN'], '玫瑰荆棘');
});

test('备份文件 EJSON 往返保留本地化 Map 与 ObjectId 类型', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(API_DIR, '.tmp-v36-backup-'));
  const conn2 = await createTestConnection(resolveTestMongoUri(MONGO_URI, null, '_backup'));
  try {
    const target = conn2.db;
    await target.collection('movieseries').insertOne({
      _id: new mongoose.Types.ObjectId('665f36000000000000000002'),
      name: '备份剧',
      nameLocalized: { 'zh-CN': '备份剧', 'en-US': 'Backup Drama' },
      allowedRegions: ['us'],
      takedownStatus: 'published',
      publishAt: new Date('2026-11-01T00:00:00.000Z'),
    });
    const backup = await backupToFile(target, tmpRoot);
    assert.ok(fs.statSync(backup.file).isFile());

    await target.collection('movieseries').deleteMany({});
    const report = await restoreFromFile(target, backup.file, { drop: true });
    assert.equal(report.written, 1);

    const doc = await target.collection('movieseries').findOne({
      _id: new mongoose.Types.ObjectId('665f36000000000000000002'),
    });
    assert.ok(doc._id instanceof mongoose.Types.ObjectId, '_id 必须保持 ObjectId');
    assert.deepEqual(doc.nameLocalized, { 'zh-CN': '备份剧', 'en-US': 'Backup Drama' });
    assert.deepEqual(doc.allowedRegions, ['us']);
    assert.ok(doc.publishAt instanceof Date, 'publishAt 必须保持 Date');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    await dropAndClose(conn2);
  }
});

// ---- 地区 / 发布 / 撤下：与播放授权共用规则 ----

test('剧集 allowedRegions 与播放授权共用地区判断', () => {
  const series = { _id: 'a'.repeat(24), vipUnlock: false, allowedRegions: ['US'] };
  const video = { _id: 'b'.repeat(24), episodeNumber: 1, isLocked: false, videoUrl: '/v.mp4' };

  assert.equal(resolveRegionGate({ series, region: 'us' }).allowed, true);
  assert.equal(resolveRegionGate({ series, region: 'gb' }).allowed, false);
  assert.equal(resolveRegionGate({ series, region: null }).allowed, false, '声明限制后缺区域保守拒绝');

  const blocked = resolvePlayback({ series, video, region: 'gb' });
  assert.equal(blocked.status, PLAYBACK_STATUS.REGION_BLOCKED);
  assert.equal(blocked.canWatch, false);
  assert.equal(blocked.videoUrl, '', '地区拒绝不得泄露媒体地址');

  const allowed = resolvePlayback({ series, video, region: 'us' });
  assert.equal(allowed.canWatch, true);
  assert.equal(allowed.videoUrl, '/v.mp4');

  // 未声明地区即不限
  assert.equal(resolvePlayback({ series: { ...series, allowedRegions: [] }, video, region: null }).canWatch, true);
});

test('视频级地区清单覆盖剧集级，与地区规则同源', () => {
  const series = { _id: 'a'.repeat(24), allowedRegions: ['us'] };
  const video = { _id: 'b'.repeat(24), episodeNumber: 1, isLocked: false, regions: ['gb'] };
  assert.equal(resolveRegionGate({ series, video, region: 'us' }).allowed, false);
  assert.equal(resolveRegionGate({ series, video, region: 'gb' }).allowed, true);
  assert.equal(resolvePlayback({ series, video, region: 'us' }).status, PLAYBACK_STATUS.REGION_BLOCKED);
});

test('撤下状态先于地区判断，返回统一 TAKEDOWN 状态且不泄露地址', () => {
  const series = { _id: 'a'.repeat(24), vipUnlock: false, takedownStatus: 'takedown' };
  const video = { _id: 'b'.repeat(24), episodeNumber: 1, isLocked: false, videoUrl: '/v.mp4' };
  const resolved = resolvePlayback({ series, video, region: 'us' });
  assert.equal(resolved.status, PLAYBACK_STATUS.TAKEDOWN);
  assert.equal(resolved.canWatch, false);
  assert.equal(resolved.videoUrl, '');
  assert.equal(resolveCatalogRegionGate({ series, region: 'us' }).allowed, false);
});

test('publishAt 作为发布时间，缺省回退 releaseDate', () => {
  const video = { _id: 'b'.repeat(24), episodeNumber: 1, isLocked: false, videoUrl: '/v.mp4' };
  const future = resolvePlayback({
    series: { _id: 'a'.repeat(24), publishAt: new Date(Date.now() + 86400000) },
    video,
    region: 'us',
  });
  assert.equal(future.status, PLAYBACK_STATUS.UNPUBLISHED);
  const past = resolvePlayback({
    series: { _id: 'a'.repeat(24), publishAt: new Date(Date.now() - 86400000) },
    video,
    region: 'us',
  });
  assert.equal(past.status, PLAYBACK_STATUS.FREE_PREVIEW);
  const fallback = resolvePlayback({
    series: { _id: 'a'.repeat(24), releaseDate: new Date(Date.now() + 86400000) },
    video,
    region: 'us',
  });
  assert.equal(fallback.status, PLAYBACK_STATUS.UNPUBLISHED);
});

// ---- HTTP：后台预览 + C 端本地化输出 ----

test('后台预览接口复用回退链并标注来源', async () => {
  const express = require('express');
  const MovieSeries = require('../models/MovieSeries');
  const movieSeriesRouter = require('../routes/movieSeries');

  const app = express();
  app.use(express.json());
  app.use('/api/admin/movieSeries', movieSeriesRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const previousKey = process.env.ADMIN_KEY;
  const previousJwt = process.env.JWT_SECRET;
  process.env.ADMIN_KEY = 'l36-admin-key-0123456789';
  process.env.JWT_SECRET = 'l36-jwt-secret-0123456789abcdef';

  try {
    await connectTestMongoose(MONGO_URI, { serverSelectionTimeoutMS: 10000 });
    const Admin = require('../models/Admin');
    const admin = await Admin.create({
      name: 'L36 Admin',
      email: 'l36-admin@example.test',
      password: 'L36-Passw0rd!',
    });
    const { signAdminToken } = require('../lib/session');
    const token = signAdminToken(admin, process.env);

    const series = await MovieSeries.create({
      name: '预览剧',
      description: '默认简介',
      nameLocalized: { 'zh-CN': '预览剧', 'en-US': 'Preview Drama' },
      descriptionLocalized: { 'zh-CN': '默认简介' },
      aliasesLocalized: { 'zh-CN': ['别名'] },
    });

    const res = await fetch(
      `${base}/api/admin/movieSeries/previewLocalized?movieWebseriesId=${series._id}&locale=es-MX`,
      { headers: { Authorization: token, key: process.env.ADMIN_KEY } }
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, true);
    assert.equal(body.data.locale, 'es-MX');
    assert.equal(body.data.fields.name.value, 'Preview Drama');
    assert.equal(body.data.fields.name.source, 'fallback:en-US');
    assert.equal(body.data.fields.description.value, '默认简介');

    const missing = await fetch(
      `${base}/api/admin/movieSeries/previewLocalized?movieWebseriesId=${series._id}&locale=xx-YY`,
      { headers: { Authorization: token, key: process.env.ADMIN_KEY } }
    );
    const missingBody = await missing.json();
    assert.equal(missingBody.data.locale, 'zh-CN', '非法 locale 应回落默认而不是报错');
  } finally {
    // 只关闭模型使用的默认连接，保留套件独立连接用于最终清库。
    await mongoose.connection.close();
    if (previousKey === undefined) delete process.env.ADMIN_KEY;
    else process.env.ADMIN_KEY = previousKey;
    if (previousJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwt;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('后台列表接口保留本地化 Map（toObject/toJSON 序列化不丢字段）', async () => {
  const express = require('express');
  const MovieSeries = require('../models/MovieSeries');
  const movieSeriesRouter = require('../routes/movieSeries');

  const app = express();
  app.use(express.json());
  app.use('/api/admin/movieSeries', movieSeriesRouter);
  app.use('/api/admin/category', require('../routes/category'));
  app.use('/api/admin/banner', require('../routes/banner'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  const previousKey = process.env.ADMIN_KEY;
  const previousJwt = process.env.JWT_SECRET;
  process.env.ADMIN_KEY = 'l36-admin-key-0123456789';
  process.env.JWT_SECRET = 'l36-jwt-secret-0123456789abcdef';

  try {
    await connectTestMongoose(MONGO_URI, { serverSelectionTimeoutMS: 10000 });
    const Admin = require('../models/Admin');
    const admin = await Admin.create({
      name: 'L36 List Admin',
      email: 'l36-list-admin@example.test',
      password: 'L36-Passw0rd!',
    });
    const { signAdminToken } = require('../lib/session');
    const token = signAdminToken(admin, process.env);

    await MovieSeries.create({
      name: '列表剧',
      description: '默认简介',
      nameLocalized: { 'zh-CN': '列表剧', 'en-US': 'List Drama' },
      aliasesLocalized: { en: ['alias-en'], 'en-US': ['alias-us'] },
    });

    const res = await fetch(`${base}/api/admin/movieSeries/fetchAllMediaContent?start=1&limit=20`, {
      headers: { Authorization: token, key: process.env.ADMIN_KEY },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, true);
    const row = body.data.find((m) => m.name === '列表剧');
    assert.ok(row, '应能取到种子记录');
    // Mongoose 9 的 toObject() 会丢 Map，必须走 toJSON 语义保留分语言条目
    assert.deepEqual(row.nameLocalized, { 'zh-CN': '列表剧', 'en-US': 'List Drama' });
    assert.deepEqual(row.aliasesLocalized['en-US'], ['alias-us']);
    const headers = { Authorization: token, key: process.env.ADMIN_KEY };
    const scheduled = await MovieSeries.create({
      name: '排期 [样片]', publishAt: new Date(Date.now() + 3600_000),
    });
    await MovieSeries.create({ name: '排期 [撤片]', takedownStatus: 'takedown' });
    const ShortVideo = require('../models/ShortVideo');
    await ShortVideo.create({ movieSeries: { _id: scheduled._id }, episodeNumber: 1 });
    const fetchList = async (params) => {
      const query = new URLSearchParams(params);
      const response = await fetch(base + '/api/admin/movieSeries/fetchAllMediaContent?' + query, { headers });
      return response.json();
    };
    const pending = await fetchList({ search: '排期 [', state: 'scheduled' });
    assert.equal(pending.total, 1);
    assert.equal(pending.data[0].totalShortVideos, 1);
    const takenDown = await fetchList({ state: 'takedown', search: '排期' });
    assert.equal(takenDown.total, 1);
    assert.equal(takenDown.data[0].totalShortVideos, 0);
    const invalid = await fetch(base + '/api/admin/movieSeries/updateContent', {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ movieWebseriesId: scheduled._id, publishAt: 'invalid' }),
    });
    assert.equal(invalid.status, 400);
    assert.equal((await MovieSeries.findById(scheduled._id)).publishAt.toISOString(), scheduled.publishAt.toISOString());
    const request = async (path, method = 'GET', payload) => (await fetch(base + '/api/admin/' + path, {
      method, headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })).json();
    const created = await request('category/createCategory', 'POST', { name: '亲情', nameLocalized: { 'en-US': 'Family' } });
    const id = created.data._id;
    const change = { movieWebseriesId: scheduled._id, categoryId: id, category: '旧分类' };
    const moved = await request('movieSeries/updateContent', 'PUT', change);
    assert.equal(moved.data.categoryId, id);
    assert.equal(moved.data.category, '亲情');
    const list = await request('category/fetchCategory');
    assert.equal(list.data.find((item) => item._id === id).totalMovies, 1);
    for (const path of ['category/deleteCategory?categoryId=' + id, 'category/delete/' + id]) {
      assert.equal((await request(path, 'DELETE')).code, 'CATEGORY_IN_USE');
    }
    const renamed = await request('category/updateCategory?categoryId=' + id, 'PUT', { name: '家庭' });
    assert.equal(renamed.data.nameLocalized['en-US'], 'Family');
    assert.equal((await MovieSeries.findById(scheduled._id)).category, '家庭');
    const editCategory = (payload) => request('category/updateCategory?categoryId=' + id, 'PUT', payload);
    const japanese = await editCategory({ nameLocalizedPatch: { 'ja-JP': ' 家族 ' } });
    assert.equal(japanese.status, true);
    assert.equal(japanese.data.name, '家庭');
    assert.equal(japanese.data.nameLocalized['ja-JP'], '家族');
    for (const payload of [
      { name: ' ', nameLocalizedPatch: { 'en-US': 'New' } },
      { name: '家庭', nameLocalized: {}, nameLocalizedPatch: { 'ja-JP': '' } },
      ...[null, [], {}, { 'zh-CN': '改名' }, { 'xx-XX': 'Unknown' }, { 'en-US': 12 }].map((nameLocalizedPatch) => ({ nameLocalizedPatch })),
    ]) {
      assert.equal((await editCategory(payload)).status, false);
    }
    const cleared = await editCategory({ nameLocalizedPatch: { 'en-US': ' ' } });
    assert.equal(cleared.data.nameLocalized['en-US'], undefined, '显式空值仅清除该语种');
    assert.equal(cleared.data.nameLocalized['ja-JP'], '家族');
    assert.equal(cleared.data.nameLocalized['zh-CN'], '家庭');
    assert.equal((await MovieSeries.findById(scheduled._id)).category, '家庭');
    const oldClient = await editCategory({ name: '家庭', nameLocalized: { 'en-US': 'Family' } });
    assert.equal(oldClient.data.nameLocalized['ja-JP'], undefined, '旧客户端仍可整体替换译名');
    const other = await request('category/createCategory', 'POST', { name: '喜剧', isActive: false });
    const target = other.data._id;
    const move = () => request('movieSeries/updateContent', 'PUT', { ...change, categoryId: target });
    assert.equal((await move()).status, false);
    await request('category/modifyActiveState/' + target, 'PUT', { isActive: true });
    assert.equal((await move()).data.categoryId, target);
    assert.equal((await request('category/deleteCategory?categoryId=' + id, 'DELETE')).status, true);
    const banner = await request('banner/createBanner', 'POST', { image: '/uploads/a.png' });
    const path = 'banner/updateBanner?bannerId=' + banner.data._id;
    for (let i = 0; i < 2; i++) assert.equal((await request(path, 'PATCH', { isActive: false })).data.isActive, false);
    assert.equal((await request(path, 'PATCH', { image: '/uploads/b.png' })).data.image, '/uploads/b.png');
    assert.equal((await request('banner/deleteBanner?bannerId=' + banner.data._id, 'DELETE')).status, true);
  } finally {
    await mongoose.connection.close();
    if (previousKey === undefined) delete process.env.ADMIN_KEY;
    else process.env.ADMIN_KEY = previousKey;
    if (previousJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwt;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('旧片单经回退链可读，分语言条目按请求 locale 解析', () => {
  const legacy = { name: '旧片', description: '旧简介', nameLocalized: undefined };
  assert.equal(pickLocalized(legacy, 'name', 'es-MX').value, '旧片');
  assert.equal(pickLocalized(legacy, 'description', 'pt-BR').source, 'legacy');

  const localized = {
    name: '默认名',
    nameLocalized: coerceLocalizedMap({ zht: '繁體名', 'en-US': 'English Name' }),
  };
  assert.equal(normalizeLocale('zht'), 'zh-Hant');
  assert.equal(pickLocalized(localized, 'name', 'zh-Hant').value, '繁體名');
  assert.equal(pickLocalized(localized, 'name', 'fr-FR').value, 'English Name');
  // 标量就是默认语言条目，中文请求精确命中而非落到同主语言的繁体
  assert.equal(pickLocalized(localized, 'name', 'zh-CN').value, '默认名');
  assert.equal(pickLocalized(localized, 'name', 'zh-CN').source, 'exact');
});
