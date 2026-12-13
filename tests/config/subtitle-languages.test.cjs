'use strict';

/**
 * L38 跨应用字幕语言口径契约（V38）。
 *
 * 运行：node --test tests/config/
 * 覆盖：字幕轨道的语言代码/标准标签在 API、H5、后台三端完全一致，
 * 避免出现「后台录入 es-MX、播放器按内部代码 es 找不到」这类漂移。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const {
  SUBTITLE_LANGS,
  normalizeSubtitleLanguage,
} = require(path.join(ROOT, 'api', 'lib', 'subtitle-languages.js'));
const frontendLocale = require(path.join(ROOT, 'frontend', 'lib', 'locale.js'));
const adminSubtitles = require(path.join(ROOT, 'admin', 'lib', 'subtitleLocales.js'));

const apiPairs = SUBTITLE_LANGS.map((l) => [l.code, l.tag]);
const frontendPairs = frontendLocale.LANGS.map((l) => [l.code, l.tag]);
const adminPairs = adminSubtitles.SUBTITLE_LOCALES.map((l) => [l.code, l.tag]);

test('API / H5 / 后台字幕语言集合与顺序完全一致', () => {
  assert.deepEqual(apiPairs, frontendPairs);
  assert.deepEqual(adminPairs, apiPairs);
});

test('每个字幕语言都有唯一 code 与合法 BCP47 标签', () => {
  const codes = apiPairs.map(([code]) => code);
  const tags = apiPairs.map(([, tag]) => tag);
  assert.equal(new Set(codes).size, codes.length);
  assert.equal(new Set(tags).size, tags.length);
  for (const tag of tags) {
    assert.match(tag, /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})+$/, `标签形态不合法：${tag}`);
  }
});

test('旧内部代码 zht 与地区别名可归一到同一 code', () => {
  assert.equal(normalizeSubtitleLanguage('zht'), 'zht');
  assert.equal(normalizeSubtitleLanguage('zh-Hant'), 'zht');
  assert.equal(normalizeSubtitleLanguage('zh-TW'), 'zht');
  assert.equal(normalizeSubtitleLanguage('en-US'), 'en');
  assert.equal(normalizeSubtitleLanguage('es-MX'), 'es');
  assert.equal(normalizeSubtitleLanguage('nope-NO'), null);
});
