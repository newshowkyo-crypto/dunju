'use strict';

/**
 * L37 语言筛选与本地化搜索（隔离库集成回归）。
 *
 * 验收：首发市场的组合筛选、标题 / 别名搜索返回正确数据；地区不匹配的结果按发布规则处理。
 * - 模型派生 languages / searchIndex，且建索引；后台保存与重建脚本保持同步、幂等；
 * - getFilterContent 不再查询模型不存在的 languageName/language，改按派生 languages 过滤；
 * - 搜索覆盖本地化标题、简介与别名，并做大小写 / 重音 / 全角归一；
 * - 列表、筛选、搜索共用 isActive + 撤下 + 发布窗口 + 地区门控。
 *
 * 说明：简繁不做机器互转（仓库无 opencc 依赖），各语言标题 / 别名进入同一规范化索引；
 * 因此「繁体关键词命中简体内容」不在本任务保证范围内，用例对此做了显式反向断言。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, createTestConnection, dropGuarded } = require('./helpers/test-db');

const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l37_search', 'CATALOG_SEARCH_MONGO_URI');
const CLIENT_KEY = 'l37-client-key-0123456789';
const API_DIR = path.resolve(__dirname, '..');

const CAT_A = new mongoose.Types.ObjectId('665f370000000000000000a1');
const CAT_B = new mongoose.Types.ObjectId('665f370000000000000000a2');
const S1 = new mongoose.Types.ObjectId('665f370000000000000000b1');
const S2 = new mongoose.Types.ObjectId('665f370000000000000000b2');
const S3 = new mongoose.Types.ObjectId('665f370000000000000000b3');
const S4 = new mongoose.Types.ObjectId('665f370000000000000000b4');
const S5 = new mongoose.Types.ObjectId('665f370000000000000000b5');
const S6 = new mongoose.Types.ObjectId('665f370000000000000000b6');
const S7 = new mongoose.Types.ObjectId('665f370000000000000000b7');

const PAST = new Date('2026-10-01T00:00:00.000Z');
const NOW = () => Date.now();

let app;
let server;
let base;

before(async () => {
  process.env.CLIENT_KEY = CLIENT_KEY;
  await connectTestMongoose(MONGO_URI, { serverSelectionTimeoutMS: 10000 });
  const db = mongoose.connection.db;
  await dropGuarded(db);

  await db.collection('categories').insertMany([
    { _id: CAT_A, name: '都市情感', uniqueId: '#CAT37A1', isActive: true },
    { _id: CAT_B, name: '成长逆袭', uniqueId: '#CAT37A2', isActive: true },
  ]);

  // 通过模型创建：pre-save 钩子写入 languages / searchIndex；
  // 「历史文档缺失字段」的场景由文末重建脚本用例在独立库中覆盖。
  const MovieSeries = require('../models/MovieSeries');
  const series = [
    {
      _id: S1,
      name: '玫瑰荆棘',
      isAutoAnimateBanner: true,
      vipUnlock: true,
      description: '旧简介',
      nameLocalized: { 'zh-CN': '玫瑰荆棘', 'en-US': 'Rose & Thorns' },
      aliasesLocalized: { 'zh-CN': ['爱情', '带刺的玫瑰'], en: ['romance'] },
      categoryId: CAT_A,
      category: '都市情感',
      isActive: true,
      releaseDate: PAST,
      views: 10,
      totalShortVideos: 5,
    },
    {
      _id: S2,
      name: '戰神歸來',
      description: '战神系列',
      aliasesLocalized: { 'zh-Hant': ['戰神歸來', '戰神'] },
      categoryId: CAT_B,
      category: '成长逆袭',
      isActive: true,
      releaseDate: PAST,
      views: 9,
      totalShortVideos: 3,
    },
    {
      _id: S3,
      name: 'España Series',
      description: 'serie española',
      nameLocalized: { 'es-MX': 'Serie España' },
      aliasesLocalized: { es: ['serie espana', 'serie popular'] },
      categoryId: CAT_A,
      category: '都市情感',
      isActive: true,
      releaseDate: PAST,
      views: 8,
      totalShortVideos: 4,
    },
    {
      _id: S4,
      name: 'Arabian Nights',
      description: 'ليالٍ عربية',
      nameLocalized: { 'ar-SA': 'ألف ليلة' },
      aliasesLocalized: { ar: ['الليالي'] },
      allowedRegions: ['sa'],
      categoryId: CAT_A,
      category: '都市情感',
      isActive: true,
      releaseDate: PAST,
      views: 7,
      totalShortVideos: 2,
    },
    {
      _id: S5,
      name: 'Gulf Drama',
      description: 'دراما الخليج',
      nameLocalized: { 'ar-SA': 'دراما الخليج' },
      aliasesLocalized: { ar: ['مسلسل'] },
      allowedRegions: ['sa', 'us'],
      categoryId: CAT_A,
      category: '都市情感',
      isActive: true,
      releaseDate: PAST,
      views: 6,
      totalShortVideos: 2,
    },
    {
      _id: S6,
      name: 'Future Drama',
      description: '未发布',
      categoryId: CAT_A,
      category: '都市情感',
      isActive: true,
      publishAt: new Date(NOW() + 86400000),
      releaseDate: new Date(NOW() + 86400000),
      views: 5,
      totalShortVideos: 2,
    },
    {
      _id: S7,
      name: 'Takedown Drama',
      description: '已撤下',
      takedownStatus: 'takedown',
      takedownAt: PAST,
      categoryId: CAT_A,
      category: '都市情感',
      isActive: true,
      releaseDate: PAST,
      views: 4,
      totalShortVideos: 2,
    },
  ];
  for (let i = 1; i <= 120; i += 1) {
    series.push({
      name: `Filler ${i}`,
      description: '填充剧集',
      aliasesLocalized: { 'zh-CN': [`星球${i}`] },
      categoryId: CAT_B,
      category: '成长逆袭',
      isActive: true,
      releaseDate: PAST,
      views: 0,
      totalShortVideos: 2,
    });
  }
  for (const doc of series) {
    await MovieSeries.create(doc);
  }

  const ShortVideo = require('../models/ShortVideo');
  await ShortVideo.insertMany([0, 1, 2].map((episodeNumber) => ({
    movieSeries: { _id: S1 }, episodeNumber,
  })));

  app = express();
  app.use(express.json());
  app.use('/api/client/movieSeries', require('../routes/client/movieSeries'));
  app.use('/api/client/searchHistory', require('../routes/client/searchHistory'));
  app.use('/api/client/category', require('../routes/client/category'));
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

async function get(apiPath) {
  const res = await fetch(`${base}${apiPath}`, { headers: { key: CLIENT_KEY } });
  return { status: res.status, body: await res.json() };
}

function ids(rows) {
  return rows.map((r) => String(r._id)).sort();
}

function bodyIds(body, key) {
  return ids(body[key] || []);
}

// ---- 单元：规范化 / 派生字段 / 可见性查询 ----

test('单元：搜索文本归一化覆盖大小写、重音与全角', () => {
  const lib = require('../lib/catalog-search');
  assert.equal(lib.normalizeSearchText('  ＥＳＰＡÑＡ  '), 'espana');
  assert.equal(lib.normalizeSearchText('Rose & Thorns'), 'rose & thorns');
  assert.equal(lib.normalizeSearchText('Café'), 'cafe');
  assert.equal(lib.normalizeSearchText('ＡＢＣ'), 'abc');
  assert.equal(lib.normalizeSearchText('   '), '');
  assert.equal(lib.normalizeSearchText(null), '');
  // 中文不参与大小写变化，但空白压缩一致
  assert.equal(lib.normalizeSearchText('  战 神 '), '战 神');
});

test('单元：languages 由标量默认语言与各本地化键归一派生', () => {
  const lib = require('../lib/catalog-search');
  const doc = {
    name: '玫瑰荆棘',
    nameLocalized: { 'zh-CN': '玫瑰荆棘', 'en-US': 'Rose & Thorns', 'ES-MX': 'Serie España' },
    aliasesLocalized: { zht: ['戰神'] },
  };
  assert.deepEqual(lib.deriveLanguages(doc), ['en-US', 'es-MX', 'zh-CN', 'zh-Hant']);
  // 只有标量也视为默认语言可用
  assert.deepEqual(lib.deriveLanguages({ name: '仅有标量' }), ['zh-CN']);
});

test('单元：searchIndex 收集标量与本地化标题、简介、别名', () => {
  const lib = require('../lib/catalog-search');
  const tokens = lib.buildSearchTokens({
    name: '玫瑰荆棘',
    description: '旧简介',
    nameLocalized: { 'en-US': 'Rose & Thorns', 'es-MX': 'Serie España' },
    descriptionLocalized: { 'en-US': 'old intro' },
    aliasesLocalized: { 'zh-CN': ['爱情'], es: ['serie espana'] },
  });
  // 重音在索引构建时被规范化剥离，故西语标题以无重音形态入库。
  for (const token of ['玫瑰荆棘', '旧简介', 'rose & thorns', 'serie espana', 'old intro', '爱情']) {
    assert.ok(tokens.includes(token), `缺少索引词 ${token}`);
  }
});

test('单元：可见性查询包含发布窗口、撤下与已知地区限制', () => {
  const lib = require('../lib/catalog-search');
  const now = new Date('2026-12-10T00:00:00.000Z');
  const q = lib.buildAvailabilityQuery({ now, region: 'us' });
  assert.equal(q.isActive, true);
  assert.equal(q.takedownStatus.$ne, 'takedown');
  const and = q.$and;
  assert.ok(Array.isArray(and) && and.length === 2, '应为发布窗口 + 地区两条子句');
  const regionClause = and[1].$or;
  assert.ok(regionClause.some((c) => c.allowedRegions === 'us'));
  const noRegion = lib.buildAvailabilityQuery({ now, region: null });
  assert.equal(noRegion.$and.length, 1, '未知地区不应追加地区子句');

  // L68：目录可选严格模式——未知地区保守隐藏声明了许可地区的内容。
  const strictUnknown = lib.buildAvailabilityQuery({ now, region: null, strictUnknown: true });
  const strictClause = strictUnknown.$and[1].$or;
  assert.ok(strictClause.some((c) => c.allowedRegions === null));
  assert.ok(strictClause.some((c) => c.allowedRegions && c.allowedRegions.$size === 0));
});

test('单元：请求地区只认显式市场信号，不从 locale 推导', () => {
  const lib = require('../lib/catalog-search');
  assert.equal(
    lib.resolveCatalogRegion({ query: { region: 'GB' }, headers: { 'x-locale': 'en-US' } }),
    'gb'
  );
  assert.equal(
    lib.resolveCatalogRegion({ query: {}, headers: { 'x-locale': 'es-MX' } }),
    null,
    '仅有语言头不得推导地区'
  );
  assert.equal(
    lib.resolveCatalogRegion({ query: { locale: 'zh-CN' }, headers: {} }),
    null
  );
  assert.equal(
    lib.resolveCatalogRegion({ query: { locale: 'zh-Hant' }, headers: {} }),
    null
  );
  assert.equal(
    lib.resolveCatalogRegion({ query: {}, headers: { 'x-region': 'SA' } }),
    'sa',
    'x-region 是显式市场信号'
  );
});

// ---- HTTP：筛选 ----

test('筛选：语言按派生 languages 过滤，兼容 code / tag 写法', async () => {
  const en = await get(`/api/client/movieSeries/getFilterContent?categories=${CAT_A}&languages=en`);
  assert.equal(en.body.status, true);
  assert.deepEqual(bodyIds(en.body, 'filterData'), [String(S1)]);

  const es = await get(`/api/client/movieSeries/getFilterContent?categories=${CAT_A}&languages=es`);
  assert.deepEqual(bodyIds(es.body, 'filterData'), [String(S3)]);

  const zht = await get(`/api/client/movieSeries/getFilterContent?categories=${CAT_B}&languages=zht`);
  assert.deepEqual(bodyIds(zht.body, 'filterData'), [String(S2)]);

  const multi = await get(
    `/api/client/movieSeries/getFilterContent?categories=${CAT_A}&languages=en-US,es-MX`
  );
  assert.deepEqual(bodyIds(multi.body, 'filterData'), [String(S1), String(S3)]);

  const unknown = await get(
    `/api/client/movieSeries/getFilterContent?categories=${CAT_A}&languages=xx-YY`
  );
  assert.deepEqual(bodyIds(unknown.body, 'filterData'), []);
});

test('筛选：分类 + 语言 + 排序组合返回正确数据与总数', async () => {
  const res = await get(
    `/api/client/movieSeries/getFilterContent?categories=${CAT_B}&languages=zht&sortBy=popular`
  );
  assert.equal(res.body.status, true);
  assert.deepEqual(bodyIds(res.body, 'filterData'), [String(S2)]);
  assert.equal(res.body.totalCount, 1);
});

test('筛选：不再读取模型不存在的 languageName / language 字段', async () => {
  // 夹具只写入派生 languages；响应中的 languageName 仅为旧展示键，不得作为过滤依据。
  const res = await get(`/api/client/movieSeries/getFilterContent?languages=zh-CN&limit=200`);
  assert.equal(res.body.status, true);
  // zh-CN 可用内容：S1、S2（标量）以及全部填充剧
  assert.ok(res.body.filterData.length >= 122, `应按 languages 命中，实际 ${res.body.filterData.length}`);
  for (const row of res.body.filterData) {
    assert.equal(typeof row.languageName, 'string', '旧展示键保持字符串兼容');
  }
});

test('筛选：未知地区保守隐藏限定内容，显式授权地区恢复可见且不受语言影响', async () => {
  const defaultUs = await get(`/api/client/movieSeries/getFilterContent?categories=${CAT_A}&locale=en-US`);
  const defaultIds = bodyIds(defaultUs.body, 'filterData');
  assert.ok(defaultIds.includes(String(S1)));
  assert.ok(!defaultIds.includes(String(S4)), '仅 sa 的内容在地区未知时应隐藏');
  assert.ok(!defaultIds.includes(String(S5)), '声明许可地区的内容在未知地区同样保守隐藏');

  const overrideSa = await get(
    `/api/client/movieSeries/getFilterContent?categories=${CAT_A}&locale=en-US&region=sa`
  );
  const overrideIds = bodyIds(overrideSa.body, 'filterData');
  assert.ok(overrideIds.includes(String(S4)), '显式 region=sa 应恢复 S4');
  assert.ok(overrideIds.includes(String(S5)));

  // 切换语言但缺少显式地区：不得因语言命中 ar-SA 而解锁内容。
  const langOnlyAr = await get(`/api/client/movieSeries/getFilterContent?categories=${CAT_A}&locale=ar-SA`);
  assert.ok(!bodyIds(langOnlyAr.body, 'filterData').includes(String(S4)), '语言不得替代地区授权');

  const arWithRegion = await get(
    `/api/client/movieSeries/getFilterContent?categories=${CAT_A}&locale=ar-SA&region=sa`
  );
  const arIds = bodyIds(arWithRegion.body, 'filterData');
  assert.ok(arIds.includes(String(S4)), '同一授权地区下切换语言不改变媒体权限');
  assert.deepEqual(arIds, overrideIds, '语言差异不得改变地区授权结果');
});

test('筛选：撤下与未发布内容不进结果', async () => {
  const res = await get(`/api/client/movieSeries/getFilterContent?categories=${CAT_A}`);
  const got = bodyIds(res.body, 'filterData');
  assert.ok(!got.includes(String(S6)), '未来发布应隐藏');
  assert.ok(!got.includes(String(S7)), '撤下应隐藏');
  assert.equal(res.body.totalCount, got.length);
});

// ---- HTTP：搜索 ----

test('搜索：覆盖本地化标题、别名与简介，并按可见性过滤', async () => {
  const rose = await get('/api/client/movieSeries/getContentBySearch?searchString=rose&locale=en-US');
  assert.equal(rose.body.status, true);
  assert.ok(bodyIds(rose.body, 'searchData').includes(String(S1)), '英文本地化标题应可搜');

  const alias = await get('/api/client/movieSeries/getContentBySearch?searchString=爱情');
  assert.ok(bodyIds(alias.body, 'searchData').includes(String(S1)), '中文别名应可搜');

  const espana = await get('/api/client/movieSeries/getContentBySearch?searchString=espana&locale=es-MX');
  assert.ok(bodyIds(espana.body, 'searchData').includes(String(S3)), '去重音应可搜');
});

test('搜索：大小写与全角归一后仍可命中', async () => {
  const upper = await get(
    '/api/client/movieSeries/getContentBySearch?searchString=ROSE%20%26%20THORNS&locale=en-US'
  );
  assert.ok(bodyIds(upper.body, 'searchData').includes(String(S1)), '大写英文标题应可搜');

  const fullwidth = await get(
    '/api/client/movieSeries/getContentBySearch?searchString=%EF%BC%B2%EF%BD%8F%EF%BD%93%EF%BD%85'
  );
  // ＲＯＳＥ 经 NFKC 归一为 ROSE，再按索引小写匹配
  assert.ok(bodyIds(fullwidth.body, 'searchData').includes(String(S1)), '全角大写应可搜');
});

test('搜索：简繁各自匹配，不做机器互转', async () => {
  const trad = await get('/api/client/movieSeries/getContentBySearch?searchString=戰神歸來');
  assert.ok(bodyIds(trad.body, 'searchData').includes(String(S2)), '繁体标题 / 别名应可搜');

  const simplified = await get('/api/client/movieSeries/getContentBySearch?searchString=战神归来');
  assert.ok(
    !bodyIds(simplified.body, 'searchData').includes(String(S2)),
    '边界声明：无简繁转换时简体关键词不应命中纯繁体条目'
  );
});

test('搜索：长结果集完整返回，且不受可见性规则影响', async () => {
  const res = await get(
    '/api/client/movieSeries/getContentBySearch?searchString=星球&limit=200'
  );
  assert.equal(res.body.status, true);
  assert.equal(res.body.searchData.length, 120, '长结果集应完整返回而不是固定 50');
  const pages = [];
  for (let start = 1; start <= 13; start++) {
    const { body } = await get('/api/client/movieSeries/getContentBySearch?searchString=星球&limit=10&start=' + start);
    assert.equal(body.total, 120);
    assert.equal(body.searchData.length, start === 13 ? 0 : 10);
    pages.push(...body.searchData);
  }
  assert.deepEqual(ids(pages), ids(res.body.searchData));
  const hidden = await get('/api/client/movieSeries/getContentBySearch?searchString=future%20drama&start=1');
  assert.equal(hidden.body.total, 0);
});

test('搜索：未发布与撤下内容不可被搜到，地区不匹配同样隐藏', async () => {
  const future = await get('/api/client/movieSeries/getContentBySearch?searchString=future drama');
  assert.deepEqual(bodyIds(future.body, 'searchData'), []);
  const takedown = await get('/api/client/movieSeries/getContentBySearch?searchString=takedown drama');
  assert.deepEqual(bodyIds(takedown.body, 'searchData'), []);

  const en = await get(
    '/api/client/movieSeries/getContentBySearch?searchString=arabian&locale=en-US'
  );
  assert.deepEqual(bodyIds(en.body, 'searchData'), [], '仅 sa 内容在 en-US 视图不可搜');
  const ar = await get(
    '/api/client/movieSeries/getContentBySearch?searchString=arabian&locale=ar-SA'
  );
  assert.ok(
    !bodyIds(ar.body, 'searchData').includes(String(S4)),
    'L68：仅切换语言不得构成地区授权'
  );
  const arSa = await get(
    '/api/client/movieSeries/getContentBySearch?searchString=arabian&locale=ar-SA&region=sa'
  );
  assert.ok(
    bodyIds(arSa.body, 'searchData').includes(String(S4)),
    '显式授权地区恢复可见，且不受语言影响'
  );
});

test('搜索：空关键字合约保持原样', async () => {
  const empty = await get('/api/client/movieSeries/getContentBySearch?searchString=');
  assert.equal(empty.body.status, false);
});

// ---- HTTP：其他列表接口共用可见性 ----

test('列表：fetchLatestContentForUser 与分类内容同样过滤地区 / 发布 / 撤下', async () => {
  const latest = await get(`/api/client/movieSeries/fetchLatestContentForUser?start=1&limit=200&locale=en-US`);
  assert.equal(latest.body.status, true);
  const latestIds = bodyIds(latest.body, 'videos');
  assert.ok(latestIds.includes(String(S1)));
  assert.ok(!latestIds.includes(String(S6)));
  assert.ok(!latestIds.includes(String(S7)));
  assert.ok(!latestIds.includes(String(S4)), 'en-US 视图隐藏仅 sa 的 S4');

  const genre = await get(
    `/api/client/category/fetchGenreBasedMediaContent?categoryId=${CAT_A}&locale=en-US`
  );
  assert.equal(genre.body.status, true);
  const genreIds = bodyIds(genre.body, 'videos');
  assert.ok(genreIds.includes(String(S1)));
  assert.ok(!genreIds.includes(String(S4)), 'L68：未知地区保守隐藏仅 sa 的 S4');
  assert.ok(!genreIds.includes(String(S6)));
  assert.ok(!genreIds.includes(String(S7)));

  const genreSa = await get(
    `/api/client/category/fetchGenreBasedMediaContent?categoryId=${CAT_A}&locale=en-US&region=sa`
  );
  const genreSaIds = bodyIds(genreSa.body, 'videos');
  assert.ok(genreSaIds.includes(String(S4)), '分类目录在显式授权地区恢复可见');
  assert.ok(!genreSaIds.includes(String(S6)));
  assert.ok(!genreSaIds.includes(String(S7)));
});

// ---- 模型派生与索引 ----

test('模型：保存时派生 languages / searchIndex', async () => {
  const MovieSeries = require('../models/MovieSeries');
  const created = await MovieSeries.create({
    name: '重生之门',
    nameLocalized: { 'en-US': 'Rebirth Gate', 'es-MX': 'Puerta del Renacer' },
    aliasesLocalized: { 'zh-CN': ['重生'], 'zh-Hant': ['重生之門'] },
    categoryId: CAT_A,
    releaseDate: PAST,
  });
  assert.deepEqual(created.languages, ['en-US', 'es-MX', 'zh-CN', 'zh-Hant']);
  assert.ok(created.searchIndex.includes('rebirth gate'));
  assert.ok(created.searchIndex.includes('puerta del renacer'));
  assert.ok(created.searchIndex.includes('重生之门'));
  assert.ok(created.searchIndex.includes('重生之門'));
});

test('模型：languages / searchIndex 建立索引', async () => {
  const MovieSeries = require('../models/MovieSeries');
  await MovieSeries.init();
  const indexes = await mongoose.connection.db.collection('movieseries').indexes();
  const names = indexes.map((i) => i.name);
  assert.ok(names.includes('languages_1'), `缺少 languages 索引：${names.join(',')}`);
  assert.ok(names.includes('searchIndex_1'), `缺少 searchIndex 索引：${names.join(',')}`);
});

// ---- 重建脚本 ----

test('重建脚本：补齐历史文档且重复执行幂等', async () => {
  const { spawnSync } = require('node:child_process');
  const rebuildDbUri = resolveTestMongoUri(MONGO_URI, null, '_rebuild');
  const conn = await createTestConnection(rebuildDbUri, {
    serverSelectionTimeoutMS: 10000,
  });
  const db = conn.db;
  try {
    await dropGuarded(db);
    await db.collection('categories').insertOne({ _id: CAT_A, name: '都市情感', isActive: true });
    await db.collection('movieseries').insertOne({
      name: '历史剧',
      nameLocalized: { 'en-US': 'Historic Tale' },
      aliasesLocalized: { zht: ['歷史劇'] },
      categoryId: CAT_A,
      isActive: true,
      releaseDate: PAST,
    });

    const SCRIPT = path.join(API_DIR, 'scripts', 'build-catalog-index.js');
    const preview = spawnSync(process.execPath, [SCRIPT, '--preview'], {
      cwd: API_DIR,
      env: { ...process.env, MONGO_URI: rebuildDbUri },
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.equal(preview.status, 0, `CLI 预览失败：${preview.stderr}`);
    let raw = await db.collection('movieseries').findOne({});
    assert.equal(raw.languages, undefined, '预览不得写库');

    const { rebuildCatalogSearch } = require(SCRIPT);
    const first = await rebuildCatalogSearch(db, { dryRun: false });
    assert.ok(first.updated >= 1, '首次重建应更新历史文档');
    raw = await db.collection('movieseries').findOne({});
    assert.deepEqual(raw.languages, ['en-US', 'zh-CN', 'zh-Hant']);
    assert.ok(raw.searchIndex.includes('historic tale'));

    const second = await rebuildCatalogSearch(db, { dryRun: false });
    assert.equal(second.updated, 0, '重复执行不应再改写');
  } finally {
    await dropGuarded(db);
    await conn.close(true);
  }
});


test('轮播按可见剧集投影多语言标题和实际正片集数，排除预告片', async () => {
  const { body } = await get('/api/client/movieSeries/fetchMoviesSeries?locale=en-US');
  const title = body.data.find((item) => item._id === String(S1));
  assert.equal(title.episodeCount, 2);
  assert.equal(title.localized.name, 'Rose & Thorns');
  assert.equal(title.description, '旧简介');
});

test('多词搜索允许跨标题与别名，保留可见性条件和字面量匹配', async () => {
  const search = async (query) => {
    const { body } = await get('/api/client/movieSeries/getContentBySearch?searchString=' + encodeURIComponent(query));
    return ids(body.searchData);
  };
  assert.deepEqual(await search('爱情   rose'), [String(S1)]);
  assert.deepEqual(await search('荆棘 玫瑰'), [String(S1)]);
  assert.deepEqual(await search('rose .*'), []);
  assert.deepEqual(await search('future drama'), []);
  assert.deepEqual(await search('gulf drama'), []);
});


test('热搜接口不公开用户搜索历史和账号信息', async () => {
  const SearchHistory = require('../models/SearchHistory');
  await SearchHistory.create([{ user: S1, keyword: 'private' }, { keyword: 'public' }]);
  const { body } = await get('/api/client/searchHistory/getMostSearched?start=1&limit=10');
  assert.equal(body.totalResults, 1);
  assert.equal(body.data[0].keyword, 'public');
  assert.equal(Object.hasOwn(body.data[0], 'user'), false);
});


test('分类仅显示启用的入口，会员在分页前过滤', async () => {
  const Category = require('../models/Category');
  const inactive = await Category.create({ name: '停用', isActive: false, uniqueId: '#CAT37X' });
  const { body } = await get('/api/client/category/listCategory');
  assert.equal(ids(body.data).includes(String(inactive._id)), false);
  const vip = await get('/api/client/movieSeries/getFilterContent?memberOnly=1&limit=1');
  assert.equal(vip.body.totalCount, 1);
  assert.deepEqual(ids(vip.body.filterData), [String(S1)]);
});

test('停用分类后，旧 ID 和名称筛选均为空，混选在分页前排除停用类', async () => {
  const Category = require('../models/Category');
  const MovieSeries = require('../models/MovieSeries');
  const off = await Category.create({ name: '旧分类', isActive: false });
  const on = await Category.create({ name: '开放分类', isActive: true });
  const add = (name, categoryId, category, views = 0) =>
    MovieSeries.create({ name, categoryId, category, isActive: true, releaseDate: PAST, views });
  const movie = await add('仍公开的作品', off._id, off.name, 100);
  await add('分类缓存已过时', off._id, on.name, 90);
  await add('旧分类无 ID', null, off.name);
  const live = await add('启用分类作品', on._id, on.name);
  const legacy = await add('历史作品', null, on.name);
  const old = await add('仅有分类文字', null, '历史分类');
  const filter = async (categories, limit = 50) => {
    const { status, body } = await get('/api/client/movieSeries/getFilterContent?sortBy=popular&limit=' +
      limit + '&categories=' + encodeURIComponent(categories));
    assert.equal(status, 200);
    assert.equal(body.status, true);
    assert.equal(body.totalCount, body.totalResults);
    return body;
  };
  const genre = await get('/api/client/category/fetchGenreBasedMediaContent?categoryId=' + off._id);
  assert.deepEqual(genre.body.videos, []);
  for (const key of [off._id, off.name]) {
    const res = await filter(key);
    assert.deepEqual(res.filterData, []);
    assert.equal(res.totalCount, 0);
  }
  const mixed = await filter([off._id, on._id].join(','), 1);
  assert.equal(mixed.totalCount, 1);
  assert.deepEqual(ids(mixed.filterData), [String(live._id)]);
  assert.deepEqual(ids((await filter(on.name)).filterData), ids([live, legacy]));
  assert.deepEqual(ids((await filter('历史分类')).filterData), ids([old]));
  assert.ok(ids((await filter('ALL')).filterData).includes(String(movie._id)), '停用分类不等于撤下作品');
  await Category.updateOne({ _id: off._id }, { isActive: true });
  assert.ok(ids((await filter(off._id)).filterData).includes(String(movie._id)));
});
