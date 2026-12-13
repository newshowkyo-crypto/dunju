'use strict';

/**
 * L73 公开目录语言 / 集号 / 错误状态契约。
 *
 * 运行：cd frontend && node --test test/seo-routing.test.cjs
 * - site-meta.js 的 hreflang / sitemap 逐行语言过滤为真实行为断言；
 * - server-fetch / 三个 SSR 页面 / 两个 C 端接口以源码契约锁死接线，
 *   真实落地效果由隔离库自启动 SSR 抓取（evidence/V73-ssr.log）复核。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const meta = require(path.join(ROOT, 'lib', 'site-meta.js'));

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

// ===== site-meta：只为实际可公开发布的语言建立 hreflang =====

test('L73 buildHreflangAlternates：按内容可用语言过滤，未传参数保持全量（兼容）', () => {
  const all = meta.buildHreflangAlternates('https://lumedrama.com', 'zh-CN', '/series/abc');
  assert.ok(all.some((a) => a.hreflang === 'x-default'), '全量模式仍含 x-default');

  const filtered = meta.buildHreflangAlternates('https://lumedrama.com', 'zh-CN', '/series/abc', [
    'zh-CN',
    'es-MX',
  ]);
  assert.deepEqual(
    filtered.map((a) => a.hreflang),
    ['zh-CN', 'es-MX', 'x-default']
  );
  const es = filtered.find((a) => a.hreflang === 'es-MX');
  assert.equal(es.href, 'https://lumedrama.com/es-MX/series/abc');
});

test('L73 buildHreflangAlternates：忽略不支持标签；默认语言不可用时不再输出 x-default', () => {
  const only = meta.buildHreflangAlternates('https://lumedrama.com', 'zh-CN', '/series/abc', [
    'zh-CN',
    'xx-YY',
  ]);
  assert.deepEqual(
    only.map((a) => a.hreflang),
    ['zh-CN', 'x-default']
  );

  const noDefault = meta.buildHreflangAlternates('https://lumedrama.com', 'zh-CN', '/series/abc', [
    'pt-BR',
  ]);
  assert.deepEqual(
    noDefault.map((a) => a.hreflang),
    ['pt-BR']
  );
});

test('L73 buildSitemapXml：逐行按 row.languages 输出 hreflang，缺省行保持全量', () => {
  const xml = meta.buildSitemapXml('https://lumedrama.com', [
    { path: '/series/a', languages: ['zh-CN', 'pt-BR'] },
    { path: '/series/b' },
  ]);
  const [first, second] = xml.split('<url>').slice(1);
  assert.match(first, /hreflang="pt-BR" href="https:\/\/lumedrama\.com\/pt-BR\/series\/a"/);
  assert.doesNotMatch(first, /hreflang="es-MX"/);
  // 未声明语言版本的条目沿用全量口径（旧调用方行为不变）
  assert.match(second, /hreflang="es-MX"/);
});

// ===== server-fetch：区分「不存在」与「API 暂时故障」 =====

test('L73 server-fetch：提供带失败原因的结果接口，fetchServerJson 保持 null 语义', () => {
  const src = read('lib/server-fetch.js');
  assert.match(src, /export async function fetchServerJsonResult/, '缺少结果版请求函数');
  assert.match(src, /reason:\s*'network'/, '需区分网络故障');
  assert.match(src, /reason:\s*'http'/, '需区分 HTTP 非 2xx');
  assert.match(src, /reason:\s*'parse'/, '需区分响应解析失败');
  assert.match(
    src,
    /export async function fetchServerJson\([\s\S]*?fetchServerJsonResult/,
    'fetchServerJson 应复用结果版函数，保持返回 null 的兼容语义'
  );
});

// ===== SSR 页面接线 =====

test('L73 sitemap.xml.js：分页取全量并在取数失败时返回 503（不输出空地图）', () => {
  const src = read('pages/sitemap.xml.js');
  assert.match(src, /offset/, '地图需支持 offset 分页');
  assert.match(src, /while|for\s*\(/, '地图需循环取页');
  assert.match(src, /statusCode\s*=\s*503/, '取数失败必须 503，禁止成功空地图');
  assert.doesNotMatch(src, /limit=1000'\s*\)/, '禁止只取单页上限后直接成图');
});

test('L73 series/[id].js：区分故障与不存在，撤下/无权公开按策略反馈，hreflang 用内容语言', () => {
  const src = read(path.join('pages', 'series', '[id].js'));
  assert.match(src, /fetchServerJsonResult/, 'SSR 需用带原因的请求接口');
  assert.match(src, /statusCode\s*=\s*503/, 'API 暂时故障必须 503，禁止永久 404');
  assert.match(src, /publicAccess/, '需读取发布/公开可见性标记');
  assert.match(src, /languages/, '需读取内容可用语言');
  assert.match(
    src,
    /buildHreflangAlternates\([^)]*availableLanguages/,
    'hreflang 必须按内容实际可用语言构建'
  );
});

test('L73 episodes/[slug].js：校验真实集号、规范 URL，并区分故障与不存在', () => {
  const src = read(path.join('pages', 'episodes', '[slug].js'));
  assert.match(src, /fetchServerJsonResult/, 'SSR 需用带原因的请求接口');
  assert.match(src, /statusCode\s*=\s*503/, 'API 暂时故障必须 503，禁止永久 404');
  assert.match(
    src,
    /episodeNumbers|episodeNumber\s*===|includes\(Number\(ep/,
    'slug 声明的集号必须在真实剧集列表中校验'
  );
  assert.match(
    src,
    /`\/episodes\/episode-\$\{[^}]+\}-\$\{seriesId\}`|'\/episodes\/episode-' \+/,
    'canonical 必须使用不含片名的规范集地址'
  );
  assert.match(
    src,
    /buildHreflangAlternates\([^)]*availableLanguages/,
    'hreflang 必须按内容实际可用语言构建'
  );
});

// ===== C 端接口契约 =====

test('L73 publicCatalog：offset 分页 + 逐条 languages（供地图分页与语言互链）', () => {
  const src = read(path.join('..', 'api', 'routes', 'client', 'movieSeries.js'));
  assert.match(src, /offset/, 'publicCatalog 需支持 offset 分页');
  assert.match(
    src,
    /languages:\s*Array\.isArray\(m\.languages\)\s*\?\s*m\.languages\s*:\s*\[\]/,
    'publicCatalog 每条需回传派生语言版本'
  );
});

test('L73 loadMovieSeriesVideosForUser：回传 publicAccess 与 languages 供 SSR 决策', () => {
  const src = read(path.join('..', 'api', 'routes', 'client', 'shortVideo.js'));
  assert.match(src, /publicAccess/, '详情需回传发布/公开可见性标记');
  assert.match(
    src,
    /publicAccess:\s*resolvePublicAccess\(/,
    'publicAccess 必须由共享口径 resolvePublicAccess 计算（published/listed）'
  );
  assert.match(src, /languages:\s*Array\.isArray\(series\.languages\)/, '详情需回传内容可用语言');
});
