const mongoose = require('mongoose');

// 对齐原版 banner 合约：{_id, image, isActive}
const bannerSchema = new mongoose.Schema(
  {
    image: { type: String, required: true },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Banner', bannerSchema);
