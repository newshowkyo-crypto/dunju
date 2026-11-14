const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true },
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

userSchema.pre('save', async function (next) {
  // 展示用总金币与内部 coins 保持同步
  this.coin = this.coins;
  // VIP 展示状态与内部 plan/planExpiry 保持同步
  if (this.planExpiry) {
    this.isVip = true;
    this.vipPlanEndDate = this.planExpiry;
  }
  if (!this.isModified('password')) return next();
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

userSchema.methods.comparePassword = function (candidate) {
  return bcrypt.compare(candidate, this.password);
};

module.exports = mongoose.model('User', userSchema);
