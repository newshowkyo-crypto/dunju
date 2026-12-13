const mongoose = require('mongoose');

const adRewardSchema = new mongoose.Schema(
  {
    adLabel: { type: String, required: true, trim: true, maxlength: 100 },
    adDisplayInterval: { type: Number, required: true, min: 0, validate: Number.isSafeInteger }, // 秒
    coinEarnedFromAd: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  },
  { timestamps: true }
);

module.exports = mongoose.model('AdReward', adRewardSchema);
