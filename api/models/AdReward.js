const mongoose = require('mongoose');

const adRewardSchema = new mongoose.Schema(
  {
    adLabel: { type: String, required: true },
    adDisplayInterval: { type: Number, required: true }, // 秒
    coinEarnedFromAd: { type: Number, required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('AdReward', adRewardSchema);
