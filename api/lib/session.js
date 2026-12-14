'use strict';

/**
 * 会话受众与签发（L13）。
 *
 * 客户端与管理端使用不同 audience（aud）：即使共用签名密钥，跨受众的 token
 * 也无法通过对方中间件校验。payload 同时携带会话版本 sv，服务端改密/登出
 * 后旧会话立即失效。
 */

const jwt = require('jsonwebtoken');

const CLIENT_AUDIENCE = 'client';
const ADMIN_AUDIENCE = 'admin';

function tokenTtl(env = process.env) {
  return env.JWT_EXPIRE || '24h';
}

function signClientToken(user, env = process.env, operatorVersion) {
  return jwt.sign(
    {
      id: user._id,
      role: 'user',
      aud: CLIENT_AUDIENCE,
      sv: Number(user.sessionVersion ?? 0),
      ...(operatorVersion != null ? { ov: operatorVersion } : {}),
    },
    env.JWT_SECRET,
    { expiresIn: tokenTtl(env) }
  );
}

function signAdminToken(admin, env = process.env) {
  return jwt.sign(
    {
      _id: admin._id,
      name: admin.name,
      email: admin.email,
      image: admin.image,
      role: 'admin',
      aud: ADMIN_AUDIENCE,
      sv: Number(admin.sessionVersion ?? 0),
    },
    env.JWT_SECRET,
    { expiresIn: tokenTtl(env) }
  );
}

function verify(token, audience, env = process.env) {
  const decoded = jwt.verify(token, env.JWT_SECRET);
  if (decoded.role !== audienceRole(audience) || decoded.aud !== audience) {
    throw new Error('audience mismatch');
  }
  return decoded;
}

function audienceRole(audience) {
  return audience === ADMIN_AUDIENCE ? 'admin' : 'user';
}

module.exports = {
  CLIENT_AUDIENCE,
  ADMIN_AUDIENCE,
  signClientToken,
  signAdminToken,
  verify,
};
