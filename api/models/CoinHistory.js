const mongoose = require('mongoose');

// 对齐原版金币流水合约（admin i18n 顺序即类型编号）：
// 1 dailyCheckInReward 每日签到 / 2 adViewReward 观看广告 / 3 loginReward 登录奖励 /
// 4 referralReward 邀请奖励 / 5 coinPlanSubscription 金币套餐订阅 /
// 6 unlockVideo 解锁视频 / 7 autoUnlockVideo 自动解锁视频 / 8 videoViewCoinDeduct 观看视频扣除金币
const COIN_TYPE = {
  DAILY_CHECK_IN: 1,
  AD_VIEW: 2,
  LOGIN_REWARD: 3,
  REFERRAL: 4,
  COIN_PLAN: 5,
  UNLOCK_VIDEO: 6,
  AUTO_UNLOCK: 7,
  VIDEO_VIEW_DEDUCT: 8,
};

// 产出（加币）类型；其余为消耗（扣币）
const EARN_TYPES = [1, 2, 3, 4, 5];

const coinHistorySchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    videoId: { type: mongoose.Schema.Types.ObjectId, ref: 'ShortVideo', default: null },
    movieSeries: { type: mongoose.Schema.Types.ObjectId, ref: 'MovieSeries', default: null },
    type: { type: Number, required: true },
    coin: { type: Number, required: true },
    price: { type: Number, default: 0 },
    offerPrice: { type: Number, default: 0 },
    paymentGateway: { type: String, default: '' },
    uniqueId: { type: String, default: '' },
    // 原版展示用格式化时间字符串（如 "11/12/2026, 8:23:24 AM"）
    date: { type: String, default: '' },
    // L17 账本：业务幂等键（部分唯一索引——仅对字符串值生效，null 不占用键位）
    bizKey: {
      type: String,
      default: null,
      index: { unique: true, partialFilterExpression: { bizKey: { $type: 'string' } } },
    },
    // 修正类流水的可读说明（如 duplicate-repair / ledger-fix）
    memo: { type: String, default: '' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('CoinHistory', coinHistorySchema);
module.exports.COIN_TYPE = COIN_TYPE;
module.exports.EARN_TYPES = EARN_TYPES;
