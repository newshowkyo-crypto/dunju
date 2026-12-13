const mongoose = require('mongoose');

// 对齐原版支付/套餐流水合约（前端钱包页与后台表格共用）：
// { user, planType, planId, price, offerPrice, coin, bonusCoin,
//   paymentGateway, uniqueId, date, status }
const paymentHistorySchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    planType: { type: String, required: true }, // coin / vip
    planId: { type: mongoose.Schema.Types.ObjectId, default: null },
    price: { type: Number, default: 0 },
    offerPrice: { type: Number, default: 0 },
    coin: { type: Number, default: 0 },
    bonusCoin: { type: Number, default: 0 },
    paymentGateway: { type: String, default: 'stripe' },
    uniqueId: { type: String, default: '' },
    // 原版展示用格式化时间字符串
    date: { type: String, default: '' },
    status: { type: String, default: 'success' }, // success / pending / failed
    // L28：VIP 授予时的到期日快照，供退款撤权/历史回滚
    planExpiry: { type: Date, default: null },
    // L28：授予金额快照（最小单位），用于判定某次授予是否已被全额退回
    amountMinor: { type: Number, default: null },
    // L69：账单币种与整数最小单位金额（新结算链路按订单报价快照写入）
    currencyCode: { type: String, default: '' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('PaymentHistory', paymentHistorySchema);
