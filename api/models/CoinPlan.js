const mongoose = require('mongoose');

const coinPlanSchema = new mongoose.Schema(
  {
    icon: { type: String, default: '' },
    coin: { type: Number, required: true },
    bonusCoin: { type: Number, default: 0 },
    price: { type: Number, required: true },
    offerPrice: { type: Number, default: 0 },
    productKey: { type: String, default: '' },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('CoinPlan', coinPlanSchema);
