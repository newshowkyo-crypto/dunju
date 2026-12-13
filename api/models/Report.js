const mongoose = require('mongoose');

// L42 内容举报：提交即落库，后台可分派/结案并保留审计时间线。
const reportSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: ['video', 'series'], required: true },
    videoId: { type: String, default: '' },
    reason: { type: String, required: true, maxlength: 500 },
    status: { type: String, enum: ['open', 'assigned', 'closed'], default: 'open' },
    assignee: { type: String, default: '' },
    timeline: [
      {
        at: { type: Date, default: Date.now },
        by: { type: String, default: '' },
        action: { type: String, enum: ['submit', 'assign', 'close'], required: true },
        note: { type: String, default: '' },
      },
    ],
  },
  { timestamps: true }
);

reportSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('Report', reportSchema);
