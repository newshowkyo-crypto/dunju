'use strict';

/**
 * 地区发布规则唯一口径（L36，见 docs/plans/adr-localized-catalog.md）。
 *
 * 目的：剧集 `allowedRegions`、视频级 `regions` 与「列表/详情的地区状态」共用同一条判断，
 * 不再出现 playback-policy 与列表接口各写一套的情况。
 *
 * 语义：
 * - 清单为空 / 未声明 → 不限地区（允许）；
 * - 声明了清单 → 必须给出所属区域且命中（大小写不敏感），否则拒绝；
 * - 视频级声明优先于剧集级声明（与 L20 既有行为一致）。
 */

// 注意：本模块不得反向依赖 playback-policy，避免循环引用；
// 播放状态枚举仍由 playback-policy 定义，地区规则只返回 reason='region'。

function normalizeRegion(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

function normalizeRegions(regions) {
  if (!Array.isArray(regions)) return [];
  return [...new Set(regions.map(normalizeRegion).filter(Boolean))];
}

/** 取生效的地区清单：视频级覆盖剧集级；兼容旧字段 regions 与新字段 allowedRegions。 */
function effectiveRegions({ video = null, series = null } = {}) {
  const own = normalizeRegions(video?.regions ?? video?.allowedRegions);
  if (own.length) return own;
  return normalizeRegions(series?.allowedRegions ?? series?.regions);
}

/**
 * 地区准入判断。返回 { allowed, reason, regions }。
 * reason 仅为 'region' 或 null，便于上层映射到统一播放状态。
 */
function resolveRegionGate({ video = null, series = null, region = null } = {}) {
  const regions = effectiveRegions({ video, series });
  if (!regions.length) return { allowed: true, reason: null, regions };
  const requested = normalizeRegion(region);
  if (!requested || !regions.includes(requested)) {
    return { allowed: false, reason: 'region', regions };
  }
  return { allowed: true, reason: null, regions };
}

function isRegionAllowed({ regions, region }) {
  return resolveRegionGate({ series: { allowedRegions: regions }, region }).allowed;
}

/** 撤下状态判断：仅认显式 takedown，缺省视为在架。 */
function isTakedown(doc) {
  return Boolean(doc && doc.takedownStatus === 'takedown');
}

/** 剧集级预览用的地区状态（后台/列表复用，不依赖 video）。 */
function resolveCatalogRegionGate({ series = null, region = null } = {}) {
  const gate = resolveRegionGate({ series, region });
  if (isTakedown(series)) {
    return { ...gate, allowed: false, reason: 'takedown', takedown: true };
  }
  return { ...gate, takedown: isTakedown(series) };
}

module.exports = {
  normalizeRegion,
  normalizeRegions,
  effectiveRegions,
  resolveRegionGate,
  resolveCatalogRegionGate,
  isRegionAllowed,
  isTakedown,
};
