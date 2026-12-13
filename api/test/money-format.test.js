'use strict';

/**
 * L24 前端金额显示口径（单元回归，Node 直接 require CJS 版 money.js）。
 *
 * 验收：USD、零小数币和未知旧记录显示正确——未知币种显式标注，不被归为 USD。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
  formatMoney,
  formatMinorUnits,
  toMinorUnits,
  displayCurrencyFromSetting,
} = require(path.join(__dirname, '..', '..', 'frontend', 'lib', 'money.js'));

test('USD 两位小数：整数不带小数、非整数两位', () => {
  assert.equal(formatMoney({ amount: 9.99, currencyCode: 'USD', symbol: 'US$' }), 'US$9.99');
  assert.equal(formatMoney({ amount: 10, currencyCode: 'USD', symbol: 'US$' }), 'US$10.00');
});

test('零小数币：JPY/KRW 不做百倍换算且不带小数', () => {
  assert.equal(toMinorUnits('JPY', 1000), 1000);
  assert.equal(formatMinorUnits('KRW', 1500), '1500');
  assert.equal(formatMoney({ amount: 1000, currencyCode: 'JPY', symbol: '¥' }), '¥1000');
  assert.equal(
    formatMoney({ amount: 1000, currencyCode: 'JPY', amountIsMinor: true }),
    'JPY 1000'
  );
});

test('未知旧记录：显式 UNKNOWN/原代码，绝不冒充 USD', () => {
  const unknown = formatMoney({ amount: 5, currencyCode: 'XYZ' });
  assert.equal(unknown, 'XYZ 5.00');
  assert.doesNotMatch(unknown, /US\$/);
  const missing = formatMoney({ amount: 5, currencyCode: '' });
  assert.equal(missing, 'UNKNOWN 5.00');
  assert.doesNotMatch(missing, /US\$/);
});

test('设置币种投影：合法 ISO 才可证明', () => {
  assert.deepEqual(displayCurrencyFromSetting({ currency: { currencyCode: 'usd', symbol: '$' } }), {
    code: 'USD',
    symbol: '$',
    proven: true,
  });
  assert.deepEqual(displayCurrencyFromSetting({ currency: { currencyCode: 'XYZ', symbol: '' } }), {
    code: 'XYZ',
    symbol: '',
    proven: false,
  });
  assert.deepEqual(displayCurrencyFromSetting(null), {
    code: '',
    symbol: '',
    proven: false,
  });
});
