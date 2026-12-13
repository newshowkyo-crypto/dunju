'use strict';

/**
 * L37 目录搜索索引重建。
 *
 * 目的：为历史文档补齐派生字段 `languages` / `searchIndex`（模型 pre-save 只覆盖新建与 save() 更新）。
 *
 * - --preview 扫描并报告待更新数量，不写库；
 * - --apply   幂等重建：仅当现有值与重算结果不一致时更新。
 *
 * 独立脚本而非 migrate.js：后者是资金一致性迁移注册表，目录搜索形状混入会破坏其计数契约
 * （沿用 L36 localize-catalog.js 的同一条边界）。
 */

const mongoose = require('mongoose');
// 注册模型，CLI 才能 init() 建索引（脚本主流程不直接查询该模型）。
require('../models/MovieSeries');
const { connectDB, disconnectDB } = require('../config/db');
const {
  deriveLanguages,
  buildSearchTokens,
} = require('../lib/catalog-search');

function sameArray(a, b) {
  const left = Array.isArray(a) ? a : [];
  const right = Array.isArray(b) ? b : [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

/** 单条文档的目标派生值。 */
function desiredFields(doc) {
  return {
    languages: deriveLanguages(doc),
    searchIndex: buildSearchTokens(doc),
  };
}

/**
 * 扫描 movieseries，按需写入 languages / searchIndex。
 * dryRun=true 时只统计不写库。返回 { scanned, updated, sampleIds, dryRun }。
 */
async function rebuildCatalogSearch(db, { dryRun = false } = {}) {
  const collection = db.collection('movieseries');
  let scanned = 0;
  let updated = 0;
  const sampleIds = [];
  let batch = [];

  const flush = async () => {
    if (!batch.length) return;
    await collection.bulkWrite(batch, { ordered: false });
    batch = [];
  };

  const cursor = collection.find({});
  for await (const doc of cursor) {
    scanned += 1;
    const want = desiredFields(doc);
    if (sameArray(doc.languages, want.languages) && sameArray(doc.searchIndex, want.searchIndex)) {
      continue;
    }
    updated += 1;
    if (sampleIds.length < 5) sampleIds.push(String(doc._id));
    if (!dryRun) {
      batch.push({
        updateOne: {
          filter: { _id: doc._id },
          update: { $set: { languages: want.languages, searchIndex: want.searchIndex } },
        },
      });
      if (batch.length >= 500) await flush();
    }
  }
  await flush();
  return { scanned, updated, sampleIds, dryRun };
}

module.exports = {
  sameArray,
  desiredFields,
  rebuildCatalogSearch,
};

// ---- CLI ----
if (require.main === module) {
  const mode = process.argv[2] || '--preview';
  (async () => {
    try {
      await connectDB();
      // 确保派生字段上的索引存在（autoIndex 之外的显式保障）。
      await mongoose.model('MovieSeries').init();
      const db = mongoose.connection.db;
      if (mode === '--preview' || mode === '--status') {
        const report = await rebuildCatalogSearch(db, { dryRun: true });
        console.log(JSON.stringify({ mode: 'preview', ...report }, null, 2));
      } else if (mode === '--apply') {
        const report = await rebuildCatalogSearch(db, { dryRun: false });
        console.log(`[BuildCatalogIndex] 重建完成：${JSON.stringify(report)}`);
      } else {
        throw new Error(`未知模式：${mode}`);
      }
    } finally {
      await disconnectDB();
    }
  })().catch((error) => {
    console.error(error && error.stack ? error.stack : String(error));
    process.exitCode = 1;
  });
}
