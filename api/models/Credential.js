'use strict';

const mongoose = require('mongoose');

const STATUSES = ['draft', 'active', 'disabled'];
// G3：测试结论扩展为供应商语义枚举；启用门仍只接受 'ok'。
const TEST_RESULTS = [
  'ok',
  'fail',
  'skipped',
  'invalid',
  'unauthorized',
  'forbidden',
  'not_found',
  'rate_limited',
  'redirect',
  'timeout',
  'dns',
  'unreachable',
  'tls',
  'unsupported',
  'upstream_error',
];

const credentialSchema = new mongoose.Schema(
  {
    provider: { type: String, required: true, index: true },
    key: { type: String, required: true, index: true },
    label: { type: String, required: true },
    secret: { type: Boolean, default: false },
    // AES-256-GCM 密文包；永不保存明文。选择字段序列化时剔除，接口只给掩码。
    value: {
      v: { type: String, required: true },
      iv: { type: String, required: true },
      tag: { type: String, required: true },
      data: { type: String, required: true },
    },
    tailMask: { type: String, default: '' },
    status: { type: String, enum: STATUSES, default: 'draft' },
    version: { type: Number, default: 1 },
    lastTestAt: { type: Date, default: null },
    lastTestResult: { type: String, enum: TEST_RESULTS, default: null },
    lastTestMessage: { type: String, default: '' },
    updatedBy: {
      id: { type: String, default: '' },
      name: { type: String, default: '' },
    },
  },
  { timestamps: true }
);

credentialSchema.index({ provider: 1, key: 1 }, { unique: true });

credentialSchema.set('toJSON', {
  transform(_doc, obj) {
    delete obj.value;
    delete obj.__v;
    return obj;
  },
});

module.exports = mongoose.model('Credential', credentialSchema);
module.exports.STATUSES = STATUSES;
module.exports.TEST_RESULTS = TEST_RESULTS;
