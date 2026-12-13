const mongoose = require('mongoose');

const { normalizeRegions } = require('../services/region-policy');
// L37：语言版本与搜索关键词为派生字段，保存时同步，历史文档由重建脚本补齐。
const { deriveLanguages, buildSearchTokens } = require('../lib/catalog-search');

const movieSeriesSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    banner: { type: String, default: '' },
    thumbnail: { type: String, default: '' },
    // L36：标量字段保留为默认语言（zh-CN）事实源，多语言版本见 *Localized。
    // 读取统一走 api/lib/localized.js 的回退链，旧片单因此无需迁移即可读。
    nameLocalized: { type: Map, of: String, default: {} },
    descriptionLocalized: { type: Map, of: String, default: {} },
    thumbnailLocalized: { type: Map, of: String, default: {} },
    bannerLocalized: { type: Map, of: String, default: {} },
    // 搜索别名按语言存储（L37 建立索引）
    aliasesLocalized: { type: Map, of: [String], default: {} },
    // L37：内容可用语言版本（标量默认语言 + 本地化键归一化），供语言筛选
    languages: { type: [String], default: [] },
    // L37：规范化可搜索关键词（标题 / 简介 / 别名），供本地化搜索
    searchIndex: { type: [String], default: [] },
    type: { type: Number, default: 2 }, // 1=电影 2=短剧
    maxAdsForFreeView: { type: Number, default: 1 },
    releaseDate: { type: Date, default: Date.now },
    // L36：显式发布时间；缺省回退 releaseDate（与 playback-policy 共用口径）
    publishAt: { type: Date, default: null },
    // L36：许可地区（ISO 3166 两位小写）；空数组 = 不限地区
    allowedRegions: {
      type: [String],
      default: [],
      set: (values) => normalizeRegions(values),
    },
    // L36：撤下状态，与 isActive（运营开关）解耦
    takedownStatus: {
      type: String,
      enum: ['published', 'takedown'],
      default: 'published',
    },
    takedownAt: { type: Date, default: null },
    isTrending: { type: Boolean, default: false },
    isAutoAnimateBanner: { type: Boolean, default: false },
    // 线上原版实测（2026-11-14）：fetchMediaCollection / fetchGenreBasedMediaContent 均返回
    // vipUnlock（是否会员专享）。采集快照未含该字段（后台列表不返回），按线上取值补录
    // （见 素材采集/movieSeries.json）。C 端 /genres 的「会员」角标与「会员专属」筛选依赖它。
    vipUnlock: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    totalShortVideos: { type: Number, default: 0 },
    // 线上原版实测（2026-11-13）：fetchMediaCollection / getContentBySearch 均按 views 降序输出，
    // 采集快照未含该字段，故按线上取值补录（见 素材采集/movieSeries.json）
    views: { type: Number, default: 0 },
    categoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', default: null },
    category: { type: String, default: '' },
  },
  { timestamps: true }
);

// 保存时同步派生字段；findOneAndUpdate / 历史数据走 build-catalog-index.js 重建。
movieSeriesSchema.pre('save', function () {
  this.languages = deriveLanguages(this);
  this.searchIndex = buildSearchTokens(this);
});

movieSeriesSchema.index({ languages: 1 });
movieSeriesSchema.index({ searchIndex: 1 });

module.exports = mongoose.model('MovieSeries', movieSeriesSchema);
