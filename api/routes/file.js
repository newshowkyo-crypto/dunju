const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { adminAuth } = require('../middlewares/auth');
const { VIDEO_EXTENSIONS } = require('../services/media-storage');

const router = express.Router();
router.use(adminAuth);

const UPLOADS_ROOT = path.resolve(__dirname, '..', 'uploads');
// L21：配额可由环境覆盖（测试用小配额验证超限分支；生产默认 1GB / 单请求 10 个）
const MAX_FILE_SIZE = Number(process.env.UPLOAD_MAX_FILE_SIZE || 1024 * 1024 * 1024);
const MAX_FILES = Number(process.env.UPLOAD_MAX_FILES || 10);

// L21：扩展名 → 允许的实际内容类别（上传后按 magic bytes/文本特征复核）
const EXT_CONTENT = {
  '.jpg': ['jpeg'],
  '.jpeg': ['jpeg'],
  '.png': ['png'],
  '.gif': ['gif'],
  '.webp': ['webp'],
  '.avif': ['avif'],
  '.bmp': ['bmp'],
  '.mp4': ['mp4'],
  '.m4v': ['mp4'],
  '.mov': ['mp4'],
  '.mkv': ['mkv'],
  '.webm': ['mkv'],
  '.ts': ['ts'],
  '.m3u8': ['m3u8'],
  '.vtt': ['vtt'],
  '.srt': ['srt'],
};
const ALLOWED_EXTENSIONS = new Set(Object.keys(EXT_CONTENT));
// L21：公共海报与字幕可匿名读取；视频为私人媒体（私有分发在 L22 收口）
const PUBLIC_MEDIA_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.bmp', '.vtt', '.srt',
]);

const ensureDir = (dir) => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
};

// L21：目录白名单化——只允许 uploads 下的相对路径，过滤 .. / . / 空段
function safeFolderParts(folderStructure) {
  // 先去掉盘符（C:\.. / C:/..），避免 Windows 下 path.join 的盘符相对解析
  return String(folderStructure || 'LumeDrama/admin/ui')
    .replace(/\\/g, '/')
    .replace(/^[a-zA-Z]:/, '')
    .split('/')
    .filter((p) => p && p !== '.' && p !== '..');
}

function mediaVisibility(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return PUBLIC_MEDIA_EXTENSIONS.has(ext) ? 'public' : 'private';
}

// ---- 内容嗅探（真实内容优先于客户端声明） ----
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function sniffContent(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const b = buf.subarray(0, n);
    if (n === 0) return 'empty';

    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
    if (b.length >= 8 && b.subarray(0, 8).equals(PNG_SIG)) return 'png';
    if (b.length >= 6) {
      const head = b.subarray(0, 6).toString('latin1');
      if (head === 'GIF87a' || head === 'GIF89a') return 'gif';
    }
    if (
      b.length >= 12 &&
      b.subarray(0, 4).toString('latin1') === 'RIFF' &&
      b.subarray(8, 12).toString('latin1') === 'WEBP'
    ) {
      return 'webp';
    }
    if (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
    if (
      b.length >= 4 &&
      b[0] === 0x1a &&
      b[1] === 0x45 &&
      b[2] === 0xdf &&
      b[3] === 0xa3
    ) {
      return 'mkv'; // WebM 同为 EBML 头
    }
    if (b.length >= 12 && b.subarray(4, 8).toString('latin1') === 'ftyp') {
      const brand = b.subarray(8, 12).toString('latin1');
      return brand === 'avif' || brand === 'avis' ? 'avif' : 'mp4';
    }

    const text = b.toString('utf8').replace(/^﻿/, '').trimStart();
    if (text.startsWith('#EXTM3U')) return 'm3u8';
    if (text.startsWith('WEBVTT')) return 'vtt';
    if (/^\d+\s*\r?\n\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->/m.test(text)) return 'srt';
    if (/<html|<!doctype|<script/i.test(text)) return 'html';

    // MPEG-TS：同步字节 0x47；样本足够长时要求 188 字节处再确认一次
    if (b[0] === 0x47 && (b.length < 189 || b[188] === 0x47)) return 'ts';
    return 'other';
  } catch {
    return 'unreadable';
  } finally {
    if (fd != null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

function contentMatchesExtension(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  const allowedKinds = EXT_CONTENT[ext];
  if (!allowedKinds) return { ok: false, reason: 'unsupported-extension' };
  return { ok: true, ext, allowedKinds };
}

// ---- multer：先写入本次请求专属临时目录，校验通过后再落入最终目录 ----
function makeTempDir(req) {
  if (req.__uploadTmpDir) return req.__uploadTmpDir;
  const dir = path.join(
    UPLOADS_ROOT,
    `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );
  ensureDir(dir);
  req.__uploadTmpDir = dir;
  return dir;
}

function cleanupTemp(req) {
  if (req.__uploadTmpDir) {
    fs.rmSync(req.__uploadTmpDir, { recursive: true, force: true });
    req.__uploadTmpDir = null;
  }
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, makeTempDir(req)),
  filename: (req, file, cb) => {
    const keyName = req.body?.keyName || req.query.keyName;
    let base = '';
    if (keyName) base = path.basename(String(keyName));
    let ext = path.extname(base).toLowerCase();
    if (!ext) ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return cb(
        new Error(
          'Unsupported file type: ' +
            (ext || '(no extension)') +
            '. Allowed: ' +
            [...ALLOWED_EXTENSIONS].join(', ')
        )
      );
    }
    if (!base) {
      base = (file.fieldname || 'file') + '-' + Date.now() + '-' + Math.round(Math.random() * 1e9);
    }
    // 临时名仅用于落盘中转；最终文件名在内容校验通过后生成（含唯一化）
    return cb(null, base + (path.extname(base).toLowerCase() === ext ? '' : ext));
  },
});

const uploadAny = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE, files: MAX_FILES },
}).any();

const uploadHandler = (req, res, next) => {
  uploadAny(req, res, (err) => {
    if (err) {
      cleanupTemp(req);
      const code =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'file_too_large'
          : err.code === 'LIMIT_FILE_COUNT'
            ? 'too_many_files'
            : 'upload_failed';
      return res.status(400).json({ status: false, code, message: err.message || 'Upload failed' });
    }
    next();
  });
};

// 校验内容并把文件迁入调用方指定的最终目录（同名加序号，绝不静默覆盖）
function commitUploads(req, folderStructure) {
  const parts = safeFolderParts(folderStructure);
  const finalDir = path.join(UPLOADS_ROOT, ...parts);
  ensureDir(finalDir);
  const committed = [];
  for (const file of req.files || []) {
    const { ok, ext, allowedKinds, reason } = contentMatchesExtension(file.originalname || file.filename);
    if (!ok) {
      cleanupTemp(req);
      const err = new Error(`Invalid file content: ${reason}`);
      err.code = 'invalid_content';
      throw err;
    }
    const kind = sniffContent(file.path);
    if (!allowedKinds.includes(kind)) {
      cleanupTemp(req);
      const err = new Error(
        `Invalid file content: detected ${kind} but .${ext.slice(1)} requires ${allowedKinds.join('/')}`
      );
      err.code = 'invalid_content';
      throw err;
    }
    const original = path.basename(file.filename || file.originalname || 'file');
    const extOfOriginal = path.extname(original).toLowerCase() || ext;
    const stem = original.replace(/\.[^.]+$/, '') || 'file';
    let name = `${stem}${extOfOriginal}`;
    let target = path.join(finalDir, name);
    let seq = 1;
    while (fs.existsSync(target)) {
      name = `${stem}-${seq}${extOfOriginal}`;
      target = path.join(finalDir, name);
      seq += 1;
    }
    fs.renameSync(file.path, target);
    committed.push({
      url: `/uploads/${[...parts, name].join('/')}`,
      filename: name,
      visibility: mediaVisibility(name),
    });
  }
  cleanupTemp(req);
  return committed;
}

function uploadError(res, err) {
  if (err?.code === 'invalid_content') {
    return res.status(400).json({ status: false, code: 'invalid_content', message: err.message });
  }
  return res.status(500).json({ status: false, message: err.message });
}

// L85/L101：视频类上传完成后进入转码队列（幂等 + 来源版本）；图片/字幕不入队。
// 与私有媒体判定共用同一扩展名口径（含 M4V），避免接收层接受却入队层漏掉。
const VIDEO_UPLOAD_EXTENSIONS = new Set([...VIDEO_EXTENSIONS].filter((ext) => ext !== '.m3u8'));

async function queueMediaTranscode(committedItems) {
  const worker = require('../workers/transcode');
  const results = [];
  for (const item of committedItems || []) {
    const ext = path.extname(String(item.filename || '')).toLowerCase();
    if (!VIDEO_UPLOAD_EXTENSIONS.has(ext)) continue;
    const rel = String(item.url || '').replace(/^\/uploads\//, '');
    const abs = path.join(UPLOADS_ROOT, ...rel.split('/'));
    let sourceVersion = item.url;
    try {
      const stat = fs.statSync(abs);
      sourceVersion = `${stat.size}:${stat.mtimeMs}`;
    } catch {
      /* 文件不可读时退回 URL 作为来源标识 */
    }
    let enqueued;
    try {
      enqueued = await worker.enqueueTranscode({
        videoId: `media:${item.url}`,
        inputKey: item.url,
        sourceVersion,
      });
    } catch (err) {
      // L101：队列不可写不得把已落盘上传变 500；失败可见，由 ops 恢复入口重试。
      results.push({ videoId: null, status: 'failed', error: String(err?.message || err) });
      continue;
    }
    results.push({ videoId: enqueued.job.videoId, status: enqueued.job.status, duplicate: enqueued.duplicate === true });
  }
  return results;
}

// 单文件（原版合约：FormData {folderStructure, keyName, content} → {status,url}）
router.post('/upload-file', uploadHandler, async (req, res) => {
  try {
    const files = req.files || [];
    if (files.length === 0) return res.json({ status: false, message: 'No file uploaded' });
    const folder = String(req.body?.folderStructure || req.query.folderStructure || 'LumeDrama/admin/ui');
    const [committed] = commitUploads(req, folder);
    // 剧集编辑器在保存后按 sv:<id> 统一排队，避免上传和绑定分别生成相同档位。
    const queued = req.body?.purpose === 'episode-source' ? [] : await queueMediaTranscode([committed]);
    res.json({
      status: true,
      message: 'File uploaded',
      url: committed.url,
      data: {
        url: committed.url,
        filename: committed.filename,
        visibility: committed.visibility,
        transcode: queued[0] || null,
      },
    });
  } catch (err) {
    uploadError(res, err);
  }
});

// 多文件
router.post('/upload_multiple_files', uploadHandler, async (req, res) => {
  try {
    const files = req.files || [];
    if (files.length === 0) return res.json({ status: false, message: 'No files uploaded' });
    const folder = String(req.body?.folderStructure || req.query.folderStructure || 'LumeDrama/admin/ui');
    const committed = commitUploads(req, folder);
    const queued = await queueMediaTranscode(committed);
    res.json({
      status: true,
      message: 'Files uploaded',
      urls: committed.map((c) => c.url),
      data: {
        urls: committed.map((c) => c.url),
        visibilities: committed.map((c) => c.visibility),
        transcodeJobs: queued,
      },
    });
  } catch (err) {
    uploadError(res, err);
  }
});

module.exports = router;
