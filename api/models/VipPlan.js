const mongoose = require('mongoose');

const vipPlanSchema = new mongoose.Schema(
  {
    validity: { type: Number, required: true },
    validityType: { type: String, default: 'month' }, // day / month / year
    price: { type: Number, required: true },
    offerPrice: { type: Number, default: 0 },
    tags: { type: String, default: 'vip' },
    bonusCoin: { type: Number, default: 0 },
    productKey: { type: String, default: '' },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('VipPlan', vipPlanSchema);
