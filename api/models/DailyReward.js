const mongoose = require('mongoose');

const dailyRewardSchema = new mongoose.Schema(
  {
    day: { type: Number, required: true, unique: true, min: 1, max: 7, validate: Number.isInteger },
    dailyRewardCoin: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  },
  { timestamps: true }
);

module.exports = mongoose.model('DailyReward', dailyRewardSchema);
