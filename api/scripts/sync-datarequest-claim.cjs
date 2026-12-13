#!/usr/bin/env node
'use strict';

/**
 * L87：为删除请求台账回填唯一认领键（claimKey）并对齐唯一部分索引。
 *
 * 背景：V87-F 起同一主体（userHash）只允许存在一条删除台账，并发首次请求经
 * claimKey 原子 upsert + 唯一部分索引收敛为同一 requestId。历史库中已存在的
 * deletion 文档没有 claimKey（或为空串），直接建唯一索引会因多个 '' 冲突失败；
 * 且旧文档不标记会导致同一主体再次删除时绕过并发认领。
 *
 * 回填口径（幂等、可重复执行）：
 * - 每个 userHash 取 createdAt/_id 最新的一条 deletion，写 `del:<userHash>`；
 * - 其余同主体历史 deletion 写 `legacy:<requestId>`（requestId 本身唯一）；
 * - 已是 `del:` / `legacy:` 的文档保持不变；export 文档不参与。
 *
 * CLI：
 *   MONGO_URI=mongodb://127.0.0.1:27017/lumedrama node api/scripts/sync-datarequest-claim.cjs
 *   ... --dry-run        只输出计划，不写库、不动索引
 *   ... --drop-index     先删除 drq_one_deletion_per_subject 再回填并重建
 *                        （用于索引已存在但口径过期/需强制重建的场景）
 *
 * 生产保护：NODE_ENV=production 时必须显式 ALLOW_PRODUCTION_INDEX_SYNC=1。
 * 本脚本只改 claimKey 字段与索引，不改业务数据；执行前仍建议备份。
 */

const mongoose = require('mongoose');

const INDEX_NAME = 'drq_one_deletion_per_subject';

function fail(message, code) {
  console.error(`[sync-datarequest-claim] ${message}`);
  process.exitCode = code || 1;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(argv) {
  const flags = { dryRun: false, dropIndex: false };
  for (const arg of argv) {
    if (arg === '--dry-run') flags.dryRun = true;
    else if (arg === '--drop-index') flags.dropIndex = true;
    else if (arg === '--help' || arg === '-h') {
      flags.help = true;
    } else {
      fail(`未知参数：${arg}（支持 --dry-run / --drop-index）`, 64);
    }
  }
  return flags;
}

function samePartial(a, b) {
  return JSON.stringify(a || null) === JSON.stringify(b || null);
}

/**
 * V87-M：定向维护认领索引，绝不调用 Model.syncIndexes()——那会删除库中未在 schema
 * 声明的独立运维索引。只处理本脚本自己负责的 drq_one_deletion_per_subject：
 * - 不存在：按 schema 口径创建；
 * - 存在且规格一致：保持不动；
 * - 存在但规格不符：仅删除该同名索引后重建（不触碰其它索引）。
 */
async function ensureClaimIndex(Model) {
  const expected = {
    key: { claimKey: 1 },
    name: INDEX_NAME,
    unique: true,
    partialFilterExpression: { type: 'deletion', claimKey: { $type: 'string' } },
  };
  const indexes = await Model.collection.indexes();
  const existing = indexes.find((idx) => idx.name === INDEX_NAME);
  if (existing) {
    const matches =
      !!existing.unique &&
      String(existing.key && existing.key.claimKey) === '1' &&
      samePartial(existing.partialFilterExpression, expected.partialFilterExpression);
    if (matches) return { created: false, rebuilt: false };
    await Model.collection.dropIndex(INDEX_NAME);
  }
  await Model.collection.createIndex(expected.key, {
    name: expected.name,
    unique: expected.unique,
    partialFilterExpression: expected.partialFilterExpression,
  });
  return { created: !existing, rebuilt: !!existing };
}

async function waitForClaimIndex(Model, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let indexes = [];
    try {
      indexes = await Model.collection.indexes();
    } catch {
      indexes = [];
    }
    const found = indexes.find((idx) => idx.name === INDEX_NAME);
    if (
      found &&
      !!found.unique &&
      String(found.key && found.key.claimKey) === '1' &&
      samePartial(found.partialFilterExpression, { type: 'deletion', claimKey: { $type: 'string' } })
    ) {
      return found;
    }
    if (Date.now() > deadline) {
      throw new Error(`索引 ${INDEX_NAME} 未在 ${timeoutMs}ms 内就绪或规格不符`);
    }
    await sleep(100);
  }
}

function planFor(docs) {
  // docs 需按 userHash 分组且组内按 createdAt/_id 降序（最新在前）。
  const groups = new Map();
  for (const doc of docs) {
    const hash = String(doc.userHash || '');
    if (!groups.has(hash)) groups.set(hash, []);
    groups.get(hash).push(doc);
  }
  const plan = [];
  for (const [hash, rows] of groups) {
    rows.sort((a, b) => {
      const at = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const bt = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      if (at !== bt) return bt - at;
      return String(b._id).localeCompare(String(a._id));
    });
    rows.forEach((doc, index) => {
      const wanted = index === 0 ? `del:${hash}` : `legacy:${doc.requestId}`;
      const current = typeof doc.claimKey === 'string' ? doc.claimKey : '';
      if (current === wanted) return;
      plan.push({ requestId: doc.requestId, userHash: hash, from: current, to: wanted });
    });
  }
  return plan;
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log('用法: MONGO_URI=<uri> node api/scripts/sync-datarequest-claim.cjs [--dry-run] [--drop-index]');
    return;
  }

  const uri = process.env.MONGO_URI;
  if (!uri || typeof uri !== 'string') {
    fail('缺少 MONGO_URI', 78);
    return;
  }
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_PRODUCTION_INDEX_SYNC !== '1') {
    fail('生产环境需显式 ALLOW_PRODUCTION_INDEX_SYNC=1 才允许回填与索引同步', 78);
    return;
  }

  await mongoose.connect(uri);
  try {
    const DataRequest = require('../models/DataRequest');

    if (flags.dropIndex) {
      if (flags.dryRun) {
        console.log(JSON.stringify({ dryRun: true, dropIndex: true, note: '干跑：不删除索引' }, null, 2));
      } else {
        try {
          await DataRequest.collection.dropIndex(INDEX_NAME);
          console.log(`已删除索引 ${INDEX_NAME}`);
        } catch (err) {
          if (!err || String(err.message || err).includes('ns not found')) throw err;
          console.log(`索引 ${INDEX_NAME} 不存在，跳过删除`);
        }
      }
    }

    // 只用原生查询读取，避免 mongoose 默认值把缺失 claimKey 读成 ''。
    const docs = await DataRequest.collection
      .find({ type: 'deletion' }, { projection: { requestId: 1, userHash: 1, claimKey: 1, createdAt: 1, _id: 1 } })
      .toArray();

    const plan = planFor(docs);
    const emptyClaimKey = docs.filter((doc) => typeof doc.claimKey !== 'string' || doc.claimKey === '').length;
    const report = {
      dryRun: !!flags.dryRun,
      dropIndex: !!flags.dropIndex,
      deletionDocs: docs.length,
      missingOrEmptyClaimKey: emptyClaimKey,
      plannedUpdates: plan.length,
      updates: [],
    };

    if (!flags.dryRun) {
      for (const item of plan) {
        const res = await DataRequest.collection.updateOne(
          { requestId: item.requestId },
          { $set: { claimKey: item.to } }
        );
        report.updates.push({ requestId: item.requestId, claimKey: item.to, modified: res.modifiedCount === 1 });
      }
    } else {
      report.updates = plan.map((item) => ({ requestId: item.requestId, claimKey: item.to }));
    }

    // 无论是否干跑都不在干跑模式建索引；实际模式定向建立/对齐唯一部分索引，
    // 不做全量 syncIndexes，避免误删库中独立的运维索引。
    if (!flags.dryRun) {
      try {
        const indexPlan = await ensureClaimIndex(DataRequest);
        const index = await waitForClaimIndex(DataRequest);
        report.index = {
          name: index.name,
          unique: !!index.unique,
          partialFilterExpression: index.partialFilterExpression || null,
          created: !!indexPlan.created,
          rebuilt: !!indexPlan.rebuilt,
        };
        const remaining = await DataRequest.collection.countDocuments({
          type: 'deletion',
          claimKey: '',
        });
        report.remainingEmptyClaimKey = remaining;
        // 执行后复查：库中全部索引数量不得因本脚本减少（保护独立运维索引）。
        report.totalIndexes = (await DataRequest.collection.indexes()).length;
      } catch (err) {
        report.indexError = String((err && err.message) || err);
      }
    }

    console.log(JSON.stringify(report, null, 2));
    if (report.plannedUpdates > 0 && flags.dryRun) process.exitCode = 0;
    if (report.indexError) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  fail(err && err.stack ? err.stack : String(err), 1);
});
