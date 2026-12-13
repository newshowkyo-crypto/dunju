'use strict';

/**
 * L89 CI 编排冒烟契约（V89）。
 *
 * 目标：确保 staging compose 冒烟脚手架本身具备能力门控、安全边界与 CI 接线，
 * 使「无 Docker/版本不足/远端守护进程」时明确失败而不是伪造通过。
 *
 * 运行：node --test "tests/config/*.test.cjs"
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const HARNESS_REL = 'tests/deploy/compose-smoke.cjs';
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

test('交付文件齐备：CI 冒烟脚手架就位', () => {
  assert.ok(exists(HARNESS_REL), `缺少 ${HARNESS_REL}`);
});

test('CI 冒烟具备能力门控与安全边界（缺 Docker/版本不足/远端守护进程不得放行）', () => {
  const source = read(HARNESS_REL);
  for (const marker of [
    'docker version',
    "['compose', 'version', '--short']",
    'MIN_COMPOSE',
    '--check-only',
    '--with-transcode',
    '--allow-remote-docker',
    '--project-name',
    'lumedrama-ci-l89-',
    "'down', '-v', '--remove-orphans'",
    'EXIT.blocked',
  ]) {
    assert.ok(source.includes(marker), `脚手架缺少门控标记：${marker}`);
  }
  assert.match(source, /需要 Docker Compose v/, '应显式声明最低 compose 版本');
  assert.match(source, /非回环守护进程/, '远端 DOCKER_HOST 需要显式授权');
});

test('CI 冒烟使用合成密钥，不读取正式凭据', () => {
  const source = read(HARNESS_REL);
  assert.doesNotMatch(source, /sk_live_[A-Za-z0-9]{3,}/, '脚手架不得包含真实 Stripe 密钥');
  assert.doesNotMatch(source, /pk_live_[A-Za-z0-9]{3,}/, '脚手架不得包含真实收款公钥');
  for (const key of ['JWT_SECRET', 'CLIENT_KEY', 'ADMIN_KEY', 'OPS_TOKEN', 'MONGO_URI']) {
    assert.ok(source.includes(key), `合成环境缺少 ${key}`);
  }
  assert.match(source, /replicaSet=rs0/, 'staging 冒烟库必须走副本集拓扑');
});

test('静态预检可在无 Docker 环境独立执行并通过', () => {
  const result = spawnSync(process.execPath, [path.join(ROOT, HARNESS_REL), '--check-only'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000,
  });
  assert.equal(result.status, 0, `预检退出码 ${result.status}：${result.stderr}`);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.mode, 'check-only');
  assert.equal(payload.problems.length, 0);
});

test('CI 工作流把 staging 冒烟接入 docker 关卡并保留发布门禁', () => {
  const workflow = read('.github/workflows/verify.yml');
  assert.ok(workflow.includes(HARNESS_REL), 'docker 关卡应执行 staging 冒烟脚手架');
  assert.match(workflow, /name: staging 编排冒烟（V89）/, 'docker 关卡应标注 V89 冒烟步骤');
  assert.match(read(HARNESS_REL), /L89_SKIP_BUILD/, '脚手架应支持复用已构建镜像的开关');
  assert.match(workflow, /needs:\s*\[backend, web, docker\]/, '发布门禁仍需汇总 docker 关卡');
  assert.match(workflow, /docker 未通过，禁止发布/, 'docker 关卡失败必须阻止发布');
});
