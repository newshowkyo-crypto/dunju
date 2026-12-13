'use strict';

const mongoose = require('mongoose');

// P1：管理员审计流水。与 CredentialHistory 分开：历史按凭证保存密文快照用于回滚，
// 审计记录「谁在何时对哪个字段做了什么」，不保存明文或密文。
const ACTIONS = ['view', 'save', 'test', 'enable', 'disable', 'rotate', 'rollback', 'clear', 'import'];

const credentialAuditSchema = new mongoose.Schema(
  {
    action: { type: String, enum: ACTIONS, required: true, index: true },
    provider: { type: String, default: '', index: true },
    key: { type: String, default: '' },
    version: { type: Number, default: 0 },
    message: { type: String, default: '' },
    actorId: { type: String, default: '' },
    actorName: { type: String, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

credentialAuditSchema.set('toJSON', {
  transform(_doc, obj) {
    delete obj.__v;
    return obj;
  },
});

module.exports = mongoose.model('CredentialAudit', credentialAuditSchema);
module.exports.ACTIONS = ACTIONS;
