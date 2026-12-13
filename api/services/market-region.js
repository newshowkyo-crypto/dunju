'use strict';

/**
 * L68 地区授权唯一口径。
 *
 * 语言（locale）只决定展示文案，不推导版权地区；地区只来自：
 *   1. 显式参数（服务间调用 / 测试）；
 *   2. 请求 `?region=` 或 `?market=`；
 *   3. 请求头 `x-region`；
 *   4. 部署批准的默认市场 `DEFAULT_MARKET_REGION`。
 *
 * `MARKET_REGIONS` 是部署批准的市场白名单（逗号分隔 ISO 3166 两位代码）：
 * - 配置后，未列入清单的地区一律按未知处理（不得用于授权）；
 * - 未配置时不额外限制（本地 / 预发布仍可显式传地区）。
 *
 * 目录、详情、解锁、媒体凭证与静态分发都通过本模块取地区，
 * 禁止各接口自行从 body / locale 拼凑第二套来源。
 */

const REGION_PATTERN = /^[a-z]{2}$/;

function normalizeRegion(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

/**
 * 解析部署批准市场清单。
 * @returns {{configured: boolean, regions: string[]}}
 */
function parseApprovedMarkets(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return { configured: false, regions: [] };
  const regions = [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((item) => item.trim().toLowerCase())
        .filter((item) => REGION_PATTERN.test(item))
    ),
  ];
  return { configured: true, regions };
}

function approvedMarketsFromEnv(env = process.env) {
  return parseApprovedMarkets(env.MARKET_REGIONS);
}

/**
 * 默认市场来源：后台凭证中心 active「站点 · 默认地区」投影的 `DEFAULT_REGION`
 * 优先；未投影时回退部署环境 `DEFAULT_MARKET_REGION`。两者都必须是两位 ISO 代码。
 */
function defaultMarketRegionFromEnv(env = process.env) {
  const projected = normalizeRegion(env.DEFAULT_REGION);
  if (REGION_PATTERN.test(projected)) return projected;
  const deployed = normalizeRegion(env.DEFAULT_MARKET_REGION);
  return REGION_PATTERN.test(deployed) ? deployed : null;
}

/** 仅从显式信号取地区；绝不读取 locale / 语言标签。 */
function resolveExplicitRegion({ explicitRegion = null, query = null, headers = null } = {}) {
  const candidates = [
    explicitRegion,
    query?.region,
    query?.market,
    headers?.['x-region'],
    headers?.['X-Region'],
  ];
  for (const candidate of candidates) {
    const normalized = normalizeRegion(candidate);
    if (REGION_PATTERN.test(normalized)) return normalized;
  }
  return null;
}

/**
 * 解析请求地区。
 * @returns {{region: string|null, source: 'explicit'|'default-market'|'unknown'|'unapproved-market', approved: boolean, requested: string|null}}
 */
function resolveMarketRegion({
  req = null,
  explicitRegion = null,
  approved = null,
  defaultRegion = undefined,
} = {}) {
  const approvedConfig = approved || { configured: false, regions: [] };
  const explicit = resolveExplicitRegion({
    explicitRegion,
    query: req?.query || null,
    headers: req?.headers || null,
  });

  let region = explicit;
  let source = explicit ? 'explicit' : 'unknown';
  if (!region) {
    const fallback =
      defaultRegion !== undefined
        ? normalizeRegion(defaultRegion)
        : defaultMarketRegionFromEnv();
    if (fallback && REGION_PATTERN.test(fallback)) {
      region = fallback;
      source = 'default-market';
    }
  }

  if (!region) {
    return { region: null, source, approved: false, requested: null };
  }
  if (approvedConfig.configured && !approvedConfig.regions.includes(region)) {
    // 未获部署批准的地区视同未知：调用方按权利策略保守拒绝
    return { region: null, source: 'unapproved-market', approved: false, requested: null };
  }
  return { region, source, approved: true, requested: region };
}

/** 请求级便捷入口：每次读取部署信号，保证配置变更可即时生效。 */
function resolveRequestMarketRegion(req = null) {
  return resolveMarketRegion({ req, approved: approvedMarketsFromEnv() });
}

module.exports = {
  REGION_PATTERN,
  normalizeRegion,
  parseApprovedMarkets,
  approvedMarketsFromEnv,
  defaultMarketRegionFromEnv,
  resolveExplicitRegion,
  resolveMarketRegion,
  resolveRequestMarketRegion,
};
