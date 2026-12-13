const mongoose = require('mongoose');

// [推测] 原版内容页（服务条款 / 隐私政策 / 反馈等）通过 contentpage/retrieveContentPages 下发
// L36：标题与正文支持按语言录入；name 为稳定 slug（路由键），不做本地化。
const contentPageSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true }, // 路由 slug，如 terms_of_service
    // Existing seed rows retain their historical name. New pages reserve a canonical URL.
    slug: { type: String, unique: true, sparse: true, immutable: true },
    title: { type: String, required: true, trim: true },
    titleLocalized: { type: Map, of: String, default: {} },
    icon: { type: String, default: '' },
    description: { type: String, default: '' }, // 富文本 HTML
    descriptionLocalized: { type: Map, of: String, default: {} },
    sortOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    // L41：政策内容可追溯版本（条款类页面录入版本号与生效日期，随 C 端接口下发）
    policyVersion: { type: String, default: '', trim: true },
    effectiveAt: { type: Date, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ContentPage', contentPageSchema);
