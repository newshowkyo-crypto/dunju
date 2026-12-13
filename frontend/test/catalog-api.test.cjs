'use strict';

/**
 * L37 前端 API 客户端契约。
 *
 * 语言筛选 / 本地化搜索要求 C 端请求携带用户当前语言（x-locale），
 * 后端据此推导地区门控并输出本地化字段。这里以源码契约锁死拦截器行为，
 * 避免后续重构把头注入改掉（api.js 是 ESM 且被 Next 打包，不做 Node 动态导入）。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const apiSource = fs.readFileSync(path.join(ROOT, 'lib', 'api.js'), 'utf8');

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
