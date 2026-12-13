const express = require('express');
const Currency = require('../models/Currency');
const Setting = require('../models/Setting');
const { adminAuth } = require('../middlewares/auth');
const { validId } = require('../lib/read-policy');
const { currencyScale } = require('../lib/market-pricing');
const { supportsTransactions } = require('../services/ledger');

const router = express.Router();
router.use(adminAuth);

function fields(input) {
  const row = {};
  for (const key of ['name', 'currencyCode', 'symbol', 'countryCode']) {
    if (typeof input[key] !== 'string' || input[key].trim().length > 64) return null;
    row[key] = input[key].trim();
  }
  row.currencyCode = row.currencyCode.toUpperCase();
  row.countryCode = row.countryCode.toUpperCase();
  if (!row.name || !row.symbol || currencyScale(row.currencyCode) == null) return null;
  return row;
}

function fail(res, status, message) {
  return res.status(status).json({ status: false, message });
}

// The client and checkout read the embedded site currency. An old default
// flag alone is not proof that a saved currency has taken effect.
function current(row, site) {
  return !!row.isDefault && (!site || ['name', 'symbol', 'currencyCode', 'countryCode']
    .every((key) => (row[key] || '') === (site[key] || '')));
}

router.get('/fetchCurrency', async (req, res) => {
  try {
    const [rows, setting] = await Promise.all([
      Currency.find().sort({ createdAt: -1, _id: -1 }).lean(),
      Setting.findOne().select('currency').lean(),
    ]);
    const site = setting?.currency || null;
    const data = rows.map((row) => ({ ...row, isDefault: current(row, site) }));
    res.json({
      status: true, data, site, scale: currencyScale(site?.currencyCode),
    });
  } catch {
    fail(res, 500, 'Could not read currencies');
  }
});

async function transact(write) {
  return (await supportsTransactions()) ? Currency.db.transaction(write) : write(null);
}

function idOf(req) {
  return req.params.id || req.query.currencyId || req.body?.currencyId || req.body?._id;
}

async function apply(row, session) {
  const currency = { ...fields(row), isDefault: true };
  await Setting.findOneAndUpdate({}, {
    $set: { currency }, $setOnInsert: { ...Setting.initialSwitches },
  }, { session, upsert: true, runValidators: true });
  await Currency.updateMany({ _id: { $ne: row._id }, isDefault: true }, { isDefault: false }, { session });
  row.isDefault = true;
  await row.save({ session });
}

async function save(req, res) {
  const create = req.method === 'POST';
  const id = idOf(req);
  if (!create && !validId(id)) return fail(res, 400, 'Invalid currency ID');
  try {
    const result = await transact(async (session) => {
      const row = create ? new Currency() : await Currency.findById(id).session(session);
      if (!row) return null;
      const input = fields({ ...row.toObject(), ...req.body });
      if (!input) return { error: 'Invalid currency' };
      const site = await Setting.findOne().select('currency').session(session).lean();
      const active = !create && current(row, site?.currency);
      if (active && row.currencyCode !== input.currencyCode) return { error: 'Switch currency before changing its code' };
      Object.assign(row, input);
      if (active) await apply(row, session);
      else {
        row.isDefault = false;
        await row.save({ session });
      }
      return { data: row };
    });
    if (!result) return fail(res, 404, 'Currency not found');
    if (result.error) return fail(res, 400, result.error);
    res.json({ status: true, data: result.data });
  } catch {
    fail(res, 500, 'Could not save currency');
  }
}

router.post('/create', save);
router.put(['/update', '/update/:id'], save);

router.delete(['/delete', '/delete/:id'], async (req, res) => {
  const id = idOf(req);
  if (!validId(id)) return fail(res, 400, 'Invalid currency ID');
  try {
    const data = await Currency.findOneAndDelete({ _id: id, isDefault: { $ne: true } });
    if (!data) return fail(res, 409, 'Default or missing currency');
    res.json({ status: true, data });
  } catch {
    fail(res, 500, 'Could not delete currency');
  }
});

router.put(['/setdefault', '/setdefault/:id'], async (req, res) => {
  const id = idOf(req);
  if (!validId(id)) return fail(res, 400, 'Invalid currency ID');
  try {
    const data = await transact(async (session) => {
      const row = await Currency.findById(id).session(session);
      if (!row || !fields(row)) return null;
      await apply(row, session);
      return row;
    });
    if (!data) return fail(res, 400, 'Invalid or missing currency');
    res.json({ status: true, data });
  } catch {
    fail(res, 500, 'Could not apply currency');
  }
});

module.exports = router;
