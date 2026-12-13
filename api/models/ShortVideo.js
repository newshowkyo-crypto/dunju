const mongoose = require('mongoose');
const { normalizeSubtitleTracks, legacySubtitleMap, subtitleStatusSummary } = require('../lib/subtitles');

// L38：字幕轨道（语言/文件/状态/排序）。存量 subtitleUrls Map 继续保留，
// 保存时双向同步；读取口径统一由 lib/subtitles.js 合并。
const subtitleTrackSchema = new mongoose.Schema(
  {
    language: { type: String, required: true, trim: true },
    url: { type: String, required: true, trim: true },
    label: { type: String, default: '' },
    status: {
      type: String,
      enum: ['none', 'processing', 'done', 'failed'],
      default: 'done',
    },
    sortOrder: { type: Number, default: 0 },
  },
  { _id: false }
);

const shortVideoSchema = new mongoose.Schema(
  {
    movieSeries: {
      _id: { type: mongoose.Schema.Types.ObjectId, ref: 'MovieSeries' },
      name: { type: String, default: '' },
    },
    episodeNumber: { type: Number, default: 0 },
    videoImage: { type: String, default: '' },
    videoUrl: { type: String, default: '' },
    duration: { type: Number, default: 0 }, // 秒
    coin: { type: Number, default: 10 },
    isLocked: { type: Boolean, default: true },
    totalLikes: { type: Number, default: 0 }, // 对齐原版视频合约
    releaseDate: { type: Date, default: Date.now },
    subtitleUrls: {
      type: Map,
      of: String,
      default: {},
    },
    subtitles: { type: [subtitleTrackSchema], default: [] },
    subtitleStatus: { type: String, default: 'none' }, // none / processing / done / failed
  },
  { timestamps: true }
);

shortVideoSchema.index({ 'movieSeries._id': 1, episodeNumber: 1 });

// 显式写入 subtitles 时同步旧字段，保证按 Map 读取的存量调用方不丢数据。
shortVideoSchema.pre('save', async function syncSubtitleLegacy() {
  if (this.isModified('subtitles')) {
    const tracks = normalizeSubtitleTracks(this.subtitles || []);
    this.subtitles = tracks;
    this.subtitleUrls = legacySubtitleMap({ subtitles: tracks });
    this.subtitleStatus = subtitleStatusSummary(tracks);
  }
});

module.exports = mongoose.model('ShortVideo', shortVideoSchema);
