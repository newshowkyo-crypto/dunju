const express = require('express');
const ReportReason = require('../../models/ReportReason');
const Report = require('../../models/Report');
const { clientOptionalAuth, clientUserAuth } = require('../../middlewares/auth');
const { validId } = require('../../lib/read-policy');
const { logger } = require('../../lib/logger');
const { CODES, sendClientError } = require('../../lib/client-errors');

const router = express.Router();

const ALLOWED_TYPES = new Set(['video', 'series']);
const MAX_REASON_LENGTH = 500;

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

// 对齐原版 report/reportByUser（旧版经 URL 查询串提交）。
// L87/V87-H：举报正文只接受 JSON body，URL 查询参数与应用已解析的表单编码一律拒绝；
// 主体取会话用户，返回 reportId 供后台追踪。type 枚举、reason 长度、videoId 格式均校验。
router.post('/reportByUser', clientUserAuth, async (req, res) => {
  const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    return sendClientError(res, 415, CODES.UNSUPPORTED_MEDIA_TYPE, '只接受 application/json 请求体');
  }
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    // userId 属旧前端兼容参数：允许出现在 body 中但忽略，主体一律取会话用户。
    const allowedKeys = ['type', 'reportReason', 'videoId', 'userId'];
    const illegal = Object.keys(body).filter((k) => !allowedKeys.includes(k));
    if (illegal.length) {
      return res.status(400).json({ status: false, message: `不允许的字段：${illegal.join(',')}` });
    }

    const userId = req.user.id;
    const type = body.type || 'video';
    const reportReason = typeof body.reportReason === 'string' ? body.reportReason.trim() : '';
    const videoId = body.videoId === undefined || body.videoId === '' ? '' : String(body.videoId);

    if (!ALLOWED_TYPES.has(type)) {
      return res.status(400).json({ status: false, message: 'Unsupported report type !' });
    }
    if (!reportReason || reportReason.length > MAX_REASON_LENGTH) {
      return res.status(400).json({ status: false, message: 'reportReason 必须为 1-500 字符' });
    }
    if (videoId && !validId(videoId)) {
      return res.status(400).json({ status: false, message: 'Invalid videoId !' });
    }

    const report = await Report.create({
      userId,
      type,
      videoId: videoId || undefined,
      reason: reportReason,
      status: 'open',
      timeline: [{ at: new Date(), by: String(userId), action: 'submit', note: '' }],
    });
    // L87：普通应用日志不得包含举报正文，只记录可追溯的非敏感标识。
    logger.info('report.submitted', '内容举报已提交', {
      reportId: String(report._id),
      userId: String(userId),
      type,
      videoId,
    });
    res.json({
      status: true,
      message: 'Report submitted successfully',
      data: {
        reportId: String(report._id),
        userId,
        type,
        reportReason,
        videoId,
        status: report.status,
      },
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
