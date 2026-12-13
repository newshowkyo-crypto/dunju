const OfferPrice = require('../models/OfferPrice');
const { validId } = require('./read-policy');
const { loadSiteCurrency } = require('./market-display');
const { currencyScale } = require('./market-pricing');

function planActions(Model, kind) {
  const fields = ['price', 'offerPrice', 'productKey', 'bonusCoin', 'isActive',
    ...(kind === 'vip' ? ['tags', 'validity', 'validityType'] : ['icon', 'coin'])];

  async function save(req, res) {
    const create = req.method === 'POST';
    const body = req.body || {};
    const fail = (message) => res.status(400).json({ status: false, message });
    if (!create && !validId(req.params.id)) return fail('Invalid plan ID');
    try {
      const plan = create ? new Model() : await Model.findById(req.params.id);
      if (!plan) return res.status(404).json({ status: false, message: 'Plan not found' });
      if (typeof body.isActive !== 'undefined' && typeof body.isActive !== 'boolean') return fail('Invalid status');
      const keys = fields.filter((key) => Object.hasOwn(body, key));
      if (!keys.length) return fail('Missing plan values');
      for (const key of keys) plan[key] = body[key];
      // An operator must still be able to take a legacy invalid product offline.
      if (create || plan.isActive || keys.some((key) => key !== 'isActive')) {
        const currency = await loadSiteCurrency();
        if (body.priceCurrency && currency.code !== body.priceCurrency) {
          return res.status(409).json({ status: false, message: 'Currency changed' });
        }
        const factor = 10 ** (currencyScale(currency.code) ?? 2);
        const precise = (amount) => Number.isFinite(amount) && Number.isSafeInteger(Math.round(amount * factor))
          && Math.round(amount * factor) / factor === amount;
        if (!precise(plan.price) || plan.price <= 0 || !precise(plan.offerPrice)
          || plan.offerPrice < 0 || plan.offerPrice > plan.price) return fail('Invalid plan price');
        if (!Number.isSafeInteger(plan.bonusCoin) || plan.bonusCoin < 0) return fail('Invalid bonus');
        if (kind === 'coin') {
          if (!Number.isSafeInteger(plan.coin) || plan.coin <= 0 || !Number.isSafeInteger(plan.coin + plan.bonusCoin)) {
            return fail('Invalid coin quantity');
          }
        } else if (!Number.isSafeInteger(plan.validity) || plan.validity <= 0 ||
          !/^(day|month|year)s?$/i.test(plan.validityType)) return fail('Invalid duration');
      }
      await plan.save();
      res.json({ status: true, data: plan });
    } catch (err) {
      if (err.name === 'ValidationError' || err.name === 'CastError') return fail('Invalid plan');
      res.status(500).json({ status: false, message: 'Could not save plan' });
    }
  }

  async function remove(req, res) {
    const id = req.params.id;
    if (!validId(id)) return res.status(400).json({ status: false, message: 'Invalid plan ID' });
    try {
      if (await OfferPrice.exists({ productType: kind, productId: id })) {
        return res.status(409).json({ status: false, message: 'Plan has offers' });
      }
      const plan = await Model.findByIdAndDelete(id);
      if (!plan) return res.status(404).json({ status: false, message: 'Plan not found' });
      res.json({ status: true });
    } catch {
      res.status(500).json({ status: false, message: 'Could not delete plan' });
    }
  }

  return { save, remove };
}

module.exports = { planActions };
