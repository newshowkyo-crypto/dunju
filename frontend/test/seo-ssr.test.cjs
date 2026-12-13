'use strict';

/**
 * L40 SSR 元数据与站点地图结构契约。
 *
 * 运行：node --test test/seo-ssr.test.cjs（frontend 目录）
 * 只做源码结构断言，证明三处落地页已具备「不执行 JS 也能拿到元数据」的服务端路径；
 * HTML 实际内容与真机 curl 抽检见 evidence/V40-live.log。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PAGES = path.resolve(__dirname, '..', 'pages');

function readPage(rel) {
  const file = path.join(PAGES, rel);
  assert.ok(fs.existsSync(file), `缺少页面 ${rel}`);
  return fs.readFileSync(file, 'utf8');
}

test('lib/site-meta.js 提供 SEO 纯函数', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'lib', 'site-meta.js'), 'utf8');
  for (const fn of [
    'resolveSiteUrl',
    'isIndexableSite',
    'localePathPrefix',
    'buildCanonical',
    'buildHreflangAlternates',
    'escapeXml',
    'buildSitemapXml',
    'buildRobotsTxt',
  ]) {
    assert.ok(src.includes(fn), `site-meta.js 缺少 ${fn}`);
  }
});

test('sitemap.xml.js / robots.txt.js 直出文本响应', () => {
  const sitemap = readPage('sitemap.xml.js');
  assert.match(sitemap, /application\/xml/);
  assert.match(sitemap, /res\.end|res\.send|res\.write/);
  assert.match(sitemap, /buildSitemapXml/);

  const robots = readPage('robots.txt.js');
  assert.match(robots, /text\/plain/);
  assert.match(robots, /res\.end|res\.send|res\.write/);
  assert.match(robots, /buildRobotsTxt/);
});

test('系列详情页具备 getServerSideProps 与 Head 元数据', () => {
  const src = readPage(path.join('series', '[id].js'));
  assert.match(src, /getServerSideProps/);
  assert.match(src, /next\/head|Head/);
  assert.match(src, /canonical/i);
  assert.match(src, /hreflang|alternates/i);
});

test('播放页具备 getServerSideProps 与 Head 元数据', () => {
  const src = readPage(path.join('episodes', '[slug].js'));
  assert.match(src, /getServerSideProps/);
  assert.match(src, /next\/head|Head/);
  assert.match(src, /canonical/i);
});

test('首页具备服务端预取与 Head 元数据', () => {
  const src = readPage('index.js');
  assert.match(src, /getServerSideProps/);
  assert.match(src, /next\/head|Head/);
});
