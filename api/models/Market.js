const mongoose = require('mongoose');

/**
 * L23 市场：区分国家、语言、报价币种与结算币种。
 * 报价币种用于用户看到的价格（整数最小单位），结算币种用于与渠道/财务对账。
 */
const marketSchema = new mongoose.Schema(
  {
    countryCode: {
      type: String,
      required: true,
      uppercase: true,
      match: [/^[A-Z]{2}$/, 'countryCode 必须是 ISO 3166 两位代码'],
    },
    languageTag: { type: String, default: '' }, // BCP47，如 en-US / zh-Hant
    quoteCurrencyCode: {
      type: String,
      required: true,
      uppercase: true,
      match: [/^[A-Z]{3}$/, 'quoteCurrencyCode 必须是 ISO 4217 代码'],
    },
    settlementCurrencyCode: {
      type: String,
      required: true,
      uppercase: true,
      match: [/^[A-Z]{3}$/, 'settlementCurrencyCode 必须是 ISO 4217 代码'],
    },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

marketSchema.index({ countryCode: 1, languageTag: 1 }, { unique: true });

module.exports = mongoose.model('Market', marketSchema);
