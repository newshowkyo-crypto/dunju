'use strict';

/**
 * 版本化迁移（L04）。
 *
 * - 幂等：以 __dbMigrations.applied 记录为准，重复执行只应用未记录的迁移；
 * - 可回退/前滚：down() 精确撤销本次写入，随后可再次 up()；
 * - 资金一致：对账修复只在存在差额时入账，并以唯一键防重复。
 *
 * CLI：node scripts/migrate.js [--status|--rollback|--apply]
 *      node scripts/migrate.js backup <备份目录>
 *      node scripts/migrate.js restore <备份文件>
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
// 备份使用 BSON EJSON：普通 JSON.stringify 会把 ObjectId/Date 降级为字符串，
// 恢复后 _id 类型与引用关系会被静默破坏（见 test/migrate.test.js 往返用例）。
const { EJSON } = require('bson');
const { connectDB, disconnectDB } = require('../config/db');

const STATE_COLLECTION = '__dbMigrations';
const JOURNAL_COLLECTION = '__dbMigrationJournal';
const MIGRATION_VERSION = '20261209120000';

const { ObjectId } = mongoose.Types;

// ---- 资金对账与修复 ----

async function readLedger(db) {
  const users = await db.collection('users').find({}).toArray();
  const coinHistories = await db.collection('coinhistories').find({}).toArray();
  const paymentHistories = await db.collection('paymenthistories').find({}).toArray();
  return { users, coinHistories, paymentHistories };
}

function expectedLedger(user, coinHistories, paymentHistories) {
  const mine = coinHistories.filter((h) => String(h.userId) === String(user._id));
  const payments = paymentHistories.filter(
    (p) => String(p.user) === String(user._id) && p.planType === 'coin'
  );
  const rewardCoin = mine.filter((h) => h.coin > 0).reduce((acc, h) => acc + h.coin, 0);
  const purchasedCoin = payments.reduce((acc, p) => acc + p.coin, 0);
  const coins = mine.reduce((acc, h) => acc + h.coin, 0) + purchasedCoin;
  return { coins, coin: coins, rewardCoin, purchasedCoin };
}

// 修复流水的固定方向与金额：type=9（ledgerFix），金额为迁移时账户的缺口。
// 迁移可重复执行/可回滚：修复记录只写入一次，再次执行按同一口径校验。
const LEDGER_FIX_TYPE = 9;
const fixUniqueId = (userId) => `migrate-ledger-${MIGRATION_VERSION}-${userId}`;

/** 已有修复流水时的应有余额：流水净额（含修复） + 套餐金币。 */
function coinsWithExistingFix(user, coinHistories, paymentHistories) {
  const mine = coinHistories.filter((h) => String(h.userId) === String(user._id));
  const payments = paymentHistories.filter(
    (p) => String(p.user) === String(user._id) && p.planType === 'coin'
  );
  return mine.reduce((acc, h) => acc + h.coin, 0) + payments.reduce((acc, p) => acc + p.coin, 0);
}

async function reconcileUserLedger(db, user) {
  const { coinHistories, paymentHistories } = await readLedger(db);
  const expected = expectedLedger(user, coinHistories, paymentHistories);
  const current = {
    coins: Number(user.coins) || 0,
    coin: Number(user.coin) || 0,
    rewardCoin: Number(user.rewardCoin) || 0,
    purchasedCoin: Number(user.purchasedCoin) || 0,
  };

  // 口径定义（自洽闭合）：
  //   自洽条件 coins === 流水净额(含修复) + 套餐购买金币
  //   奖励币 rewardCoin = 正向流水合计（不含修复）
  //   已购币 purchasedCoin = 套餐金币合计
  // 迁移策略：保留账户现有余额（视为业务真实值），补一条 type=9 差额流水让流水口径追上余额。
  //   修复金额 = 当前余额 - （原流水净额 + 套餐）
  // 这样修复后 (原流水 + 修复) + 套餐 == 当前余额，重复执行漂移恒为 0。
  const originalNet = coinHistories
    .filter((h) => String(h.userId) === String(user._id) && h.type !== LEDGER_FIX_TYPE)
    .reduce((acc, h) => acc + Number(h.coin || 0), 0);
  const coinPurchased = paymentHistories
    .filter((p) => String(p.user) === String(user._id) && p.planType === 'coin')
    .reduce((acc, p) => acc + Number(p.coin || 0), 0);
  const target = Number(current.coins); // 以账户现有余额为准
  const drift = target - (originalNet + coinPurchased);
  const splitOk =
    Number(current.rewardCoin) === expected.rewardCoin &&
    Number(current.purchasedCoin) === coinPurchased;

  const existingFix = coinHistories.find((h) => h.uniqueId === fixUniqueId(user._id));

  if (existingFix) {
    // 已修复过：漂移必须为 0，否则说明数据又变化了，报人工核对而不是静默再修。
    if (drift !== 0) {
      throw new Error(
        `用户 ${user._id} 已有迁移修复流水但漂移未消除：coins=${current.coins}，原流水+套餐=${originalNet + coinPurchased}，需人工核对`
      );
    }
    return { repaired: false, delta: 0 };
  }

  if (drift === 0 && splitOk) {
    return { repaired: false, delta: 0 };
  }

  // 需要修复：快照 -> 写差额流水 -> 校正拆分字段（余额保持不变）。
  const snapshotBeforeFix = {
    coins: current.coins,
    coin: current.coin,
    rewardCoin: current.rewardCoin,
    purchasedCoin: current.purchasedCoin,
  };
  const fixAmount = drift; // 让 (originalNet + fixAmount) + coinPurchased == target
  if (fixAmount !== 0) {
    await db.collection('coinhistories').insertOne({
      userId: user._id,
      videoId: null,
      movieSeries: null,
      type: LEDGER_FIX_TYPE,
      coin: fixAmount,
      price: 0,
      offerPrice: 0,
      paymentGateway: '',
      uniqueId: fixUniqueId(user._id),
      date: '',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }
  // 自洽校验：新流水净额 + 套餐 == 当前余额
  const afterNet = originalNet + fixAmount;
  assert.equal(afterNet + coinPurchased, target, `迁移自洽失败：${afterNet + coinPurchased} != ${target}`);
  await db.collection('users').updateOne(
    { _id: user._id },
    {
      $set: {
        coins: target,
        coin: target,
        rewardCoin: expected.rewardCoin,
        purchasedCoin: coinPurchased,
        ledgerSnapshotBeforeFix: snapshotBeforeFix,
        ledgerReconciledAt: new Date(),
      },
    }
  );
  return { repaired: true, delta: fixAmount };
}

async function reconcileAllUsers(db) {
  const users = await db.collection('users').find({}).toArray();
  const results = [];
  for (const user of users) {
    const result = await reconcileUserLedger(db, user);
    if (result.repaired) results.push({ userId: String(user._id), delta: result.delta });
  }
  return results;
}

// ---- 迁移注册 ----

const migrations = [
  {
    version: MIGRATION_VERSION,
    name: 'backfill-user-ledger-from-coin-histories',
    async up(db) {
      const repaired = await reconcileAllUsers(db);
      return {
        repairedUsers: repaired.length,
        repaired: repaired.map((r) => `${r.userId}:${r.delta}`),
      };
    },
    async down(db) {
      // 撤销本迁移产生的修复流水，并恢复这些用户的账本展示字段快照。
      const removed = await db.collection('coinhistories').deleteMany({
        uniqueId: new RegExp(`^migrate-ledger-${MIGRATION_VERSION}-`),
      });
      const users = await db.collection('users').find({ ledgerReconciledAt: { $exists: true } }).toArray();
      for (const user of users) {
        const snapshot = user.ledgerSnapshotBeforeFix;
        if (!snapshot) continue;
        await db.collection('users').updateOne(
          { _id: user._id },
          { $set: snapshot, $unset: { ledgerReconciledAt: '', ledgerSnapshotBeforeFix: '' } }
        );
      }
      return { removedFixes: removed.deletedCount };
    },
  },
];

// ---- 迁移状态与执行 ----

async function readMigrationState(db) {
  const doc = await db.collection(STATE_COLLECTION).findOne({ _id: 'migration-state' });
  if (!doc) return { applied: [], counter: null };
  const counterDoc = await db.collection('__dbCounters').findOne({ _id: 'ledgerReconcile' });
  return { applied: Array.isArray(doc.applied) ? doc.applied : [], counter: counterDoc ? counterDoc.value : null };
}

async function runMigrations(db) {
  const state = await readMigrationState(db);
  const appliedSet = new Set(state.applied);
  const toApply = migrations.filter((m) => !appliedSet.has(m.version)).sort((a, b) =>
    a.version.localeCompare(b.version)
  );
  const applied = [];
  for (const migration of toApply) {
    const journalId = new ObjectId();
    const startedAt = new Date();
    const result = await migration.up(db);
    const finishedAt = new Date();
    await db.collection(STATE_COLLECTION).updateOne(
      { _id: 'migration-state' },
      {
        $addToSet: { applied: migration.version },
        $set: { updatedAt: finishedAt },
        $setOnInsert: { createdAt: startedAt },
      },
      { upsert: true }
    );
    await db.collection(JOURNAL_COLLECTION).insertOne({
      _id: journalId,
      version: migration.version,
      name: migration.name,
      startedAt,
      finishedAt,
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      result,
    });
    applied.push(migration.version);
  }
  return { applied, rolledBack: 0 };
}

async function rollbackLatest(db) {
  const state = await readMigrationState(db);
  if (!state.applied.length) throw new Error('没有可回退的迁移');
  const latest = [...state.applied].sort().at(-1);
  const migration = migrations.find((m) => m.version === latest);
  if (!migration) throw new Error(`找不到迁移定义 ${latest}`);
  const result = await migration.down(db);
  await db.collection(STATE_COLLECTION).updateOne(
    { _id: 'migration-state' },
    { $pull: { applied: latest }, $set: { updatedAt: new Date() } }
  );
  await db.collection(JOURNAL_COLLECTION).insertOne({
    _id: new ObjectId(),
    version: latest,
    name: migration.name,
    direction: 'down',
    result,
    rolledBackAt: new Date(),
  });
  return { version: latest, name: migration.name, result };
}

// ---- 备份与恢复 ----

async function backupToFile(db, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const collections = (await db.listCollections().toArray()).map((c) => c.name).sort();
  const payload = {};
  let totalDocs = 0;
  for (const name of collections) {
    payload[name] = await db.collection(name).find({}).sort({ _id: 1 }).toArray();
    totalDocs += payload[name].length;
  }
  const file = path.join(dir, `lumedrama-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  const body = {
    format: 'lumedrama-db-backup@1',
    database: db.databaseName,
    exportedAt: new Date().toISOString(),
    collections,
    documentCount: totalDocs,
    payload,
  };
  fs.writeFileSync(file, EJSON.stringify(body));
  return { file, collections: collections.length, documentCount: totalDocs };
}

function summarizeValue(value, keyHints = []) {
  if (value === null || value === undefined) return value;
  const sensitive = /password|secret|key|token/i.test(keyHints.join('.'));
  if (typeof value === 'string') {
    if (sensitive) return '[REDACTED]';
    return value.length > 64 ? `${value.slice(0, 64)}…(+${value.length - 64})` : value;
  }
  if (Buffer.isBuffer(value)) return `<buffer:${value.length}>`;
  if (Array.isArray(value)) return value.slice(0, 3).map((item) => summarizeValue(item, keyHints));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = summarizeValue(v, [...keyHints, k]);
    return out;
  }
  return value;
}

function assertSafeRestoreFile(file) {
  const resolved = path.resolve(file);
  const stats = fs.statSync(resolved);
  if (!stats.isFile()) throw new Error(`备份文件不是普通文件：${resolved}`);
  const raw = fs.readFileSync(resolved, 'utf8');
  // EJSON.parse 同时兼容普通 JSON 文本与 $oid/$date 扩展类型，恢复原始 BSON 类型。
  const parsed = EJSON.parse(raw);
  if (parsed.format !== 'lumedrama-db-backup@1') throw new Error('备份格式标识不匹配');
  if (!parsed.payload || typeof parsed.payload !== 'object') throw new Error('备份缺少 payload');
  if (!Array.isArray(parsed.collections)) throw new Error('备份缺少 collections 清单');
  return { file: resolved, sizeBytes: stats.size, parsed };
}

async function restoreFromFile(db, file, { drop = false } = {}) {
  const { parsed } = assertSafeRestoreFile(file);
  const report = { restoredCollections: [], skipped: [], written: 0 };
  for (const name of parsed.collections) {
    if (!Object.hasOwn(parsed.payload, name)) continue;
    if (drop) await db.collection(name).deleteMany({});
    else await db.collection(name).deleteMany({ _id: { $in: parsed.payload[name].map((d) => d._id) } });
    if (parsed.payload[name].length) {
      await db.collection(name).insertMany(parsed.payload[name], { ordered: false });
      report.written += parsed.payload[name].length;
    }
    report.restoredCollections.push(name);
  }
  return report;
}

module.exports = {
  migrations,
  runMigrations,
  rollbackLatest,
  readMigrationState,
  readLedger,
  expectedLedger,
  reconcileAllUsers,
  reconcileUserLedger,
  backupToFile,
  summarizeValue,
  assertSafeRestoreFile,
  restoreFromFile,
  STATE_COLLECTION,
  JOURNAL_COLLECTION,
  MIGRATION_VERSION,
};

// ---- CLI ----

if (require.main === module) {
  const mode = process.argv[2] || '--apply';
  (async () => {
    await connectDB();
    const db = mongoose.connection.db;
    try {
      if (mode === '--status') {
        const state = await readMigrationState(db);
        console.log(JSON.stringify({ applied: state.applied, counter: state.counter }, null, 2));
      } else if (mode === '--rollback') {
        const result = await rollbackLatest(db);
        console.log(`[Migrate] 已回退 ${result.version} ${result.name}`);
      } else if (mode === 'backup') {
        const dir = path.resolve(process.argv[3] || path.join(__dirname, '..', '..', '.backups'));
        const result = await backupToFile(db, dir);
        console.log(`[Backup] ${result.file}（${result.collections} 集合 / ${result.documentCount} 文档）`);
      } else if (mode === 'restore') {
        const file = process.argv[3];
        if (!file) throw new Error('用法: node scripts/migrate.js restore <备份文件>');
        const report = await restoreFromFile(db, file, { drop: true });
        console.log(`[Restore] ${JSON.stringify(report)}`);
      } else {
        const result = await runMigrations(db);
        console.log(`[Migrate] 新应用 ${result.applied.length} 个：${result.applied.join(', ') || '(无)'}`);
      }
    } finally {
      await disconnectDB();
    }
  })().catch((error) => {
    console.error('[Migrate] 失败:', error.message);
    process.exitCode = 1;
    disconnectDB().finally(() => process.exit(1));
  });
}
