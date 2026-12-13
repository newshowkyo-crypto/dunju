/**
 * L22 客户端私有媒体入口。
 *
 * 流程：前端拿 /uploads/<video> 地址后先换短时凭证（/token），再以
 * /api/client/media/stream?token=... 作为 <video> src 播放；服务端按 Range
 * 返回 206/416，支持首帧、拖动与续播。直链 /uploads/<video> 由 app.js 静态
 * 层执行同一策略：仅免费样片可匿名直读，其余一律 403。
 */
const express = require('express');
const fs = require('fs');
const path = require('path');

const { clientUserAuth } = require('../../middlewares/auth');
const {
  authorizeStoredMedia,
  resolveUploadsFile,
  sendFileWithRange,
  issueMediaCredential,
  verifyMediaCredential,
  parseUploadsPath,
  isVideoPath,
  authorizedRenditionUrls,
  normalizeUrlForCompare,
  storageRelFromRequested,
} = require('../../services/media-storage');
const ShortVideo = require('../../models/ShortVideo');
const User = require('../../models/User');
const TranscodeJob = require('../../models/TranscodeJob');
// L68：凭证签发地区与目录 / 详情 / 解锁共用同一口径
const { resolveRequestMarketRegion } = require('../../services/market-region');

const router = express.Router();

function credentialSecret() {
  return process.env.MEDIA_CREDENTIAL_SECRET || process.env.JWT_SECRET || '';
}

// L102：下发该短剧当前发布的真实档位。发布指针在换源待处理/失败期间保持旧版，
// 切换后指向新版；未授权不下发。
router.get('/renditions', clientUserAuth, async (req, res) => {
  try {
    const id = String(req.query.videoId || '');
    if (!id) return res.status(400).json({ status: false, message: 'videoId is required' });
    const video = await ShortVideo.findById(id).lean();
    if (!video) return res.status(404).json({ status: false, message: 'Video not found' });
    const region = resolveRequestMarketRegion(req).region;
    const models = {
      ShortVideo,
      MovieSeries: require('../../models/MovieSeries'),
      Setting: require('../../models/Setting'),
      UnlockHistory: require('../../models/UnlockHistory'),
      TranscodeJob,
    };
    const user = await User.findById(req.user.id).lean();
    const decision = await authorizeStoredMedia(models, { storagePath: video.videoUrl, user, region });
    if (!decision.allowed) {
      return res.status(403).json({
        status: false,
        code: 'media_forbidden',
        playbackStatus: decision.status,
        message: 'Playback not authorized',
      });
    }
    const job = await TranscodeJob.findOne({ videoId: `sv:${id}` })
      .select('status outputs publishedOutputs sourceVersion publishedSourceVersion')
      .lean();
    const published = Array.isArray(job?.publishedOutputs) && job.publishedOutputs.length
      ? job.publishedOutputs
      : job?.outputs || [];
    const renditions = published.map((output) => ({
      name: output.name,
      height: output.height,
      url: output.url,
      bitrateKbps: output.bitrateKbps,
    }));
    return res.json({
      status: true,
      data: {
        renditions,
        fallbackUrl: video.videoUrl,
        sourceVersion: job?.sourceVersion || '',
        publishedSourceVersion: job?.publishedSourceVersion || '',
      },
    });
  } catch (err) {
    return res.status(500).json({ status: false, message: err.message });
  }
});

// 换取短时媒体流地址
router.get('/token', clientUserAuth, async (req, res) => {
  try {
    const storagePath = String(req.query.path || '');
    const region = resolveRequestMarketRegion(req).region;
    if (!storagePath) {
      return res.status(400).json({ status: false, message: 'path is required' });
    }
    const rel = parseUploadsPath(storagePath);
    if (rel == null) {
      // 外部 CDN 地址不在本服务管辖范围（L49）
      return res.json({ status: true, data: { url: storagePath, external: true } });
    }
    const models = { ShortVideo, MovieSeries: require('../../models/MovieSeries'), Setting: require('../../models/Setting'), UnlockHistory: require('../../models/UnlockHistory'), TranscodeJob };
    const user = await User.findById(req.user.id).lean();
    const decision = await authorizeStoredMedia(models, { storagePath, user, region });
    if (!decision.allowed) {
      return res.status(403).json({
        status: false,
        code: 'media_forbidden',
        playbackStatus: decision.status,
        message: 'Playback not authorized',
      });
    }
    if (!isVideoPath(rel)) {
      // 海报/字幕等公共素材直接放行原始地址
      return res.json({ status: true, data: { url: storagePath, visibility: 'public' } });
    }
    const video =
      decision.video ||
      (await models.ShortVideo.findOne({ videoUrl: { $in: [storagePath, `/uploads/${rel}`] } }).lean());
    if (!video) {
      return res.status(403).json({ status: false, code: 'media_forbidden', message: 'Video not registered' });
    }
    const credential = issueMediaCredential({
      user,
      video,
      series: decision.series || null,
      region,
      secret: credentialSecret(),
    });
    const streamUrl =
      `/api/client/media/stream?token=${encodeURIComponent(credential.token)}` +
      `&path=${encodeURIComponent(`/uploads/${rel}`)}`;
    return res.json({
      status: true,
      data: { url: streamUrl, token: credential.token, expiresAt: credential.expiresAt },
    });
  } catch (err) {
    return res.status(500).json({ status: false, message: err.message });
  }
});

// 短时凭证流读取（凭证即能力，不重复要求登录头）
router.get('/stream', async (req, res) => {
  try {
    const token = String(req.query.token || '');
    const payload = verifyMediaCredential(token, { secret: credentialSecret() });
    if (!payload) {
      return res.status(401).json({ status: false, message: 'Invalid or expired media token' });
    }
    const video = await ShortVideo.findById(payload.vid).lean();
    if (!video) {
      return res.status(404).json({ status: false, message: 'Video not found' });
    }
    const canonical = parseUploadsPath(video.videoUrl);
    const requested = parseUploadsPath(String(req.query.path || '')) ?? canonical;
    // L86：凭证作用域覆盖原始地址与本次任务发布的全部分档；其余路径一律拒绝。
    // 档位目录名在 url 中编码为 sv%3A...，而请求路径被解码为 sv:...，比较前统一规范化。
    const allowedPaths = new Set(
      [canonical, ...(await authorizedRenditionUrls({ ShortVideo, TranscodeJob }, video))]
        .filter(Boolean)
        .map((url) => normalizeUrlForCompare(url)),
    );
    if (!canonical || !allowedPaths.has(normalizeUrlForCompare(requested))) {
      return res.status(403).json({ status: false, message: 'Media token scope mismatch' });
    }
    const abs = resolveUploadsFile(storageRelFromRequested(requested));
    if (!abs || !fs.existsSync(abs)) {
      return res.status(404).json({ status: false, message: 'Media file missing' });
    }
    // Range / 206 / 416 由服务统一处理
    sendFileWithRange(req, res, abs);
  } catch (err) {
    return res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
