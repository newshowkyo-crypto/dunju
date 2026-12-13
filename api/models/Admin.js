const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const adminSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true },
    image: { type: String, default: '' },
    // 对齐原版 admin 合约（purchaseCode 用于授权码校验，复刻版保留字段但不启用）
    purchaseCode: { type: String, default: '' },
    isActive: { type: Boolean, default: true },
    // 会话版本：改密时自增，旧 token 立即失效（L13）
    sessionVersion: { type: Number, default: 0 },
    // L92：邮件凭证版本。每次签发/改邮箱/改密自增；旧邮件令牌因版本不符直接失效。
    credentialVersion: { type: Number, default: 0 },
  },
  { timestamps: true }
);

adminSchema.pre('save', async function () {
  if (!this.isModified('password')) return;
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

adminSchema.methods.comparePassword = function (candidate) {
  return bcrypt.compare(candidate, this.password);
};

module.exports = mongoose.model('Admin', adminSchema);
