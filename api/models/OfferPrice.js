const mongoose = require('mongoose');

/**
 * L23 报价：某市场下某产品（coin / vip）的版本化价格。
 * amountMinor 为整数最小单位；currencyCode 决定小数位（ISO 4217）。
 */
const offerPriceSchema = new mongoose.Schema(
  {
    market: { type: mongoose.Schema.Types.ObjectId, ref: 'Market', default: null },
    productType: { type: String, enum: ['coin', 'vip'], required: true },
    productId: { type: String, default: '' }, // CoinPlan / VipPlan 的 ObjectId 字符串
    currencyCode: {
      type: String,
      required: true,
      uppercase: true,
      match: [/^[A-Z]{3}$/, 'currencyCode 必须是 ISO 4217 代码'],
    },
    amountMinor: { type: Number, required: true, min: 0 },
    offerAmountMinor: { type: Number, default: 0, min: 0 }, // 折扣价（最小单位）
    priceVersion: { type: Number, default: 1, min: 1 },
    effectiveFrom: { type: Date, default: Date.now },
    effectiveTo: { type: Date, default: null },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

offerPriceSchema.index({ market: 1, productType: 1, productId: 1, priceVersion: 1 });

module.exports = mongoose.model('OfferPrice', offerPriceSchema);
