'use strict';

// L108 回归：compose-smoke 合并多份编排时必须为每个文件提供独立的 -f。
// 旧实现 `'-f', ...COMPOSE_FILES` 只在首文件前写一个 -f，第二份文件被 Compose
// 当作子命令（unknown docker command），导致 staging 冒烟在第一步即失败。

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');

test('L108 compose-smoke 为每份编排生成独立 -f 参数', () => {
  const { composeFileArgs } = require(path.join(ROOT, 'tests/deploy/compose-smoke.cjs'));
  assert.deepEqual(composeFileArgs(), ['-f', 'deploy/compose.yaml', '-f', 'deploy/compose.staging.yaml']);
});

test('L108 合并配置断言针对正确的服务与 profile', () => {
  const src = require('node:fs').readFileSync(path.join(ROOT, 'tests/deploy/compose-smoke.cjs'), 'utf8');
  // SERVER_API_BASE 属于 frontend，不应断言在 api 环境上。
  assert.match(src, /frontendEnv\.SERVER_API_BASE === 'http:\/\/api:81'/);
  assert.doesNotMatch(src, /apiEnv\.SERVER_API_BASE/);
  // transcode-worker 仅在 --with-transcode 的 config 中出现。
  assert.match(src, /args\.withTranscode \? \['--profile', 'transcode', 'config'\] : \['config'\]/);
  assert.match(src, /!args\.withTranscode \|\| workerVolumes\.includes\('staging-api-uploads'\)/);
  // down 也必须带 profile，否则已停的 worker 容器会成为残留资源。
  assert.match(src, /\.\.\.\(args\.withTranscode \? \['--profile', 'transcode'\] : \[\]\), 'down', '-v', '--remove-orphans'/);
  // 未 await 的 waitForService 会在主流程退出后以未处理拒绝终止进程（退出码 1）。
  assert.doesNotMatch(src, /^[ \t]+waitForService\(/m, '服务就绪调用必须 await');
  assert.equal((src.match(/await waitForService\(/g) || []).length, 6);
});

test('L108 Mongo 事务内联脚本语法与语义完整', () => {
  const { mongoTxnScript, isHealthyTxnPayload } = require(path.join(ROOT, 'tests/deploy/compose-smoke.cjs'));
  const script = mongoTxnScript();
  assert.doesNotThrow(() => new Function(script), '事务脚本必须可被 Node 解析');
  assert.match(script, /withTransaction/, '必须使用会话事务');
  assert.match(script, /countDocuments\(\{run:'commit'\}\)/);
  assert.match(script, /countDocuments\(\{run:'rollback'\}\)/);
  assert.equal(isHealthyTxnPayload({ transaction: true, committed: 2, rolledBack: 0 }), true);
  assert.equal(isHealthyTxnPayload({ transaction: true, committed: 1, rolledBack: 0 }), false);
  assert.equal(isHealthyTxnPayload({ transaction: true, committed: 2, rolledBack: 1 }), false);
});

test('L108 ops 探针区分「健康告警」与「未就绪」', () => {
  const { opsProbeVerdict } = require(path.join(ROOT, 'tests/deploy/compose-smoke.cjs'));
  const payload = (over = {}) =>
    JSON.stringify({
      health: { ok: true, status: 200 },
      ready: { ok: true, status: 200 },
      opsStatus: { ok: true, dbReady: true },
      alerts: [{ level: 'warning', code: 'MIGRATION_PENDING' }],
      ...over,
    });
  assert.equal(opsProbeVerdict({ code: 0, stdout: '{}' }).ok, true, '退出码 0 必须通过');
  assert.equal(opsProbeVerdict({ code: 2, stdout: payload() }).ok, true, '健康但存在告警可接受');
  assert.equal(opsProbeVerdict({ code: 2, stdout: payload({ ready: { ok: false, status: 0 } }) }).ok, false, '就绪失败必须不通过');
  assert.equal(opsProbeVerdict({ code: 1, stdout: payload({ opsStatus: { ok: false } }) }).ok, false, '业务探针失败必须不通过');
  assert.equal(opsProbeVerdict({ code: 2, stdout: 'not json' }).ok, false, '无法解析输出必须不通过');
});

test('L108 远端 daemon 经容器网络冒烟且不弱化本地直连断言', async () => {
  const { detectProbeMode, nodeFetchScript } = require(path.join(ROOT, 'tests/deploy/compose-smoke.cjs'));
  // 无 DOCKER_HOST（本地 Engine）必须走发布端口，不得静默降级。
  const saved = process.env.DOCKER_HOST;
  delete process.env.DOCKER_HOST;
  assert.equal(await detectProbeMode(), 'host');
  if (saved === undefined) delete process.env.DOCKER_HOST;
  else process.env.DOCKER_HOST = saved;

  // 容器内探针脚本需携带 HTML 断言与非 2xx 失败语义。
  const script = nodeFetchScript('http://127.0.0.1:83/', { expectHtml: true });
  assert.match(script, /<html\/i/);
  assert.match(script, /process\.exit\(r\.ok\?0:1\)/);

  // 远端 tcp daemon 且回环 181 不可达时才允许容器网络模式。
  const original = process.env.DOCKER_HOST;
  process.env.DOCKER_HOST = 'tcp://127.0.0.1:2375';
  const mode = await detectProbeMode();
  assert.ok(['host', 'container-network'].includes(mode), `意外的探测模式 ${mode}`);
  if (original === undefined) delete process.env.DOCKER_HOST;
  else process.env.DOCKER_HOST = original;
});
