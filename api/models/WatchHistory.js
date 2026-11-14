const mongoose = require('mongoose');

const watchHistorySchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    shortVideo: { type: mongoose.Schema.Types.ObjectId, ref: 'ShortVideo', required: true },
    movieSeries: { type: mongoose.Schema.Types.ObjectId, ref: 'MovieSeries', default: null },
    watchedAt: { type: Date, default: Date.now },
    currentWatchTime: { type: Number, default: 0 }, // 秒，对齐原版 watchHistory 上报
  },
  { timestamps: true }
);

module.exports = mongoose.model('WatchHistory', watchHistorySchema);
