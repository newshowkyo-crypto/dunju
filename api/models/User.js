const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    // Only the deployment tool can create a linked viewer. It has no second password.
    operatorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', immutable: true, unique: true, sparse: true },
    password: { type: String, required() { return !this.operatorId; } },
    image: { type: String, default: '' },
    coins: { type: Number, default: 0 },
    // 对齐原版用户合约的展示字段
    coin: { type: Number, default: 0 }, // 总金币（与 coins 同步）
    rewardCoin: { type: Number, default: 0 }, // 奖励币
    purchasedCoin: { type: Number, default: 0 }, // 已购币
    uid: { type: String, default: '' },
    isAnonymouse: { type: Boolean, default: false }, // 原版字段名（含拼写）
    loginType: { type: Number, default: 1 },
    profilePic: { type: String, default: '' },
    profileImage: { type: String, default: '' },
    plan: { type: String, default: '' }, // VIP 计划标识
    planExpiry: { type: Date, default: null },
    // 对齐原版 VIP 展示字段
    isVip: { type: Boolean, default: false },
    vipPlanEndDate: { type: Date, default: null },
    isBlocked: { type: Boolean, default: false },
    // L42：邮箱验证状态。默认 true 兼容存量账号（迁移前无此字段），新注册显式置 false。
    emailVerified: { type: Boolean, default: true },
    // 会话版本：登出/改密时自增，旧 token 立即失效（L13）
    sessionVersion: { type: Number, default: 0 },
    // L92：邮件凭证版本。每次签发/改邮箱/改密自增；旧邮件令牌因版本不符直接失效。
    credentialVersion: { type: Number, default: 0 },
    uniqueId: { type: String, default: '' },
    referralCode: { type: String, default: '' },
    referredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    loginRewardClaimed: { type: Boolean, default: false },
    dailyCheckIn: {
      lastDate: { type: String, default: '' }, // YYYY-MM-DD
      streak: { type: Number, default: 0 },
    },
    adWatchCount: { type: Number, default: 0 },
    adWatchDate: { type: String, default: '' },
    // 对齐原版用户合约：点赞记录
    likedVideos: [
      {
        shortVideo: { type: mongoose.Schema.Types.ObjectId, ref: 'ShortVideo' },
        createdAt: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);

userSchema.pre('save', async function () {
  // 展示用总金币与内部 coins 保持同步
  this.coin = this.coins;
  // L28：VIP 展示状态以 planExpiry 是否晚于当前时刻为准（与播放授权同口径），
  // 过期的旧记录不得把 isVip 一直挂真。
  if (this.planExpiry) {
    const expiry = this.planExpiry instanceof Date ? this.planExpiry : new Date(this.planExpiry);
    if (!Number.isNaN(expiry.getTime()) && expiry.getTime() > Date.now()) {
      this.isVip = true;
      this.vipPlanEndDate = this.planExpiry;
    } else {
      this.isVip = false;
      this.vipPlanEndDate = null;
    }
  }
  if (!this.isModified('password')) return;
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

userSchema.methods.comparePassword = function (candidate) {
  return bcrypt.compare(candidate, this.password);
};

module.exports = mongoose.model('User', userSchema);
