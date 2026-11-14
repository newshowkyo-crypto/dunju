// 金币流水记录工具：统一按原版合约写入 CoinHistory
const CoinHistory = require('../models/CoinHistory');

// 对齐原版展示格式，如 "11/12/2026, 8:23:24 AM"
function formatDate(d = new Date()) {
  return d.toLocaleString('en-US', {
    month: 'numeric',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

// 原版流水记录的 uniqueId 为 6 位随机数字串
function genUniqueId() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

/**
 * 记录一条金币流水
 * @param {Object} p
 * @param {String} p.userId
 * @param {Number} p.type  1-8（见 CoinHistory.COIN_TYPE）
 * @param {Number} p.coin  正数表示获得，负数表示消耗
 * @param {String} [p.videoId]
 * @param {String} [p.movieSeries]
 * @param {Number} [p.price]
 * @param {Number} [p.offerPrice]
 * @param {String} [p.paymentGateway]
 * @param {String} [p.uniqueId]
 */
async function recordCoin(p) {
  return CoinHistory.create({
    userId: p.userId,
    type: p.type,
    coin: p.coin,
    videoId: p.videoId || null,
    movieSeries: p.movieSeries || null,
    price: p.price || 0,
    offerPrice: p.offerPrice || 0,
    paymentGateway: p.paymentGateway || '',
    uniqueId: p.uniqueId || genUniqueId(),
    date: formatDate(),
  });
}

/**
 * 记录一条解锁历史（对齐原版扁平合约）
 */
async function recordUnlock(p) {
  const UnlockHistory = require('../models/UnlockHistory');
  return UnlockHistory.create({
    user: p.userId,
    shortVideo: p.shortVideo,
    coinSpent: p.coinSpent || 0,
    unlockType: p.unlockType || 'coin',
    uniqueId: p.uniqueId || genUniqueId(),
    date: formatDate(),
  });
}

module.exports = { recordCoin, recordUnlock, formatDate, genUniqueId };
