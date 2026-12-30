'use strict';

/**
 * L75 测试删库守卫（无网络单元 + 本地隔离集成）。
 *
 * 验收：
 * - 以无网络守卫测试证明非法目标被拒绝（生产 / 预发布 / 非回环 / 非托管库名 / 缺运行后缀）；
 * - 隔离测试仅清理自己创建的数据（每次运行独有库名 + 连接前/清理前身份核对）；
 * - 扫描契约：api/test 下不得再出现绕过守卫的裸 dropDatabase 调用。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');
const { spawnSync } = require('node:child_process');

const {
  resolveTestMongoUri,
  testDbName,
  stripRunSuffix,
  isLegalTestTarget,
  testDatabaseReady,
  createTestConnection,
  dropGuarded,
  runToken,
  RUN_SUFFIX,
} = require('./helpers/test-db');

const LOCAL_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l75_guardprobe');

test('未启用自举必须跳过并返回 false，启用后连接异常必须失败', () => {
  const skipped = [];
  const context = { skip: (reason) => skipped.push(reason) };
  assert.equal(testDatabaseReady(context, null, false), false);
  assert.equal(testDatabaseReady(context, { readyState: 1 }, false), false);
  assert.throws(() => testDatabaseReady(context, null, true), /隔离库/);
  assert.throws(() => testDatabaseReady(context, { readyState: 0 }, true), /隔离库/);
  assert.equal(testDatabaseReady(context, { readyState: 1 }, true), true);
  assert.equal(skipped.length, 2);
});

test('L75 resolveTestMongoUri：默认库名追加本次运行唯一后缀并保持主机/参数', () => {
  const uri = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l75_demo');
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:27017\/lumedrama_test_l75_demo__p/);
  assert.ok(uri.endsWith(RUN_SUFFIX), `应携带运行后缀 ${RUN_SUFFIX}`);

  const withQuery = resolveTestMongoUri(
    'mongodb://127.0.0.1:27018/lumedrama_test_l75_rs?replicaSet=rs0&directConnection=true'
  );
  assert.match(withQuery, /replicaSet=rs0/, '应保留连接参数');
  assert.doesNotMatch(withQuery, /\?.*__/, '后缀不得挤进查询串');
});

test('L75 resolveTestMongoUri：同进程内稳定，便于父子进程共享同一隔离库', () => {
  const a = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l75_stable');
  const b = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l75_stable');
  assert.equal(a, b);
});

test('L75 resolveTestMongoUri：派生库（备份/重建）在基础名后加段再挂运行后缀', () => {
  const base = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l75_derive');
  const derived = resolveTestMongoUri(base, null, '_backup');
  assert.match(derived, /lumedrama_test_l75_derive_backup__p/);
  assert.notEqual(derived, base, '派生库必须与主库不同，避免互删');
});

test('L74 resolveTestMongoUri：超长 TEST_RUN_ID 被截断，库名不超过 MongoDB 63 字符上限', () => {
  const helper = path.join(__dirname, 'helpers', 'test-db.js');
  const script = `
    const { resolveTestMongoUri, RUN_SUFFIX } = require(${JSON.stringify(helper)});
    const uri = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_e2e_demo_l53_ops');
    console.log(JSON.stringify({ suffix: RUN_SUFFIX, name: uri.split('/').pop() }));
  `;
  const r = spawnSync(process.execPath, ['-e', script], {
    env: { ...process.env, TEST_RUN_ID: 'selfboot-payment_fulfillment_test_js-abcdefghijklmnopqrstuvwxyz' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.ok(out.name.length <= 63, `库名超长：${out.name} (${out.name.length})`);
  assert.ok(out.name.endsWith(out.suffix), '应仍携带本次运行后缀');
});

test('L75 守卫拒绝非法目标：生产 / 预发布 / 裸生产名 / 非托管库名 / 非回环', () => {
  const illegal = [
    'mongodb://127.0.0.1:27017/lumedrama_test_prod',
    'mongodb://127.0.0.1:27017/lumedrama_test_production',
    'mongodb://127.0.0.1:27017/lume',
    'mongodb://127.0.0.1:27017/lumedrama_test_staging_ops',
    'mongodb://127.0.0.1:27017/app',
    'mongodb://127.0.0.1:27017/orderservice',
    'mongodb://mongo.internal:27017/lumedrama_test_l75_remote',
  ];
  for (const uri of illegal) {
    assert.throws(() => resolveTestMongoUri(uri), undefined, `应拒绝：${uri}`);
    assert.equal(isLegalTestTarget(uri), false, `isLegalTestTarget 应判否：${uri}`);
  }
});

test('L75 守卫拒绝缺少本次运行后缀的托管库名（防止并行运行互删）', async () => {
  const bare = 'mongodb://127.0.0.1:27017/lumedrama_test_l75_nosuffix';
  assert.equal(isLegalTestTarget(bare), false, '缺运行后缀不得判为合法目标');
  let called = false;
  const fake = { db: { databaseName: 'lumedrama_test_l75_nosuffix', dropDatabase: async () => { called = true; } } };
  await assert.rejects(() => dropGuarded(fake), /运行后缀/);
  assert.equal(called, false, '被拒目标不得触发 dropDatabase');
  // resolve 会为裸名补上本次运行后缀；已带后缀的合法目标直接放行且保持原样
  assert.equal(resolveTestMongoUri(bare), `${bare}${RUN_SUFFIX}`);
  assert.equal(resolveTestMongoUri(LOCAL_URI), LOCAL_URI);
});

test('L75 testDbName/stripRunSuffix：幂等去后缀并校验基础名', () => {
  const name = testDbName('lumedrama_test_l75_idem');
  assert.equal(stripRunSuffix(name), 'lumedrama_test_l75_idem');
  assert.equal(testDbName(name), name, '重复解析不得叠加后缀');
});

test('L75 dropGuarded：拒绝清理未托管命名的连接（不触网）', async () => {
  let called = false;
  const fake = { db: { databaseName: 'lumedrama', dropDatabase: async () => { called = true; } } };
  await assert.rejects(() => dropGuarded(fake), /非法测试目标|运行后缀/);
  assert.equal(called, false, '被拒目标不得触发 dropDatabase');
});

test('L75 扫描契约：所有测试套件不得存在绕过守卫的裸 dropDatabase', () => {
  const dirs = [
    __dirname,
    path.resolve(__dirname, '..', '..', 'tests', 'e2e'),
    path.resolve(__dirname, '..', '..', 'tests', 'smoke'),
  ];
  const offenders = [];
  for (const dir of dirs) {
    for (const file of fs.readdirSync(dir)) {
      if (!/\.(test\.js|cjs)$/.test(file) || file === path.basename(__filename)) continue;
      const src = fs.readFileSync(path.join(dir, file), 'utf8');
      if (/\.db\.dropDatabase\(/.test(src)) offenders.push(`${path.basename(dir)}/${file}`);
    }
  }
  assert.deepEqual(offenders, [], `以下套件仍在直接删库：${offenders.join(', ')}`);
});

test('L75 隔离集成：每次运行独有库，仅清理自己创建的数据', { skip: !process.env.L75_GUARD_INTEGRATION }, async () => {
  const mongoose = require('mongoose');
  const uri = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l75_iso');
  const conn = await createTestConnection(uri, { serverSelectionTimeoutMS: 5000 });
  try {
    await conn.db.collection('guard_probe').insertOne({ run: runToken(), at: new Date() });
    const count = await conn.db.collection('guard_probe').countDocuments({});
    assert.equal(count, 1);
    const dropped = await dropGuarded(conn);
    assert.equal(dropped, `lumedrama_test_l75_iso${RUN_SUFFIX}`);
  } finally {
    await conn.close(true);
  }
});
