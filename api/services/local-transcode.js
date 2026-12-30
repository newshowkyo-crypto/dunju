'use strict';

/**
 * L86 本地隔离存储的受控 FFmpeg/FFprobe 装配与产物检查。
 *
 * 边界（与 L49 云接线分离）：
 * - 本模块只做「本机磁盘」通道：输入来自 uploads 上传目录，产物写入
 *   uploads/transcoded/<videoId>/<档位>.mp4，URL 仍是 /uploads 相对地址，
 *   因此继续受 L22 私有媒体授权与凭证流约束（分档路径映射见 media-storage）。
 * - 不安装、不探测任何云厂商 SDK；对象存储/CDN 正式接线留给 L49。
 * - 命令执行受控：显式二进制路径 + 超时 + windowsHide + 失败带尾日志；
 *   产物必须经 ffprobe 校验（视频流、高度、时长）才允许发布，绝不伪造。
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const UPLOADS_ROOT = path.resolve(__dirname, '..', 'uploads');
const TRANSCODE_ROOT = path.join(UPLOADS_ROOT, 'transcoded');
const STAGING_DIR_NAME = '.staging';
const ARCHIVE_DIR_NAME = '.archive';
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_ARCHIVE_RETAIN_MS = 7 * 24 * 60 * 60 * 1000;

const COMMON_PATHS = [
  '/usr/bin',
  '/usr/local/bin',
  '/opt/homebrew/bin',
  '/opt/local/bin',
];

/** videoId → 目录段：整体百分号编码，杜绝 .. 与分隔符注入。 */
function encodeVideoIdSegment(videoId) {
  return encodeURIComponent(String(videoId || '')).slice(0, 200);
}

/** 暂存目录：发布前产物先写入这里，全部 ffprobe 通过后才原子改名发布。 */
function stagingDirFor(videoId, stageKey) {
  const safeKey = String(stageKey || '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 80);
  if (!safeKey) throw new Error('缺少暂存标识');
  return path.join(TRANSCODE_ROOT, STAGING_DIR_NAME, encodeVideoIdSegment(videoId), safeKey);
}

function archiveDirFor(videoId) {
  return path.join(TRANSCODE_ROOT, ARCHIVE_DIR_NAME, encodeVideoIdSegment(videoId));
}

function archiveRetentionMs(env = process.env) {
  const raw = Number(env.TRANSCODE_ARCHIVE_RETAIN_MS);
  if (Number.isFinite(raw) && raw >= 0) return raw;
  return DEFAULT_ARCHIVE_RETAIN_MS;
}

/** 解析分档文件的绝对路径（仅在 transcoded 根内，防越界）。 */
function resolveTranscodedFile(videoId, fileName) {
  const safeName = String(fileName || '').replace(/[\\/]/g, '_');
  if (!safeName || safeName === '.' || safeName === '..') return null;
  const abs = path.resolve(TRANSCODE_ROOT, encodeVideoIdSegment(videoId), safeName);
  const prefix = path.join(TRANSCODE_ROOT, encodeVideoIdSegment(videoId)) + path.sep;
  if (!abs.startsWith(prefix)) return null;
  return abs;
}

function exists(file) {
  try {
    return fs.existsSync(file);
  } catch {
    return false;
  }
}

/** 二进制解析：显式 env 优先，其次 PATH 只读探测（which/where）。 */
function resolveBinary(envValue, name) {
  const explicit = String(envValue || '').trim();
  if (explicit) return exists(explicit) ? explicit : '';
  if (exists(name)) return name; // 相对/裸名交给 spawn 的 PATH 解析前先自检常见位置
  const finder = process.platform === 'win32' ? 'where' : 'which';
  try {
    const res = spawnSync(finder, [name], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    const first = String(res.stdout || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    return first && exists(first) ? first : '';
  } catch {
    return '';
  }
}

function resolveFfmpegBin(env = process.env) {
  return resolveBinary(env.FFMPEG_BIN, 'ffmpeg');
}

function resolveFfprobeBin(env = process.env) {
  return resolveBinary(env.FFPROBE_BIN, 'ffprobe');
}

/** 受控执行外部命令：超时、隐藏窗口、失败带尾部日志（供脱敏排查）。 */
function runCommand(bin, args, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, { windowsHide: true });
    } catch (err) {
      reject(new Error(`无法执行 ${bin}: ${err.message}`));
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        /* 忽略清理异常 */
      }
      reject(new Error(`命令超时(${timeoutMs}ms): ${path.basename(bin)}`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`无法执行 ${bin}: ${err.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(new Error(`${path.basename(bin)} 退出码 ${code}: ${String(stderr).slice(-500).trim()}`));
    });
  });
}

/** ffprobe 产物检查：必须含视频流、宽高有效、时长为正，返回度量供发布核对。 */
async function probeFile(filePath, { ffprobeBin }) {
  const { stdout } = await runCommand(
    ffprobeBin,
    ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', filePath],
    { timeoutMs: 30_000 }
  );
  let info;
  try {
    info = JSON.parse(stdout);
  } catch {
    throw new Error('ffprobe 输出无法解析');
  }
  const video = (info.streams || []).find((stream) => stream.codec_type === 'video');
  if (!video) throw new Error('产物缺少视频流');
  const width = Number(video.width);
  const height = Number(video.height);
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new Error('产物分辨率无效');
  }
  const duration = Number(info.format && info.format.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error('产物时长无效');
  }
  return { width, height, duration, codec: String(video.codec_name || '') };
}

/** 单档转码命令装配（H.264 baseline + AAC，movflags +faststart 便于 progressive 播放）。 */
function buildRenditionArgs({ inputPath, outputPath, rendition }) {
  return [
    '-hide_banner',
    '-y',
    '-i',
    inputPath,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-vf',
    `scale=-2:${rendition.height}`,
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-profile:v',
    'baseline',
    '-level',
    '3.0',
    '-b:v',
    `${rendition.videoBitrateKbps}k`,
    '-maxrate',
    `${Math.round(rendition.videoBitrateKbps * 1.2)}k`,
    '-bufsize',
    `${rendition.videoBitrateKbps * 2}k`,
    '-c:a',
    'aac',
    '-b:a',
    `${rendition.audioBitrateKbps}k`,
    '-movflags',
    '+faststart',
    outputPath,
  ];
}

/**
 * 将本地输入转为多档产物。
 *
 * L102：默认先写入暂存目录（stage=true），全部 ffprobe 通过后再由
 * commitRenditions 原子改名发布；已发布文件在提交前不得被删除或改动，
 * 失败/重试不会破坏当前线上版本。stagingKey 建议携带来源版本与租约标识。
 *
 * @returns {Promise<Array<{name,height,url,bitrateKbps}>>}
 */
async function transcodeToRenditions({
  inputPath,
  videoId,
  renditions,
  ffmpegBin,
  ffprobeBin,
  stage = false,
  stageKey = '',
}) {
  if (!inputPath || !exists(inputPath)) throw new Error(`转码输入不存在: ${inputPath || '(空)'}`);
  if (!ffmpegBin) throw new Error('ffmpeg 二进制不可用');
  if (!ffprobeBin) throw new Error('ffprobe 二进制不可用');
  const list = Array.isArray(renditions) ? renditions : [];
  if (!list.length) throw new Error('未配置转码档位');

  const segment = encodeVideoIdSegment(videoId);
  const publishedDir = path.join(TRANSCODE_ROOT, segment);
  const dir = stage ? stagingDirFor(videoId, stageKey) : publishedDir;
  // 暂存目录每次重建，避免上次残留；绝不清理已发布目录（旧版仍可播）
  await fs.promises.rm(dir, { recursive: true, force: true });
  await fs.promises.mkdir(dir, { recursive: true });

  const outputs = [];
  for (const rendition of list) {
    const fileName = `${rendition.name}.mp4`;
    const outputPath = path.join(dir, fileName);
    await runCommand(ffmpegBin, buildRenditionArgs({ inputPath, outputPath, rendition }), {
      timeoutMs: DEFAULT_TIMEOUT_MS,
    });
    const probe = await probeFile(outputPath, { ffprobeBin });
    if (probe.height !== Number(rendition.height)) {
      throw new Error(`档位 ${rendition.name} 高度不符：期望 ${rendition.height}，实际 ${probe.height}`);
    }
    outputs.push({
      name: rendition.name,
      height: Number(rendition.height),
      url: `/uploads/transcoded/${segment}/${fileName}`,
      bitrateKbps: Number(rendition.videoBitrateKbps) || 0,
    });
  }
  return outputs;
}

/** 发布提交：把暂存产物逐档原子改名到正式地址。调用前必须完成验证与租约校验。 */
async function commitRenditions({ videoId, stageKey, outputs, previousOutputs = [], canPublish }) {
  const stageDir = stagingDirFor(videoId, stageKey);
  const list = Array.isArray(outputs) ? outputs : [];
  if (!list.length) throw new Error('没有可发布的产物');
  const files = list.map((item) => {
    const fileName = `${String(item.name || '')}.mp4`;
    const staged = path.join(stageDir, fileName);
    if (!exists(staged)) throw new Error(`暂存产物缺失: ${fileName}`);
    const finalPath = resolveTranscodedFile(videoId, fileName);
    if (!finalPath) throw new Error(`产物文件名非法: ${fileName}`);
    return { fileName, staged, finalPath };
  });
  await fs.promises.mkdir(path.dirname(files[0].finalPath), { recursive: true });
  const archive = await archivePublishedRenditions(videoId, [...previousOutputs, ...list]);
  const replaced = [];
  try {
    // 归档大文件期间可能重新入队，切换前确认本轮仍有发布权。
    if (archive && canPublish && !(await canPublish())) {
      await fs.promises.rm(archive, { recursive: true, force: true });
      return null;
    }
    for (const file of files) {
      await fs.promises.rename(file.staged, file.finalPath);
      replaced.push(file);
    }
  } catch (error) {
    // 未替换的档位仍在原路径。中途失败时，仅回退本次已切换的文件。
    for (const file of replaced.reverse()) {
      const backup = archive && path.join(archive, file.fileName);
      if (backup && exists(backup)) await fs.promises.rename(backup, file.finalPath);
      else await fs.promises.unlink(file.finalPath);
    }
    if (archive) await fs.promises.rm(archive, { recursive: true, force: true });
    throw error;
  }
  await cleanupStagedRenditions(videoId, stageKey);
  // 逐级清理空父目录，避免 .staging 根残留
  let cursor = path.dirname(stageDir);
  const stagingRoot = path.join(TRANSCODE_ROOT, STAGING_DIR_NAME);
  while (cursor.startsWith(stagingRoot) && cursor !== stagingRoot) {
    try {
      await fs.promises.rmdir(cursor);
    } catch {
      break;
    }
    cursor = path.dirname(cursor);
  }
  await fs.promises.rmdir(stagingRoot).catch(() => {});
  return list.map((item) => ({
    name: String(item.name || ''),
    height: Number(item.height) || 0,
    url: String(item.url || ''),
    bitrateKbps: Number(item.bitrateKbps) || 0,
  }));
}

/** 清理暂存目录（失败/迟到写回时不得留残余）。 */
async function cleanupStagedRenditions(videoId, stageKey) {
  if (!videoId || !stageKey) return;
  await fs.promises.rm(stagingDirFor(videoId, stageKey), { recursive: true, force: true }).catch(() => {});
}

/**
 * 切换前把当前发布档归档留存，供追溯与保留期内回滚；归档不影响新产物发布。
 * 返回归档目录（无文件可归档时为 null）。
 */
async function archivePublishedRenditions(videoId, outputs, { retainMs } = {}) {
  const list = (Array.isArray(outputs) ? outputs : []).filter((o) => o && o.url);
  const files = new Map();
  for (const item of list) {
    const fileName = path.basename(String(item.url));
    const src = resolveTranscodedFile(videoId, fileName);
    if (src && exists(src)) files.set(fileName, src);
  }
  if (!files.size) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const root = archiveDirFor(videoId);
  await fs.promises.mkdir(root, { recursive: true });
  const dest = await fs.promises.mkdtemp(path.join(root, stamp + '-'));
  try {
    for (const [fileName, src] of files) {
      // 在播文件保持可读，文件系统支持时采用写时复制。
      await fs.promises.copyFile(src, path.join(dest, fileName), fs.constants.COPYFILE_FICLONE);
    }
    const archivedAt = new Date();
    const retainUntil = new Date(archivedAt.getTime() + (retainMs ?? archiveRetentionMs()));
    await fs.promises.writeFile(
      path.join(dest, '.retain-until'),
      JSON.stringify({ archivedAt: archivedAt.toISOString(), retainUntil: retainUntil.toISOString() }),
      'utf8'
    );
    return dest;
  } catch (error) {
    await fs.promises.rm(dest, { recursive: true, force: true });
    throw error;
  }
}

/** 回收超过保留期的归档目录，返回回收数量。 */
async function purgeArchivedRenditions({ videoId, retainMs, now = Date.now() } = {}) {
  const segment = videoId === undefined ? null : encodeVideoIdSegment(videoId);
  if (!exists(TRANSCODE_ROOT)) return 0;
  const archiveRoot = path.join(TRANSCODE_ROOT, ARCHIVE_DIR_NAME);
  if (!exists(archiveRoot)) return 0;
  let purged = 0;
  for (const segmentEntry of await fs.promises.readdir(archiveRoot, { withFileTypes: true })) {
    if (!segmentEntry.isDirectory() || (segment !== null && segmentEntry.name !== segment)) continue;
    const segmentDir = path.join(archiveRoot, segmentEntry.name);
    for (const stampEntry of await fs.promises.readdir(segmentDir, { withFileTypes: true })) {
      if (!stampEntry.isDirectory()) continue;
      const stampDir = path.join(segmentDir, stampEntry.name);
      const marker = path.join(stampDir, '.retain-until');
      let expiresAt;
      try {
        const raw = JSON.parse(fs.readFileSync(marker, 'utf8'));
        if (retainMs != null && raw?.archivedAt) {
          expiresAt = Date.parse(raw.archivedAt) + Number(retainMs);
        } else {
          // 当前标记已写入绝对到期时间，旧版则直接保存日期字符串。
          expiresAt = Date.parse(typeof raw === 'string' ? raw : raw?.retainUntil);
        }
      } catch {
        continue;
      }
      if (Number.isFinite(expiresAt) && now >= expiresAt) {
        await fs.promises.rm(stampDir, { recursive: true, force: true });
        purged += 1;
      }
    }
    await fs.promises.rmdir(segmentDir).catch(() => {});
  }
  await fs.promises.rmdir(archiveRoot).catch(() => {});
  return purged;
}

module.exports = {
  UPLOADS_ROOT,
  TRANSCODE_ROOT,
  STAGING_DIR_NAME,
  ARCHIVE_DIR_NAME,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_ARCHIVE_RETAIN_MS,
  COMMON_PATHS,
  encodeVideoIdSegment,
  resolveTranscodedFile,
  stagingDirFor,
  archiveDirFor,
  archiveRetentionMs,
  resolveFfmpegBin,
  resolveFfprobeBin,
  runCommand,
  probeFile,
  transcodeToRenditions,
  commitRenditions,
  cleanupStagedRenditions,
  archivePublishedRenditions,
  purgeArchivedRenditions,
};
