const mongoose = require('mongoose');

/**
 * L27 拒付台账：拒付事件与人工登记共用，providerDisputeId / idempotencyKey 唯一。
 * status: open（待处理）/ won（胜诉，不计损失）/ lost（败诉，冲减实收并扣回权益）。
 */
const disputeRecordSchema = new mongoose.Schema(
  {
    provider: { type: String, default: 'stripe' },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    paymentIntentId: { type: String, required: true },
    eventId: { type: String, default: '' },
    providerDisputeId: { type: String, default: '', index: true },
    amountMinor: { type: Number, required: true, min: 1 },
    currencyCode: { type: String, required: true },
    reason: { type: String, default: '' },
    status: { type: String, enum: ['open', 'won', 'lost'], default: 'open' },
    idempotencyKey: { type: String, required: true, unique: true },
    resolvedAt: { type: Date, default: null },
    resolutionNote: { type: String, default: '' },
    operator: { type: String, default: '' },
    raw: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { timestamps: true }
);

disputeRecordSchema.index({ paymentIntentId: 1, createdAt: -1 });

module.exports = mongoose.model('DisputeRecord', disputeRecordSchema);
