const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

// 确保上传目录存在
const ensureDir = (dir) => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
};

// 安全化目录：只允许 uploads 下的相对路径，禁止 ..
function safeFolder(folderStructure) {
  const raw = String(folderStructure || 'LumeDrama/admin/ui').replace(/\\/g, '/');
  const parts = raw.split('/').filter((p) => p && p !== '.' && p !== '..');
  return path.join(__dirname, '..', 'uploads', ...parts);
}

// [QC 加固] 原版 multer 无类型/大小限制（.multer({storage}).any()），
// 任何文件（含 .html/.js/.svg）都能写入 uploads 并被同源直接访问 → 存储型 XSS。
// 复刻版限定白名单：仅图片 / 视频 / 字幕；同时限制单文件 1GB [推测]。
const ALLOWED_EXTENSIONS = [
  // 图片
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.bmp',
  // 视频
  '.mp4', '.webm', '.mov', '.m4v', '.mkv', '.ts', '.m3u8',
  // 字幕
  '.vtt', '.srt',
];

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = safeFolder(req.body?.folderStructure || req.query.folderStructure);
    ensureDir(dir);
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    // 原版用 keyName 作为存储名；缺省时按字段名+时间戳生成
    const keyName = req.body?.keyName || req.query.keyName;
    let stored;
    if (keyName) {
      const ext = path.extname(file.originalname || '') || path.extname(keyName) || '';
      const safeName = path.basename(String(keyName));
      // 若 keyName 自带扩展名则原样使用，否则补原始扩展名
      stored = safeName.includes('.') ? safeName : safeName + ext;
    } else {
      const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
      const ext = path.extname(file.originalname || '');
      stored = (file.fieldname || 'file') + '-' + unique + ext;
    }
    const ext = path.extname(stored).toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      return cb(
        new Error(
          'Unsupported file type: ' +
            (ext || '(no extension)') +
            '. Allowed: ' +
            ALLOWED_EXTENSIONS.join(', ')
        )
      );
    }
    return cb(null, stored);
  },
});

const uploadAny = multer({
  storage,
  // [推测] 单文件上限 1GB，足以覆盖短剧视频，同时避免磁盘被打满
  limits: { fileSize: 1024 * 1024 * 1024 },
}).any();

// 把 multer 的限制报错（类型/大小）转成前端可读的 JSON，避免落到 Express 默认 HTML 错误页
const uploadHandler = (req, res, next) => {
  uploadAny(req, res, (err) => {
    if (err) {
      return res.status(400).json({ status: false, message: err.message || 'Upload failed' });
    }
    next();
  });
};

// 单文件（原版合约：FormData {folderStructure, keyName, content} → {status,url}）
router.post('/upload-file', uploadHandler, (req, res) => {
  try {
    const files = req.files || [];
    if (files.length === 0) return res.json({ status: false, message: 'No file uploaded' });
    const file = files[0];
    const folder = String(req.body?.folderStructure || req.query.folderStructure || 'LumeDrama/admin/ui')
      .replace(/\\/g, '/')
      .split('/')
      .filter((p) => p && p !== '.' && p !== '..')
      .join('/');
    const url = `/uploads/${folder}/${file.filename}`;
    res.json({ status: true, message: 'File uploaded', url, data: { url, filename: file.filename } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 多文件
router.post('/upload_multiple_files', uploadHandler, (req, res) => {
  try {
    const files = req.files || [];
    if (files.length === 0) return res.json({ status: false, message: 'No files uploaded' });
    const folder = String(req.body?.folderStructure || req.query.folderStructure || 'LumeDrama/admin/ui')
      .replace(/\\/g, '/')
      .split('/')
      .filter((p) => p && p !== '.' && p !== '..')
      .join('/');
    const urls = files.map((f) => `/uploads/${folder}/${f.filename}`);
    res.json({ status: true, message: 'Files uploaded', urls, data: { urls } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
