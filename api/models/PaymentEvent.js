const mongoose = require('mongoose');

/**
 * L26 支付网关事件台账：以 eventId 唯一键保证同一事件只被处理一次；
 * failed 事件允许按原 eventId 重试，处理结果可追踪恢复。
 */
const paymentEventSchema = new mongoose.Schema(
  {
    provider: { type: String, default: 'stripe' },
    eventId: { type: String, required: true },
    type: { type: String, default: '' },
    status: {
      type: String,
      // processing：恢复认领的在途态，防止并发恢复重复重放（终态仍为 processed/failed）
      enum: ['pending', 'processing', 'processed', 'failed', 'ignored'],
      default: 'pending',
    },
    paymentIntentId: { type: String, default: '' },
    orderId: { type: String, default: '' },
    attempts: { type: Number, default: 0 },
    lastError: { type: String, default: '' },
    payload: { type: mongoose.Schema.Types.Mixed, default: null },
    processedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

paymentEventSchema.index({ eventId: 1 }, { unique: true });
paymentEventSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('PaymentEvent', paymentEventSchema);
