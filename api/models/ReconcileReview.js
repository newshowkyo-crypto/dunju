const mongoose = require('mongoose');

/**
 * L27 人工复核记录：退款/拒付/对账差异无法自动完成权益调整时留下待办与处理结果。
 */
const reconcileReviewSchema = new mongoose.Schema(
  {
    subjectType: { type: String, enum: ['order', 'refund', 'dispute', 'report'], required: true },
    subjectId: { type: String, required: true },
    status: { type: String, enum: ['open', 'resolved'], default: 'open' },
    note: { type: String, default: '' },
    operator: { type: String, default: '' },
    resolvedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

reconcileReviewSchema.index({ subjectType: 1, subjectId: 1 });

module.exports = mongoose.model('ReconcileReview', reconcileReviewSchema);
