const mongoose = require('mongoose');

// L42 测试邮件通道：未配置真实 SMTP/Resend 时，投递物落库于此，
// 供隔离测试与运营核查；接口响应必须如实标注 delivered=false。
// L93：收件人最小化——非隔离环境只存 HMAC(toHash) 与掩码(toMasked)，
// 原始邮箱仅在批准的隔离测试（NODE_ENV=test）落库；createdAt 30 天 TTL 自动清理。
const OUTBOX_RETENTION_DAYS = 30;
const OUTBOX_RETENTION_SECONDS = OUTBOX_RETENTION_DAYS * 24 * 60 * 60;

const emailOutboxSchema = new mongoose.Schema(
  {
    // 隔离测试才保留原始地址；其余环境为空串，运营用 toHash/toMasked 排查。
    to: { type: String, default: '', lowercase: true, trim: true },
    toHash: { type: String, required: true, index: true },
    toMasked: { type: String, default: '' },
    subject: { type: String, required: true },
    text: { type: String, required: true },
    purpose: { type: String, enum: ['verify', 'reset'], required: true },
    // L87/V87-K：投递受众归属。前台用户与后台管理员即使共用邮箱，也按角色隔离读取与删除；
    // 历史无此字段的记录无法可靠归属，不进入普通用户的导出与删除范围（交 L107 处置）。
    audience: { type: String, enum: ['client', 'admin'], default: 'client' },
    channel: { type: String, default: 'test' },
    delivered: { type: Boolean, default: false },
    reason: { type: String, default: '' },
    // G2 投递状态机：pending→retrying→delivered / failed / permanent。
    status: {
      type: String,
      enum: ['pending', 'retrying', 'delivered', 'failed', 'permanent'],
      default: 'pending',
      index: true,
    },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 5 },
    nextAttemptAt: { type: Date, default: null },
    lastError: { type: String, default: '' },
    // 稀疏唯一：未设置时字段缺省，不参与索引，避免历史/无键记录互相冲突。
    idempotencyKey: { type: String, index: { unique: true, sparse: true } },
    providerMessageId: { type: String, default: '' },
    deliveredAt: { type: Date, default: null },
    // G2：非隔离投递需要可恢复重试，收件地址以 AES-256-GCM 信封保存（与凭证同仓）。
    toEnvelope: {
      v: { type: String, default: undefined },
      iv: { type: String, default: undefined },
      tag: { type: String, default: undefined },
      data: { type: String, default: undefined },
    },
  },
  { timestamps: true }
);

emailOutboxSchema.index({ createdAt: 1 }, { expireAfterSeconds: OUTBOX_RETENTION_SECONDS });

const EmailOutbox = mongoose.model('EmailOutbox', emailOutboxSchema);
EmailOutbox.OUTBOX_RETENTION_DAYS = OUTBOX_RETENTION_DAYS;
module.exports = EmailOutbox;
