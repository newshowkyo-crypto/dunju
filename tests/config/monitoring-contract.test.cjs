'use strict';

/**
 * L50 监控与回滚交付静态契约：预发布隔离编排、两份 runbook、运维探针脚本与脱敏日志接线。
 * 运行：node --test "tests/config/*.test.cjs"
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

test('交付文件齐备：staging 覆盖编排、监控/回滚手册、运维探针、结构化日志', () => {
  for (const file of [
    'deploy/compose.staging.yaml',
    'docs/runbooks/monitoring.md',
    'docs/runbooks/deploy-rollback.md',
    'api/scripts/ops-probe.js',
    'api/lib/logger.js',
    'api/routes/ops.js',
  ]) {
    assert.ok(exists(file), `缺少 ${file}`);
  }
});

test('staging 覆盖：独立项目名/端口/卷，与生产 81/82/83 和命名卷隔离', () => {
  const y = read('deploy/compose.staging.yaml');
  assert.match(y, /name:\s*lumedrama-staging/, 'staging 必须使用独立 compose 项目名');
  assert.match(y, /"127\.0\.0\.1:181:81"/, 'staging API 应映射到回环 181');
  assert.match(y, /"127\.0\.0\.1:183:83"/, 'staging frontend 应映射到回环 183');
  assert.match(y, /staging-mongo-data/, 'staging Mongo 数据必须是独立卷');
  assert.match(y, /staging-api-uploads/, 'staging 上传卷必须独立');
  assert.doesNotMatch(y, /(?<!staging-)mongo-data:/, 'staging 不得复用生产 mongo-data 卷');
  assert.doesNotMatch(y, /(?<!staging-)api-uploads:/, 'staging 不得复用生产 api-uploads 卷');
  assert.doesNotMatch(y, /sk_live|pk_live|BEGIN [A-Z ]*PRIVATE KEY/, 'staging 配置不得内嵌真实密钥');
});

test('监控手册：覆盖结构化日志、脱敏、探针端点、告警码与故障演习', () => {
  const md = read('docs/runbooks/monitoring.md');
  for (const token of ['/api/health', '/api/ready', '/api/ops/status', 'LOG_FORMAT', 'REDACTED', 'PAYMENT_FAILED', 'MEDIA_MISSING', 'DISPUTE_OPEN', '故障演习']) {
    assert.ok(md.includes(token), `监控手册缺少要素：${token}`);
  }
});

test('回滚手册：覆盖环境隔离、HTTPS 与配置来源、回滚步骤、备份恢复与迁移兼容', () => {
  const md = read('docs/runbooks/deploy-rollback.md');
  for (const token of ['staging', 'HTTPS', 'MONGO_URI', 'docker compose', 'migrate.js', 'backup', 'restore', 'MIGRATION_VERSION']) {
    assert.ok(md.includes(token), `回滚手册缺少要素：${token}`);
  }
});

test('脱敏日志已接入生命周期与错误处理（启动/关闭/错误均走统一 logger）', () => {
  for (const file of ['api/start.js', 'api/server.js', 'api/middlewares/errors.js']) {
    const src = read(file);
    assert.match(src, /lib\/logger|require\('\.\/logger'\)|require\('\.\.\/lib\/logger'\)/, `${file} 应接入统一 logger`);
  }
  const app = read('api/app.js');
  assert.match(app, /\/api\/ops/, 'app 应挂载运维探针端点');
});
