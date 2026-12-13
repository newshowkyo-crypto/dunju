'use strict';

/**
 * L04 迁移与资金一致性：真实 MongoDB（隔离库 lumedrama_migrate_l04），
 * 覆盖重复执行幂等、回滚/前滚恢复、余额与流水一致校验。
 * 运行：npm --prefix api test
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('./helpers/test-db');
const path = require('node:path');

const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_migrate_l04', 'MIGRATE_MONGO_URI');
const MIGRATE_JS = path.resolve(__dirname, '..', 'scripts', 'migrate.js');

let connection;

// 每个资金用例从干净的隔离库开始，保证「迁移前余额=夹具值」可重现。
let caseCounter = 0;
async function freshLedgerDatabase() {
  caseCounter += 1;
  const uri = resolveTestMongoUri(MONGO_URI, null, `_case${caseCounter}`);
  const conn = await createTestConnection(uri, { serverSelectionTimeoutMS: 10000 });
  return conn;
}

let ledgerConnection = null;

before(async () => {
  // 独立连接，不干扰测试进程的默认连接（生命周期用例使用默认连接）。
  connection = await createTestConnection(MONGO_URI, {
    serverSelectionTimeoutMS: 10000,
  });
  await dropGuarded(connection);
});

after(async () => {
  if (connection) {
    try {
      await dropGuarded(connection);
    } catch {}
    await connection.close(true);
  }
});

const ledger = async () => {
  const users = await connection.collection('users').find({}).toArray();
  const coinHistories = await connection.collection('coinhistories').find({}).toArray();
  const paymentHistories = await connection.collection('paymenthistories').find({}).toArray();
  return { users, coinHistories, paymentHistories };
};

const seedFinancialFixtures = async (db) => {
  db = db || connection.db;
  const { ObjectId } = mongoose.Types;
  const userId = new ObjectId('665f000000000000000000aa');
  const videoId = new ObjectId('665f000000000000000000bb');
  const planId = new ObjectId('665f000000000000000000cc');
  const now = new Date('2026-09-18T00:00:00.000Z');
  // 漂移夹具：账户已有余额 72，但流水净额 12 + 套餐 100 = 112，差 40 无对应流水
  // （真实场景：历史上有过一笔未记流水直接扣/赠的操作）。迁移应补一条 +40 的修复流水。
  await db.collection('users').insertOne({
    _id: userId,
    name: 'Ledger User',
    email: 'ledger.migrate.l04@example.test',
    password: 'x',
    coins: 72,
    coin: 72,
    rewardCoin: 15,
    purchasedCoin: 100,
    createdAt: now,
    updatedAt: now,
  });
  await db.collection('coinhistories').insertMany([
    { userId, type: 1, coin: 10, price: 0, offerPrice: 0, paymentGateway: '', uniqueId: 'm1', date: '' },
    { userId, type: 2, coin: 5, price: 0, offerPrice: 0, paymentGateway: '', uniqueId: 'm2', date: '' },
    { userId, videoId, type: 6, coin: -3, price: 3, offerPrice: 0, paymentGateway: '', uniqueId: 'm3', date: '' },
  ]);
  await db.collection('paymenthistories').insertOne({
    user: userId,
    planType: 'coin',
    planId,
    price: 100,
    offerPrice: 90,
    coin: 100,
    bonusCoin: 0,
    paymentGateway: 'stripe',
    uniqueId: 'pay1',
    date: '',
    status: 'success',
  });
};

const snapshot = async () => {
  const db = connection.db;
  const collections = (await db.listCollections().toArray()).map((c) => c.name).sort();
  const data = {};
  for (const name of collections) {
    data[name] = await db.collection(name).find({}).sort({ _id: 1 }).toArray();
  }
  return data;
};

const assertEqualSnapshot = (actual, expected, label) => {
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)), label);
};

// ---- 迁移注册与 CLI 契约 ----

test('migrate.js 导出迁移注册与 runMigrations，迁移带版本号/名称/可重复执行的 up', () => {
  delete require.cache[require.resolve(MIGRATE_JS)];
  const mod = require(MIGRATE_JS);
  assert.equal(typeof mod.runMigrations, 'function');
  assert.ok(Array.isArray(mod.migrations) && mod.migrations.length > 0, '迁移注册为空');
  for (const m of mod.migrations) {
    assert.match(m.version, /^\d{14}$/, `迁移版本号需为 YYYYmmddHHMMSS：${m.version}`);
    assert.ok(typeof m.name === 'string' && m.name.length > 0, '迁移缺少名称');
    assert.equal(typeof m.up, 'function', `迁移 ${m.version} 缺少 up`);
    assert.equal(typeof m.down, 'function', `迁移 ${m.version} 缺少 down`);
  }
  const versions = mod.migrations.map((m) => m.version);
  assert.equal(new Set(versions).size, versions.length, '迁移版本号重复');
});

test('migrate 状态在全新库上为空；重复执行已应用迁移不产生副作用', async () => {
  delete require.cache[require.resolve(MIGRATE_JS)];
  const { runMigrations, readMigrationState } = require(MIGRATE_JS);
  const state0 = await readMigrationState(connection.db);
  assert.deepEqual(state0.applied, []);

  const first = await runMigrations(connection.db);
  assert.equal(first.applied.length, 1, '首次应恰好应用 1 个迁移');
  assert.equal(first.rolledBack, 0);

  const state1 = await readMigrationState(connection.db);
  assert.equal(state1.applied.length, 1);

  const second = await runMigrations(connection.db);
  assert.equal(second.applied.length, 0, '重复执行不应再应用迁移');
  assert.equal(second.rolledBack, 0);
  assert.equal((await readMigrationState(connection.db)).applied.length, 1, '重复执行后迁移记录数应保持 1');
  // 已应用集合无重复、无多余文档
  const stateDoc = await connection.collection('__dbMigrations').findOne({ _id: 'migration-state' });
  assert.deepEqual([...new Set(stateDoc.applied)].sort(), ['20261209120000']);
});

// ---- 回滚 / 前滚恢复 ----

test('rollback 最新迁移后可再次前滚，且回滚恢复迁移前的数据内容', async () => {
  delete require.cache[require.resolve(MIGRATE_JS)];
  const { runMigrations, rollbackLatest } = require(MIGRATE_JS);
  const before = await snapshot();

  const rolled = await rollbackLatest(connection.db);
  assert.equal(rolled.version, '20261209120000');
  // 业务集合内容必须与迁移前完全一致（仅允许移除本次写入的迁移记录本身）。
  const afterRollback = await snapshot();
  for (const name of Object.keys(before)) {
    if (name === '__dbMigrations' || name === '__dbMigrationJournal') continue;
    assert.deepEqual(
      JSON.parse(JSON.stringify(afterRollback[name] ?? [])),
      JSON.parse(JSON.stringify(before[name])),
      `回滚后 ${name} 应与迁移前一致`
    );
  }
  const rolledState = afterRollback.__dbMigrations?.[0];
  assert.ok(!rolledState || !rolledState.applied.length, '回滚后不应残留已应用迁移记录');

  const reApplied = await runMigrations(connection.db);
  assert.deepEqual(reApplied.applied, ['20261209120000'], '前滚应重新应用同一迁移');
  const afterRollForward = await snapshot();
  for (const name of Object.keys(before)) {
    if (name === '__dbMigrations' || name === '__dbMigrationJournal') continue;
    assert.deepEqual(
      JSON.parse(JSON.stringify(afterRollForward[name] ?? [])),
      JSON.parse(JSON.stringify(before[name])),
      `前滚后 ${name} 应与迁移前一致（幂等）`
    );
  }

  // 再次执行无副作用
  const again = await runMigrations(connection.db);
  assert.equal(again.applied.length, 0);
});

// ---- 备份与恢复保型 ----

test('备份文件经 EJSON 往返后 _id、日期与引用保持 BSON 类型', async () => {
  delete require.cache[require.resolve(MIGRATE_JS)];
  const fs = require('node:fs');
  const { backupToFile, restoreFromFile, assertSafeRestoreFile } = require(MIGRATE_JS);
  const conn = await freshLedgerDatabase();
  const tmpRoot = fs.mkdtempSync(path.join(__dirname, '..', '.tmp-v04-backup-'));
  try {
    const db = conn.db;
    const { ObjectId } = mongoose.Types;
    const userId = new ObjectId('665f000000000000000000ee');
    const now = new Date('2026-11-13T17:24:08.053Z');
    await db.collection('users').insertOne({
      _id: userId,
      name: 'Backup User',
      email: 'backup.migrate.l04@example.test',
      password: 'x',
      coins: 5,
      createdAt: now,
      updatedAt: now,
    });
    await db.collection('coinhistories').insertOne({
      userId,
      type: 1,
      coin: 5,
      price: 0,
      offerPrice: 0,
      paymentGateway: '',
      uniqueId: 'bk1',
      date: '',
      createdAt: now,
    });

    const backup = await backupToFile(db, tmpRoot);
    assert.equal(backup.documentCount, 2);
    assert.ok(fs.statSync(backup.file).isFile(), '备份文件应落盘');

    // 模拟数据丢失后恢复（drop 模式）
    await db.collection('users').deleteMany({});
    await db.collection('coinhistories').deleteMany({});
    const report = await restoreFromFile(db, backup.file, { drop: true });
    assert.equal(report.written, 2);

    const user = await db.collection('users').findOne({ name: 'Backup User' });
    assert.ok(user._id instanceof ObjectId, '_id 必须恢复为 ObjectId，不能降级为字符串');
    assert.equal(String(user._id), String(userId));
    assert.ok(user.createdAt instanceof Date, '日期必须恢复为 Date');
    assert.deepEqual(user.createdAt, now);
    const history = await db.collection('coinhistories').findOne({ uniqueId: 'bk1' });
    assert.ok(history.userId instanceof ObjectId, '引用字段 userId 必须恢复为 ObjectId');
    assert.equal(String(history.userId), String(userId));
    assert.ok(history.createdAt instanceof Date, '流水日期必须恢复为 Date');

    // 格式标识不匹配的备份应被拒绝，避免误恢复任意 JSON
    const bad = path.join(tmpRoot, 'bad.json');
    fs.writeFileSync(bad, JSON.stringify({ format: 'not-a-lume-backup', payload: {}, collections: [] }));
    assert.throws(() => assertSafeRestoreFile(bad), /格式标识不匹配/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    await dropGuarded(conn);
    await conn.close(true);
  }
});

// ---- 资金一致性 ----

test('修复迁移后用户余额与金币流水、支付记录保持一致', async () => {
  delete require.cache[require.resolve(MIGRATE_JS)];
  const { runMigrations } = require(MIGRATE_JS);
  // 干净库：保证首次执行即入账迁移
  const conn = await freshLedgerDatabase();
  try {
    const db = conn.db;
    await seedFinancialFixtures(db);
    const beforeUser = await db.collection('users').findOne();
    assert.equal(beforeUser.coins, 72);
    const firstRun = await runMigrations(db);
    assert.deepEqual(firstRun.applied, ['20261209120000'], '全新库首次执行应入账迁移');

    const users = await db.collection('users').find({}).toArray();
    const coinHistories = await db.collection('coinhistories').find({}).toArray();
    const paymentHistories = await db.collection('paymenthistories').find({}).toArray();
    assert.equal(users.length, 1);
    const user = users[0];
  // 夹具口径：账户余额 72（真实值），原流水净额 12、套餐 100，漂移 = 72-(12+100) = -40。
  // 迁移补一条 -40 的修复流水，使 (12-40)+100 == 72 且余额不变。
  const coinPurchased = paymentHistories
    .filter((p) => p.planType === 'coin')
    .reduce((acc, p) => acc + p.coin, 0);
  const fixEntry = coinHistories.find((h) => String(h.uniqueId).startsWith('migrate-ledger-'));
  assert.ok(fixEntry, '应写入修复流水');
  assert.equal(fixEntry.coin, -40, `修复差额应为 -40，实际 ${fixEntry.coin}`);
  const sumCoin = coinHistories.reduce((acc, h) => acc + h.coin, 0);
  assert.equal(coinPurchased, 100, '夹具口径自检：套餐金币 100');
  assert.equal(sumCoin, -28, '修复后流水净额 = 12 + (-40) = -28');
  assert.equal(sumCoin + coinPurchased, user.coins, '修复后口径自洽：流水净额+套餐 == 余额');
  assert.equal(user.coins, 72, '迁移保留账户真实余额 72');
  assert.equal(user.coin, user.coins, '展示字段 coin 应与 coins 同步');
  assert.equal(user.rewardCoin, 15, '奖励币应等于原有正向流水合计（修复不入奖励币）');
  assert.equal(user.purchasedCoin, 100, '已购币应等于套餐金币合计');
  // 重复执行保持一致（修复流水只入账一次，不二次计数）
    await runMigrations(db);
    const again = await db.collection('users').findOne({ _id: user._id });
  assert.deepEqual(
    { coins: again.coins, rewardCoin: again.rewardCoin, purchasedCoin: again.purchasedCoin },
    { coins: user.coins, rewardCoin: user.rewardCoin, purchasedCoin: user.purchasedCoin },
    '重复执行后余额与拆分保持不变'
  );
  assert.equal(
      await db.collection('coinhistories').countDocuments({ uniqueId: `migrate-ledger-20261209120000-${user._id}` }),
      1,
      '修复流水应恰好一条'
    );
  } finally {
    await dropGuarded(conn);
    await conn.close(true);
  }
});

test('迁移期间写入的同类流水不会被二次执行重复计数', async () => {
  // 场景：账户余额 7（真实值），另有一笔人工补写流水 +7；漂移为 0，迁移不应再补修复流水。
  const { runMigrations } = require(MIGRATE_JS);
  const { ObjectId } = mongoose.Types;
  const conn = await freshLedgerDatabase();
  try {
    const db = conn.db;
    const extraUserId = new ObjectId('665f000000000000000000dd');
    const now = new Date();
    await db.collection('users').insertOne({
      _id: extraUserId,
      name: 'Extra User',
      email: 'extra.migrate.l04@example.test',
      password: 'x',
      coins: 7,
      coin: 7,
      rewardCoin: 7,
      purchasedCoin: 0,
      createdAt: now,
      updatedAt: now,
    });
    const doc = {
      userId: extraUserId,
      type: 3,
      coin: 7,
      price: 0,
      offerPrice: 0,
      paymentGateway: '',
      uniqueId: 'manual-extra',
      date: '',
      createdAt: now,
      updatedAt: now,
    };
    await db.collection('coinhistories').insertOne(doc);

    const firstRun = await runMigrations(db);
    assert.deepEqual(firstRun.applied, ['20261209120000']);

    const user = await db.collection('users').findOne({ _id: extraUserId });
    assert.equal(user.coins, 7, '余额保持 7，不被二次计数');
    assert.equal(user.coin, 7);
    assert.equal(await db.collection('coinhistories').countDocuments({ uniqueId: 'manual-extra' }), 1);
    assert.equal(
      await db.collection('coinhistories').countDocuments({ uniqueId: `migrate-ledger-20261209120000-${extraUserId}` }),
      0,
      '漂移为 0 时不应产生修复流水'
    );
    // 再跑一次不得改变余额
    await runMigrations(db);
    const again = await db.collection('users').findOne({ _id: extraUserId });
    assert.equal(again.coins, 7, '重复执行不得二次计数');
  } finally {
    await dropGuarded(conn);
    await conn.close(true);
  }
});
