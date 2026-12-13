'use strict';

/**
 * L36 内容本地化回填（见 docs/plans/adr-localized-catalog.md）。
 *
 * 目的：把既有中文单语数据补成「默认语言条目」，让新引入的 *Localized 字段有确定起点。
 *
 * - --preview  只统计不写库；
 * - --apply    幂等回填，只补缺失键，不覆盖运营已录入的任何语种；
 * - --rollback 仅撤销带本迁移标记（__catalogLocalizedAt）的字段，保留此后的人工编辑；
 * - --status   输出待回填数量。
 *
 * 不并入 migrate.js：后者是资金一致性迁移注册表，内容形状回填混进去会破坏其计数契约。
 */

const mongoose = require('mongoose');
const { connectDB, disconnectDB } = require('../config/db');

const MARKER = '__catalogLocalizedAt';
const DEFAULT_LOCALE = 'zh-CN';

function asMap(value) {
  if (!value) return {};
  if (typeof value.forEach === 'function' && typeof value.entries === 'function') {
    const out = {};
    value.forEach((v, k) => {
      out[String(k)] = v;
    });
    return out;
  }
  return { ...value };
}

function hasDefaultEntry(map, field) {
  const plain = asMap(map);
  return typeof plain[DEFAULT_LOCALE] === 'string' && plain[DEFAULT_LOCALE].trim() !== '';
}

async function planCollection(db, name, needs) {
  const cursor = db.collection(name).find(needs);
  const ids = await cursor.map((doc) => String(doc._id)).toArray();
  return { total: ids.length, sampleIds: ids.slice(0, 5) };
}

/** 预览：返回各集合待回填数量与样例 _id，不写库。 */
async function previewLocalization(db) {
  return {
    movieseries: await planCollection(db, 'movieseries', {
      $or: [
        { 'nameLocalized.zh-CN': { $exists: false } },
        { publishAt: { $exists: false } },
        { allowedRegions: { $exists: false } },
        { takedownStatus: { $exists: false } },
      ],
    }),
    categories: await planCollection(db, 'categories', {
      'nameLocalized.zh-CN': { $exists: false },
    }),
    contentpages: await planCollection(db, 'contentpages', {
      $or: [
        { 'titleLocalized.zh-CN': { $exists: false } },
        { 'descriptionLocalized.zh-CN': { $exists: false } },
      ],
    }),
  };
}

async function applyLocalization(db) {
  const now = new Date();
  const report = { movieseries: 0, categories: 0, contentpages: 0 };

  // ---- 剧集 ----
  const seriesCursor = db.collection('movieseries').find({
    $or: [
      { [MARKER]: { $exists: false } },
      { 'nameLocalized.zh-CN': { $exists: false } },
      { publishAt: { $exists: false } },
      { allowedRegions: { $exists: false } },
      { takedownStatus: { $exists: false } },
    ],
  });
  for await (const doc of seriesCursor) {
    const map = asMap(doc.nameLocalized);
    const aliases = asMap(doc.aliasesLocalized);
    const thumbnail = asMap(doc.thumbnailLocalized);
    const banner = asMap(doc.bannerLocalized);
    const description = asMap(doc.descriptionLocalized);
    const $set = {};

    if (typeof map[DEFAULT_LOCALE] !== 'string' && typeof doc.name === 'string' && doc.name) {
      $set['nameLocalized.zh-CN'] = doc.name;
    }
    if (
      typeof description[DEFAULT_LOCALE] !== 'string' &&
      typeof doc.description === 'string' &&
      doc.description
    ) {
      $set['descriptionLocalized.zh-CN'] = doc.description;
    }
    if (
      typeof thumbnail[DEFAULT_LOCALE] !== 'string' &&
      typeof doc.thumbnail === 'string' &&
      doc.thumbnail
    ) {
      $set['thumbnailLocalized.zh-CN'] = doc.thumbnail;
    }
    if (typeof banner[DEFAULT_LOCALE] !== 'string' && typeof doc.banner === 'string' && doc.banner) {
      $set['bannerLocalized.zh-CN'] = doc.banner;
    }
    if (typeof aliases[DEFAULT_LOCALE] === 'undefined') {
      $set['aliasesLocalized.zh-CN'] = [];
    }
    if (doc.publishAt == null) {
      // 发布时间缺省回退上线日期；两者都缺省时由 schema 默认 Date.now 兜底
      $set.publishAt = doc.releaseDate instanceof Date ? doc.releaseDate : new Date();
    }
    if (!Array.isArray(doc.allowedRegions)) {
      $set.allowedRegions = [];
    }
    if (typeof doc.takedownStatus !== 'string') {
      $set.takedownStatus = 'published';
    }
    $set[MARKER] = now;

    if (Object.keys($set).length > 1 || $set[MARKER] === undefined) {
      await db
        .collection('movieseries')
        .updateOne({ _id: doc._id }, { $set });
      report.movieseries += 1;
    }
  }

  // ---- 分类 ----
  const categoryCursor = db.collection('categories').find({
    $or: [{ [MARKER]: { $exists: false } }, { 'nameLocalized.zh-CN': { $exists: false } }],
  });
  for await (const doc of categoryCursor) {
    const map = asMap(doc.nameLocalized);
    const $set = {};
    if (typeof map[DEFAULT_LOCALE] !== 'string' && typeof doc.name === 'string' && doc.name) {
      $set['nameLocalized.zh-CN'] = doc.name;
    }
    $set[MARKER] = now;
    await db.collection('categories').updateOne({ _id: doc._id }, { $set });
    report.categories += 1;
  }

  // ---- CMS 内容页 ----
  const pageCursor = db.collection('contentpages').find({
    $or: [
      { [MARKER]: { $exists: false } },
      { 'titleLocalized.zh-CN': { $exists: false } },
      { 'descriptionLocalized.zh-CN': { $exists: false } },
    ],
  });
  for await (const doc of pageCursor) {
    const title = asMap(doc.titleLocalized);
    const description = asMap(doc.descriptionLocalized);
    const $set = {};
    if (typeof title[DEFAULT_LOCALE] !== 'string' && typeof doc.title === 'string' && doc.title) {
      $set['titleLocalized.zh-CN'] = doc.title;
    }
    if (
      typeof description[DEFAULT_LOCALE] !== 'string' &&
      typeof doc.description === 'string' &&
      doc.description
    ) {
      $set['descriptionLocalized.zh-CN'] = doc.description;
    }
    $set[MARKER] = now;
    await db.collection('contentpages').updateOne({ _id: doc._id }, { $set });
    report.contentpages += 1;
  }

  return report;
}

async function rollbackLocalization(db) {
  const markerFilter = { [MARKER]: { $exists: true } };
  const seriesUnset = {
    nameLocalized: '',
    descriptionLocalized: '',
    thumbnailLocalized: '',
    bannerLocalized: '',
    aliasesLocalized: '',
    publishAt: '',
    allowedRegions: '',
    takedownStatus: '',
    takedownAt: '',
    [MARKER]: '',
  };
  const categoryUnset = { nameLocalized: '', [MARKER]: '' };
  const pageUnset = { titleLocalized: '', descriptionLocalized: '', [MARKER]: '' };

  const movieseries = await db
    .collection('movieseries')
    .updateMany(markerFilter, { $unset: seriesUnset });
  const categories = await db
    .collection('categories')
    .updateMany(markerFilter, { $unset: categoryUnset });
  const contentpages = await db
    .collection('contentpages')
    .updateMany(markerFilter, { $unset: pageUnset });

  return {
    movieseries: movieseries.modifiedCount,
    categories: categories.modifiedCount,
    contentpages: contentpages.modifiedCount,
  };
}

module.exports = {
  MARKER,
  DEFAULT_LOCALE,
  previewLocalization,
  applyLocalization,
  rollbackLocalization,
};

// ---- CLI ----
if (require.main === module) {
  const mode = process.argv[2] || '--preview';
  (async () => {
    await connectDB();
    const db = mongoose.connection.db;
    try {
      if (mode === '--preview' || mode === '--status') {
        const plan = await previewLocalization(db);
        console.log(JSON.stringify({ mode: 'preview', plan }, null, 2));
      } else if (mode === '--apply') {
        const report = await applyLocalization(db);
        console.log(`[LocalizeCatalog] 回填完成：${JSON.stringify(report)}`);
      } else if (mode === '--rollback') {
        const report = await rollbackLocalization(db);
        console.log(`[LocalizeCatalog] 回滚完成：${JSON.stringify(report)}`);
      } else {
        throw new Error(`未知模式：${mode}`);
      }
    } finally {
      await disconnectDB();
    }
  })().catch((error) => {
    console.error('[LocalizeCatalog] 失败:', error.message);
    process.exitCode = 1;
    disconnectDB().finally(() => process.exit(1));
  });
}
