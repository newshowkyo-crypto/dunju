const express = require('express');
const CoinHistory = require('../../models/CoinHistory');
const PaymentHistory = require('../../models/PaymentHistory');
const UnlockHistory = require('../../models/UnlockHistory');
const { clientOptionalAuth } = require('../../middlewares/auth');

const router = express.Router();

function toInt(v, dflt) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : dflt;
}

function validId(v) {
  return /^[a-f\d]{24}$/i.test(String(v || ''));
}

const INVALID_USER = { status: false, message: 'userId must be passed and valid!' };
const INVALID_DETAILS = { status: false, message: 'Oops ! Invalid details!' };

// 对齐原版 history/fetchCoinHistoryByUser?userId=&startDate=&endDate=&start=&limit=
// 返回：{ status, message, data }（无 total）
router.get('/fetchCoinHistoryByUser', clientOptionalAuth, async (req, res) => {
  try {
    const userId = req.query.userId || req.user?.id;
    const { startDate, endDate } = req.query;
    // 原版要求 userId 且 startDate / endDate 必须存在（值可为 "All"）
    if (!userId || !validId(userId) || !startDate || !endDate) {
      return res.json(INVALID_DETAILS);
    }
    const start = toInt(req.query.start, 1);
    const limit = toInt(req.query.limit, 50);
    const data = await CoinHistory.find({ userId })
      .sort({ createdAt: -1 })
      .skip((start - 1) * limit)
      .limit(limit)
      .lean();
    res.json({ status: true, message: 'Retrive coin history for that user.', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 history/fetchCoinplanHistoryOfUser?userId=&start=&limit=
// 返回：{ status, message, data }（无 total）
router.get('/fetchCoinplanHistoryOfUser', clientOptionalAuth, async (req, res) => {
  try {
    const userId = req.query.userId || req.user?.id;
    if (!userId || !validId(userId)) {
      return res.json(INVALID_USER);
    }
    const start = toInt(req.query.start, 1);
    const limit = toInt(req.query.limit, 50);
    const data = await PaymentHistory.find({ user: userId })
      .sort({ createdAt: -1 })
      .skip((start - 1) * limit)
      .limit(limit)
      .lean();
    res.json({ status: true, message: 'Retrieve all histories.', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 history/getEpisodeUnlockHistory?userId=&start=&limit=
// 返回：{ status, message, data: [{ _id, coin, uniqueId, date, name, episodeNumber }] }
router.get('/getEpisodeUnlockHistory', clientOptionalAuth, async (req, res) => {
  try {
    const userId = req.query.userId || req.user?.id;
    if (!userId || !validId(userId)) {
      return res.json(INVALID_USER);
    }
    const start = toInt(req.query.start, 1);
    const limit = toInt(req.query.limit, 100);
    const rows = await UnlockHistory.find({ user: userId })
      .populate({
        path: 'shortVideo',
        select: 'episodeNumber movieSeries',
        populate: { path: 'movieSeries', select: 'name' },
      })
      .sort({ createdAt: -1 })
      .skip((start - 1) * limit)
      .limit(limit)
      .lean();

    // 扁平化为原版合约
    const data = rows.map((r) => {
      const video = r.shortVideo || {};
      return {
        _id: r._id,
        coin: Math.abs(r.coinSpent || 0),
        uniqueId: r.uniqueId || '',
        date: r.date || '',
        name: video.movieSeries?.name || '',
        episodeNumber: video.episodeNumber ?? '—',
      };
    });
    res.json({
      status: true,
      message: 'Successfully retrieved the episode unlock history for the specified user.',
      data,
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
