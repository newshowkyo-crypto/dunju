'use strict';

/**
 * L69 地区报价解析（Market + OfferPrice）。
 *
 * - 地区只来自 L68 唯一口径（显式 region/market/x-region/部署默认市场）；
 * - 已配置市场（无论是否撤销）存在时，报价必须来自该市场的有效 OfferPrice；
 *   缺报价、已撤销或不在生效窗口内一律拒绝新订单；
 * - 完全未配置市场时保留站点 Setting.currency + 套餐主单位价格的兼容回退，
 *   金额按 ISO 4217 小数位换算成最小单位；
 * - prepareCheckout 把报价交给 assertCheckoutAllowed，保持准入与适配器解析同口径。
 */

const Market = require('../models/Market');
const OfferPrice = require('../models/OfferPrice');
const Setting = require('../models/Setting');
const { resolveRequestMarketRegion } = require('../services/market-region');
const { buildSiteQuote, isKnownCurrency } = require('./market-pricing');
const { assertCheckoutAllowed } = require('./checkout-policy');
const { CODES } = require('./client-errors');

function quoteFail(status, message) {
  return { ok: false, status, message, code: CODES.CHECKOUT_NOT_ALLOWED };
}

/** 按地区取市场文档（含已撤销），用于区分「未配置」与「已撤销」。 */
async function findMarketByRegion(region) {
  if (!region) return null;
  return Market.findOne({ countryCode: String(region).toUpperCase() })
    .sort({ createdAt: 1, _id: 1 })
    .lean();
}

function activeOfferWindow(now = new Date()) {
  return {
    isActive: true,
    $and: [
      { $or: [{ effectiveFrom: null }, { effectiveFrom: { $lte: now } }] },
      { $or: [{ effectiveTo: null }, { effectiveTo: { $gt: now } }] },
    ],
  };
}

/** 取某产品当前生效的最高版本报价。 */
async function findActiveOffer({ marketId, productType, productId, now = new Date() }) {
  return OfferPrice.findOne({
    market: marketId,
    productType,
    productId: String(productId),
    ...activeOfferWindow(now),
  })
    .sort({ priceVersion: -1, createdAt: -1, _id: -1 })
    .lean();
}

/** 批量取一组产品的最高版本报价，key=productId。 */
async function findActiveOffers({ marketId, productType, productIds, currencyCode, now = new Date() }) {
  const ids = [...new Set((productIds || []).map(String))];
  if (!ids.length) return new Map();
  const rows = await OfferPrice.find({
    market: marketId,
    productType,
    productId: { $in: ids },
    ...activeOfferWindow(now),
  })
    .sort({ priceVersion: -1, createdAt: -1, _id: -1 })
    .lean();
  const map = new Map();
  for (const row of rows) {
    const key = String(row.productId);
    if (!map.has(key)) map.set(key, row);
  }
  // A market currency change must never reinterpret an old price.
  for (const [key, offer] of map) {
    if (currencyCode && !usableOffer(offer, currencyCode)) map.delete(key);
  }
  return map;
}

function usableOffer(offer, code) {
  return !!offer && offer.currencyCode === code && Number.isSafeInteger(offer.amountMinor)
    && offer.amountMinor > 0 && Number.isSafeInteger(offer.offerAmountMinor ?? 0)
    && (offer.offerAmountMinor ?? 0) >= 0 && (offer.offerAmountMinor ?? 0) <= offer.amountMinor;
}

/** 订单权益快照：履约只认这份数据，不回读当前套餐。 */
function buildBenefitSnapshot(kind, plan) {
  if (kind === 'vip') {
    return {
      validity: Number(plan?.validity) || 0,
      validityType: String(plan?.validityType || 'month'),
      tags: String(plan?.tags || 'vip'),
    };
  }
  return {
    coin: Number(plan?.coin) || 0,
    bonusCoin: Number(plan?.bonusCoin) || 0,
  };
}

function siteCurrency(setting) {
  const code = String(setting?.currency?.currencyCode || '').trim().toUpperCase();
  return {
    code,
    symbol: setting?.currency?.symbol || '',
    proven: isKnownCurrency(code),
  };
}

/** 展示用市场上下文；offers 由调用方按产品批量填充。 */
async function resolveDisplayMarket({ req = null, setting = null } = {}) {
  const regionInfo = resolveRequestMarketRegion(req);
  const market = await findMarketByRegion(regionInfo.region);
  if (!market) {
    return { market: null, revoked: false, currency: siteCurrency(setting), regionInfo, offers: new Map() };
  }
  if (market.isActive !== true) {
    return { market: null, revoked: true, currency: siteCurrency(setting), regionInfo, offers: new Map() };
  }
  const code = String(market.quoteCurrencyCode || '').toUpperCase();
  return {
    market,
    revoked: false,
    currency: { code, symbol: '', proven: isKnownCurrency(code) },
    regionInfo,
    offers: new Map(),
  };
}

/**
 * 解析结算报价。
 * @returns {Promise<{ok:true, source:'market'|'site', currencyCode:string, listAmountMinor:number,
 *   offerAmountMinor:number, chargeAmountMinor:number, priceVersion:number, benefits:object,
 *   market?:object, offerPrice?:object}|{ok:false, status:number, message:string, code:string}>}
 */
async function resolveCheckoutQuote({ req = null, setting = null, plan = null, kind = 'coin' }) {
  const regionInfo = resolveRequestMarketRegion(req);
  const market = await findMarketByRegion(regionInfo.region);

  if (market && market.isActive !== true) {
    return quoteFail(400, 'Not available in your region');
  }

  if (market) {
    const offerPrice = await findActiveOffer({
      marketId: market._id,
      productType: kind,
      productId: String(plan?._id ?? ''),
    });
    if (!usableOffer(offerPrice, market.quoteCurrencyCode)) return quoteFail(400, 'Not available in your region');

    const list = Math.max(0, Math.round(Number(offerPrice.amountMinor) || 0));
    const offer = Math.max(0, Math.round(Number(offerPrice.offerAmountMinor) || 0));
    return {
      ok: true,
      source: 'market',
      market,
      offerPrice,
      currencyCode: String(market.quoteCurrencyCode || '').toUpperCase(),
      listAmountMinor: list,
      offerAmountMinor: offer > 0 ? offer : list,
      chargeAmountMinor: offer > 0 ? offer : list,
      priceVersion: Number(offerPrice.priceVersion) || 1,
      benefits: buildBenefitSnapshot(kind, plan),
    };
  }

  // 兼容回退：没有市场配置时沿用站点币种 + 套餐主单位价格。
  const quote = buildSiteQuote(siteCurrency(setting).code, plan);
  if (!quote.ok) return quoteFail(400, quote.message);
  return { ...quote, benefits: buildBenefitSnapshot(kind, plan) };
}

/**
 * 结算入口：先解析地区报价，再走统一准入与适配器解析。
 * 返回与 assertCheckoutAllowed 相同的结构；成功时附带 quote。
 */
async function prepareCheckout({ req = null, setting = null, plan = null, kind = 'coin', currency } = {}) {
  const quote = await resolveCheckoutQuote({ req, setting, plan, kind });
  if (!quote.ok) return quote;
  const gate = assertCheckoutAllowed({ setting, plan, kind, currency, quote });
  if (!gate.ok) return gate;
  // 老客户端不传确认价。新客户端只用于核对，实际扣款始终使用服务端报价。
  const expected = req?.body?.expectedAmountMinor;
  if (expected !== undefined && expected !== quote.chargeAmountMinor) {
    return { ok: false, status: 409, code: CODES.CHECKOUT_PRICE_CHANGED, message: 'Price changed. Reload to review the new price.' };
  }
  gate.quote = quote;
  return gate;
}

/** 订单锁定的权益 → 履约用套餐形状（旧订单无快照时返回 null，由调用方回读）。 */
function orderBenefitPlan(order) {
  if (!order || !order.benefits) return null;
  return {
    _id: order.productId,
    ...order.benefits,
    price: order.legacy?.price ?? 0,
    offerPrice: order.legacy?.offerPrice ?? 0,
  };
}

/** 仅加载站点设置供展示使用。 */
async function loadSetting() {
  return Setting.findOne().lean();
}

module.exports = {
  usableOffer,
  activeOfferWindow,
  findMarketByRegion,
  findActiveOffer,
  findActiveOffers,
  buildBenefitSnapshot,
  siteCurrency,
  resolveDisplayMarket,
  resolveCheckoutQuote,
  prepareCheckout,
  orderBenefitPlan,
  loadSetting,
};
