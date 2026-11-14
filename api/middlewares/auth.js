const jwt = require('jsonwebtoken');

// ===== 后台管理鉴权 =====
// 原版规则：Authorization 头直接放 token（无 Bearer 前缀），并附加 key 头
const adminAuth = (req, res, next) => {
  const token = req.headers['authorization'];
  const key = req.headers['key'];

  if (!token || !key) {
    return res.status(401).json({ status: false, message: 'Unauthorized !' });
  }
  if (key !== process.env.ADMIN_KEY) {
    return res.status(401).json({ status: false, message: 'Invalid key !' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    // [安全加固] 原版仅验签，未校验载荷身份。由于前台用户 JWT 与后台 JWT 共用同一
    // JWT_SECRET 签发，任意注册用户只要拿到公开在前端包里的 ADMIN_KEY，
    // 用自己的用户 token 即可越权访问全部后台接口（已实测：GET
    // /api/admin/user/getUsersByAdmin 返回 200 + 全量用户列表）。
    // 复刻版要求：载荷必须带后台身份（role==='admin'，或原版形态的 _id 且无 role），
    // 明确拒绝前台用户 token（role==='user'）。
    if (decoded.role === 'user') {
      return res.status(401).json({ status: false, message: 'Invalid or expired token !' });
    }
    if (!decoded._id && decoded.role !== 'admin') {
      return res.status(401).json({ status: false, message: 'Invalid or expired token !' });
    }
    // 原版载荷为 {_id,name,email,image}，早期复刻版为 {id,role}，两者都兼容
    req.admin = { ...decoded, id: decoded._id || decoded.id };
    next();
  } catch (err) {
    return res.status(401).json({ status: false, message: 'Invalid or expired token !' });
  }
};

// ===== 前端用户鉴权 =====
// 原版规则（_app chunk 模块 610）：前端 axios 实例始终附加 key 头，
// Authorization 仅在已登录时携带（`Bearer <token>`）。
// 因此客户端读接口对游客开放，写接口才要求有效 token。

// 1) 仅校验客户端 key —— 用于公开读接口
const clientAuth = (req, res, next) => {
  const key = req.headers['key'];
  if (!key || key !== process.env.CLIENT_KEY) {
    return res.status(401).json({ status: false, message: 'Invalid key !' });
  }
  next();
};

// 2) key + 可选 token —— 用于需要识别用户但未登录也可访问的接口
const clientOptionalAuth = (req, res, next) => {
  const key = req.headers['key'];
  if (!key || key !== process.env.CLIENT_KEY) {
    return res.status(401).json({ status: false, message: 'Invalid key !' });
  }
  req.user = null;
  const raw = req.headers['authorization'];
  if (raw) {
    // 兼容 `Bearer <token>` 与裸 token 两种写法
    const token = String(raw).replace(/^Bearer\s+/i, '').trim();
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      if (decoded.role === 'user' || decoded.id) req.user = decoded;
    } catch (e) {
      req.user = null;
    }
  }
  next();
};

// 3) key + 必须有效 token —— 用于账号/资产类写接口
const clientUserAuth = (req, res, next) => {
  const key = req.headers['key'];
  if (!key || key !== process.env.CLIENT_KEY) {
    return res.status(401).json({ status: false, message: 'Invalid key !' });
  }
  const raw = req.headers['authorization'];
  if (!raw) {
    return res.status(401).json({ status: false, message: 'Unauthorized !' });
  }
  const token = String(raw).replace(/^Bearer\s+/i, '').trim();
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (!decoded.id) throw new Error('Malformed token');
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ status: false, message: 'Invalid or expired token !' });
  }
};

// 向后兼容别名
const userAuth = clientUserAuth;

module.exports = { adminAuth, clientAuth, clientOptionalAuth, clientUserAuth, userAuth };
