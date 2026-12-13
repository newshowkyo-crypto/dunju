'use strict';

/**
 * L36 跨应用语言标签契约（V36）。
 *
 * 运行：node --test tests/config/
 * 覆盖：API / H5 / 后台三端使用同一套标准区域标签，避免再次出现
 * 「筛选接口查询模型未定义字段」那类前后端口径漂移。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const apiLocalized = require(path.join(ROOT, 'api', 'lib', 'localized.js'));
const frontendLocale = require(path.join(ROOT, 'frontend', 'lib', 'locale.js'));
const adminLocales = require(path.join(ROOT, 'admin', 'lib', 'locales.js'));

const sorted = (list) => [...list].sort();

test('API 与 H5 的语言标签集合完全一致', () => {
  const apiTags = apiLocalized.getLocales();
  const frontendTags = frontendLocale.getLocales();
  assert.deepEqual(sorted(apiTags), sorted(frontendTags));
});

test('后台语言标签集合与 API/H5 完全一致', () => {
  assert.deepEqual(sorted(adminLocales.LOCALE_TAGS), sorted(apiLocalized.getLocales()));
  assert.equal(adminLocales.DEFAULT_LOCALE, apiLocalized.getDefaultLocale());
});

test('默认语言与回退顺序固定为 zh-CN / en-US → zh-CN', () => {
  assert.equal(apiLocalized.getDefaultLocale(), 'zh-CN');
  assert.deepEqual(apiLocalized.FALLBACK_LOCALES, ['en-US', 'zh-CN']);
  // 回退链末端必须是站点默认，保证任何请求都有确定性结果
  assert.equal(apiLocalized.FALLBACK_LOCALES.at(-1), apiLocalized.getDefaultLocale());
});

test('全部标签符合 BCP47 形态且无重复', () => {
  const tags = apiLocalized.getLocales();
  assert.equal(new Set(tags).size, tags.length, '标签存在重复');
  for (const tag of tags) {
    // 允许脚本子标签（如 zh-Hant）与地区子标签（如 es-MX）
    assert.match(tag, /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})+$/, `标签形态不合法：${tag}`);
  }
});
