'use strict';

/**
 * L107 邮件索引迁移与历史 outbox 处置（隔离库 lumedrama_test_l107_email_index_migration，回环地址）。
 *
 * 覆盖：
 *   - sync-email-indexes：默认差异预览、预览零写入且不建集合；定向补齐 TTL/唯一索引；
 *     保留独立运维索引；同键冲突先给出明确计划，未批准不得重建；
 *   - prune-email-outbox：稳定截止与分类盘点；预览零删除；缺日期记录需显式批准；
 *     近期明文记录经批准后脱敏；执行范围与批准一致；
 *   - 两个脚本都核对实际连接库与目标分类，生产目标缺少显式开关时拒绝。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('path');
const mongoose = require('mongoose');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l107_email_index_migration');
const INDEX_SCRIPT = path.join(API_DIR, 'scripts', 'sync-email-indexes.cjs');
const PRUNE_SCRIPT = path.join(API_DIR, 'scripts', 'prune-email-outbox.cjs');
// mongoose 默认复数化为小写集合名；报告键仍使用驼峰标签。
const MAINTENANCE_COLLECTIONS = ['emailtokens', 'ratelimitentries', 'emailoutboxes'];
const REPORT_KEYS = { emailtokens: 'emailTokens', ratelimitentries: 'rateLimitEntries', emailoutboxes: 'emailOutbox' };

function runScript(script, args = [], env = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: API_DIR,
    env: { ...process.env, MONGO_URI, NODE_ENV: 'test', ...env },
    encoding: 'utf8',
  });
}

function parseReport(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

async function resetMaintenanceCollections() {
  for (const name of MAINTENANCE_COLLECTIONS) {
    try {
      await mongoose.connection.db.dropCollection(name);
    } catch {
      // 集合不存在时忽略。
    }
  }
}

async function existingCollections() {
  const rows = await mongoose.connection.db.listCollections().toArray();
  return new Set(rows.map((row) => row.name));
}

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-12T08:00:00.000Z');
const PLAIN_RECIPIENT = 'plain.recent@example.test';
const TOKEN_TTL_SECONDS = 0;
const OUTBOX_TTL_SECONDS = 30 * DAY_MS / 1000;

before(async () => {
  await connectTestMongoose(MONGO_URI);
  await dropGuarded(mongoose.connection);
});

after(async () => {
  await dropGuarded(mongoose.connection);
  await mongoose.disconnect();
});

test('L107-A：索引脚本默认差异预览，预览零写入且不隐式建集合', async () => {
  await resetMaintenanceCollections();
  assert.deepEqual([...await existingCollections()].filter((n) => MAINTENANCE_COLLECTIONS.includes(n)), []);

  const dry = runScript(INDEX_SCRIPT, []);
  const report = parseReport(dry);

  assert.equal(report.mode, 'dry-run', '默认必须是预览');
  assert.equal(report.database.name, mongoose.connection.db.databaseName, '必须核对实际连接库');
  assert.ok(['demo', 'development'].includes(report.database.classification));
  const afterDry = await existingCollections();
  for (const name of MAINTENANCE_COLLECTIONS) {
    assert.equal(afterDry.has(name), false, `预览不得创建集合 ${name}`);
  }

  // 预览阶段允许库为空；为后续断言补上最小数据与独立运维索引。
  await mongoose.connection.db.collection('emailtokens').insertOne({
    tokenHash: 'tok-a',
    kind: 'user',
    targetId: new mongoose.Types.ObjectId(),
    purpose: 'verify',
    email: 'ops-a@example.test',
    credentialVersion: 0,
    expiresAt: new Date(NOW.getTime() + 5 * DAY_MS),
  });
  await mongoose.connection.db.collection('ratelimitentries').insertOne({
    bucket: 'bucket-a',
    count: 1,
    windowStart: NOW,
    expiresAt: new Date(NOW.getTime() + 5 * DAY_MS),
  });
  await mongoose.connection.db.collection('emailoutboxes').insertOne({
    toHash: 'hash-a',
    toMasked: 'o***',
    subject: 'subject',
    text: 'body',
    purpose: 'verify',
    audience: 'client',
    createdAt: new Date(NOW.getTime() + DAY_MS),
    updatedAt: new Date(NOW.getTime() + DAY_MS),
  });
  await mongoose.connection.db
    .collection('emailtokens')
    .createIndex({ opsNote: 1 }, { name: 'l107_ops_probe_idx' });

  const preview = parseReport(runScript(INDEX_SCRIPT, []));
  const tokens = preview.collections.emailTokens;
  assert.equal(tokens.opsIndexesPreserved, true);
  const byName = Object.fromEntries(tokens.planned.map((item) => [item.name, item]));
  assert.equal(byName.tokenHash_1.status, 'missing');
  assert.equal(byName['targetId_1_purpose_1'].status, 'missing');
  assert.equal(byName.expiresAt_1.status, 'missing');
  assert.equal(tokens.indexesBefore, 2, '只有 _id_ 与运维索引');
  assert.equal(tokens.indexesAfter, 2, '预览不得改变索引总数');

  const indexes = await mongoose.connection.db.collection('emailtokens').indexes();
  assert.equal(indexes.length, 2, '预览后仍不得出现托管索引');
  assert.ok(indexes.some((idx) => idx.name === 'l107_ops_probe_idx'), '预览不得触碰运维索引');
});

test('L107-B：索引定向执行补齐 TTL/唯一约束并保留运维索引，重跑幂等', async () => {
  const applied = parseReport(runScript(INDEX_SCRIPT, ['--apply']));
  assert.equal(applied.mode, 'apply');

  const expected = {
    emailTokens: { tokenHash_1: { unique: true }, 'targetId_1_purpose_1': {}, expiresAt_1: { expireAfterSeconds: TOKEN_TTL_SECONDS } },
    rateLimitEntries: { bucket_1: { unique: true }, expiresAt_1: { expireAfterSeconds: TOKEN_TTL_SECONDS } },
    emailOutbox: { toHash_1: {}, createdAt_1: { expireAfterSeconds: OUTBOX_TTL_SECONDS } },
  };
  for (const [reportKey, specs] of Object.entries(expected)) {
    const collection = Object.keys(REPORT_KEYS).find((name) => REPORT_KEYS[name] === reportKey);
    const report = applied.collections[reportKey];
    assert.equal(report.created, Object.keys(specs).length, `${reportKey} 应定向创建全部托管索引`);
    assert.equal(report.refused, 0);
    assert.equal(report.opsIndexesPreserved, true);
    const indexes = await mongoose.connection.db.collection(collection).indexes();
    for (const [name, options] of Object.entries(specs)) {
      const found = indexes.find((idx) => idx.name === name);
      assert.ok(found, `${collection}.${name} 必须存在`);
      if (options.unique !== undefined) assert.equal(!!found.unique, options.unique, `${reportKey}.${name} unique 不符`);
      if (options.expireAfterSeconds !== undefined) {
        assert.equal(Number(found.expireAfterSeconds), options.expireAfterSeconds, `${reportKey}.${name} TTL 不符`);
      }
    }
    if (reportKey === 'emailTokens') {
      assert.ok(indexes.some((idx) => idx.name === 'l107_ops_probe_idx'), '执行后仍须保留运维索引');
    }
  }

  const rerun = parseReport(runScript(INDEX_SCRIPT, ['--apply']));
  for (const reportKey of Object.values(REPORT_KEYS)) {
    assert.equal(rerun.collections[reportKey].created, 0, `${reportKey} 重跑必须幂等`);
    assert.equal(rerun.collections[reportKey].rebuilt, 0);
    assert.equal(rerun.collections[reportKey].refused, 0);
  }
});

test('L107-C：唯一索引真实生效，重复 tokenHash 写入被拒', async () => {
  const doc = {
    tokenHash: 'duplicate-token-hash',
    kind: 'user',
    targetId: new mongoose.Types.ObjectId(),
    purpose: 'verify',
    email: 'dup@example.test',
    credentialVersion: 0,
    expiresAt: new Date(NOW.getTime() + 5 * DAY_MS),
  };
  const collection = mongoose.connection.db.collection('emailtokens');
  await collection.insertOne(doc);
  await assert.rejects(
    collection.insertOne({ ...doc }),
    (err) => err && (err.code === 11000 || err.code === 11001),
    'unique 索引必须拒绝重复 tokenHash'
  );
  await collection.deleteMany({ tokenHash: 'duplicate-token-hash' });
});

test('L107-D：同键冲突先输出明确计划，未批准拒绝执行', async () => {
  const collection = mongoose.connection.db.collection('emailtokens');
  // 迁移前状态：托管 TTL 索引缺失，同键被过期口径占用。
  await collection.dropIndex('expiresAt_1');
  await collection.createIndex(
    { expiresAt: 1 },
    { name: 'l107_conflict_expiresAt', expireAfterSeconds: 999999 }
  );

  const plan = parseReport(runScript(INDEX_SCRIPT, []));
  const conflict = plan.collections.emailTokens.planned.find((item) => item.name === 'expiresAt_1');
  assert.equal(conflict.status, 'conflict', '同键不同规格必须识别为冲突');
  assert.equal(conflict.action, 'drop-and-recreate');
  assert.equal(conflict.existing.name, 'l107_conflict_expiresAt');

  const refused = runScript(INDEX_SCRIPT, ['--apply']);
  assert.equal(refused.status, 78, '未批准冲突重建时必须拒绝写入');
  assert.match(refused.stderr, /ALLOW_CONFLICT_REBUILD|冲突/);
  let indexes = await collection.indexes();
  assert.ok(indexes.some((idx) => idx.name === 'l107_conflict_expiresAt'), '拒绝时不得改动冲突索引');
  assert.equal(indexes.some((idx) => idx.name === 'expiresAt_1'), false);

  const rebuilt = parseReport(runScript(INDEX_SCRIPT, ['--apply', '--rebuild-conflicts']));
  const item = rebuilt.collections.emailTokens.planned.find((entry) => entry.name === 'expiresAt_1');
  assert.equal(item.status, 'conflict');
  assert.equal(rebuilt.collections.emailTokens.rebuilt >= 1, true);
  indexes = await collection.indexes();
  const fixed = indexes.find((idx) => idx.name === 'expiresAt_1');
  assert.ok(fixed, '批准后必须按托管口径重建');
  assert.equal(Number(fixed.expireAfterSeconds), TOKEN_TTL_SECONDS);
  assert.equal(indexes.some((idx) => idx.name === 'l107_conflict_expiresAt'), false, '旧冲突索引应被移除');
  assert.ok(indexes.some((idx) => idx.name === 'l107_ops_probe_idx'), '冲突重建不得波洱运维索引');
});

test('L107-E：索引脚本拒绝生产目标与缺少显式批准的环境', async () => {
  const prodEnv = runScript(INDEX_SCRIPT, ['--apply'], { NODE_ENV: 'production' });
  assert.equal(prodEnv.status, 78);
  assert.match(prodEnv.stderr, /ALLOW_PRODUCTION_INDEX_SYNC/);
  const prodEnvAllowed = runScript(INDEX_SCRIPT, ['--apply'], {
    NODE_ENV: 'production',
    ALLOW_PRODUCTION_INDEX_SYNC: '1',
  });
  assert.equal(prodEnvAllowed.status, 78, 'NODE_ENV=production 永不放行');

  // 仅验证拒绝路径：不得对真实库名执行任何写入探测。
  const bareProdDb = runScript(INDEX_SCRIPT, ['--apply'], {
    MONGO_URI: 'mongodb://127.0.0.1:27017/lumedrama',
    NODE_ENV: 'test',
  });
  assert.equal(bareProdDb.status, 78, '裸生产库名必须按生产目标拒绝');
  assert.match(bareProdDb.stderr, /ALLOW_PRODUCTION_INDEX_SYNC/);
});

test('L107-F：outbox 预览稳定截止、分类盘点且零删除', async () => {
  await resetMaintenanceCollections();
  await seedOutboxFixture();

  const first = parseReport(
    runScript(PRUNE_SCRIPT, ['--older-than-days', '30', '--now', NOW.toISOString()])
  );
  assert.equal(first.mode, 'dry-run');
  assert.equal(first.olderThanDays, 30);
  assert.equal(first.cutoff, new Date(NOW.getTime() - 30 * DAY_MS).toISOString(), '截止必须稳定可核');
  assert.equal(first.matched.aged, 3, '超期记录：client/admin/unattributed 各一条');
  assert.equal(first.matched.byAudience.client, 1);
  assert.equal(first.matched.byAudience.admin, 1);
  assert.equal(first.matched.byAudience.unattributed, 1);
  assert.equal(first.matched.undated, 2, '缺日期记录必须单独盘点');
  assert.equal(first.matched.plaintext, 1, '近期明文记录必须单独盘点');
  assert.equal(first.deleted.aged, 0);
  assert.equal(first.deleted.undated, 0);
  assert.equal(first.scrubbed, 0);

  const second = parseReport(
    runScript(PRUNE_SCRIPT, ['--older-than-days', '30', '--now', NOW.toISOString()])
  );
  assert.equal(second.cutoff, first.cutoff, '同一 --now 重跑截止必须一致');
  const total = await mongoose.connection.db.collection('emailoutboxes').countDocuments({});
  assert.equal(total, 8, '预览不得删除任何记录');
  assert.equal(first.remaining.total, 8);
});

test('L107-G：outbox 执行按批准范围删除，缺日期需显式批准', async () => {
  const applied = parseReport(
    runScript(PRUNE_SCRIPT, ['--older-than-days', '30', '--now', NOW.toISOString(), '--apply'])
  );
  assert.equal(applied.deleted.aged, 3);
  assert.equal(applied.deleted.undated, 0, '未批准时不得删除缺日期记录');
  assert.equal(applied.remaining.total, 5);
  const undated = await mongoose.connection.db.collection('emailoutboxes').countDocuments({
    createdAt: { $not: { $type: 'date' } },
  });
  assert.equal(undated, 2, '缺日期记录必须保留待处置');

  const includeUndated = parseReport(
    runScript(PRUNE_SCRIPT, ['--older-than-days', '30', '--now', NOW.toISOString(), '--apply', '--include-undated'])
  );
  assert.equal(includeUndated.deleted.undated, 2);
  assert.equal(includeUndated.remaining.total, 3, '仅剩边界与近期记录');
  const remainingPlain = await mongoose.connection.db.collection('emailoutboxes').countDocuments({ to: PLAIN_RECIPIENT });
  assert.equal(remainingPlain, 1, '默认不得脱敏明文');
});

test('L107-H：近期明文记录经批准后脱敏，证据不含明文地址', async () => {
  const result = runScript(PRUNE_SCRIPT, [
    '--older-than-days',
    '30',
    '--now',
    NOW.toISOString(),
    '--apply',
    '--scrub-plaintext',
  ]);
  const report = parseReport(result);
  assert.equal(report.scrubbed, 1);
  assert.equal(report.matched.plaintext, 1);
  assert.equal(result.stdout.includes(PLAIN_RECIPIENT), false, '报告不得泄露明文地址');
  const plaintextLeft = await mongoose.connection.db.collection('emailoutboxes').countDocuments({
    to: { $nin: ['', null] },
  });
  assert.equal(plaintextLeft, 0, '明文收件地址必须清空');
  const maskedKept = await mongoose.connection.db.collection('emailoutboxes').countDocuments({
    toHash: 'hash-plain-recent',
  });
  assert.equal(maskedKept, 1, '脱敏不得破坏可核标识');

  const rerun = parseReport(runScript(PRUNE_SCRIPT, ['--now', NOW.toISOString()]));
  assert.equal(rerun.matched.plaintext, 0, '脱敏后不得再次盘点出明文');
  assert.equal(rerun.matched.aged, 0, '全部超期已清理');
});

test('L107-I：outbox 受众范围与参数校验生效', async () => {
  await resetMaintenanceCollections();
  await seedOutboxFixture();

  const clientOnly = parseReport(
    runScript(PRUNE_SCRIPT, [
      '--older-than-days', '30', '--now', NOW.toISOString(), '--apply', '--audience', 'client',
    ])
  );
  assert.equal(clientOnly.audience, 'client');
  assert.equal(clientOnly.deleted.aged, 1, '仅删除 client 受众');
  assert.equal(clientOnly.remaining.total, 7);

  const badAudience = runScript(PRUNE_SCRIPT, ['--audience', 'everyone']);
  assert.equal(badAudience.status, 64);
  const badDays = runScript(PRUNE_SCRIPT, ['--older-than-days', '0']);
  assert.equal(badDays.status, 64);
});

test('L107-J：outbox 脚本拒绝生产目标与缺少显式批准的环境', async () => {
  const prodEnv = runScript(PRUNE_SCRIPT, ['--apply'], { NODE_ENV: 'production' });
  assert.equal(prodEnv.status, 78);
  assert.match(prodEnv.stderr, /ALLOW_PRODUCTION_PRUNE/);
  const prodEnvAllowed = runScript(PRUNE_SCRIPT, ['--apply'], {
    NODE_ENV: 'production',
    ALLOW_PRODUCTION_PRUNE: '1',
  });
  assert.equal(prodEnvAllowed.status, 78, 'NODE_ENV=production 永不放行');

  const bareProdDb = runScript(PRUNE_SCRIPT, ['--apply'], {
    MONGO_URI: 'mongodb://127.0.0.1:27017/lumedrama',
    NODE_ENV: 'test',
  });
  assert.equal(bareProdDb.status, 78, '裸生产库名必须按生产目标拒绝');
  assert.match(bareProdDb.stderr, /ALLOW_PRODUCTION_PRUNE/);
});

test('L107-K：缺日期/明文记录盘点与处置全程只输出计数和安全标识', async () => {
  await resetMaintenanceCollections();
  await seedOutboxFixture();
  const outputs = [
    runScript(PRUNE_SCRIPT, ['--now', NOW.toISOString()]),
    runScript(INDEX_SCRIPT, []),
  ];
  for (const out of outputs) {
    assert.equal(out.status, 0);
    assert.equal(out.stdout.includes(PLAIN_RECIPIENT), false);
    assert.equal(out.stdout.includes('plain.recent'), false);
    assert.doesNotMatch(out.stdout, /example\.test/);
  }
});

async function seedOutboxFixture() {
  const collection = mongoose.connection.db.collection('emailoutboxes');
  const common = { toMasked: 'x***', subject: 'subject', text: 'body', channel: 'test', delivered: false, reason: '' };
  const docs = [
    // 超期：三种归属各一条。
    { ...common, to: '', toHash: 'hash-expired-client', purpose: 'verify', audience: 'client', createdAt: daysAgo(40), updatedAt: daysAgo(40) },
    { ...common, to: '', toHash: 'hash-expired-admin', purpose: 'reset', audience: 'admin', createdAt: daysAgo(40), updatedAt: daysAgo(40) },
    { ...common, to: '', toHash: 'hash-expired-unattributed', purpose: 'verify', createdAt: daysAgo(40), updatedAt: daysAgo(40) },
    // 恰好落在截止点上，不应被 $lt 命中。
    { ...common, to: '', toHash: 'hash-boundary', purpose: 'verify', audience: 'client', createdAt: daysAgo(30), updatedAt: daysAgo(30) },
    // 近期明文与近期哈希记录。
    { ...common, to: PLAIN_RECIPIENT, toHash: 'hash-plain-recent', purpose: 'reset', audience: 'client', createdAt: daysAgo(1), updatedAt: daysAgo(1) },
    { ...common, to: '', toHash: 'hash-hashed-recent', purpose: 'verify', audience: 'client', createdAt: daysAgo(1), updatedAt: daysAgo(1) },
    // 缺日期记录（无 createdAt 字段）。
    { ...common, to: '', toHash: 'hash-undated-client', purpose: 'verify', audience: 'client', updatedAt: daysAgo(90) },
    { ...common, to: '', toHash: 'hash-undated-unattributed', purpose: 'reset', updatedAt: daysAgo(90) },
  ];
  await collection.insertMany(docs);
}

function daysAgo(days) {
  return new Date(NOW.getTime() - days * DAY_MS);
}
