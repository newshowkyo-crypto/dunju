'use strict';

/**
 * 请求防伪守卫（L13）。
 *
 * JSON 请求在浏览器跨域时必然触发预检，而 application/x-www-form-urlencoded /
 * multipart/form-data 属于“简单请求”，可被跨站表单静默提交。规则：
 *   - 状态变更方法（POST/PUT/PATCH/DELETE）且 Content-Type 为表单类；
 *   - 且请求带 Origin 头（浏览器行为）；
 *   - 则 Origin 必须命中 CORS 白名单，否则 403。
 * 无 Origin 的服务端调用（curl/内部脚本）不受影响；生产未配置来源时
 * 白名单为空，所有带 Origin 的表单请求一律拒绝（失败关闭）。
 */

const FORM_CONTENT_TYPES = new Set([
  'application/x-www-form-urlencoded',
  'multipart/form-data',
]);

function isFormContentType(contentType) {
  if (!contentType) return false;
  const mime = String(contentType).split(';')[0].trim().toLowerCase();
  return FORM_CONTENT_TYPES.has(mime);
}

function createRequestForgeryGuard({ isAllowedOrigin } = {}) {
  const allow = typeof isAllowedOrigin === 'function' ? isAllowedOrigin : () => true;
  return (req, res, next) => {
    const method = String(req.method || 'GET').toUpperCase();
    if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE') {
      return next();
    }
    if (!isFormContentType(req.headers['content-type'])) {
      return next();
    }
    const origin = req.headers.origin;
    if (!origin) {
      return next();
    }
    if (!allow(String(origin))) {
      return res.status(403).json({ status: false, message: 'Origin rejected !' });
    }
    return next();
  };
}

module.exports = { createRequestForgeryGuard, isFormContentType };
