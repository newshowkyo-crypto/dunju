const express = require('express');
const fs = require('fs');
const ShortVideo = require('../models/ShortVideo');
const MovieSeries = require('../models/MovieSeries');
const { adminAuth } = require('../middlewares/auth');
const { failedEpisodes } = require('../services/failed-episodes');
const { parsePage } = require('../lib/read-policy');
const TranscodeJob = require('../models/TranscodeJob');
const { resolveUploadsFile, issueMediaCredential, parseUploadsPath, isVideoPath } = require('../services/media-storage');
const {
  normalizeSubtitleTracks,
  legacySubtitleMap,
  subtitleStatusSummary,
} = require('../lib/subtitles');

const router = express.Router();
router.use(adminAuth);

/**
 * L38：字幕录入归一化。显式 subtitles 优先；否则从存量 subtitleUrls 派生。
 * 输出同时写回旧 Map 与汇总状态，保证存量读取方一致。
 */
function applySubtitleInput(body) {
  const hasExplicit = Object.prototype.hasOwnProperty.call(body, 'subtitles');
  const hasLegacy = Object.prototype.hasOwnProperty.call(body, 'subtitleUrls');
  if (!hasExplicit && !hasLegacy) return body;
  const tracks = normalizeSubtitleTracks(
    hasExplicit ? body.subtitles : null,
    hasLegacy ? body.subtitleUrls : undefined
  );
  body.subtitles = tracks;
  body.subtitleUrls = legacySubtitleMap({ subtitles: tracks });
  body.subtitleStatus = subtitleStatusSummary(tracks);
  return body;
}

/**
 * L101：来源版本优先取本地文件的大小+修改时间（同地址换文件也能识别），
 * 远程地址回退为 URL 本身。
 */
function sourceVersionForMedia(url) {
  const raw = String(url || '');
  if (raw.startsWith('/uploads/')) {
    const abs = resolveUploadsFile(raw.slice('/uploads/'.length));
    if (abs) {
      try {
        const stat = fs.statSync(abs);
        return `${stat.size}:${stat.mtimeMs}`;
      } catch {
        /* 文件不可读时退回 URL 作为来源标识 */
      }
    }
  }
  return raw;
}

/**
 * L85/L101：短剧视频落库/更新后进入转码队列。
 * videoId 固定为 sv:<docId>；来源变化（url 改变）时 enqueueTranscode 会重排任务，
 * 旧产物合并进 previousOutputs，不会静默覆盖历史档位。
 * L101：入队失败必须可见（status=failed + error），不得吞掉已保存内容。
 */
async function enqueueShortVideoTranscode(video) {
  // 原版短剧合约的视频地址字段为 videoUrl；url 作为兼容别名保留
  const url = video?.videoUrl || video?.url;
  if (!url) return { status: 'skipped', reason: 'no-video-url' };
  const worker = require('../workers/transcode');
  try {
    const enqueued = await worker.enqueueTranscode({
      videoId: `sv:${video._id}`,
      inputKey: String(url),
      sourceVersion: sourceVersionForMedia(url),
    });
    return { videoId: enqueued.job.videoId, status: enqueued.job.status, duplicate: enqueued.duplicate === true };
  } catch (err) {
    // 入队失败不抹除已保存的内容，交由 ops 恢复入口重试
    return { status: 'failed', error: String(err?.message || err) };
  }
}

// 列表
router.get('/get', async (req, res) => {
  try {
    const { limit = 10, page = 1, search = '', movieSeriesId = '' } = req.query;
    const skip = (Number(page) - 1) * Number(limit);
    const filter = {};
    if (search) filter['movieSeries.name'] = { $regex: search, $options: 'i' };
    if (movieSeriesId) filter['movieSeries._id'] = movieSeriesId;
    const total = await ShortVideo.countDocuments(filter);
    const data = await ShortVideo.find(filter).sort({ createdAt: -1 }).skip(skip).limit(Number(limit));
    res.json({ status: true, message: 'Success', total, data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 全部
router.get('/getAll', async (req, res) => {
  try {
    const { movieSeriesId = '' } = req.query;
    const filter = movieSeriesId ? { 'movieSeries._id': movieSeriesId } : {};
    const data = await ShortVideo.find(filter).sort({ episodeNumber: 1 });
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 详情
router.get('/getById/:id', async (req, res) => {
  try {
    const data = await ShortVideo.findById(req.params.id);
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 新增
router.post('/store', async (req, res) => {
  try {
    const body = req.body;
    // 同 createShortVideo：缺少 movieSeriesId 时拒绝，避免落出无归属空文档
    if (!body.movieSeriesId) {
      return res.json({ status: false, message: 'Oops ! Invalid details!' });
    }
    if (body.movieSeriesId) {
      const movie = await MovieSeries.findById(body.movieSeriesId);
      if (!movie) return res.status(400).json({ status: false, message: 'Movie series not found' });
      body.movieSeries = { _id: movie._id, name: movie.name };
    }
    applySubtitleInput(body);
    let data = await ShortVideo.create(body);
    const payload = { ...data.toObject({ flattenMaps: true }), transcode: await enqueueShortVideoTranscode(data) };
    // 更新剧集数（未关联剧集时跳过，避免读取 undefined._id）
    if (body.movieSeries?._id) {
      await MovieSeries.findByIdAndUpdate(body.movieSeries._id, {
        totalShortVideos: await ShortVideo.countDocuments({ 'movieSeries._id': body.movieSeries._id }),
      });
    }
    res.json({ status: true, message: 'Short video created', data: payload });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 更新
router.put('/update/:id', async (req, res) => {
  try {
    const body = req.body;
    if (body.movieSeriesId) {
      const movie = await MovieSeries.findById(body.movieSeriesId);
      if (movie) body.movieSeries = { _id: movie._id, name: movie.name };
    }
    applySubtitleInput(body);
    let data = await ShortVideo.findByIdAndUpdate(req.params.id, body, { new: true });
    const payload = { ...data.toObject({ flattenMaps: true }), transcode: await enqueueShortVideoTranscode(data) };
    res.json({ status: true, message: 'Short video updated', data: payload });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 删除
router.delete('/delete/:id', async (req, res) => {
  try {
    const video = await ShortVideo.findById(req.params.id);
    if (video) {
      await ShortVideo.findByIdAndDelete(req.params.id);
      if (video.movieSeries?._id) {
        await MovieSeries.findByIdAndUpdate(video.movieSeries._id, {
          totalShortVideos: await ShortVideo.countDocuments({ 'movieSeries._id': video.movieSeries._id }),
        });
      }
    }
    res.json({ status: true, message: 'Short video deleted' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 获取某剧的所有视频
router.get('/fetchShortVideos/:movieSeriesId', async (req, res) => {
  try {
    const data = await ShortVideo.find({ 'movieSeries._id': req.params.movieSeriesId }).sort({ episodeNumber: 1 });
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：fetchShortVideos?start=&limit=&movieSeriesId= → {status,message,data,total}
// 按页批量读取任务。只显示状态和已发布档数，原始日志及文件路径留在运维端。
async function listEpisodes(req, res) {
  try {
    const { start, limit } = parsePage(req.query, { defaultLimit: 20 });
    const filter = {};
    if (req.query.movieSeriesId) filter['movieSeries._id'] = req.query.movieSeriesId;
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 80) : '';
    if (search) filter['movieSeries.name'] = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    let total, videos;
    const skip = (start - 1) * limit;
    const sort = { episodeNumber: 1, _id: 1 };
    if (req.query.transcode === 'failed') {
      const [result] = await failedEpisodes(filter, [
        { $facet: {
          counts: [{ $count: 'total' }],
          rows: [{ $sort: sort }, { $skip: skip }, { $limit: limit }],
        } },
      ]);
      total = result.counts[0]?.total || 0;
      videos = result.rows.map((row) => ShortVideo.hydrate(row));
    } else {
      [total, videos] = await Promise.all([
        ShortVideo.countDocuments(filter),
        ShortVideo.find(filter).sort(sort).skip(skip).limit(limit),
      ]);
    }
    const jobs = await TranscodeJob.find({ videoId: { $in: videos.map((v) => 'sv:' + v._id) } })
      .select('videoId status inputKey attempts publishedOutputs.name').lean();
    const byVideo = new Map(jobs.map((job) => [job.videoId, job]));
    const data = videos.map((video) => {
      const job = byVideo.get('sv:' + video._id);
      const current = job && job.inputKey === video.videoUrl;
      const transcode = {
        status: current ? job.status : 'untracked',
        attempts: current ? job.attempts : 0,
        published: job?.publishedOutputs?.length || 0,
      };
      return { ...video.toJSON(), transcode };
    });
    res.json({ status: true, message: 'Success', total, data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
}
router.get('/fetchShortVideos', listEpisodes);

router.post('/:id/retryTranscode', async (req, res) => {
  try {
    const video = await ShortVideo.findById(req.params.id).lean();
    if (!video?.videoUrl) return res.status(404).json({ status: false, message: 'Missing source' });
    const videoId = 'sv:' + video._id;
    // 失败任务才可重置，活跃租约和已发布的档位不受影响。
    const reset = await TranscodeJob.findOneAndUpdate(
      { videoId, inputKey: video.videoUrl, status: 'failed' },
      { $set: {
        status: 'pending', attempts: 0, lastError: '', startedAt: null, completedAt: null,
        leaseOwner: '', leaseExpiresAt: null, sourceVersion: sourceVersionForMedia(video.videoUrl),
      } },
      { returnDocument: 'after' }
    );
    if (reset) return res.json({ status: true, data: { status: 'pending', duplicate: false } });
    const data = await enqueueShortVideoTranscode(video);
    res.json({ status: data.status !== 'failed', data: { status: data.status, duplicate: !!data.duplicate } });
  } catch {
    res.status(500).json({ status: false, message: 'Could not requeue episode' });
  }
});

// 管理员审核本地素材也沿用有时限、按剧集签发的媒体凭证，不开放直接下载地址。
router.post('/:id/preview', async (req, res) => {
  try {
    const video = await ShortVideo.findById(req.params.id).lean();
    const rel = parseUploadsPath(video?.videoUrl);
    if (!rel || !isVideoPath(rel)) return res.status(404).json({ status: false, message: 'Missing local video' });
    const credential = issueMediaCredential({
      user: req.admin, video, series: video.movieSeries,
      secret: process.env.MEDIA_CREDENTIAL_SECRET || process.env.JWT_SECRET, ttlMs: 5 * 60 * 1000,
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: true, data: {
      url: '/api/client/media/stream?token=' + encodeURIComponent(credential.token),
      expiresAt: credential.expiresAt,
    } });
  } catch {
    res.status(500).json({ status: false, message: 'Preview unavailable' });
  }
});

router.post('/createShortVideo', async (req, res) => {
  try {
    const body = req.body || {};
    // 必须挂到剧集上：缺少 movieSeriesId 时原版会落出一条无归属空文档，
    // 这里直接拒绝，避免脏数据（QC 曾据此清理 8 条空视频）
    if (!body.movieSeriesId) {
      return res.json({ status: false, message: 'Oops ! Invalid details!' });
    }
    if (body.movieSeriesId) {
      const movie = await MovieSeries.findById(body.movieSeriesId);
      if (!movie) return res.json({ status: false, message: 'Movie series not found' });
      body.movieSeries = { _id: movie._id, name: movie.name };
    }
    applySubtitleInput(body);
    let data = await ShortVideo.create(body);
    const payload = { ...data.toObject({ flattenMaps: true }), transcode: await enqueueShortVideoTranscode(data) };
    if (body.movieSeries?._id) {
      await MovieSeries.findByIdAndUpdate(body.movieSeries._id, {
        totalShortVideos: await ShortVideo.countDocuments({ 'movieSeries._id': body.movieSeries._id }),
      });
    }
    res.json({ status: true, message: 'Short video created successfully.', data: payload });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：updateShortVideo
router.put('/updateShortVideo', async (req, res) => {
  try {
    const body = req.body || {};
    const id = body.shortVideoId || body._id;
    if (!id) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    if (body.movieSeriesId) {
      const movie = await MovieSeries.findById(body.movieSeriesId);
      if (movie) body.movieSeries = { _id: movie._id, name: movie.name };
    }
    applySubtitleInput(body);
    let data = await ShortVideo.findByIdAndUpdate(id, body, { new: true });
    const payload = { ...data.toObject({ flattenMaps: true }), transcode: await enqueueShortVideoTranscode(data) };
    res.json({ status: true, message: 'Short video updated successfully.', data: payload });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：removeShortMedia?start=&limit=&shortVideoId=&movieSeriesId= → {status,videos,message}
router.delete('/removeShortMedia', async (req, res) => {
  try {
    const { shortVideoId, movieSeriesId } = req.query;
    const video = await ShortVideo.findById(shortVideoId);
    if (!video) return res.json({ status: false, message: 'Video not found' });
    await ShortVideo.findByIdAndDelete(shortVideoId);
    const seriesId = movieSeriesId || video.movieSeries?._id;
    if (seriesId) {
      await MovieSeries.findByIdAndUpdate(seriesId, {
        totalShortVideos: await ShortVideo.countDocuments({ 'movieSeries._id': seriesId }),
      });
    }
    const start = Math.max(1, Number(req.query.start) || 1);
    const limit = Math.max(1, Number(req.query.limit) || 20);
    const videos = seriesId
      ? await ShortVideo.find({ 'movieSeries._id': seriesId }).sort({ episodeNumber: 1 }).skip((start - 1) * limit).limit(limit)
      : [];
    res.json({ status: true, videos, message: 'Short media removed successfully.' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：retrieveMovieSeriesVideoData?start=&limit=&movieSeriesId= → {status,message,data,total}
router.get('/retrieveMovieSeriesVideoData', listEpisodes);

// 原版合约：editShortVideo?movieSeriesId=&shortVideoId=&newEpisodePosition=（拖拽排序）
router.patch('/editShortVideo', async (req, res) => {
  try {
    const { movieSeriesId, shortVideoId, newEpisodePosition } = req.query;
    if (!movieSeriesId || !shortVideoId || newEpisodePosition === undefined) {
      return res.json({ status: false, message: 'Oops ! Invalid details!' });
    }
    const videos = await ShortVideo.find({ 'movieSeries._id': movieSeriesId }).sort({ episodeNumber: 1, _id: 1 });
    const idx = videos.findIndex((v) => String(v._id) === String(shortVideoId));
    const first = videos.filter((v) => v.episodeNumber === 0).length;
    const position = Number(newEpisodePosition);
    if (idx < first || !Number.isInteger(position) || position < first || position >= videos.length) {
      return res.status(400).json({ status: false, message: 'Invalid episode position' });
    }
    const [moved] = videos.splice(idx, 1);
    videos.splice(position, 0, moved);
    const changes = [];
    for (let i = first; i < videos.length; i++) {
      const episodeNumber = i - first + 1;
      if (videos[i].episodeNumber !== episodeNumber) {
        changes.push({ updateOne: { filter: { _id: videos[i]._id }, update: { $set: { episodeNumber } } } });
      }
    }
    if (changes.length) await ShortVideo.bulkWrite(changes);
    res.json({ status: true, message: 'Episode position updated successfully.' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：validateEpisodeLock?episodeNumber=
router.get('/validateEpisodeLock', async (req, res) => {
  try {
    const episodeNumber = Number(req.query.episodeNumber);
    if (!Number.isFinite(episodeNumber)) {
      return res.json({ status: false, message: 'Oops ! Invalid details!' });
    }
    // [推测] 原版用于校验某剧集是否被锁定（默认 1-3 集免费）
    res.json({ status: true, message: 'Success', data: { isLocked: episodeNumber > 3 } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 获取单个视频信息
router.get('/getShortVideoInfo/:id', async (req, res) => {
  try {
    const data = await ShortVideo.findById(req.params.id);
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：getShortVideoInfo?shortVideoId=
router.get('/getShortVideoInfo', async (req, res) => {
  try {
    const data = await ShortVideo.findById(req.query.shortVideoId);
    if (!data) return res.json({ status: false, message: 'Video not found' });
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 剧集锁定校验
router.get('/validateEpisodeLock/:id', async (req, res) => {
  try {
    const video = await ShortVideo.findById(req.params.id);
    if (!video) return res.status(404).json({ status: false, message: 'Not found' });
    res.json({ status: true, message: 'Success', data: { isLocked: video.isLocked, coin: video.coin } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 获取剧集数据（用于编辑）
router.get('/retrieveMovieSeriesVideoData/:id', async (req, res) => {
  try {
    const data = await ShortVideo.find({ 'movieSeries._id': req.params.id }).sort({ episodeNumber: 1 });
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 删除短媒体（视频文件）
router.delete('/removeShortMedia/:id', async (req, res) => {
  try {
    const video = await ShortVideo.findById(req.params.id);
    if (!video) return res.status(404).json({ status: false, message: 'Not found' });
    // [推测] 删除关联的视频文件
    await ShortVideo.findByIdAndDelete(req.params.id);
    res.json({ status: true, message: 'Media removed' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
