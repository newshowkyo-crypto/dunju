/**
 * L24 金额显示口径（前端）。
 *
 * 与服务端 api/lib/market-pricing.js 保持一致：
 *  - 已知 ISO 4217 币种按小数位格式化（两位 / 零小数位）；
 *  - 未知或缺失币种不做静默折算：显式标注 UNKNOWN，避免把旧记录显示成 USD；
 *  - 同时支持「最小单位整数」与历史遗留的「主单位数值」。
 *
 * 采用 CommonJS 导出以便 Node 侧单元测试直接 require，Next.js 构建可正常互操作。
 */

const ZERO_DECIMAL_CURRENCIES = [
  'BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW',
  'PYG', 'RWF', 'UGX', 'UYI', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
];

const KNOWN_CURRENCIES = new Set([
  'USD', 'EUR', 'GBP', 'JPY', 'KRW', 'CNY', 'HKD', 'TWD', 'SGD', 'AUD',
  'CAD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON',
  'BGN', 'RUB', 'UAH', 'TRY', 'ILS', 'AED', 'SAR', 'QAR', 'KWD', 'BHD',
  'INR', 'IDR', 'MYR', 'THB', 'VND', 'PHP', 'PKR', 'BDT', 'LKR', 'NPR',
  'MXN', 'BRL', 'ARS', 'CLP', 'COP', 'PEN', 'UYU', 'BOB', 'PYG', 'CRC',
  'ZAR', 'EGP', 'NGN', 'KES', 'GHS', 'MAD', 'TND', 'DZD', 'UGX', 'TZS',
  'RWF', 'BIF', 'DJF', 'GNF', 'ISK', 'KMF', 'XAF', 'XOF', 'XPF', 'VUV',
  'UYI',
]);

function normalizeCode(code) {
  return String(code == null ? '' : code).trim().toUpperCase();
}

function currencyExponent(code) {
  const c = normalizeCode(code);
  if (!c) return null;
  if (ZERO_DECIMAL_CURRENCIES.includes(c)) return 0;
  if (/^[A-Z]{3}$/.test(c)) return 2;
  return null;
}

function isKnownCurrency(code) {
  return KNOWN_CURRENCIES.has(normalizeCode(code));
}

// 主单位 → 最小单位（四舍五入）
function toMinorUnits(code, amountMajor) {
  const exp = currencyExponent(code);
  if (exp == null) throw new Error(`Unsupported currency code: ${code}`);
  const n = Number(amountMajor);
  if (!Number.isFinite(n)) throw new Error(`Invalid amount: ${amountMajor}`);
  return exp === 0 ? Math.round(n) : Math.round(n * 100);
}

// 最小单位 → 显示字符串（不含符号）
function formatMinorUnits(code, minor) {
  const exp = currencyExponent(code);
  const n = Number(minor);
  if (!Number.isFinite(n)) return String(minor);
  if (exp == null) return n.toFixed(2);
  return exp === 0 ? String(Math.round(n)) : (n / 100).toFixed(2);
}

/**
 * 统一显示入口。
 * @param {object} opts
 * @param {number|string} opts.amount 金额
 * @param {string} opts.currencyCode ISO 代码（可空/未知）
 * @param {string} [opts.symbol] 币种符号
 * @param {boolean} [opts.amountIsMinor=false] 传入是否已为最小单位
 * @returns {string} 带符号/代码的显示文本；未知币种显式标注 UNKNOWN，绝不冒充 USD
 */
function formatMoney(opts) {
  const { amount, currencyCode, symbol = '', amountIsMinor = false } = opts || {};
  const code = normalizeCode(currencyCode);
  const n = Number(amount);
  if (!Number.isFinite(n)) return `${symbol || code || 'UNKNOWN'} 0`;
  const exp = currencyExponent(code);
  if (exp == null) {
    const label = code || 'UNKNOWN';
    return `${label} ${n.toFixed(2)}`;
  }
  const major = amountIsMinor ? formatMinorUnits(code, n) : n.toFixed(exp);
  const sign = symbol || (code === 'USD' ? 'US$' : code === 'EUR' ? '€' : code === 'GBP' ? '£' : '');
  if (sign) return `${sign}${major}`;
  return `${code} ${major}`;
}

// 站点设置 → 显示币种（缺证据时返回 UNKNOWN，不猜测）
function displayCurrencyFromSetting(setting) {
  const raw = setting?.currency?.currencyCode;
  const code = normalizeCode(raw);
  return {
    code,
    symbol: setting?.currency?.symbol || '',
    proven: isKnownCurrency(code),
  };
}

module.exports = {
  ZERO_DECIMAL_CURRENCIES,
  currencyExponent,
  isKnownCurrency,
  toMinorUnits,
  formatMinorUnits,
  formatMoney,
  displayCurrencyFromSetting,
};
