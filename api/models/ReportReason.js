const mongoose = require('mongoose');

const reportReasonSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ReportReason', reportReasonSchema);
