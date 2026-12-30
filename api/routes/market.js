'use strict';

/**
 * L69 后台市场与报价维护。
 *
 * Market：国家 + 语言唯一，报价币种 / 结算币种分离；
 * OfferPrice：某市场下某套餐的版本化报价，金额为整数最小单位，且报价币种必须
 * 与所属市场的 quoteCurrencyCode 一致，避免展示与扣款币种错配。
 */

const express = require('express');
const mongoose = require('mongoose');
const Market = require('../models/Market');
const OfferPrice = require('../models/OfferPrice');
const CoinPlan = require('../models/CoinPlan');
const VipPlan = require('../models/VipPlan');
const { activeOfferWindow, usableOffer } = require('../lib/market-quote');
const { currencyScale } = require('../lib/market-pricing');
const { resolveRequestMarketRegion } = require('../services/market-region');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

function fail(res, status, message) {
  return res.status(status).json({ status: false, message });
}

function code(value) {
  return String(value == null ? '' : value).trim().toUpperCase();
}

function isObjectId(value) {
  return mongoose.Types.ObjectId.isValid(value);
}

function isStatusUpdate(body) {
  return typeof body.isActive === 'boolean' && Object.keys(body).length === 1;
}

// 新版编辑器提交打开表单时的版本。把版本放在写入条件中，避免校验后再次被并发更新。
async function savePricingEdit(Model, id, input, changes, res) {
  const filter = { _id: id };
  if (Object.hasOwn(input, 'expectedUpdatedAt')) {
    const version = input.expectedUpdatedAt;
    if (version !== null && (typeof version !== 'string' || !parseDate(version))) {
      return fail(res, 400, 'expectedUpdatedAt 不是有效日期');
    }
    filter.updatedAt = version;
  }
  const data = await Model.findOneAndUpdate(filter, { $set: changes }, {
    returnDocument: 'after', runValidators: true,
  });
  if (!data) {
    if (Object.hasOwn(filter, 'updatedAt') && await Model.exists({ _id: id })) {
      return res.status(409).json({ status: false, code: 'EDIT_CONFLICT', message: '记录已更新，请刷新后重试' });
    }
    return fail(res, 404, Model.modelName + ' not found');
  }
  res.json({ status: true, message: Model.modelName + ' updated', data });
}

function parseDate(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * 校验并归一化市场输入。
 * @returns {{ok:true,data:object}|{ok:false,error:string}}
 */
function validateMarketInput(body = {}) {
  if (body.isActive !== undefined && typeof body.isActive !== 'boolean') return { ok: false, error: 'isActive 必须是布尔值' };
  const countryCode = code(body.countryCode);
  if (!/^[A-Z]{2}$/.test(countryCode)) return { ok: false, error: 'countryCode 必须是两位国家代码' };

  const languageTag = body.languageTag == null ? '' : String(body.languageTag).trim();
  if (languageTag.length > 35) return { ok: false, error: 'languageTag 过长' };

  const quoteCurrencyCode = code(body.quoteCurrencyCode);
  if (!/^[A-Z]{3}$/.test(quoteCurrencyCode))
    return { ok: false, error: 'quoteCurrencyCode 必须是三位币种代码' };

  const settlementCurrencyCode = code(body.settlementCurrencyCode);
  if (!/^[A-Z]{3}$/.test(settlementCurrencyCode))
    return { ok: false, error: 'settlementCurrencyCode 必须是三位币种代码' };

  return {
    ok: true,
    data: {
      countryCode,
      languageTag,
      quoteCurrencyCode,
      settlementCurrencyCode,
      isActive: body.isActive ?? true,
    },
  };
}

function integerAmount(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isSafeInteger(n) || n < 0) {
    return { ok: false, error: `${label} 必须是非负整数最小单位` };
  }
  return { ok: true, value: n };
}

/**
 * 校验报价输入。market 为已加载的 Market 文档（含 _id 与 quoteCurrencyCode）。
 * @returns {{ok:true,data:object}|{ok:false,error:string}}
 */
function validateOfferInput(body = {}, market, { defaultStart = true } = {}) {
  if (body.isActive !== undefined && typeof body.isActive !== 'boolean') return { ok: false, error: 'isActive 必须是布尔值' };
  const productType = String(body.productType || '');
  if (!['coin', 'vip'].includes(productType))
    return { ok: false, error: 'productType 必须是 coin 或 vip' };

  const productId = String(body.productId == null ? '' : body.productId).trim();
  if (!productId) return { ok: false, error: 'productId 不能为空' };

  if (!market) return { ok: false, error: 'market 不存在' };

  const currencyCode = code(body.currencyCode);
  if (!/^[A-Z]{3}$/.test(currencyCode))
    return { ok: false, error: 'currencyCode 必须是三位币种代码' };
  if (currencyCode !== code(market.quoteCurrencyCode))
    return { ok: false, error: '报价币种必须等于市场报价币种' };

  const amount = integerAmount(body.amountMinor, 'amountMinor');
  if (!amount.ok) return amount;
  if (!amount.value) return { ok: false, error: 'amountMinor 必须大于 0' };

  const offerValue = body.offerAmountMinor === undefined ? 0 : body.offerAmountMinor;
  const offer = integerAmount(offerValue, 'offerAmountMinor');
  if (!offer.ok) return offer;
  if (offer.value > amount.value)
    return { ok: false, error: 'offerAmountMinor 不得高于 amountMinor' };

  const versionValue = body.priceVersion === undefined ? 1 : body.priceVersion;
  const version = Number(versionValue);
  if (!Number.isFinite(version) || !Number.isSafeInteger(version) || version < 1)
    return { ok: false, error: 'priceVersion 必须是大于 0 的整数' };

  let effectiveFrom = parseDate(body.effectiveFrom);
  if (effectiveFrom === null) return { ok: false, error: 'effectiveFrom 不是有效日期' };
  // 新增或主动清空时，以同一个服务端时间校验并写入。局部编辑不重置旧时间。
  if (effectiveFrom === undefined && defaultStart) effectiveFrom = new Date();
  const effectiveToRaw = parseDate(body.effectiveTo);
  if (effectiveToRaw === null) return { ok: false, error: 'effectiveTo 不是有效日期' };
  if (
    effectiveFrom &&
    effectiveToRaw &&
    new Date(effectiveToRaw).getTime() <= new Date(effectiveFrom).getTime()
  ) {
    return { ok: false, error: 'effectiveTo 必须晚于 effectiveFrom' };
  }

  return {
    ok: true,
    data: {
      market: market._id,
      productType,
      productId,
      currencyCode,
      amountMinor: amount.value,
      offerAmountMinor: offer.value,
      priceVersion: version,
      effectiveFrom: effectiveFrom || undefined,
      effectiveTo: effectiveToRaw || undefined,
      isActive: body.isActive ?? true,
    },
  };
}

// ---------- Market ----------

// One read for the management screen. The public API and checkout select
// the first country match and then the latest active version per product.
router.get('/overview', async (req, res) => {
  try {
    const now = new Date();
    const [markets, offers, live, coin, vip] = await Promise.all([
      Market.find().sort({ createdAt: 1, _id: 1 }).lean(),
      OfferPrice.find().sort({ priceVersion: -1, createdAt: -1, _id: -1 }).lean(),
      OfferPrice.find(activeOfferWindow(now)).distinct('_id'),
      CoinPlan.find().select('productKey coin bonusCoin isActive').sort({ coin: 1 }).lean(),
      VipPlan.find().select('productKey validity validityType tags isActive').sort({ price: 1 }).lean(),
    ]);
    const countries = new Set();
    const byMarket = new Map();
    const active = new Set(live.map(String));
    const chosen = new Set();
    const products = {
      coin: new Map(coin.map((row) => [String(row._id), row])),
      vip: new Map(vip.map((row) => [String(row._id), row])),
    };
    for (const market of markets) {
      const region = resolveRequestMarketRegion({ query: { region: market.countryCode } });
      market.selected = !countries.has(market.countryCode);
      market.approved = region.approved;
      market.scale = currencyScale(market.quoteCurrencyCode);
      market.liveCount = 0;
      countries.add(market.countryCode);
      byMarket.set(String(market._id), market);
    }
    for (const offer of offers) {
      const market = byMarket.get(String(offer.market));
      const product = products[offer.productType]?.get(offer.productId);
      const group = [offer.market, offer.productType, offer.productId].join(':');
      offer.scale = currencyScale(offer.currencyCode);
      if (!offer.isActive) offer.state = 'inactive';
      else if (!market) offer.state = 'missingMarket';
      else if (!market.approved) offer.state = 'unapproved';
      else if (!market.selected) offer.state = 'secondary';
      else if (!market.isActive) offer.state = 'marketOff';
      else if (!product?.isActive) offer.state = 'productOff';
      else if (!active.has(String(offer._id))) offer.state = offer.effectiveFrom > now ? 'scheduled' : 'expired';
      else if (chosen.has(group)) offer.state = 'superseded';
      else {
        chosen.add(group);
        offer.state = usableOffer(offer, market.quoteCurrencyCode) ? 'live' : 'mismatch';
        if (offer.state === 'live') market.liveCount++;
      }
    }
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: true, data: { markets, offers, coin, vip, now } });
  } catch {
    fail(res, 500, 'Could not load market overview');
  }
});

router.get('/get', async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.start) || Number(req.query.page) || 1);
    const limit = Math.max(1, Number(req.query.limit) || 20);
    const filter = {};
    if (req.query.countryCode) filter.countryCode = code(req.query.countryCode);
    const [total, data] = await Promise.all([
      Market.countDocuments(filter),
      Market.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
    ]);
    res.json({ status: true, message: 'Retrive Market Successfully', total, data });
  } catch (err) {
    fail(res, 500, err.message);
  }
});

router.get('/getById/:id', async (req, res) => {
  try {
    if (!isObjectId(req.params.id)) return fail(res, 400, '无效的市场 ID');
    const data = await Market.findById(req.params.id);
    if (!data) return fail(res, 404, 'Market not found');
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    fail(res, 500, err.message);
  }
});

router.post('/store', async (req, res) => {
  const checked = validateMarketInput(req.body || {});
  if (!checked.ok) return fail(res, 400, checked.error);
  try {
    const duplicated = await Market.findOne({
      countryCode: checked.data.countryCode,
      languageTag: checked.data.languageTag,
    });
    if (duplicated) return fail(res, 409, '该国家与语言的市场已存在');
    const data = await Market.create(checked.data);
    res.json({ status: true, message: 'Market created', data });
  } catch (err) {
    if (err && err.code === 11000) return fail(res, 409, '该国家与语言的市场已存在');
    fail(res, 500, err.message);
  }
});

router.put('/update/:id', async (req, res) => {
  if (!isObjectId(req.params.id)) return fail(res, 400, '无效的市场 ID');
  try {
    const body = req.body || {};
    // 确认开关时，其他运营人员可能已更改币种。只写明确指定的目标状态。
    if (isStatusUpdate(body)) {
      const data = await Market.findByIdAndUpdate(req.params.id, { $set: { isActive: body.isActive } }, {
        returnDocument: 'after', runValidators: true,
      });
      if (!data) return fail(res, 404, 'Market not found');
      return res.json({ status: true, message: 'Market updated', data });
    }
    const checked = validateMarketInput(body);
    if (!checked.ok) return fail(res, 400, checked.error);
    const duplicated = await Market.findOne({
      countryCode: checked.data.countryCode,
      languageTag: checked.data.languageTag,
      _id: { $ne: req.params.id },
    });
    if (duplicated) return fail(res, 409, '该国家与语言的市场已存在');
    if (await OfferPrice.exists({ market: req.params.id, currencyCode: { $ne: checked.data.quoteCurrencyCode } })) {
      return fail(res, 409, 'Remove incompatible offers before changing currency');
    }
    await savePricingEdit(Market, req.params.id, body, checked.data, res);
  } catch (err) {
    if (err && err.code === 11000) return fail(res, 409, '该国家与语言的市场已存在');
    fail(res, 500, err.message);
  }
});

async function toggleMarket(idValue) {
  const id = isObjectId(idValue) ? idValue : null;
  if (!id) return { status: 400, body: { status: false, message: '无效的市场 ID' } };
  const market = await Market.findById(id);
  if (!market) return { status: 404, body: { status: false, message: 'Market not found' } };
  market.isActive = !market.isActive;
  await market.save();
  return { status: 200, body: { status: true, message: 'Updated successfully.', data: market } };
}

router.put('/handleSwitch/:id', async (req, res) => {
  try {
    const out = await toggleMarket(req.params.id);
    res.status(out.status).json(out.body);
  } catch (err) {
    fail(res, 500, err.message);
  }
});

router.put('/handleSwitch', async (req, res) => {
  try {
    const out = await toggleMarket(req.query.marketId);
    res.status(out.status).json(out.body);
  } catch (err) {
    fail(res, 500, err.message);
  }
});

router.delete('/delete/:id', async (req, res) => {
  if (!isObjectId(req.params.id)) return fail(res, 400, '无效的市场 ID');
  try {
    const market = await Market.findById(req.params.id);
    if (!market) return fail(res, 404, 'Market not found');
    const priceCount = await OfferPrice.countDocuments({ market: market._id });
    if (priceCount > 0) return fail(res, 409, '该市场仍存在报价，请先删除报价');
    await market.deleteOne();
    res.json({ status: true, message: 'Market deleted' });
  } catch (err) {
    fail(res, 500, err.message);
  }
});

// ---------- OfferPrice ----------

router.get('/offer/get', async (req, res) => {
  try {
    const filter = {};
    if (req.query.market) {
      if (!isObjectId(req.query.market)) return fail(res, 400, '无效的市场 ID');
      filter.market = req.query.market;
    }
    if (req.query.productType) filter.productType = String(req.query.productType);
    if (req.query.productId) filter.productId = String(req.query.productId);
    if (req.query.isActive !== undefined) filter.isActive = String(req.query.isActive) === 'true';
    const data = await OfferPrice.find(filter).sort({ market: 1, productType: 1, priceVersion: -1 });
    res.json({ status: true, message: 'Success', total: data.length, data });
  } catch (err) {
    fail(res, 500, err.message);
  }
});

router.get('/offer/getById/:id', async (req, res) => {
  try {
    if (!isObjectId(req.params.id)) return fail(res, 400, '无效的报价 ID');
    const data = await OfferPrice.findById(req.params.id);
    if (!data) return fail(res, 404, 'OfferPrice not found');
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    fail(res, 500, err.message);
  }
});

router.post('/offer/store', async (req, res) => {
  try {
    const body = req.body || {};
    if (!isObjectId(body.market)) return fail(res, 400, '无效的市场 ID');
    const market = await Market.findById(body.market);
    if (!market) return fail(res, 404, 'Market not found');
    const checked = validateOfferInput(body, market);
    if (!checked.ok) return fail(res, 400, checked.error);
    const data = await OfferPrice.create(checked.data);
    res.json({ status: true, message: 'OfferPrice created', data });
  } catch (err) {
    fail(res, 500, err.message);
  }
});

router.put('/offer/update/:id', async (req, res) => {
  if (!isObjectId(req.params.id)) return fail(res, 400, '无效的报价 ID');
  try {
    const input = req.body || {};
    const statusOnly = isStatusUpdate(input);
    let changes = { isActive: input.isActive };
    // 历史异常报价也要能单独停用。重新启用或修改其他字段仍须通过完整校验。
    if (!statusOnly || input.isActive) {
      const existing = await OfferPrice.findById(req.params.id);
      if (!existing) return fail(res, 404, 'OfferPrice not found');
      const body = { ...existing.toObject(), ...input };
      const market = await Market.findById(body.market);
      if (!market) return fail(res, 404, 'Market not found');
      const checked = validateOfferInput(body, market, { defaultStart: Object.hasOwn(input, 'effectiveFrom') });
      if (!checked.ok) return fail(res, 400, checked.error);
      if (!statusOnly) changes = checked.data;
      if (input.effectiveTo === '' || input.effectiveTo === null) changes.effectiveTo = null;
    }
    await savePricingEdit(OfferPrice, req.params.id, input, changes, res);
  } catch (err) {
    fail(res, 500, err.message);
  }
});

router.delete('/offer/delete/:id', async (req, res) => {
  if (!isObjectId(req.params.id)) return fail(res, 400, '无效的报价 ID');
  try {
    const data = await OfferPrice.findByIdAndDelete(req.params.id);
    if (!data) return fail(res, 404, 'OfferPrice not found');
    res.json({ status: true, message: 'OfferPrice deleted' });
  } catch (err) {
    fail(res, 500, err.message);
  }
});

module.exports = router;
module.exports.validateMarketInput = validateMarketInput;
module.exports.validateOfferInput = validateOfferInput;
