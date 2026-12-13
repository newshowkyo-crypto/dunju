'use strict';

/**
 * L93 公开找回合同：客户端与后台的找回回包完全一致，不携带投递/节流/存在性差异。
 * 运营排查所需信息只进权限受控、收件人最小化的 EmailOutbox 记录。
 */

const NEUTRAL_FORGOT_MESSAGE = '如果该邮箱存在，我们已发送重置指引';

function neutralForgotResponse() {
  return { status: true, message: NEUTRAL_FORGOT_MESSAGE };
}

module.exports = { NEUTRAL_FORGOT_MESSAGE, neutralForgotResponse };
