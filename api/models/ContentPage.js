const mongoose = require('mongoose');

// [推测] 原版内容页（服务条款 / 隐私政策 / 反馈等）通过 contentpage/retrieveContentPages 下发
const contentPageSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true }, // 路由 slug，如 terms_of_service
    title: { type: String, required: true, trim: true },
    icon: { type: String, default: '' },
    description: { type: String, default: '' }, // 富文本 HTML
    sortOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ContentPage', contentPageSchema);
