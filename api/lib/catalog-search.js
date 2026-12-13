'use strict';

/**
 * 目录搜索与可见性唯一口径（L37，消费 L36 的本地化 / 地区决策）。
 *
 * - deriveLanguages：内容可用语言版本 = 标量默认语言 + nameLocalized / aliasesLocalized 的归一化键；
 * - buildSearchTokens：规范化可搜索关键词（大小写、重音、全角），供多键索引与正则匹配；
 * - buildAvailabilityQuery：isActive + 撤下 + 发布窗口（publishAt || releaseDate）+ 已知地区许可；
 * - buildLanguageQuery：把筛选 code / tag 归一化为标准标签做 $in。
 *
 * 简繁不做机器互转（仓库未引入 opencc）；各语言标题 / 别名分别进入同一索引，
 * 由运营按语言维护别名来保证命中。此边界在 V37 证据中显式说明。
 */

const {
  normalizeLocale,
  toPlainObject,
  DEFAULT_LOCALE,
} = require('./localized');
const { normalizeRegion } = require('../services/region-policy');
// L68：地区只来自显式市场信号 / 部署批准默认值，绝不从语言推导
const { resolveRequestMarketRegion } = require('../services/market-region');

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** NFKC → 去组合符号 → NFKC → 小写 → 压缩空白；不做简繁转换。 */
function normalizeSearchText(input) {
  if (input == null) return '';
  return String(input)
    .normalize('NFKC')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function hasUsableString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function hasUsableList(value) {
  return Array.isArray(value) && value.some((item) => hasUsableString(item));
}

/** 内容可用语言版本（确定性升序）。 */
function deriveLanguages(doc = {}) {
  const tags = new Set();
  if (hasUsableString(doc.name)) tags.add(DEFAULT_LOCALE);

  for (const [rawKey, value] of Object.entries(toPlainObject(doc.nameLocalized))) {
    const tag = normalizeLocale(rawKey);
    if (tag && hasUsableString(value)) tags.add(tag);
  }
  for (const [rawKey, value] of Object.entries(toPlainObject(doc.aliasesLocalized))) {
    const tag = normalizeLocale(rawKey);
    if (!tag) continue;
    if (hasUsableString(value) || hasUsableList(value)) tags.add(tag);
  }
  return [...tags].sort();
}

/** 规范化关键词集合：标量与本地化标题 / 简介 / 别名。 */
function buildSearchTokens(doc = {}) {
  const tokens = new Set();
  const push = (value) => {
    const normalized = normalizeSearchText(value);
    if (normalized) tokens.add(normalized);
  };
  const pushMap = (map) => {
    for (const value of Object.values(toPlainObject(map))) {
      if (Array.isArray(value)) value.forEach(push);
      else push(value);
    }
  };

  push(doc.name);
  push(doc.description);
  pushMap(doc.nameLocalized);
  pushMap(doc.descriptionLocalized);
  pushMap(doc.aliasesLocalized);
  return [...tokens].sort();
}

/**
 * 列表 / 筛选 / 搜索共用可见性：
 * isActive + 非撤下 + 已到发布窗口 + （已知请求地区时）地区许可。
 */
function buildAvailabilityQuery({ now = new Date(), region = null, strictUnknown = false } = {}) {
  const moment = now instanceof Date ? now : new Date(now);
  const query = {
    isActive: true,
    takedownStatus: { $ne: 'takedown' },
    $and: [
      {
        // publishAt 优先；缺省回退 releaseDate；两者都缺省视为已发布。
        $or: [
          { publishAt: { $lte: moment } },
          { publishAt: null, releaseDate: { $lte: moment } },
          { publishAt: null, releaseDate: null },
        ],
      },
    ],
  };

  const requested = normalizeRegion(region);
  if (requested) {
    query.$and.push({
      $or: [
        { allowedRegions: null },
        { allowedRegions: { $size: 0 } },
        { allowedRegions: requested },
      ],
    });
  } else if (strictUnknown) {
    // L68：地区未知按权利策略处理——声明了许可地区的内容保守隐藏。
    query.$and.push({
      $or: [{ allowedRegions: null }, { allowedRegions: { $size: 0 } }],
    });
  }
  return query;
}

/**
 * L73：单文档公开可见性（与 buildAvailabilityQuery 同一口径）。
 * - published：isActive + 未撤下 + 已到发布窗口（publishAt || releaseDate）；
 * - listed：published 且未声明许可地区（公开抓取无地区信号时不得进目录/索引）。
 * 供详情接口回传 publicAccess，让 SSR 区分「按策略隐藏」与「上游故障」。
 */
function resolvePublicAccess(doc = {}, { now = new Date() } = {}) {
  const moment = now instanceof Date ? now : new Date(now);
  const withinWindow = (value) => Boolean(value) && new Date(value) <= moment;
  const published = Boolean(
    doc &&
      doc.isActive !== false &&
      doc.takedownStatus !== 'takedown' &&
      (doc.publishAt
        ? withinWindow(doc.publishAt)
        : doc.releaseDate
        ? withinWindow(doc.releaseDate)
        : true)
  );
  const regions = Array.isArray(doc && doc.allowedRegions) ? doc.allowedRegions : [];
  return { published, listed: published && regions.length === 0 };
}

/** 把基础查询与可见性规则合并，保留已有 $and（如分类条件）。 */
function applyAvailability(filter = {}, options = {}) {
  const availability = buildAvailabilityQuery(options);
  const existingAnd = Array.isArray(filter.$and) ? filter.$and : [];
  return {
    ...filter,
    isActive: availability.isActive,
    takedownStatus: availability.takedownStatus,
    $and: [...existingAnd, ...availability.$and],
  };
}

/**
 * 请求地区（L68）：与详情 / 解锁 / 媒体凭证共用 market-region 同一解析。
 * 只认显式市场信号与部署批准的默认市场；语言偏好不参与推导。
 */
function resolveCatalogRegion(req = {}) {
  return resolveRequestMarketRegion(req).region;
}

/** 语言筛选：code / tag / 旧别名统一归一化为标准标签。空值返回 {}。 */
function buildLanguageQuery(languages) {
  const list = Array.isArray(languages)
    ? languages
    : String(languages == null ? '' : languages).split(',');
  const tags = [
    ...new Set(
      list
        .map((item) => normalizeLocale(String(item).trim()))
        .filter(Boolean)
    ),
  ];
  if (!tags.length) {
    // 传了不受支持的语言值时严格返回空集，而不是退化成「不过滤」。
    return { languages: { $in: [] } };
  }
  return { languages: { $in: tags } };
}

/** 搜索子句：归一化后对 searchIndex 做多键正则匹配（元字符已转义）。 */
function buildSearchClause(raw) {
  const normalized = normalizeSearchText(raw);
  if (!normalized) return {};
  // searchIndex is an array of normalized titles, aliases and descriptions.
  // Keep the catalog availability $and intact even when words match different fields.
  const terms = [...new Set(normalized.split(' '))];
  if (terms.length > 1) {
    return { searchIndex: { $all: terms.map((term) => new RegExp(escapeRegExp(term), 'i')) } };
  }
  return { searchIndex: { $regex: escapeRegExp(normalized), $options: 'i' } };
}

module.exports = {
  normalizeSearchText,
  escapeRegExp,
  deriveLanguages,
  buildSearchTokens,
  buildAvailabilityQuery,
  resolvePublicAccess,
  applyAvailability,
  resolveCatalogRegion,
  buildLanguageQuery,
  buildSearchClause,
};
