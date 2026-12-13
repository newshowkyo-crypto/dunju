const mongoose = require('mongoose');

/**
 * L49 转码任务台账：样片从上传到发布可追踪。
 *
 * 状态机：pending → processing → succeeded | failed（重试回到 pending）。
 * attempts 记录已尝试次数，达到 maxAttempts 后失败不再认领。
 */
const transcodeJobSchema = new mongoose.Schema(
  {
    videoId: { type: String, required: true, unique: true },
    inputKey: { type: String, required: true },
    // L85：来源版本（内容哈希/ETag 等），源文件变更时重排任务
    sourceVersion: { type: String, default: '' },
    status: {
      type: String,
      enum: ['pending', 'processing', 'succeeded', 'failed'],
      default: 'pending',
    },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 3 },
    outputs: [
      {
        name: { type: String, required: true },
        height: { type: Number, default: 0 },
        url: { type: String, default: '' },
        bitrateKbps: { type: Number, default: 0 },
      },
    ],
    // L85：旧版本输出保留至切换完成，供回滚与对比
    previousOutputs: [
      {
        name: { type: String, required: true },
        height: { type: Number, default: 0 },
        url: { type: String, default: '' },
        bitrateKbps: { type: Number, default: 0 },
      },
    ],
    // L102：当前对外发布的档位与来源版本。换源重排时 outputs 清空，
    // 但发布指针（publishedOutputs）保持旧版可播，直到新版全部验证后原子切换。
    publishedOutputs: [
      {
        name: { type: String, required: true },
        height: { type: Number, default: 0 },
        url: { type: String, default: '' },
        bitrateKbps: { type: Number, default: 0 },
      },
    ],
    publishedSourceVersion: { type: String, default: '' },
    // L85：原子认领的租约——持有者与有效期；过期仅可由回收流程重置
    leaseOwner: { type: String, default: '' },
    leaseExpiresAt: { type: Date, default: null },
    lastError: { type: String, default: '' },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

transcodeJobSchema.index({ status: 1, createdAt: 1 });
// L85：崩溃回收扫描 processing 且租约过期的任务
transcodeJobSchema.index({ status: 1, leaseExpiresAt: 1 });

module.exports = mongoose.model('TranscodeJob', transcodeJobSchema);
