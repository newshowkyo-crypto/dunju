'use strict';

/**
 * L36 内容本地化口径（回归，纯单元 + 离线文档）。
 *
 * 验收：旧片单可读取；同一剧能分语言录入并按固定链回退；后台预览标注命中来源。
 * 本文件不连接数据库——模型文档在内存中构造即可验证默认形状与回退读取。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  LOCALE_TAGS,
  DEFAULT_LOCALE,
  FALLBACK_LOCALES,
  normalizeLocale,
  isSupportedLocale,
  resolveLocalized,
  pickLocalized,
  pickLocalizedList,
  coerceLocalizedMap,
  resolveRequestLocale,
  buildLocalizedPreview,
} = require('../lib/localized');

const MovieSeries = require('../models/MovieSeries');
const Category = require('../models/Category');
const ContentPage = require('../models/ContentPage');

test('语言标签集合覆盖首发市场且含 RTL 语言', () => {
  assert.equal(LOCALE_TAGS.length, 22);
  for (const tag of ['zh-CN', 'zh-Hant', 'es-MX', 'pt-BR', 'ar-SA', 'ur-PK', 'en-US']) {
    assert.ok(LOCALE_TAGS.includes(tag), `缺少标签 ${tag}`);
  }
  assert.equal(DEFAULT_LOCALE, 'zh-CN');
  assert.deepEqual(FALLBACK_LOCALES, ['en-US', 'zh-CN']);
});

test('归一化：标准标签、内部代码与地区变体都收敛到目录标签', () => {
  assert.equal(normalizeLocale('zh-Hant'), 'zh-Hant');
  assert.equal(normalizeLocale('zht'), 'zh-Hant');
  assert.equal(normalizeLocale('zh-TW'), 'zh-Hant');
  assert.equal(normalizeLocale('ZH_hant'), 'zh-Hant');
  assert.equal(normalizeLocale('pt-PT'), 'pt-BR');
  assert.equal(normalizeLocale('en-GB'), 'en-US');
  assert.equal(normalizeLocale('es'), 'es-MX');
  assert.equal(normalizeLocale('xx-YY'), null);
  assert.equal(normalizeLocale(''), null);
  assert.equal(normalizeLocale(null), null);
  assert.equal(isSupportedLocale('vi-VN'), true);
  assert.equal(isSupportedLocale('nope'), false);
});

test('回退链：精确 → 同主语言 → en-US → zh-CN → 标量兜底', () => {
  const map = { 'zh-CN': '中文标题', 'en-US': 'English Title' };
  assert.deepEqual(resolveLocalized(map, 'zh-Hant'), {
    value: '中文标题',
    source: 'same-primary',
    locale: 'zh-Hant',
  });
  assert.deepEqual(resolveLocalized(map, 'fr-FR'), {
    value: 'English Title',
    source: 'fallback:en-US',
    locale: 'fr-FR',
  });
  assert.deepEqual(resolveLocalized({ 'zh-CN': '唯一' }, 'fr-FR'), {
    value: '唯一',
    source: 'fallback:zh-CN',
    locale: 'fr-FR',
  });
  assert.deepEqual(resolveLocalized({}, 'es-MX', { legacy: '旧剧名' }), {
    value: '旧剧名',
    source: 'legacy',
    locale: 'es-MX',
  });
  // 空白值视为未录入，不得阻断回退
  assert.equal(resolveLocalized({ 'en-US': '   ', 'zh-CN': '有效' }, 'fr-FR').value, '有效');
  // 同主语言多候选时结果确定（字典序首个）
  const ordered = resolveLocalized({ 'zh-Hant': '繁中', 'zh-CN': '简中' }, 'zh-Hant');
  assert.equal(ordered.value, '繁中');
});

test('pickLocalized：优先 *Localized Map，缺失回落标量字段', () => {
  const doc = { name: '标量名', nameLocalized: { 'en-US': 'Local Name' } };
  assert.equal(pickLocalized(doc, 'name', 'en-US').value, 'Local Name');
  // 标量即默认语言事实源：中文请求命中标量（精确），不会被英文条目抢走
  assert.equal(pickLocalized(doc, 'name', 'zh-CN').value, '标量名');
  assert.equal(pickLocalized(doc, 'name', 'zh-CN').source, 'exact');
  // 其他语言仍按回退链优先英文
  assert.equal(pickLocalized(doc, 'name', 'fr-FR').value, 'Local Name');
  const legacyOnly = new MovieSeries({ name: '旧片', description: '旧简介' });
  assert.equal(pickLocalized(legacyOnly, 'name', 'es-MX').value, '旧片');
  assert.equal(pickLocalized(legacyOnly, 'description', 'es-MX').value, '旧简介');
  assert.equal(pickLocalized(legacyOnly, 'description', 'es-MX').source, 'legacy');
});

test('别名列表按语言回退，非数组不误用', () => {
  const map = { 'zh-CN': ['小名', '别名'], 'en-US': ['Alias'] };
  assert.deepEqual(pickLocalizedList(map, 'zh-Hant'), ['小名', '别名']);
  assert.deepEqual(pickLocalizedList(map, 'fr-FR'), ['Alias']);
  assert.deepEqual(pickLocalizedList({}, 'fr-FR'), []);
});

test('coerceLocalizedMap：仅保留受支持标签并规范化键', () => {
  const input = {
    zht: '繁体',
    'pt-PT': '葡语',
    'xx-YY': '不支持',
    'zh-CN': '   ',
    'en-US': [' a ', '', 'b'],
  };
  assert.deepEqual(coerceLocalizedMap(input), {
    'zh-Hant': '繁体',
    'pt-BR': '葡语',
    'en-US': ['a', 'b'],
  });
});

test('请求 locale 解析：查询参数 > x-locale 头 > 默认', () => {
  assert.equal(resolveRequestLocale({ query: { locale: 'zht' }, headers: {} }), 'zh-Hant');
  assert.equal(resolveRequestLocale({ query: {}, headers: { 'x-locale': 'pt-BR' } }), 'pt-BR');
  assert.equal(resolveRequestLocale({ query: { locale: 'bad!' }, headers: {} }), 'zh-CN');
  assert.equal(resolveRequestLocale({ query: {}, headers: {} }), 'zh-CN');
});

test('后台预览一次解析多字段并标注命中来源', () => {
  const doc = { name: '标量', nameLocalized: { 'en-US': 'English' }, descriptionLocalized: { 'zh-CN': '简介' } };
  const preview = buildLocalizedPreview(doc, 'fr-FR', ['name', 'description', 'aliases']);
  assert.equal(preview.locale, 'fr-FR');
  assert.equal(preview.fields.name.value, 'English');
  assert.equal(preview.fields.name.source, 'fallback:en-US');
  assert.equal(preview.fields.description.value, '简介');
  assert.equal(preview.fields.description.source, 'fallback:zh-CN');
  assert.equal(preview.fields.aliases.value, '');
  assert.equal(preview.fields.aliases.source, 'default-empty');
});

test('模型默认形状：新增字段有安全默认，不影响既有必填契约', () => {
  const series = new MovieSeries({ name: '剧集' });
  assert.equal(series.nameLocalized.size, 0);
  assert.deepEqual([...series.nameLocalized.entries()], []);
  assert.equal(series.aliasesLocalized.size, 0);
  assert.deepEqual(series.allowedRegions, []);
  assert.equal(series.publishAt, null);
  assert.equal(series.takedownStatus, 'published');
  assert.equal(series.takedownAt, null);

  const category = new Category({ name: '都市情感' });
  assert.equal(category.nameLocalized.size, 0);

  const page = new ContentPage({ name: 'Contact', title: '联系我们' });
  assert.equal(page.titleLocalized.size, 0);
  assert.equal(page.descriptionLocalized.size, 0);

  // 旧契约不变：name/title 仍必填（Mongoose 在 validate 时校验，不在构造时）
  const seriesError = new MovieSeries({}).validateSync();
  assert.ok(seriesError && seriesError.errors.name, 'MovieSeries.name 仍应为必填');
  const pageError = new ContentPage({ name: 'x' }).validateSync();
  assert.ok(pageError && pageError.errors.title, 'ContentPage.title 仍应为必填');
});
