const mongoose = require('mongoose');

/**
 * L27 退款台账：每笔退款一条记录，idempotencyKey 唯一，重复上报只生效一次。
 * benefitReversed 记录权益调整方式（none / coin / vip-review / manual-review）。
 */
const refundRecordSchema = new mongoose.Schema(
  {
    provider: { type: String, default: 'stripe' },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    paymentIntentId: { type: String, required: true },
    amountMinor: { type: Number, required: true, min: 1 },
    currencyCode: { type: String, required: true },
    // L70：申请(requested) → 网关受理中(processing) → 成功(succeeded)/失败(failed)。
    // 只有 succeeded 才允许扣回权益与计入实退汇总。
    status: {
      type: String,
      enum: ['requested', 'processing', 'succeeded', 'failed'],
      default: 'requested',
    },
    attempts: { type: Number, default: 0, min: 0 },
    lastError: { type: String, default: '' },
    requestedAt: { type: Date, default: null },
    acceptedAt: { type: Date, default: null },
    succeededAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    reason: { type: String, default: '' },
    operator: { type: String, default: '' },
    idempotencyKey: { type: String, required: true, unique: true },
    gatewayRefundId: { type: String, default: '' },
    // none / coin / vip-review / manual-review
    benefitReversed: { type: String, default: 'none' },
    raw: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { timestamps: true }
);

refundRecordSchema.index({ paymentIntentId: 1, createdAt: -1 });
refundRecordSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('RefundRecord', refundRecordSchema);
