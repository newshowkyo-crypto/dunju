'use strict';

/**
 * L105 staging 冒烟判定与环境隔离契约。
 *
 * 用纯函数受控复现 L89 复查发现的两类误报：
 *   1) 清理 down/残留查询失败仍报「清理成功」；
 *   2) 显式请求的转码检查缺少 FFmpeg（blocked）却整体 passed、退出 0。
 * 并锁定三态退出码、JSON 证据、事务两文档提交+回滚、shell 环境隔离与回环端口绑定。
 *
 * 运行：node --test "tests/config/*.test.cjs"
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const smoke = require('../deploy/compose-smoke.cjs');

test('L105 清理判定：down 失败或残留查询失败不得通过', () => {
  const downFailed = smoke.cleanupVerdict({
    downCode: 1,
    containersCode: 1,
    containersStdout: '',
    volumesCode: 1,
    volumesStdout: '',
  });
  assert.equal(downFailed.ok, false, 'down 返回非零且查询失败时不得判通过');
  assert.match(downFailed.reason || '', /down|查询/i);

  const leftover = smoke.cleanupVerdict({
    downCode: 0,
    containersCode: 0,
    containersStdout: 'cid-1',
    volumesCode: 0,
    volumesStdout: '',
  });
  assert.equal(leftover.ok, false, '仍有残留容器时不得判通过');

  const clean = smoke.cleanupVerdict({
    downCode: 0,
    containersCode: 0,
    containersStdout: '',
    volumesCode: 0,
    volumesStdout: '',
  });
  assert.equal(clean.ok, true);
});

test('L105 冒烟三态：失败/受阻/通过与退出码', () => {
  const failed = smoke.smokeOutcome({ failure: '启动超时', steps: [{ name: 'x', ok: false }], transcodeBlocked: null });
  assert.deepEqual(
    { ok: failed.ok, code: failed.code, exit: failed.exit },
    { ok: false, code: 'failed', exit: 1 }
  );

  const blocked = smoke.smokeOutcome({
    failure: null,
    steps: [{ name: '转码二进制', ok: false, blocked: true }],
    transcodeBlocked: '运行镜像不含 ffmpeg/ffprobe',
  });
  assert.deepEqual(
    { ok: blocked.ok, code: blocked.code, exit: blocked.exit },
    { ok: false, code: 'blocked', exit: 78 },
    '显式请求的转码受阻必须是非零 blocked，而不是 passed'
  );

  const passed = smoke.smokeOutcome({ failure: null, steps: [{ name: 'x', ok: true }], transcodeBlocked: null });
  assert.deepEqual({ ok: passed.ok, code: passed.code, exit: passed.exit }, { ok: true, code: 'passed', exit: 0 });
});

test('L105 事务脚本：单事务两条以上文档，提交与回滚分别核实', () => {
  const source = read('tests/deploy/compose-smoke.cjs');
  const match = source.match(/function mongoTxnScript\(\)\s*\{\s*return \[([\s\S]*?)\]\.join\(''\);/);
  assert.ok(match, '找不到事务脚本定义');
  const script = match[1];
  assert.ok((script.match(/insertOne/g) || []).length >= 3, '提交与回滚合计至少 3 次写入');
  assert.match(script, /withTransaction/, '必须使用 withTransaction');
  assert.match(script, /committed/, '脚本应输出提交计数');
  assert.match(script, /rolledBack/, '脚本应输出回滚计数');

  assert.equal(smoke.isHealthyTxnPayload({ transaction: true, committed: 2, rolledBack: 0 }), true);
  assert.equal(smoke.isHealthyTxnPayload({ transaction: true, committed: 1, rolledBack: 0 }), false, '只写一条不算多文档事务');
  assert.equal(smoke.isHealthyTxnPayload({ transaction: true, committed: 2, rolledBack: 1 }), false, '回滚泄漏必须判失败');
});

test('L105 隔离环境：合成值优先于 shell，数据库与端口回环可审', () => {
  const previous = process.env.MONGO_URI;
  process.env.MONGO_URI = 'mongodb://shell-override-should-not-win';
  try {
    const env = smoke.composeEnvironment();
    const cfg = smoke.syntheticStagingConfig();
    assert.equal(env.MONGO_URI, cfg.MONGO_URI, 'shell 中的 MONGO_URI 不得覆盖合成隔离值');
    assert.doesNotMatch(cfg.MONGO_URI, /production/i, '合成库不得指向生产');
    assert.match(cfg.MONGO_URI, /replicaSet=rs0/);
    assert.equal(env.SERVER_API_BASE, 'http://api:81');
  } finally {
    if (previous === undefined) delete process.env.MONGO_URI;
    else process.env.MONGO_URI = previous;
  }

  const staging = read('deploy/compose.staging.yaml');
  for (const binding of ['127.0.0.1:181:81', '127.0.0.1:182:82', '127.0.0.1:183:83']) {
    assert.ok(staging.includes(binding), `staging 端口必须显式绑定回环：${binding}`);
  }
});
