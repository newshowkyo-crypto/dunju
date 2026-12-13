'use strict';

const mongoose = require('mongoose');

const ACTIONS = ['save', 'test', 'enable', 'disable', 'rotate', 'rollback'];

const credentialHistorySchema = new mongoose.Schema(
  {
    provider: { type: String, required: true, index: true },
    key: { type: String, required: true, index: true },
    version: { type: Number, required: true },
    action: { type: String, enum: ACTIONS, required: true },
    // 变更时的密文快照（用于回滚）；接口序列化时剔除。
    valueSnapshot: {
      v: String,
      iv: String,
      tag: String,
      data: String,
    },
    tailMask: { type: String, default: '' },
    testResult: { type: String, default: '' },
    message: { type: String, default: '' },
    actorId: { type: String, default: '' },
    actorName: { type: String, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

credentialHistorySchema.set('toJSON', {
  transform(_doc, obj) {
    delete obj.valueSnapshot;
    delete obj.__v;
    return obj;
  },
});

module.exports = mongoose.model('CredentialHistory', credentialHistorySchema);
module.exports.ACTIONS = ACTIONS;
