/**
 * L23 市场定价口径（纯函数，无数据库依赖）。
 *
 * 约定：
 *  - 金额一律使用整数最小单位（minor units），显示层按 ISO 4217 小数位格式化。
 *  - 历史数据回填只承认「有币种证据」的记录（Currency 文档 / 明确 ISO 代码）；
 *    无证据时保留原始数值并标记 provenance.currencyProven=false，绝不默认成 USD。
 */

// ISO 4217 零小数位币种（显示与换算均不做 100 倍处理）
const ZERO_DECIMAL_CURRENCIES = [
  'BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW',
  'PYG', 'RWF', 'UGX', 'UYI', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
];

// 本站业务覆盖的 ISO 4217 币种（用于判定历史证据是否「可证明」）
const KNOWN_CURRENCIES = new Set([
  'USD', 'EUR', 'GBP', 'JPY', 'KRW', 'CNY', 'HKD', 'TWD', 'SGD', 'AUD',
  'CAD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON',
  'BGN', 'RUB', 'UAH', 'TRY', 'ILS', 'AED', 'SAR', 'QAR', 'KWD', 'BHD',
  'INR', 'IDR', 'MYR', 'THB', 'VND', 'PHP', 'PKR', 'BDT', 'LKR', 'NPR',
  'MXN', 'BRL', 'ARS', 'CLP', 'COP', 'PEN', 'UYU', 'BOB', 'PYG', 'CRC',
  'ZAR', 'EGP', 'NGN', 'KES', 'GHS', 'MAD', 'TND', 'DZD', 'UGX', 'TZS',
  'RWF', 'BIF', 'DJF', 'GNF', 'ISK', 'KMF', 'XAF', 'XOF', 'XPF', 'VUV',
  'UYI',
]);

function normalizeCode(code) {
  return String(code == null ? '' : code).trim().toUpperCase();
}

// 返回小数位：0（零小数位）、2（默认两位）；非法代码返回 null
function currencyScale(code) {
  const c = normalizeCode(code);
  if (!c) return null;
  if (ZERO_DECIMAL_CURRENCIES.includes(c)) return 0;
  if (/^[A-Z]{3}$/.test(c)) return 2;
  return null;
}

function assertSupported(code) {
  const scale = currencyScale(code);
  if (scale == null) {
    throw new Error(`Unsupported currency code: ${code}`);
  }
  return scale;
}

// 主单位 → 最小单位（四舍五入；浮点误差不放大）
function toMinorUnits(code, amountMajor) {
  const scale = assertSupported(code);
  const n = Number(amountMajor);
  if (!Number.isFinite(n)) throw new Error(`Invalid amount: ${amountMajor}`);
  if (scale === 0) return Math.round(n);
  return Math.round(n * 100);
}

// 站点币种可在套餐创建后切换。保存、展示和结算都要求价格能用当前币种精确表示。
function validPlanPrices(price, offerPrice, scale) {
  const factor = 10 ** scale;
  const precise = (amount) => Number.isFinite(amount) && Number.isSafeInteger(Math.round(amount * factor))
    && Math.round(amount * factor) / factor === amount;
  return precise(price) && price > 0 && precise(offerPrice) && offerPrice >= 0 && offerPrice <= price;
}

function buildSiteQuote(currencyCode, plan) {
  const code = normalizeCode(currencyCode);
  const scale = currencyScale(code);
  if (scale == null) return { ok: false, message: 'Currency is not configured' };
  const list = plan?.price;
  const offer = plan?.offerPrice ?? 0;
  if (!validPlanPrices(list, offer, scale)) return { ok: false, message: 'Invalid plan configuration' };
  const effective = toMinorUnits(code, offer || list);
  return {
    ok: true,
    source: 'site',
    currencyCode: code,
    listAmountMinor: toMinorUnits(code, list),
    offerAmountMinor: effective,
    chargeAmountMinor: effective,
    priceVersion: 1,
  };
}

// 最小单位 → 显示字符串（零小数位不带小数）
function formatMinorUnits(code, minor) {
  const scale = assertSupported(code);
  const n = Number(minor);
  if (!Number.isFinite(n)) throw new Error(`Invalid minor amount: ${minor}`);
  if (scale === 0) return String(Math.round(n));
  return (n / 100).toFixed(2);
}

/**
 * 判定历史币种证据。
 * 有 Currency 文档且代码为合法三字母 → proven=true；
 * 代码格式合法但无文档佐证（如孤立字符串 XYZ）→ 保留原代码、proven=false；
 * 无证据 → UNKNOWN / proven=false（不归为 USD）。
 */
function isKnownCurrency(code) {
  return KNOWN_CURRENCIES.has(normalizeCode(code));
}

function describeHistoricalCurrency(currency) {
  const raw = normalizeCode(currency?.currencyCode ?? currency?.code);
  if (!raw) return { code: 'UNKNOWN', proven: false };
  const wellFormed = /^[A-Z]{3}$/.test(raw);
  if (!wellFormed) return { code: 'UNKNOWN', proven: false };
  // 格式合法但不在业务覆盖清单内：保留原代码、不视为可证明证据（不被归为 USD）
  return { code: raw, proven: KNOWN_CURRENCIES.has(raw) };
}

/**
 * 历史支付流水 → 订单快照（回填口径）。
 * proven=true：金额换算为最小单位并写入 charged 字段；
 * proven=false：金额置 0，仅保留 legacy 原始数值与 UNKNOWN 币种，保证可追溯。
 */
function backfillOrdersFromPaymentHistory(payments, { currencyDoc = null, marketDoc = null } = {}) {
  const desc = describeHistoricalCurrency(currencyDoc);
  return (Array.isArray(payments) ? payments : []).map((payment) => {
    let amountMinor = 0;
    let offerAmountMinor = 0;
    if (desc.proven) {
      amountMinor = toMinorUnits(desc.code, payment.price || 0);
      offerAmountMinor = toMinorUnits(desc.code, payment.offerPrice || payment.price || 0);
    }
    return {
      user: payment.user,
      market: marketDoc?._id || null,
      productType: payment.planType,
      productId: payment.planId != null ? String(payment.planId) : '',
      currencyCode: desc.code,
      amountMinor,
      offerAmountMinor,
      priceVersion: 1,
      status: payment.status || 'success',
      paymentGateway: payment.paymentGateway || 'stripe',
      uniqueId: payment.uniqueId || '',
      date: payment.date || '',
      currencyProven: desc.proven,
      legacy: {
        price: payment.price,
        offerPrice: payment.offerPrice,
        currencyCode: payment.currencyCode || desc.code,
        raw: payment,
      },
      provenance: {
        currencyProven: desc.proven,
        source: 'payment_history',
        migratedAt: new Date().toISOString(),
      },
    };
  });
}

module.exports = {
  ZERO_DECIMAL_CURRENCIES,
  currencyScale,
  toMinorUnits,
  validPlanPrices,
  buildSiteQuote,
  formatMinorUnits,
  describeHistoricalCurrency,
  backfillOrdersFromPaymentHistory,
  isKnownCurrency,
};
