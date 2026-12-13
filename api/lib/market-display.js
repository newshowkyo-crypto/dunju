/**
 * L24 服务端展示币种装饰。
 *
 * 目的：报价确认页、钱包与后台看到同一口径——
 *  - 计划列表附带站点报价币种与最小单位金额；
 *  - 历史流水优先使用订单快照币种（proven），否则回退站点币种但标记未证明，
 *    前端据此显示显式 UNKNOWN，绝不把旧记录静默折算成 USD。
 */
const Setting = require('../models/Setting');
const Order = require('../models/Order');
const { toMinorUnits, isKnownCurrency } = require('./market-pricing');

async function loadSiteCurrency() {
  const setting = await Setting.findOne().lean();
  const code = String(setting?.currency?.currencyCode || '').toUpperCase();
  return {
    code,
    symbol: setting?.currency?.symbol || '',
    proven: isKnownCurrency(code),
  };
}

// 计划行附加币种与最小单位金额（无法证明的币种只给代码，不给金额）。
// L69：地区市场存在时改用 OfferPrice 报价；缺报价显式 available=false，不伪造金额。
async function decoratePlanRow(row, currency, options = null) {
  const out = { ...row, currencyCode: currency.code, currencySymbol: currency.symbol };

  if (options && options.marketConfigured) {
    const offer = options.offer || null;
    if (offer) {
      const list = Math.max(0, Math.round(Number(offer.amountMinor) || 0));
      const discounted = Math.max(0, Math.round(Number(offer.offerAmountMinor) || 0));
      out.currencyCode = offer.currencyCode || currency.code;
      out.amountMinor = list;
      out.offerAmountMinor = discounted > 0 ? discounted : list;
      out.priceVersion = Number(offer.priceVersion) || 1;
      out.available = true;
    } else {
      out.amountMinor = null;
      out.offerAmountMinor = null;
      out.available = false;
    }
    return out;
  }

  try {
    out.amountMinor = toMinorUnits(currency.code, row.price || 0);
    out.offerAmountMinor = toMinorUnits(currency.code, row.offerPrice || row.price || 0);
    out.available = true;
  } catch {
    out.amountMinor = null;
    out.offerAmountMinor = null;
  }
  return out;
}

// L53：新结算链路的 PaymentHistory.uniqueId 存的是支付意图号（ledger 统一账本），
// 订单快照以 paymentIntentId 关联；L23 回填数据仍以订单 uniqueId 关联。两种都接受。
async function findOrderSnapshot(userId, uniqueId) {
  if (!uniqueId) return null;
  const byUniqueId = await Order.findOne({ user: userId, uniqueId }).lean();
  if (byUniqueId) return byUniqueId;
  return Order.findOne({ user: userId, paymentIntentId: uniqueId }).lean();
}

// 历史流水：优先订单快照；无快照则站点币种 + proven=false
async function decorateHistoryRow(row, userId, currency) {
  const order = await findOrderSnapshot(userId, row.uniqueId);
  if (order) {
    return {
      ...row,
      displayCurrency: {
        code: order.currencyCode || 'UNKNOWN',
        symbol: currency.symbol || '',
        proven: !!order.currencyProven,
      },
    };
  }
  return {
    ...row,
    displayCurrency: { code: currency.code, symbol: currency.symbol, proven: false },
  };
}

module.exports = { loadSiteCurrency, decoratePlanRow, decorateHistoryRow };
