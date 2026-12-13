const mongoose = require('mongoose');

const unlockHistorySchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    shortVideo: { type: mongoose.Schema.Types.ObjectId, ref: 'ShortVideo', required: true },
    coinSpent: { type: Number, default: 0 },
    unlockType: { type: String, default: 'coin' }, // coin / auto / ad
    uniqueId: { type: String, default: '' },
    date: { type: String, default: '' },
    // L17 账本：业务幂等键（部分唯一索引——仅对字符串值生效）
    bizKey: {
      type: String,
      default: null,
      index: { unique: true, partialFilterExpression: { bizKey: { $type: 'string' } } },
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('UnlockHistory', unlockHistorySchema);
