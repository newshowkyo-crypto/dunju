/**
 * L22 私有媒体存储与分发。
 *
 * 背景（审计 A07）：付费视频地址曾以公开静态文件提供，页面遮罩/置空 API 字段
 * 无法约束媒体服务器交付文件。本服务统一：
 *   - 只有 /uploads 下的路径受本服务约束；外部 CDN 地址由 L49 治理（见 runbook）。
 *   - 非视频素材（海报/字幕）继续公开；视频默认私有。
 *   - 直链 /uploads/<video> 仅在「无用户身份也满足播放策略」（免费样片）时放行；
 *     其余情况返回 403，必须换取短时凭证后经 /api/client/media/stream 读取。
 *   - 流接口支持 Range（206/416），覆盖首帧、拖动与续播。
 */
const path = require('path');
const fs = require('fs');

const { resolvePlayback } = require('./playback-policy');
const {
  issueMediaCredential,
  verifyMediaCredential,
  MEDIA_CREDENTIAL_TTL_MS,
} = require('./playback-policy');

const UPLOADS_ROOT = path.resolve(__dirname, '..', 'uploads');
const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.ts']);
const AUDIO_EXTENSIONS = new Set(['.m3u8']); // HLS 清单本身不含媒体帧，按私有管控但允许经凭证读取

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeOrigin(value) {
  try {
    const url = new URL(String(value));
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

// 仅接受应用自身的 /uploads 相对地址（或裸相对路径），返回规范化的 rel；否则 null。
// L68：绝对 http(s) 地址只有来源与部署配置的 UPLOAD_BASE 完全一致才视为本地上传，
// 其余一律按外部源站处理（交由 L49 的对象存储/CDN 治理）。
function parseUploadsPath(urlOrPath, { uploadBase = process.env.UPLOAD_BASE || '' } = {}) {
  if (typeof urlOrPath !== 'string' || !urlOrPath) return null;
  let raw = urlOrPath.trim().split('?')[0].split('#')[0];
  if (/^https?:\/\//i.test(raw)) {
    const trusted = normalizeOrigin(uploadBase);
    let url;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    if (!trusted || `${url.protocol}//${url.host}` !== trusted) {
      return null;
    }
    raw = url.pathname;
  }
  if (!raw.startsWith('/')) raw = `/${raw}`;
  if (raw === '/uploads') return '';
  if (!raw.startsWith('/uploads/')) return null;
  const rel = decodeURIComponent(raw.slice('/uploads/'.length));
  return rel;
}

// 解析为绝对路径并确保位于 uploads 内（防 .. 与盘符）
function resolveUploadsFile(rel) {
  const abs = path.resolve(UPLOADS_ROOT, String(rel || '').replace(/\\/g, '/'));
  if (abs !== UPLOADS_ROOT && !abs.startsWith(UPLOADS_ROOT + path.sep)) return null;
  return abs;
}

function isVideoPath(rel) {
  const ext = path.extname(String(rel || '').toLowerCase());
  return VIDEO_EXTENSIONS.has(ext) || AUDIO_EXTENSIONS.has(ext);
}

// ---- 数据库侧授权：把存储路径映射回视频与剧集，套用 L20 统一播放策略 ----
// L86：档位目录名由 encodeURIComponent(videoId) 生成（如 sv%3A...），
// 而请求路径经 parseUploadsPath 解码后变成 sv:...。比较前统一解码，避免同一路径
// 因编码形态不同而漏配；仅用于等值判断，不参与磁盘拼接。
function normalizeUrlForCompare(url) {
  let raw = String(url || '').trim();
  if (raw.startsWith('/uploads/')) raw = raw.slice('/uploads/'.length);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function findVideoByStoragePath(models, storagePath) {
  const { ShortVideo } = models;
  const candidates = [storagePath];
  if (storagePath.startsWith('/uploads/')) candidates.push(storagePath);
  else candidates.push(`/uploads/${storagePath}`);
  const video = await ShortVideo.findOne({ videoUrl: { $in: candidates } }).lean();
  if (video) return video;
  // L86：/uploads/transcoded/<videoId 编码>/<档位>.mp4 分档地址 → 按成功任务回查归属短剧
  const renditionVideo = await findVideoForTranscodedRel(models, storagePath);
  if (renditionVideo) return renditionVideo;
  // 兼容 assetUrl 绝对化存储的历史数据（仅当以 /uploads/ 结尾匹配）
  const suffix = `/uploads/${String(storagePath).replace(/^\/+/, '')}`;
  return ShortVideo.findOne({ videoUrl: { $regex: `${escapeRegExp(suffix)}$` } }).lean();
}

/**
 * L86：把已转码档位路径映射回归属视频。
 * L102：改为按 videoId 精确查询（唯一索引），不再全表扫描成功任务——
 * 501 条以上成功任务时目标也必须命中。只认当前发布档位
 * （publishedOutputs，缺失时兼容旧数据的 outputs），且仅对 sv: 前缀任务放行。
 */
async function findVideoForTranscodedRel(models, storagePath) {
  const match = /^transcoded\/([^/]+)\/([^/]+)$/.exec(String(storagePath || ''));
  if (!match) return null;
  const segment = match[1];
  const fileName = match[2];
  let decodedSegment = segment;
  try {
    decodedSegment = decodeURIComponent(segment);
  } catch {
    /* 保留原值 */
  }
  if (!String(decodedSegment).startsWith('sv:')) return null;
  const expectedUrl = normalizeUrlForCompare(`/uploads/transcoded/${segment}/${fileName}`);
  const job = await models.TranscodeJob.findOne({ videoId: String(decodedSegment) }).lean();
  if (!job) return null;
  const published = Array.isArray(job.publishedOutputs) && job.publishedOutputs.length
    ? job.publishedOutputs
    : job.outputs || [];
  const hit = published.some(
    (output) => normalizeUrlForCompare(output?.url) === expectedUrl,
  );
  if (!hit) return null;
  return models.ShortVideo.findById(String(decodedSegment).slice(3)).lean();
}

// L86：请求侧 rel 已被 parseUploadsPath 解码（sv:...），磁盘目录名保留
// encodeURIComponent 结果（sv%3A...）。仅对 transcoded 首段还原编码后再落盘查找。
function storageRelFromRequested(rel) {
  const match = /^transcoded\/([^/]+)\/([^/]+)$/.exec(String(rel || ''));
  if (!match) return String(rel || '');
  return `transcoded/${encodeURIComponent(match[1])}/${match[2]}`;
}

/** L102：该视频当前发布的有效档位地址（用于流凭证作用域校验）。 */
async function authorizedRenditionUrls(models, video) {
  // 换源重排期间发布指针保持旧版，切换后指向新版；精确按 videoId 查询
  const job = await models.TranscodeJob.findOne({ videoId: `sv:${video._id}` }).lean();
  const list = Array.isArray(job?.publishedOutputs) && job.publishedOutputs.length
    ? job.publishedOutputs
    : job?.outputs || [];
  return list.map((output) => String(output?.url || '')).filter(Boolean);
}

async function loadPolicyContext(models, { user = null, video }) {
  const { MovieSeries, Setting, UnlockHistory } = models;
  const series = video?.movieSeries?._id
    ? await MovieSeries.findById(video.movieSeries._id).lean()
    : null;
  const setting = await Setting.findOne({}).sort({ _id: 1 }).lean();
  let unlockedVideoIds = [];
  if (user?.id || user?._id) {
    const rows = await UnlockHistory.find({
      user: user.id || user._id,
      shortVideo: { $ne: null },
    })
      .select('shortVideo')
      .lean();
    unlockedVideoIds = rows.map((r) => String(r.shortVideo)).filter(Boolean);
  }
  return { series, setting, unlockedVideoIds };
}

/**
 * 对存储路径做播放授权。
 * 返回 { allowed, status, reason, video, series, policy }
 */
async function authorizeStoredMedia(models, { storagePath, user = null, region = null }) {
  const rel = parseUploadsPath(storagePath);
  if (rel == null) {
    // 非 /uploads 地址不受本服务约束（外部 CDN 由 L49 治理）
    return { allowed: true, reason: 'external-or-unmanaged' };
  }
  if (!isVideoPath(rel)) {
    return { allowed: true, reason: 'public-media' };
  }
  const video = await findVideoByStoragePath(models, rel);
  if (!video) {
    return { allowed: false, status: 'not_found', reason: 'video-not-registered' };
  }
  const { series, setting, unlockedVideoIds } = await loadPolicyContext(models, { user, video });
  const policy = resolvePlayback({
    user,
    series,
    video,
    setting,
    unlockedVideoIds,
    region,
  });
  return { allowed: !!policy.canWatch, status: policy.status, reason: policy.reason, video, series, policy };
}

// ---- Range 解析（RFC 7233 子集） ----
function parseRange(header, size) {
  if (!header || !Number.isFinite(size) || size <= 0) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === '' && m[2] === '')) return { invalid: true };
  let start;
  let end;
  if (m[1] === '') {
    const suffix = parseInt(m[2], 10);
    if (!(suffix > 0)) return { invalid: true };
    start = Math.max(size - suffix, 0);
    end = size - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] === '' ? size - 1 : parseInt(m[2], 10);
    if (start >= size || start < 0 || end < start) return { invalid: true };
    end = Math.min(end, size - 1);
  }
  return { start, end, total: size };
}

const MIME_BY_EXT = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.ts': 'video/mp2t',
  '.m3u8': 'application/vnd.apple.mpegurl',
};

// 按 Range 发送文件：无 Range → 200；合法范围 → 206 + Content-Range；非法 → 416
function sendFileWithRange(req, res, filePath, { downloadName = '' } = {}) {
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_BY_EXT[ext] || 'application/octet-stream';
  res.setHeader('Content-Type', mime);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('ETag', `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`);
  if (downloadName) res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);

  const range = parseRange(req.headers.range, stat.size);
  if (range && range.invalid) {
    res.setHeader('Content-Range', `bytes */${stat.size}`);
    return res.status(416).end();
  }
  if (req.method === 'HEAD') return res.end();
  if (!range) {
    res.status(200);
    return fs.createReadStream(filePath).pipe(res);
  }
  res.status(206);
  res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${range.total}`);
  res.setHeader('Content-Length', range.end - range.start + 1);
  return fs.createReadStream(filePath, { start: range.start, end: range.end }).pipe(res);
}

module.exports = {
  UPLOADS_ROOT,
  normalizeUrlForCompare,
  storageRelFromRequested,
  VIDEO_EXTENSIONS,
  parseUploadsPath,
  resolveUploadsFile,
  isVideoPath,
  authorizeStoredMedia,
  findVideoByStoragePath,
  findVideoForTranscodedRel,
  authorizedRenditionUrls,
  loadPolicyContext,
  parseRange,
  sendFileWithRange,
  issueMediaCredential,
  verifyMediaCredential,
  MEDIA_CREDENTIAL_TTL_MS,
};
