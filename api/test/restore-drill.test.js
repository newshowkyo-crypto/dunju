'use strict';

/**
 * L51 备份恢复与素材交接演练：真实 MongoDB 隔离库上的端到端复跑演练。
 *
 * 覆盖：
 * - 参数解析与目标库守卫（生产/预发布/同源一律拒绝）；
 * - 源库指纹（用户余额、订单、剧集、字幕、素材引用）在恢复后逐字段相等；
 * - 余额与流水自洽、成功订单实扣与流水支出一致；
 * - 媒体包导入后本地 /uploads 引用 0 缺失、样片哈希与清单一致；
 * - RTO / 恢复窗口指标产出，报告可写出，演练可复跑（二次执行仍通过）。
 *
 * 运行：npm --prefix api test
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('./helpers/test-db');

const {
  DRILL_FORMAT,
  parseArgs,
  classifyTargets,
  stableStringify,
  fingerprintDatabase,
  seedFixture,
  runDrill,
} = require('../scripts/restore-drill');

test('parseArgs：解析 CLI 参数并拒绝未知开关', () => {
  const args = parseArgs([
    '--source', 'mongodb://127.0.0.1:27017/lumedrama_test_v51_demo_a',
    '--target', 'mongodb://127.0.0.1:27017/lumedrama_test_v51_demo_b',
    '--uploads', '.v51-uploads',
    '--fixture',
  ]);
  assert.equal(args.fixture, true);
  assert.equal(args.packageDir, null);
  assert.equal(args.reportPath, null);
  assert.match(args.sourceUri, /lumedrama_test_v51_demo_a$/);
  assert.throws(() => parseArgs(['--source', 'x', '--target', 'y', '--wat']), /未知参数/);
});

test('守卫：生产库、裸名生产库、预发布库与同源目标一律拒绝', () => {
  for (const uri of [
    'mongodb://127.0.0.1:27017/lumedrama',
    'mongodb://127.0.0.1:27017/acme_prod_eu',
    'mongodb://127.0.0.1:27017/lumedrama_test_staging',
  ]) {
    const decision = classifyTargets({
      sourceUri: 'mongodb://127.0.0.1:27017/lumedrama_test_v51_demo_a',
      targetUri: uri,
    });
    assert.equal(decision.ok, false, uri);
    assert.ok(decision.reasons.length > 0);
  }
  const same = classifyTargets({
    sourceUri: 'mongodb://127.0.0.1:27017/lumedrama_test_v51_demo_a',
    targetUri: 'mongodb://127.0.0.1:27017/lumedrama_test_v51_demo_a',
  });
  assert.equal(same.ok, false);
  assert.match(same.reasons.join('\n'), /相同/);

  const okCase = classifyTargets({
    sourceUri: 'mongodb://127.0.0.1:27017/lumedrama_test_v51_demo_a',
    targetUri: 'mongodb://127.0.0.1:27017/lumedrama_test_v51_demo_b',
  });
  assert.equal(okCase.ok, true);
});

test('stableStringify：键序稳定，同内容不同插入顺序得到同一字符串', () => {
  assert.equal(
    stableStringify({ b: 1, a: [2, { d: 4, c: 3 }] }),
    stableStringify({ a: [2, { c: 3, d: 4 }], b: 1 })
  );
});

test('端到端演练：夹具→备份→清空→恢复→媒体导入→核对→指标（可复跑）', async (t) => {
  const base = path.join(os.tmpdir(), `lumedrama-v51-${process.pid}-${Date.now()}`);
  fs.mkdirSync(base, { recursive: true });
  const suffix = String(Date.now()).slice(-6);
  const sourceUri = resolveTestMongoUri(
    `mongodb://127.0.0.1:27017/lumedrama_test_v51_test_source_${suffix}`
  );
  const targetUri = resolveTestMongoUri(
    `mongodb://127.0.0.1:27017/lumedrama_test_v51_test_target_${suffix}`
  );
  const uploadsRoot = path.join(base, 'uploads');
  const reportPath = path.join(base, 'drill-report.json');

  // 清理可能残留的同名隔离库（极端情况下多次运行）
  const prep = await createTestConnection(sourceUri, { serverSelectionTimeoutMS: 10000 });
  await dropGuarded(prep);
  await prep.close(true);
  const prepTarget = await createTestConnection(targetUri, { serverSelectionTimeoutMS: 10000 });
  await dropGuarded(prepTarget);
  await prepTarget.close(true);

  t.after(async () => {
    for (const uri of [sourceUri, targetUri]) {
      const conn = await createTestConnection(uri, { serverSelectionTimeoutMS: 10000 });
      await dropGuarded(conn);
      await conn.close(true);
    }
    fs.rmSync(base, { recursive: true, force: true });
  });

  let report;
  {
    report = await runDrill({ sourceUri, targetUri, uploadsRoot, fixture: true, reportPath });
    assert.equal(report.format, DRILL_FORMAT);
    assert.equal(report.ok, true);
    assert.equal(report.errors.length, 0);
    assert.equal(report.backup.documentCount, report.source.counts.users + report.source.counts.orders +
      report.source.counts.movieseries + report.source.counts.shortvideos + report.source.counts.coinhistories);
    assert.deepEqual(report.checks.fingerprintEqual, true);
    assert.equal(report.checks.balanceClosed, true);
    assert.equal(report.checks.orderSpendMatchesLedger, true);
    assert.equal(report.checks.episodesRestored, true);
    assert.equal(report.media.missing.length, 0);
    assert.equal(report.media.ok, true);
    assert.ok(report.media.checked >= 4);
    assert.equal(report.media.entries.length, 4);
    assert.ok(Number.isFinite(report.metrics.restoreMs) && report.metrics.restoreMs >= 0);
    assert.ok(Number.isFinite(report.metrics.rtoMs) && report.metrics.rtoMs >= 0);
    assert.ok(Number.isFinite(report.metrics.recoveryWindowMs));
    assert.ok(report.backup.generatedAt);
    assert.ok(fs.existsSync(reportPath));
    const onDisk = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    assert.equal(onDisk.ok, true);
  }

  {
    const second = await runDrill({ sourceUri, targetUri, uploadsRoot });
    assert.equal(second.ok, true);
    assert.deepEqual(second.checks.fingerprintEqual, true);
    assert.equal(second.media.missing.length, 0);
  }

  for (const entry of report.media.entries) {
    const file = path.join(uploadsRoot, entry.target.replace(/^\/+/, ''));
    assert.ok(fs.existsSync(file), entry.target);
    assert.equal(fs.statSync(file).size, entry.bytes);
  }

  {
    const conn = await createTestConnection(targetUri, { serverSelectionTimeoutMS: 10000 });
    const fp = await fingerprintDatabase(conn.db);
    await conn.close(true);
    assert.equal(fp.hash, report.checks.targetFingerprint);
    assert.equal(fp.counts.users, 1);
    assert.equal(fp.counts.shortvideos, 2);
  }
});
