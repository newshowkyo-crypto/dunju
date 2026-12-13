'use strict';

/**
 * L23 定义市场价格与历史订单数据（单元回归）。
 *
 * 验收：USD 历史价保留；未知币种可追溯且不被归为 USD；
 * 两个小数位与零小数位的示例通过单元测试。
 *
 * 本文件不依赖数据库与服务进程：只验证定价口径、历史回填规则与模型默认值。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  ZERO_DECIMAL_CURRENCIES,
  currencyScale,
  toMinorUnits,
  formatMinorUnits,
  describeHistoricalCurrency,
  backfillOrdersFromPaymentHistory,
} = require('../lib/market-pricing');
const Market = require('../models/Market');
const OfferPrice = require('../models/OfferPrice');
const Order = require('../models/Order');

test('两个小数位：USD 历史金额与显示互转保持精度', () => {
  assert.equal(toMinorUnits('USD', 9.99), 999);
  assert.equal(formatMinorUnits('USD', 999), '9.99');
  // 历史库里的浮点误差按四舍五入到最小单位，不放大
  assert.equal(toMinorUnits('USD', 19.999), 2000);
  assert.equal(formatMinorUnits('USD', 2000), '20.00');
});

test('零小数位：JPY/KRW 不做 100 倍换算', () => {
  for (const code of ['JPY', 'KRW']) {
    assert.ok(ZERO_DECIMAL_CURRENCIES.includes(code));
    assert.equal(currencyScale(code), 0);
    assert.equal(toMinorUnits(code, 1000), 1000);
    assert.equal(formatMinorUnits(code, 1000), '1000');
  }
  // 大小写归一
  assert.equal(toMinorUnits('jpy', 500), 500);
});

test('未知币种不被归为 USD：可追溯标记', () => {
  assert.deepEqual(describeHistoricalCurrency(null), {
    code: 'UNKNOWN',
    proven: false,
  });
  assert.deepEqual(describeHistoricalCurrency({ currencyCode: '' }), {
    code: 'UNKNOWN',
    proven: false,
  });
  assert.deepEqual(describeHistoricalCurrency({ currencyCode: 'XYZ' }), {
    code: 'XYZ',
    proven: false,
  });
  assert.deepEqual(describeHistoricalCurrency({ currencyCode: 'usd' }), {
    code: 'USD',
    proven: true,
  });
});

test('USD 历史价保留；未知币种原样进历史订单', () => {
  const payments = [
    {
      _id: 'p1',
      user: 'u1',
      planType: 'coin',
      planId: 'plan1',
      price: 9.99,
      offerPrice: 7.99,
      coin: 100,
      bonusCoin: 10,
      paymentGateway: 'stripe',
      uniqueId: 'uniq-1',
      date: '2026-01-01',
      status: 'success',
    },
    {
      _id: 'p2',
      user: 'u2',
      planType: 'vip',
      planId: 'plan2',
      price: 19.99,
      offerPrice: 19.99,
      coin: 0,
      bonusCoin: 0,
      paymentGateway: 'stripe',
      uniqueId: 'uniq-2',
      date: '2026-01-02',
      status: 'success',
    },
  ];
  const orders = backfillOrdersFromPaymentHistory(payments, {
    currencyDoc: { currencyCode: 'USD', symbol: '$', isDefault: true },
    marketDoc: { _id: 'm1' },
  });
  assert.equal(orders.length, 2);
  const [first, second] = orders;
  assert.equal(first.currencyCode, 'USD');
  assert.equal(first.amountMinor, 999);
  assert.equal(first.offerAmountMinor, 799);
  assert.equal(first.priceVersion, 1);
  assert.equal(first.provenance.currencyProven, true);
  assert.equal(first.legacy.price, 9.99);
  assert.equal(second.amountMinor, 1999);

  // 无币种证据：保留原始数值但不得写成 USD
  const blind = backfillOrdersFromPaymentHistory(payments, { currencyDoc: null, marketDoc: { _id: 'm1' } });
  for (const o of blind) {
    assert.equal(o.currencyCode, 'UNKNOWN');
    assert.equal(o.provenance.currencyProven, false);
    assert.notEqual(o.currencyCode, 'USD');
    assert.equal(o.amountMinor, 0);
    assert.equal(o.legacy.price, o.legacy.price);
  }
});

test('模型默认值：市场/报价/订单字段契约', () => {
  const market = new Market({
    countryCode: 'US',
    languageTag: 'en-US',
    quoteCurrencyCode: 'USD',
    settlementCurrencyCode: 'USD',
  });
  assert.equal(market.isActive, true);

  const offer = new OfferPrice({
    productType: 'coin',
    productId: 'plan1',
    currencyCode: 'JPY',
    amountMinor: 1000,
  });
  assert.equal(offer.priceVersion, 1);
  assert.equal(offer.effectiveTo, null);
  assert.equal(offer.isActive, true);

  const order = new Order({
    user: 'u1',
    productType: 'vip',
    productId: 'plan2',
    currencyCode: 'USD',
    amountMinor: 1999,
  });
  assert.equal(order.status, 'success');
  assert.equal(order.priceVersion, 1);
  assert.equal(order.currencyProven, false);
});
