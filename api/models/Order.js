const mongoose = require('mongoose');

/**
 * L23 订单：以最小单位记录报价快照与实扣，保留 legacy 原始数值与来源证明。
 * currencyProven=false 的记录只可追溯，不得参与按币种的汇总/结算。
 */
const orderSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    market: { type: mongoose.Schema.Types.ObjectId, ref: 'Market', default: null },
    productType: { type: String, enum: ['coin', 'vip'], required: true },
    productId: { type: String, default: '' },
    // 报价快照
    currencyCode: { type: String, default: 'UNKNOWN' },
    amountMinor: { type: Number, default: 0, min: 0 },
    offerAmountMinor: { type: Number, default: 0, min: 0 },
    priceVersion: { type: Number, default: 1, min: 1 },
    offerPriceId: { type: mongoose.Schema.Types.ObjectId, ref: 'OfferPrice', default: null },
    // L69：下单时锁定的商品权益（coin/bonusCoin 或 validity/validityType/tags）；
    // 履约只认快照，不回读当前 CoinPlan/VipPlan。
    benefits: { type: mongoose.Schema.Types.Mixed, default: null },
    // 实扣 / 结算
    chargedCurrencyCode: { type: String, default: '' },
    chargedAmountMinor: { type: Number, default: 0, min: 0 },
    settlementCurrencyCode: { type: String, default: '' },
    paymentGateway: { type: String, default: 'stripe' },
    // L70：在途退款预留（requested/processing），与已实退共同约束累计退款上限。
    // 由原子条件更新写入，杜绝并发超退。
    refundReservedMinor: { type: Number, default: 0, min: 0 },
    // L25：关联的支付意图；新订单默认 pending，成功后才转 success
    paymentIntentId: { type: String, default: '' },
    status: { type: String, default: 'success' }, // success / pending / processing / failed / canceled / refunded
    // L98：成交时间（首次转 success），供归因业务时间回溯配对；退款完成不覆盖。
    succeededAt: { type: Date, default: null },
    uniqueId: { type: String, default: '' },
    date: { type: String, default: '' },
    currencyProven: { type: Boolean, default: false },
    legacy: {
      price: { type: Number, default: 0 },
      offerPrice: { type: Number, default: 0 },
      currencyCode: { type: String, default: '' },
      raw: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    provenance: {
      currencyProven: { type: Boolean, default: false },
      source: { type: String, default: '' },
      migratedAt: { type: Date, default: null },
    },
  },
  { timestamps: true }
);

orderSchema.index({ user: 1, createdAt: -1 });
orderSchema.index({ currencyCode: 1, status: 1 });

module.exports = mongoose.model('Order', orderSchema);
