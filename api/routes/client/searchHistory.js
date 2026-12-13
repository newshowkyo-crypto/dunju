const express = require('express');
const SearchHistory = require('../../models/SearchHistory');
const { clientOptionalAuth, clientUserAuth } = require('../../middlewares/auth');

const router = express.Router();

// 对齐原版 searchHistory/getMostSearched?start=&limit=
// 返回：{ status, message, data, totalResults }
router.get('/getMostSearched', clientOptionalAuth, async (req, res) => {
  try {
    const start = Math.max(1, parseInt(req.query.start, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const [data, total] = await Promise.all([
      // Only unowned, public suggestions belong in anonymous discovery.
      SearchHistory.find({ user: null }).select('keyword count')
        .sort({ count: -1, updatedAt: -1 })
        .skip((start - 1) * limit)
        .limit(limit)
        .lean(),
      SearchHistory.countDocuments({ user: null }),
    ]);
    res.json({
      status: true,
      message: 'Success',
      data,
      total,
      totalResults: total,
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
