'use strict';

/**
 * 统一错误输出（L09）：生产环境不向外暴露内部错误细节。
 * L50：错误写入结构化脱敏日志（只记方法/路径，不记请求体，避免带入密码/令牌）。
 */

const { logger } = require('../lib/logger');
const { CODES } = require('../lib/client-errors');

function createErrorHandler({ production = false } = {}) {
  // eslint-disable-next-line no-unused-variables
  return function errorHandler(err, req, res, next) {
    logger.error('request.error', err.message, {
      method: req.method,
      path: req.path,
      statusCode: err.statusCode || 500,
    });
    const message = production ? 'Internal Server Error' : err.message || 'Internal Server Error';
    res.status(500).json({ status: false, message, code: CODES.INTERNAL_ERROR });
  };
}

module.exports = { createErrorHandler };
