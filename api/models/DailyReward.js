const mongoose = require('mongoose');

const dailyRewardSchema = new mongoose.Schema(
  {
    day: { type: Number, required: true, unique: true },
    dailyRewardCoin: { type: Number, required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('DailyReward', dailyRewardSchema);
