const express = require('express');
const ReportReason = require('../../models/ReportReason');
const { clientOptionalAuth, clientUserAuth } = require('../../middlewares/auth');

const router = express.Router();

// 对齐原版 report/getReportReason
// 返回：{ status, message, data: [{ _id, title }] }
router.get('/getReportReason', clientOptionalAuth, async (req, res) => {
  try {
    const data = await ReportReason.find().sort({ createdAt: -1 }).lean();
    res.json({ status: true, message: 'Retrive reportReason Successfully', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 report/reportByUser?userId=&type=video&reportReason=&videoId=
// [推测] 原版将举报写入集合；此处记录审计日志，不阻断业务
router.post('/reportByUser', clientUserAuth, async (req, res) => {
  try {
    const userId = req.query.userId || req.body?.userId || req.user.id;
    const type = req.query.type || req.body?.type || 'video';
    const reportReason = req.query.reportReason || req.body?.reportReason;
    const videoId = req.query.videoId || req.body?.videoId || '';
    if (!reportReason) {
      return res.status(400).json({ status: false, message: 'Missing report params' });
    }
    console.log(`[Report] user=${userId} type=${type} reason=${reportReason} video=${videoId}`);
    res.json({
      status: true,
      message: 'Report submitted successfully',
      data: { userId, type, reportReason, videoId },
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
