#!/usr/bin/env node
'use strict';

/**
 * L92/L107：为邮件令牌、限流桶与发件 outbox 定向启用/核对 TTL 与唯一索引。
 *
 * 背景：EmailToken / RateLimitEntry / EmailOutbox 的 schema 已声明所需索引，
 * 但已有库不会因应用启动自动建索引（MongoDB TTL 依赖 mongod 后台任务）。
 *
 * L107 口径：
 * - 默认差异预览，预览零写入、不创建集合；
 * - --apply 才执行，且只定向 createIndex，保留库中独立运维索引；
 * - 同键冲突先输出明确计划，需显式 --rebuild-conflicts 才允许删除并重建该索引；
 * - 执行前后核对实际连接库、目标分类与显式批准，事后复查索引总数不减。
 *
 * CLI：
 *   MONGO_URI=mongodb://127.0.0.1:27017/lumedrama \
 *     node api/scripts/sync-email-indexes.cjs [--apply] [--rebuild-conflicts]
 *
 * 生产保护：NODE_ENV=production 永不执行；生产分类库名必须显式
 * ALLOW_PRODUCTION_INDEX_SYNC=1。仍建议先备份并在低峰执行。
 */

const mongoose = require('mongoose');
const {
  MANAGED_INDEX_SPECS,
  OUTBOX_RETENTION_DAYS,
  assertManagedSpecsMatchSchemas,
  indexMatchesSpec,
  sameKey,
  safeIndexInfo,
  verifyMaintenanceTarget,
} = require('./lib/email-maintenance');

function fail(message, code) {
  console.error(`[sync-email-indexes] ${message}`);
  process.exitCode = code || 1;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(argv) {
  const flags = { dryRun: true, rebuildConflicts: false, help: false };
  for (const arg of argv) {
    if (arg === '--apply') flags.dryRun = false;
    else if (arg === '--rebuild-conflicts') flags.rebuildConflicts = true;
    else if (arg === '--help' || arg === '-h') flags.help = true;
    else fail(`未知参数：${arg}（支持 --apply / --rebuild-conflicts）`, 64);
  }
  return flags;
}

async function listIndexesSafe(collection) {
  try {
    return await collection.indexes();
  } catch {
    // 集合尚不存在时按空索引集处理；预览因此不会隐式建集合。
    return [];
  }
}

/** 为单个集合生成差异计划。 */
function planIndexes(current, specs) {
  return specs.map((spec) => {
    const byName = current.find((idx) => idx.name === spec.name);
    if (byName) {
      return indexMatchesSpec(byName, spec)
        ? { name: spec.name, key: spec.key, status: 'kept', action: null, existing: safeIndexInfo(byName) }
        : {
            name: spec.name,
            key: spec.key,
            status: 'conflict',
            action: 'drop-and-recreate',
            existing: safeIndexInfo(byName),
          };
    }
    const byKey = current.find((idx) => sameKey(idx.key, spec.key));
    if (byKey) {
      return indexMatchesSpec(byKey, spec)
        ? { name: spec.name, key: spec.key, status: 'kept-alias', action: null, existing: safeIndexInfo(byKey) }
        : {
            name: spec.name,
            key: spec.key,
            status: 'conflict',
            action: 'drop-and-recreate',
            existing: safeIndexInfo(byKey),
          };
    }
    return { name: spec.name, key: spec.key, status: 'missing', action: 'create', existing: null };
  });
}

async function waitForManagedIndexes(collection, specs, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const indexes = await listIndexesSafe(collection);
    const ready = specs.every((spec) => indexes.some((idx) => indexMatchesSpec(idx, spec)));
    if (ready) return;
    if (Date.now() > deadline) {
      throw new Error(`${collection.collectionName} 托管索引未在 ${timeoutMs}ms 内全部就绪`);
    }
    await sleep(100);
  }
}

function createOptions(spec) {
  const options = { name: spec.name };
  if (spec.unique !== undefined) options.unique = !!spec.unique;
  if (spec.sparse !== undefined) options.sparse = !!spec.sparse;
  if (spec.expireAfterSeconds !== undefined) options.expireAfterSeconds = spec.expireAfterSeconds;
  if (spec.partialFilterExpression !== undefined) {
    options.partialFilterExpression = spec.partialFilterExpression;
  }
  return options;
}

function opsIndexesOf(before, specs) {
  return before.filter((idx) => !specs.some((spec) => spec.name === idx.name || sameKey(idx.key, spec.key)));
}

function buildReport({ mode, flags, database, beforeMap, afterMap, planned, stats }) {
  const collections = {};
  for (const [name, before] of Object.entries(beforeMap)) {
    const after = afterMap[name];
    const specs = MANAGED_INDEX_SPECS[name];
    const opsBefore = opsIndexesOf(before, specs);
    collections[name] = {
      indexesBefore: before.length,
      indexesAfter: after.length,
      opsIndexesPreserved: opsBefore.every((idx) => after.some((row) => row.name === idx.name)),
      created: stats[name].created,
      rebuilt: stats[name].rebuilt,
      refused: stats[name].refused,
      planned: planned[name],
    };
  }
  return {
    mode,
    rebuildConflicts: !!flags.rebuildConflicts,
    retentionDays: OUTBOX_RETENTION_DAYS,
    database,
    collections,
  };
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log('用法: MONGO_URI=<uri> node api/scripts/sync-email-indexes.cjs [--apply] [--rebuild-conflicts]');
    return;
  }

  const uri = process.env.MONGO_URI;
  if (!uri || typeof uri !== 'string') {
    fail('缺少 MONGO_URI', 78);
    return;
  }

  // 关闭隐式建索引/建集合：脚本只按差异计划定向 createIndex。
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  try {
    const EmailToken = require('../models/EmailToken');
    const RateLimitEntry = require('../models/RateLimitEntry');
    const EmailOutbox = require('../models/EmailOutbox');
    const models = { emailTokens: EmailToken, rateLimitEntries: RateLimitEntry, emailOutbox: EmailOutbox };

    const target = verifyMaintenanceTarget({
      connection: mongoose.connection,
      mongoUri: uri,
      nodeEnv: process.env.NODE_ENV,
      allowFlagName: 'ALLOW_PRODUCTION_INDEX_SYNC',
    });
    if (!target.allowed) {
      fail(target.reasons.join('；'), 78);
      return;
    }

    assertManagedSpecsMatchSchemas(models);

    const beforeMap = {};
    const planned = {};
    for (const [name, Model] of Object.entries(models)) {
      const before = await listIndexesSafe(Model.collection);
      beforeMap[name] = before;
      planned[name] = planIndexes(before, MANAGED_INDEX_SPECS[name]);
    }

    const stats = {};
    for (const name of Object.keys(models)) stats[name] = { created: 0, rebuilt: 0, refused: 0 };

    let refused = false;
    if (!flags.dryRun) {
      for (const [name, Model] of Object.entries(models)) {
        for (const entry of planned[name]) {
          if (entry.status === 'kept' || entry.status === 'kept-alias') continue;
          if (entry.status === 'conflict' && !flags.rebuildConflicts) {
            fail(
              `索引冲突需显式 --rebuild-conflicts 才允许重建：${name}.${entry.name}（现有 ${entry.existing.name}）`,
              78
            );
            stats[name].refused += 1;
            refused = true;
            continue;
          }
          const spec = MANAGED_INDEX_SPECS[name].find((row) => row.name === entry.name);
          if (entry.status === 'conflict') {
            await Model.collection.dropIndex(entry.existing.name);
          }
          await Model.collection.createIndex(spec.key, createOptions(spec));
          stats[name][entry.status === 'conflict' ? 'rebuilt' : 'created'] += 1;
        }
      }
    }

    const afterMap = {};
    if (refused) {
      // 存在未批准冲突时保留现场，不继续执行任何写入。
      for (const [name, before] of Object.entries(beforeMap)) afterMap[name] = before;
      console.log(JSON.stringify(buildReport({ mode: 'apply', flags, database: target.database, beforeMap, afterMap, planned, stats }), null, 2));
      return;
    }

    if (!flags.dryRun) {
      for (const [name, Model] of Object.entries(models)) {
        try {
          await waitForManagedIndexes(Model.collection, MANAGED_INDEX_SPECS[name]);
        } catch (err) {
          fail(String((err && err.message) || err), 1);
          return;
        }
      }
    }
    for (const [name, Model] of Object.entries(models)) {
      afterMap[name] = flags.dryRun ? beforeMap[name] : await listIndexesSafe(Model.collection);
    }

    console.log(
      JSON.stringify(
        buildReport({
          mode: flags.dryRun ? 'dry-run' : 'apply',
          flags,
          database: target.database,
          beforeMap,
          afterMap,
          planned,
          stats,
        }),
        null,
        2
      )
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  fail(err && err.stack ? err.stack : String(err), 1);
});
