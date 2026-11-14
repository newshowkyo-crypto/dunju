require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const connectDB = require('./config/db');

const app = express();

// 连接数据库
connectDB();

// 中间件
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// 静态文件（素材）
// 线上实测（curl 逐项核对）：原版 /uploads 由 nginx 反向代理，
//   - 图片（如 .jpg）：客户端带 Accept-Encoding: gzip 时返回 `Content-Encoding: gzip`、
//     分块传输（无 Content-Length / Accept-Ranges）；带 identity 时返回 Content-Length + Accept-Ranges。
//   - 视频（.mp4）：不压缩，始终 Content-Length + Accept-Ranges: bytes。
// Chrome 对“长度已知”与“分块/流式”两种 JPEG 解码路径的舍入不同（±1~2/通道），
// 只有完全对齐响应分帧，截图才能与原版逐字节一致，故按类型与编码分别处理。
const fs = require('fs');
const zlib = require('zlib');
const uploadsRoot = path.join(__dirname, 'uploads');
const MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.bmp': 'image/bmp',
  '.mp4': 'video/mp4', '.m3u8': 'application/vnd.apple.mpegurl',
  '.vtt': 'text/vtt', '.srt': 'application/x-subrip',
  '.json': 'application/json', '.js': 'text/javascript',
};
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.svg', '.webp', '.ico', '.bmp']);
app.use('/uploads', (req, res, next) => {
  const rel = decodeURIComponent(req.path.replace(/^\/+/, ''));
  const file = path.join(uploadsRoot, rel);
  if (!file.startsWith(uploadsRoot)) return res.status(403).end();
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return next();
    const ext = path.extname(file).toLowerCase();
    res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=0');
    res.setHeader('ETag', `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`);
    res.setHeader('Last-Modified', st.mtime.toUTCString());
    if (req.method === 'HEAD') return res.end();
    if (IMAGE_EXT.has(ext)) {
      // 图片：对齐原版 nginx 的 gzip 行为
      const wantsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      res.setHeader('Vary', 'Accept-Encoding');
      if (wantsGzip) {
        res.setHeader('Content-Encoding', 'gzip');
        const gz = zlib.createGzip();
        gz.pipe(res);
        fs.createReadStream(file).pipe(gz);
        return;
      }
      res.setHeader('Content-Length', st.size);
      res.setHeader('Accept-Ranges', 'bytes');
      fs.createReadStream(file).pipe(res);
      return;
    }
    // 视频 / 字幕等：对齐原版的不压缩响应
    res.setHeader('Content-Length', st.size);
    res.setHeader('Accept-Ranges', 'bytes');
    fs.createReadStream(file).pipe(res);
  });
});

// 法务页面（对齐原版模块 5471：LEGAL_LINKS 回退地址指向 API 服务根路径）
app.get('/terms-of-service', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'terms-of-service.html'));
});
app.get('/privacy-policy', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'privacy-policy.html'));
});

// 后台路由
app.use('/api/admin/admin', require('./routes/admin'));
app.use('/api/admin/login', require('./routes/login'));
app.use('/api/admin/category', require('./routes/category'));
app.use('/api/admin/movieSeries', require('./routes/movieSeries'));
app.use('/api/admin/shortVideo', require('./routes/shortVideo'));
app.use('/api/admin/coinPlan', require('./routes/coinPlan'));
app.use('/api/admin/vipPlan', require('./routes/vipPlan'));
app.use('/api/admin/user', require('./routes/user'));
app.use('/api/admin/adRewardCoin', require('./routes/adReward'));
app.use('/api/admin/dailyRewardCoin', require('./routes/dailyReward'));
app.use('/api/admin/reportReason', require('./routes/reportReason'));
app.use('/api/admin/currency', require('./routes/currency'));
app.use('/api/admin/setting', require('./routes/setting'));
app.use('/api/admin/dashboard', require('./routes/dashboard'));
app.use('/api/admin/history', require('./routes/history'));
app.use('/api/admin/file', require('./routes/file'));
app.use('/api/admin/notification', require('./routes/notification'));
// 原版 banner 页面调用路径为 admin/banner/*（无 api/ 前缀），此处双挂载兼容
app.use('/api/admin/banner', require('./routes/banner'));
app.use('/banner', require('./routes/banner'));
app.use('/admin/banner', require('./routes/banner'));

// 前端用户路由
app.use('/api/client', require('./routes/client/index'));

// 健康检查
app.get('/api/health', (req, res) => {
  res.json({ status: true, message: 'LumeDrama API running', time: new Date() });
});

// 404
app.use((req, res) => {
  res.status(404).json({ status: false, message: 'Route not found' });
});

// 错误处理
app.use((err, req, res, next) => {
  console.error('[Error]', err.message);
  res.status(500).json({ status: false, message: err.message || 'Internal Server Error' });
});

const PORT = process.env.PORT || 81;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`[Server] LumeDrama API running on http://0.0.0.0:${PORT}`);
});
