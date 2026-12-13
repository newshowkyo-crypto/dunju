const mongoose = require('mongoose');

/**
 * L46 归因事件台账。
 *
 * - eventId 全局唯一：浏览器重试、服务端重复投递都靠它幂等（只记录一次）。
 * - server_success / refund 属服务端转化，另按 conversionKey（订单/退款单）去重，
 *   防止不同 eventId 的同类转化重复计入收入。
 * - channel 仅保留最小渠道字段（source/medium/campaign），不采集个人标识。
 */
const CLIENT_TYPES = ['landing', 'retention', 'detail', 'play', 'paywall', 'unlock', 'order'];
const ATTRIBUTION_TYPES = [...CLIENT_TYPES, 'server_success', 'refund'];

const CONVERSION_TYPES = new Set(['server_success', 'refund']);

const attributionEventSchema = new mongoose.Schema(
  {
    eventId: { type: String, required: true, unique: true },
    type: { type: String, enum: ATTRIBUTION_TYPES, required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    channel: {
      source: { type: String, default: '' },
      medium: { type: String, default: '' },
      campaign: { type: String, default: '' },
    },
    orderId: { type: String, default: null },
    // 转化去重键：成功=订单号；退款=退款记录号
    conversionKey: { type: String, default: null },
    amountMinor: { type: Number, default: null },
    currencyCode: { type: String, default: '' },
    ts: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

attributionEventSchema.index({ userId: 1, ts: -1 });
// L84：业务去重键并发唯一约束——同单同类型只允许一条服务端转化；
// 浏览器事件 conversionKey 为空，不参与该部分索引。
attributionEventSchema.index(
  { conversionKey: 1, type: 1 },
  {
    unique: true,
    partialFilterExpression: { conversionKey: { $type: 'string' } },
    name: 'uniq_conversion_type',
  }
);
attributionEventSchema.index({ createdAt: 1 });

module.exports = mongoose.model('AttributionEvent', attributionEventSchema);
module.exports.CLIENT_TYPES = CLIENT_TYPES;
module.exports.ATTRIBUTION_TYPES = ATTRIBUTION_TYPES;
module.exports.CONVERSION_TYPES = CONVERSION_TYPES;
