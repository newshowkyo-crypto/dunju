const express = require('express');
const ContentPage = require('../models/ContentPage');
const Setting = require('../models/Setting');
const { adminAuth } = require('../middlewares/auth');
const { validId } = require('../lib/read-policy');
const { LOCALE_TAGS, DEFAULT_LOCALE, coerceLocalizedMap, pickLocalized } = require('../lib/localized');
const { sanitizeContentPageFields, resolveContactPlaceholders } = require('../services/cms-sanitizer');

const router = express.Router();
router.use(adminAuth);

const error = (res, status, code) => res.status(status).json({ status: false, code });
const slugFor = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function validMap(map, max) {
  return map && typeof map === 'object' && !Array.isArray(map) &&
    Object.entries(map).every(([tag, value]) => LOCALE_TAGS.includes(tag) && typeof value === 'string' && value.length <= max);
}

function parsePage(body) {
  if (!validMap(body.titleLocalized, 160) || !validMap(body.descriptionLocalized, 50000) ||
      !Number.isInteger(body.sortOrder) || Math.abs(body.sortOrder) > 9999 ||
      typeof body.isActive !== 'boolean') return null;
  const titleLocalized = coerceLocalizedMap(body.titleLocalized);
  const descriptionLocalized = coerceLocalizedMap(body.descriptionLocalized);
  const fields = sanitizeContentPageFields({
    titleLocalized, descriptionLocalized, title: titleLocalized[DEFAULT_LOCALE],
    description: descriptionLocalized[DEFAULT_LOCALE], sortOrder: body.sortOrder, isActive: body.isActive,
  });
  if (!fields.title) return null;
  for (const tag of LOCALE_TAGS) {
    const text = fields.descriptionLocalized[tag]?.replace(/<[^>]*>|&nbsp;/gi, '').trim();
    if (titleLocalized[tag] ? !text : descriptionLocalized[tag]) return null;
  }
  return fields;
}

router.get('/', async (_req, res) => {
  try {
    const data = await ContentPage.find().sort({ sortOrder: 1, createdAt: -1 }).lean();
    res.set('Cache-Control', 'no-store').json({ status: true, data, defaultLocale: DEFAULT_LOCALE });
  } catch {
    error(res, 500, 'READ_FAILED');
  }
});

router.post('/preview', async (req, res) => {
  try {
    const fields = parsePage(req.body || {});
    if (!fields) return error(res, 400, 'INVALID_PAGE');
    const setting = await Setting.findOne().select('contactEmail').lean();
    const title = pickLocalized(fields, 'title', req.body.locale);
    const description = pickLocalized(fields, 'description', req.body.locale);
    res.json({ status: true, data: { title: title.value, source: description.source,
      html: resolveContactPlaceholders(description.value, setting?.contactEmail) } });
  } catch {
    error(res, 500, 'PREVIEW_FAILED');
  }
});

router.post('/', async (req, res) => {
  try {
    const fields = parsePage(req.body || {});
    const slug = req.body?.slug;
    if (!fields || typeof slug !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 80 ||
        ['fandom', 'terms-of-service', 'privacy-policy'].includes(slug)) return error(res, 400, 'INVALID_PAGE');
    const existing = await ContentPage.find().select('name').lean();
    if (existing.some((p) => slugFor(p.name) === slug)) return error(res, 409, 'DUPLICATE_SLUG');
    const data = await ContentPage.create({ ...fields, name: slug, slug });
    res.status(201).json({ status: true, data });
  } catch (err) {
    if (err.code === 11000) return error(res, 409, 'DUPLICATE_SLUG');
    error(res, 500, 'SAVE_FAILED');
  }
});

router.put('/:id', async (req, res) => {
  try {
    const fields = parsePage(req.body || {});
    if (!fields || !validId(req.params.id) || !Number.isFinite(Date.parse(req.body.updatedAt))) {
      return error(res, 400, 'INVALID_PAGE');
    }
    const data = await ContentPage.findOneAndUpdate(
      { _id: req.params.id, updatedAt: new Date(req.body.updatedAt) },
      { $set: fields }, { returnDocument: 'after', runValidators: true }
    );
    if (!data) return error(res, 409, 'VERSION_CONFLICT');
    res.json({ status: true, data });
  } catch {
    error(res, 500, 'SAVE_FAILED');
  }
});

module.exports = router;
