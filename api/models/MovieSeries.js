const mongoose = require('mongoose');

const movieSeriesSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    banner: { type: String, default: '' },
    thumbnail: { type: String, default: '' },
    type: { type: Number, default: 2 }, // 1=电影 2=短剧
    maxAdsForFreeView: { type: Number, default: 1 },
    releaseDate: { type: Date, default: Date.now },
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

module.exports = mongoose.model('MovieSeries', movieSeriesSchema);
