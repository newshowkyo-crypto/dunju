/**
 * API 稳定错误码 → i18n 文案（L35）。
 *
 * 服务端只负责给稳定 `code`（见 api/lib/client-errors.js），展示文案一律由前端词库决定；
 * 无 code 或词库缺失时回退服务端 message / common.tryAgain，绝不直接抛英文常量到界面。
 */

export const ERROR_CODE_KEYS = {
  INVALID_DETAILS: 'common.errorInvalidDetails',
  NAME_REQUIRED: 'common.errorNameRequired',
  NAME_INVALID: 'common.errorNameInvalid',
  INVALID_CREDENTIALS: 'common.errorInvalidCredentials',
  ACCOUNT_BLOCKED: 'common.errorAccountBlocked',
  USER_NOT_FOUND: 'common.errorUserNotFound',
  UNAUTHORIZED: 'common.errorUnauthorized',
  INVALID_REQUEST_ID: 'common.errorInvalidRequestId',
  REQUEST_NOT_FOUND: 'common.errorRequestNotFound',
  INVALID_EXPORT_COLLECTION: 'common.errorInvalidExportCollection',
  INVALID_EXPORT_CURSOR: 'common.errorInvalidExportCursor',
  INVALID_EXPORT_LIMIT: 'common.errorInvalidExportLimit',
  UNSUPPORTED_MEDIA_TYPE: 'common.errorUnsupportedMediaType',
  EMAIL_PROOF_REQUIRED: 'common.errorEmailProofRequired',
  CONTACT_MISMATCH: 'common.errorContactMismatch',
  CONFIRM_REQUIRED: 'common.errorConfirmRequired',
  DELETE_FAILED: 'common.errorDeleteFailed',
  INVALID_REFERRAL_CODE: 'common.errorInvalidReferralCode',
  REFERRAL_DISABLED: 'common.errorReferralDisabled',
  REFERRAL_NOT_CONFIGURED: 'common.errorReferralNotConfigured',
  OWN_REFERRAL_CODE: 'common.errorOwnReferralCode',
  REFERRAL_ALREADY_APPLIED: 'common.errorReferralAlreadyApplied',
  DAILY_AD_LIMIT_REACHED: 'common.errorDailyAdLimitReached',
  AD_DETAILS_INVALID: 'common.errorInvalidDetails',
  ADS_UNAVAILABLE: 'common.errorAdsUnavailable',
  ADS_DISABLED: 'common.errorAdsDisabled',
  PLAN_NOT_FOUND: 'common.errorPlanNotFound',
  ORDER_NOT_FOUND: 'common.errorOrderNotFound',
  INVALID_ORDER_ID: 'common.errorInvalidOrderId',
  PAYMENT_CANCELED: 'common.errorPaymentCanceled',
  PAYMENT_DECLINED: 'wallet.paymentFailed',
  PAYMENT_GATEWAY_ERROR: 'common.errorGateway',
  CHECKOUT_NOT_ALLOWED: 'common.paymentDisabled',
  CHECKOUT_PRICE_CHANGED: 'wallet.priceChanged',
  INTERNAL_ERROR: 'common.errorInternal',
  INVALID_KEY: 'common.errorInternal',
  SESSION_REVOKED: 'common.errorUnauthorized',
  INVALID_TOKEN: 'common.errorInvalidToken',
  NETWORK_ERROR: 'common.noInternet',
};

export function errorCodeKey(code) {
  return ERROR_CODE_KEYS[code] || '';
}

export function errorText(res, t) {
  const code = res && res.code;
  if (code) {
    const key = ERROR_CODE_KEYS[code];
    if (key && typeof t === 'function') {
      const text = t(key);
      if (text && text !== key) return text;
    }
  }
  if (res && typeof res.message === 'string' && res.message) return res.message;
  if (typeof t === 'function') return t('common.tryAgain');
  return '';
}
