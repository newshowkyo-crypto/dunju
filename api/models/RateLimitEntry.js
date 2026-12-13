const mongoose = require('mongoose');

// L80 找回节流桶：按 (渠道, 邮箱或来源) 计数，TTL 过期自动清理。
// 目的：防止攻击者用大量找回请求对单一目标造成邮件轰炸/枚举探测。
const rateLimitEntrySchema = new mongoose.Schema(
  {
    bucket: { type: String, required: true, unique: true },
    count: { type: Number, default: 0 },
    windowStart: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

// L92：窗口过期后由 Mongo 自动清理，避免无界保留；已有库执行
// node api/scripts/sync-email-indexes.cjs 启用。
rateLimitEntrySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('RateLimitEntry', rateLimitEntrySchema);
