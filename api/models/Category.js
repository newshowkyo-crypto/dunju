const mongoose = require('mongoose');

// L36：分类名支持按语言录入；name 保留为默认语言（zh-CN）事实源，读取走 localized 回退链。
const categorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    nameLocalized: { type: Map, of: String, default: {} },
    uniqueId: { type: String, default: '' },
    isActive: { type: Boolean, default: true },
    totalMovies: { type: Number, default: 0 },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Category', categorySchema);
