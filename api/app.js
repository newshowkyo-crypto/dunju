/**
 * Express 应用入口（L03）：只装配中间件与路由，不监听端口、不连接数据库。
 * 供 server.js 启动与测试直接 require。
 */
const express = require('express');
const path = require('path');
const { checkDbReady } = require('./config/db');
const net = require('./config/net');
const netConfig = net.loadNetConfig();
const { createRateLimiter } = require('./middlewares/rate-limit');
const { createAdminAccessGate } = require('./middlewares/admin-access');
const { createErrorHandler } = require('./middlewares/errors');
const { createRequestForgeryGuard } = require('./middlewares/request-forgery');

const app = express();

// 边界集中配置（L09）：代理信任、CORS 白名单、请求体上限、速率限制、后台入口。
// G1：CORS 与代理信任改为“每次请求解析运行时投影”，凭证中心变更后热加载生效。
app.set('trust proxy', net.createRuntimeTrustProxy());
app.use(net.createRuntimeCorsMiddleware());
// L26 Stripe webhook：必须在 express.json 之前挂载，用原始报文验签
app.use('/api/webhook/stripe', express.raw({ type: 'application/json' }), require('./routes/paymentWebhook'));
app.use(express.json({ limit: netConfig.bodyLimit }));
app.use(express.urlencoded({ extended: true, limit: netConfig.bodyLimit }));

// 全局限流：默认 300 次/分钟；认证入口单独更严（默认 30 次/分钟）。
const globalRateLimit = createRateLimiter({
  windowMs: netConfig.rateLimits.windowMs,
  max: netConfig.rateLimits.globalMax,
  prefix: 'global',
});
const authRateLimit = createRateLimiter({
  windowMs: netConfig.rateLimits.windowMs,
  max: netConfig.rateLimits.authMax,
  prefix: 'auth',
});
app.use(globalRateLimit);

// L13 请求防伪：表单类状态变更请求若携带 Origin，必须在 CORS 白名单内。
// G1：防伪守卫与动态 CORS 共用同一“每请求解析”的来源判定。
app.use(createRequestForgeryGuard({
  isAllowedOrigin: (origin) => {
    try {
      return net.resolveCors(process.env).isAllowedOrigin(origin);
    } catch {
      return false;
    }
  },
}));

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
// L22：私有媒体服务（视频授权与 Range 分发）
const { isVideoPath, authorizeStoredMedia, sendFileWithRange } = require('./services/media-storage');
// L68：静态分发与凭证签发共用同一地区口径
const { resolveRequestMarketRegion } = require('./services/market-region');
const MEDIA_MODELS = {
  ShortVideo: require('./models/ShortVideo'),
  MovieSeries: require('./models/MovieSeries'),
  Setting: require('./models/Setting'),
  UnlockHistory: require('./models/UnlockHistory'),
};
app.use('/uploads', async (req, res, next) => {
  const rel = decodeURIComponent(req.path.replace(/^\/+/, ''));
  const file = path.join(uploadsRoot, rel);
  if (!file.startsWith(uploadsRoot)) return res.status(403).end();
  let st;
  try {
    st = await fs.promises.stat(file);
  } catch {
    return next();
  }
  if (!st.isFile()) return next();
  const ext = path.extname(file).toLowerCase();

  // L22 私有媒体：视频默认不公开。仅「无用户身份也满足播放策略」的免费样片可直读；
  // 付费/会员内容必须经 /api/client/media/stream 的短时凭证读取。
  if (isVideoPath(rel)) {
    try {
      const decision = await authorizeStoredMedia(MEDIA_MODELS, {
        storagePath: `/uploads/${rel}`,
        user: null,
        region: resolveRequestMarketRegion(req).region,
      });
      if (!decision.allowed) {
        return res.status(403).json({
          status: false,
          message: 'Private media requires authorization',
        });
      }
    } catch (err) {
      return res.status(500).json({ status: false, message: err.message });
    }
    res.setHeader('Cache-Control', 'public, max-age=0');
    return sendFileWithRange(req, res, file);
  }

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
    // 非视频（字幕等）：不压缩响应
    res.setHeader('Content-Length', st.size);
    res.setHeader('Accept-Ranges', 'bytes');
    fs.createReadStream(file).pipe(res);
});

// 法务页面（对齐原版模块 5471：LEGAL_LINKS 回退地址指向 API 服务根路径）
// L41：静态快照页随响应下发政策版本/更新日期头，使政策可追溯；读配置失败不阻断页面。
async function readPolicyMeta() {
  try {
    const Setting = require('./models/Setting');
    const setting = await Setting.findOne().lean();
    return {
      version: String(setting?.policyVersion || ''),
      updatedAt: String(setting?.termsUpdatedAt || ''),
      contactEmail: String(setting?.contactEmail || ''),
    };
  } catch {
    return { version: '', updatedAt: '', contactEmail: '' };
  }
}

function sendPolicyFile(req, res, file) {
  readPolicyMeta().then((meta) => {
    if (meta.version) res.setHeader('Policy-Version', meta.version);
    if (meta.updatedAt) res.setHeader('Policy-Updated-At', meta.updatedAt);
    if (meta.contactEmail) res.setHeader('Policy-Contact', meta.contactEmail);
    res.sendFile(path.join(__dirname, 'public', file));
  });
}

app.get('/terms-of-service', (req, res) => {
  sendPolicyFile(req, res, 'terms-of-service.html');
});
app.get('/privacy-policy', (req, res) => {
  sendPolicyFile(req, res, 'privacy-policy.html');
});

// 后台路由：先过入口门禁（ADMIN_ACCESS_HOSTS），认证接口再加严格限流。
app.use('/api/admin', createAdminAccessGate(netConfig.adminAccess));
app.use('/api/admin/admin/login', authRateLimit);
app.use('/api/admin/admin', require('./routes/admin'));
app.use('/api/admin/login', authRateLimit);
app.use('/api/admin/login', require('./routes/login'));
app.use('/api/admin/category', require('./routes/category'));
app.use('/api/admin/movieSeries', require('./routes/movieSeries'));
app.use('/api/admin/shortVideo', require('./routes/shortVideo'));
app.use('/api/admin/coinPlan', require('./routes/coinPlan'));
app.use('/api/admin/vipPlan', require('./routes/vipPlan'));
app.use('/api/admin/user', require('./routes/user'));
app.use('/api/admin/adReward', require('./routes/adReward'));
app.use('/api/admin/dailyReward', require('./routes/dailyReward'));
app.use('/api/admin/contentpage', require('./routes/contentpage'));
app.use('/api/admin/reportReason', require('./routes/reportReason'));
app.use('/api/admin/currency', require('./routes/currency'));
// L69：市场与版本化报价维护（报价币种必须等于市场 quoteCurrencyCode）
app.use('/api/admin/market', require('./routes/market'));
// P1 后台凭证中心：分组表单、测试、启停、轮换、回滚、审计（仅掩码出站）
app.use('/api/admin/credentials', require('./routes/credentials'));
app.use('/api/admin/setting', require('./routes/setting'));
app.use('/api/admin/dashboard', require('./routes/dashboard'));
app.use('/api/admin/history', require('./routes/history'));
app.use('/api/admin/file', require('./routes/file'));
app.use('/api/admin/notification', require('./routes/notification'));
// L27：退款、拒付与财务对账（仅后台）
app.use('/api/admin/finance', require('./routes/finance'));
// 原版 banner 页面调用路径为 admin/banner/*（无 api/ 前缀）；旧直挂路径仅在显式开启时可用。
app.use('/api/admin/banner', require('./routes/banner'));
if (netConfig.adminAccess.legacyBannerPaths) {
  const legacyGate = createAdminAccessGate(netConfig.adminAccess);
  app.use('/banner', legacyGate, require('./routes/banner'));
  app.use('/admin/banner', legacyGate, require('./routes/banner'));
}

// 前端用户路由（认证入口严格限流）
app.use('/api/client/user/loginOrSignUp', authRateLimit);
app.use('/api/client', require('./routes/client/index'));

// 存活探针：进程可响应即通过，不代表数据库就绪。
app.get('/api/health', (req, res) => {
  res.json({ status: true, message: 'LumeDrama API running', time: new Date() });
});

// 就绪探针：实际 ping 数据库；不可用时返回 503，恢复后自动回到 200。
app.get('/api/ready', async (req, res) => {
  const ready = await checkDbReady();
  res.status(ready ? 200 : 503).json({
    status: ready,
    message: ready ? 'ready' : 'database not ready',
    time: new Date(),
  });
});

// L50 运维探针：业务信号（支付/退款/拒付/媒体/迁移），需 OPS_TOKEN 持有证明。
app.use('/api/ops', require('./routes/ops'));

// 仅测试环境暴露慢响应端点，用于验证 SIGTERM 时在途请求被处理。
if (process.env.NODE_ENV === 'test') {
  app.get('/api/__test/slow', async (req, res) => {
    const ms = Math.min(Number(req.query.ms) || 300, 5000);
    await new Promise((resolve) => setTimeout(resolve, ms));
    res.json({ status: true, message: 'slow response completed' });
  });
}

// 404
app.use((req, res) => {
  res.status(404).json({ status: false, message: 'Route not found' });
});

// 错误处理：生产环境不向外暴露内部错误细节，完整信息只写日志。
app.use(createErrorHandler({ production: netConfig.nodeEnv === 'production' }));

module.exports = app;
