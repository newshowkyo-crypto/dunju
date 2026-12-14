'use strict';

/**
 * L37 前端 API 客户端契约。
 *
 * 语言筛选 / 本地化搜索要求 C 端请求携带用户当前语言（x-locale），
 * 后端据此推导地区门控并输出本地化字段。这里以源码契约锁死拦截器行为，
 * 避免后续重构把头注入改掉。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const apiSource = fs.readFileSync(path.join(ROOT, 'lib', 'api.js'), 'utf8');

test('VPS 浏览器只需访问前台域名即可加载短剧、封面并换取播放地址', async (t) => {
  require('node:module').register('./_l83_loader.mjs', require('node:url').pathToFileURL(__filename));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url);
    return { status: 200, json: async () => ({ status: true, data: { url: '/api/client/media/stream' } }) };
  });
  const original = process.env;
  t.after(() => { process.env = original; });
  for (const [flag, base] of [['1', ''], ['0', 'https://api.example.test']]) {
    process.env = { ...original, NEXT_PUBLIC_API_BASE: 'https://api.example.test', NEXT_PUBLIC_H5_SAME_ORIGIN: flag };
    const client = await import('../lib/api.js?mode=' + flag);
    await client.fetchLatestContentPage();
    assert.equal(calls.pop(), base + '/api/client/movieSeries/fetchLatestContentForUser?start=1&limit=50');
    assert.equal(client.assetUrl('/uploads/cover.webp'), base + '/uploads/cover.webp');
    assert.equal(await client.fetchMediaStreamUrl('/uploads/a.mp4'), base + '/api/client/media/stream');
    assert.equal(calls.pop(), base + '/api/client/media/token?path=%2Fuploads%2Fa.mp4');
    assert.equal(client.LEGAL_LINKS.terms, 'https://api.example.test/terms-of-service');
  }
});

test('契约：API 客户端从 app_locale cookie 注入 x-locale 头', () => {
  assert.match(apiSource, /import\s*\{\s*LOCALE_COOKIE\s*\}\s*from\s*'\.\/locale'/);
  assert.match(apiSource, /document\.cookie/);
  assert.match(apiSource, /headers\['x-locale'\]\s*=\s*locale/);
  // 列表、搜索、筛选都走同一个 request()，因此拦截器覆盖全部目录接口
  assert.match(apiSource, /const opts = \{ method, headers: getHeaders\(\) \}/);
});

test('契约：movieSeries 封装保留 categories / languages / sortBy 参数', () => {
  assert.match(apiSource, /qs\.set\('categories',\s*categories\.join\(','\)\)/);
  assert.match(apiSource, /qs\.set\('languages',\s*languages\.join\(','\)\)/);
  assert.match(apiSource, /qs\.set\('sortBy',\s*sortBy\)/);
});
