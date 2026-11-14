const mongoose = require('mongoose');

const userVideoListSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    shortVideo: { type: mongoose.Schema.Types.ObjectId, ref: 'ShortVideo', default: null },
    movieSeries: { type: mongoose.Schema.Types.ObjectId, ref: 'MovieSeries', default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('UserVideoList', userVideoListSchema);
