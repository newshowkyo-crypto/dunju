const mongoose = require('mongoose');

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
    subtitleStatus: { type: String, default: 'none' }, // none / processing / done / failed
  },
  { timestamps: true }
);

module.exports = mongoose.model('ShortVideo', shortVideoSchema);
