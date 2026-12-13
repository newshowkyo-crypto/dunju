const mongoose = require('mongoose');

// L44：数据主体权利请求台账（导出 / 删除）。
// 账户删除后 User 文档不存在，故同时保存 userHash（sha256(userId)），
// 使状态查询与幂等判定在删除完成后仍可用；retention 记录法定留存的
// 目的、依据、期限与访问范围，供合规说明。
const retentionSchema = new mongoose.Schema(
  {
    collection: { type: String, required: true },
    kept: { type: Number, default: 0 },
    purpose: { type: String, required: true },
    legalBasis: { type: String, required: true },
    retentionUntil: { type: Date, required: true },
    accessScope: { type: String, required: true },
  },
  { _id: false }
);

const dataRequestSchema = new mongoose.Schema(
  {
    requestId: { type: String, required: true, unique: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    userHash: { type: String, default: '', index: true },
    // 账户删除后用于无令牌状态查询的持有证明：sha256(邮箱小写)，不保存邮箱明文
    contactHash: { type: String, default: '' },
    // L87：删除请求认领键。同一主体只允许一条删除台账（del:<userHash>），
    // 并发首次请求经原子 upsert + 唯一索引收敛为同一 requestId；历史重复台账由
    // api/scripts/sync-datarequest-claim.cjs 回填为 legacy:<requestId>，避免建索引失败。
    claimKey: { type: String, default: '', index: true },
    type: { type: String, enum: ['export', 'deletion'], required: true },
    status: { type: String, enum: ['pending', 'processing', 'completed', 'failed'], default: 'pending' },
    result: { type: mongoose.Schema.Types.Mixed, default: null },
    retention: { type: [retentionSchema], default: [] },
    error: { type: String, default: '' },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// 仅对删除台账生效的唯一部分索引：导出请求不参与，历史缺失 claimKey 的旧文档不参与。
dataRequestSchema.index(
  { claimKey: 1 },
  {
    name: 'drq_one_deletion_per_subject',
    unique: true,
    partialFilterExpression: { type: 'deletion', claimKey: { $type: 'string' } },
  }
);

module.exports = mongoose.model('DataRequest', dataRequestSchema);
