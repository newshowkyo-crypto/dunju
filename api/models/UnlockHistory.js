const mongoose = require('mongoose');

const unlockHistorySchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    shortVideo: { type: mongoose.Schema.Types.ObjectId, ref: 'ShortVideo', required: true },
    coinSpent: { type: Number, default: 0 },
    unlockType: { type: String, default: 'coin' }, // coin / auto / ad
    uniqueId: { type: String, default: '' },
    date: { type: String, default: '' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('UnlockHistory', unlockHistorySchema);
