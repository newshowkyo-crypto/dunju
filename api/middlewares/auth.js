const { ADMIN_AUDIENCE, CLIENT_AUDIENCE, verify } = require('../lib/session');
const Admin = require('../models/Admin');
const User = require('../models/User');
// L35：鉴权失败同样携带稳定错误码
const { CODES, sendClientError } = require('../lib/client-errors');

// ===== 后台管理鉴权 =====
// 原版规则：Authorization 头直接放 token（无 Bearer 前缀），并附加 key 头。
// L13：除签名与受众校验外，还实例化加载管理员并核对会话版本——改密/停用后
// 旧 token 立即失效；同时彻底拒绝任何前台受众的 token。
const adminAuth = async (req, res, next) => {
  const token = req.headers['authorization'];
  const key = req.headers['key'];

  if (!token || !key) {
    return sendClientError(res, 401, CODES.UNAUTHORIZED, 'Unauthorized !');
  }
  if (key !== process.env.ADMIN_KEY) {
    return sendClientError(res, 401, CODES.INVALID_KEY, 'Invalid key !');
  }

  try {
    const decoded = verify(String(token), ADMIN_AUDIENCE);
    const admin = await Admin.findById(decoded._id || decoded.id).lean();
    if (!admin || admin.isActive === false) {
      return sendClientError(res, 401, CODES.SESSION_REVOKED, 'Session revoked !');
    }
    if ((admin.sessionVersion ?? 0) !== decoded.sv) {
      return sendClientError(res, 401, CODES.SESSION_REVOKED, 'Session revoked !');
    }
    req.admin = { ...decoded, id: admin._id };
    return next();
  } catch (err) {
    return sendClientError(res, 401, CODES.UNAUTHORIZED, 'Invalid or expired token !');
  }
};

// ===== 前端用户鉴权 =====
// 原版规则（_app chunk 模块 610）：前端 axios 实例始终附加 key 头，
// Authorization 仅在已登录时携带（`Bearer <token>`）。

// 1) 仅校验客户端 key —— 用于公开读接口
const clientAuth = (req, res, next) => {
  const key = req.headers['key'];
  if (!key || key !== process.env.CLIENT_KEY) {
    return sendClientError(res, 401, CODES.INVALID_KEY, 'Invalid key !');
  }
  next();
};

async function currentViewer(user, decoded) {
  if ((user.sessionVersion ?? 0) !== decoded.sv) return false;
  if (!user.operatorId) return decoded.ov === undefined;
  const operator = await Admin.findById(user.operatorId).select('isActive email sessionVersion').lean();
  return operator && operator.isActive !== false && operator.email === user.email &&
    (operator.sessionVersion ?? 0) === decoded.ov;
}

// 2) key + 可选 token —— 用于需要识别用户但未登录也可访问的接口
const clientOptionalAuth = async (req, res, next) => {
  const key = req.headers['key'];
  if (!key || key !== process.env.CLIENT_KEY) {
    return sendClientError(res, 401, CODES.INVALID_KEY, 'Invalid key !');
  }
  req.user = null;
  const raw = req.headers['authorization'];
  if (raw) {
    // 兼容 `Bearer <token>` 与裸 token 两种写法
    try {
      const decoded = verify(String(raw).replace(/^Bearer\s+/i, '').trim(), CLIENT_AUDIENCE);
      const user = await User.findById(decoded.id).lean();
      if (user && !user.isBlocked && await currentViewer(user, decoded)) {
        req.user = { id: user._id, role: 'user', blocked: false };
      }
    } catch (e) {
      req.user = null;
    }
  }
  next();
};

// 3) key + 必须有效 token —— 用于账号/资产类写接口
const clientUserAuth = async (req, res, next) => {
  const key = req.headers['key'];
  if (!key || key !== process.env.CLIENT_KEY) {
    return sendClientError(res, 401, CODES.INVALID_KEY, 'Invalid key !');
  }
  const raw = req.headers['authorization'];
  if (!raw) {
    return sendClientError(res, 401, CODES.UNAUTHORIZED, 'Unauthorized !');
  }
  try {
    const decoded = verify(String(raw).replace(/^Bearer\s+/i, '').trim(), CLIENT_AUDIENCE);
    const user = await User.findById(decoded.id).lean();
    if (!user) throw new Error('User not found');
    if (user.isBlocked) {
      return sendClientError(res, 403, CODES.ACCOUNT_BLOCKED, 'Account blocked');
    }
    if (!await currentViewer(user, decoded)) {
      return sendClientError(res, 401, CODES.SESSION_REVOKED, 'Session revoked !');
    }
    req.user = { id: user._id, role: 'user', blocked: false };
    return next();
  } catch (err) {
    return sendClientError(res, 401, CODES.UNAUTHORIZED, 'Invalid or expired token !');
  }
};

// 向后兼容别名
const userAuth = clientUserAuth;

module.exports = { adminAuth, clientAuth, clientOptionalAuth, clientUserAuth, userAuth };
