const mongoose = require('mongoose');

const currencySchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    symbol: { type: String, default: '$' },
    countryCode: { type: String, default: '' },
    currencyCode: { type: String, default: '' },
    isDefault: { type: Boolean, default: false },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Currency', currencySchema);
