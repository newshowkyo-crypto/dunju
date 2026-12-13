const mongoose = require('mongoose');

// L42 一次性邮件令牌：只存 sha256，明文仅经邮件通道投递。
// purpose: verify（邮箱验证）| reset（找回/重置）；kind: user | admin。
const emailTokenSchema = new mongoose.Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    kind: { type: String, enum: ['user', 'admin'], required: true },
    targetId: { type: mongoose.Schema.Types.ObjectId, required: true },
    purpose: { type: String, enum: ['verify', 'reset'], required: true },
    // L92：凭证绑定签发时的邮箱与账号凭证版本；邮箱变更或改密后旧令牌一律失效。
    email: { type: String, required: true, lowercase: true, trim: true },
    credentialVersion: { type: Number, required: true, default: 0 },
    expiresAt: { type: Date, required: true },
    consumedAt: { type: Date, default: null },
    // L80：重复签发时旧令牌被显式撤销；与 consumedAt 分离，保留审计痕迹。
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

emailTokenSchema.index({ targetId: 1, purpose: 1 });
// L92：到期凭证自动清理；已有库执行 node api/scripts/sync-email-indexes.cjs 启用。
emailTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('EmailToken', emailTokenSchema);
