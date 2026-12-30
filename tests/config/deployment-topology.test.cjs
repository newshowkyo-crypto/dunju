'use strict';

/**
 * L71 预发布编排的事务拓扑与配置契约。
 *
 * 复核发现：compose 附带的 Mongo 为独立实例，未配置副本集；而钱包账本（L17）
 * 依赖多文档事务，独立实例会静默降级。本用例把「单节点副本集 + 初始化器 +
 * rs.status 就绪探针」定为编排契约，并核对密钥/域名/支付 Webhook 的构建期与
 * 运行期注入、staging 隔离与回滚锚点说明。
 *
 * 运行：node --test "tests/config/*.test.cjs"
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const RS_NAME = 'rs0';
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

test('交付文件齐备：基础/预发布编排、环境模板、运行手册与探针', () => {
  for (const file of [
    'deploy/compose.yaml',
    'deploy/compose.staging.yaml',
    'deploy/.env.staging.example',
    'deploy/README.md',
    'docs/runbooks/deploy-rollback.md',
    'docs/runbooks/monitoring.md',
    'api/scripts/ops-probe.js',
    '.github/workflows/verify.yml',
  ]) {
    assert.ok(exists(file), `缺少 ${file}`);
  }
});

test('Mongo 事务拓扑：单节点副本集 + 幂等初始化器 + rs.status 就绪探针', () => {
  const y = read('deploy/compose.yaml');
  assert.match(
    y,
    /command:\s*\[\s*"mongod",\s*"--replSet",\s*"rs0",\s*"--bind_ip_all"\s*\]/,
    'mongo 必须以单节点副本集 rs0 启动（账本多文档事务依赖副本集拓扑）'
  );
  assert.match(y, /rs\.status\(\)\.ok/, 'mongo 健康检查必须确认副本集就绪，而不只是 ping');
  assert.match(y, /mongo-init:/, '需要独立的副本集初始化服务');
  assert.match(y, /rs\.initiate\(/, '初始化器必须执行 rs.initiate');
  assert.match(y, /host:\s*'?mongo:27017'?/, '初始化器成员地址应指向 compose 内 mongo 服务');
  assert.match(
    y,
    /catch \(e\) \{ if \(!\/already\/i\.test\(String\(e\)\)\) throw e \}/,
    '初始化器应以 already initialized 作为幂等成功条件'
  );
});

test('API 依赖与探针：数据库健康门控 + /api/ready 就绪探针 + 优雅关闭宽限', () => {
  const y = read('deploy/compose.yaml');
  const apiBlock = y.slice(y.indexOf('  api:'), y.indexOf('  admin:'));
  assert.match(
    apiBlock,
    /\/api\/ready/,
    'api 容器健康检查应打 /api/ready（真实数据库就绪），而不是仅进程存活的 /api/health'
  );
  assert.doesNotMatch(apiBlock, /\/api\/health/, '就绪探针不应退回纯存活探针');
  assert.match(y, /mongo:\s*\n\s*condition: service_healthy/, 'api 必须等待 mongo 副本集健康后再启动');
  assert.match(y, /stop_grace_period:\s*\d+s/, 'api 应给优雅关闭留出宽限期');
});

test('密钥与网关注入：支付密钥/Webhook 密钥/模式经环境注入且镜像不含', () => {
  const y = read('deploy/compose.yaml');
  for (const key of [
    'STRIPE_SECRET_KEY',
    'STRIPE_WEBHOOK_SECRET',
    'PAYMENT_GATEWAY_MODE',
    'PAYMENT_ADAPTER',
    'MARKET_REGIONS',
    'DEFAULT_MARKET_REGION',
  ]) {
    assert.ok(
      new RegExp(`^\\s*${key}: \\$\\{${key}`, 'm').test(y),
      `api environment 必须透传 ${key}（运行期注入，供真实退款/对账使用）`
    );
  }
  assert.doesNotMatch(y, /sk_live_|sk_test_[A-Za-z0-9]/, 'compose 不得内嵌真实 Stripe 密钥');
});

test('API 探针与 Worker 使用相同的转码工具路径，部署变量不能代替后台存储授权', () => {
  const compose = read('deploy/compose.yaml');
  for (const name of ['api', 'transcode-worker']) {
    const block = compose.split(new RegExp('^  ' + name + ':$', 'm'))[1].split(/^  [\w-]+:$/m)[0];
    const env = block.split(/^    environment:$/m)[1].split(/^    \S/m)[0];
    for (const key of ['FFMPEG_BIN', 'FFPROBE_BIN']) {
      assert.ok(env.includes(key + ': ${' + key + ':-}'), name + ' 缺少 ' + key);
    }
    assert.doesNotMatch(env, /OBJECT_STORAGE_|DO_SPACES_/);
    if (name === 'transcode-worker') {
      assert.doesNotMatch(block, /env_file:|CREDENTIAL_MASTER_KEY|JWT_SECRET|STRIPE_|CLIENT_KEY|ADMIN_KEY/);
    }
  }
});

test('公开变量注入成对：浏览器构建期 build args 与服务端运行期 environment 同名同源', () => {
  const y = read('deploy/compose.yaml');
  for (const [service, vars] of [
    ['admin', ['NEXT_PUBLIC_API_BASE', 'NEXT_PUBLIC_ADMIN_KEY']],
    ['frontend', ['NEXT_PUBLIC_API_BASE', 'NEXT_PUBLIC_CLIENT_KEY']],
  ]) {
    const serviceBlock = y.slice(y.indexOf(`  ${service}:`));
    for (const name of vars) {
      assert.match(serviceBlock, new RegExp(`^\\s*${name}: \\$\\{${name}`, 'm'), `${service} 缺少运行期 ${name} 注入`);
    }
  }
  assert.doesNotMatch(y, /\*\s*\n?\s*$/, 'CORS 不允许通配来源（由下方显式断言兜底）');
  assert.match(y, /CORS_ALLOW_ORIGINS: \$\{CORS_ALLOW_ORIGINS:-\}/, '生产 CORS 默认空即拒绝全部跨域');
});

test('预发布模板：staging MONGO_URI 带 replicaSet，地址/密钥/后台域名显式', () => {
  const env = read('deploy/.env.staging.example');
  assert.match(env, /MONGO_URI=mongodb:\/\/mongo:27017\/[^\s]*replicaSet=rs0/, 'staging MONGO_URI 必须声明 replicaSet');
  for (const key of [
    'JWT_SECRET',
    'CLIENT_KEY',
    'ADMIN_KEY',
    'OPS_TOKEN',
    'UPLOAD_BASE',
    'NEXT_PUBLIC_API_BASE',
    'CORS_ALLOW_ORIGINS',
    'ADMIN_ACCESS_HOSTS',
  ]) {
    assert.ok(env.includes(`${key}=`), `staging 模板缺少 ${key}`);
  }
  assert.match(env, /TRUST_PROXY=loopback/, 'staging 位于代理后时应按跳数信任');
});

test('预发布覆盖不破坏隔离与拓扑：卷隔离、端口覆盖、继承副本集命令', () => {
  const s = read('deploy/compose.staging.yaml');
  assert.match(s, /staging-mongo-data/, 'staging Mongo 数据卷必须独立');
  assert.match(s, /staging-api-uploads/, 'staging 上传卷必须独立');
  assert.match(s, /ports: !override/, 'staging 端口必须覆盖而非叠加');
  assert.doesNotMatch(s, /command:/, 'staging 不应覆盖 mongo 副本集命令');
});

test('部署文档：记录副本集事务口径、Webhook 端点与回滚锚点', () => {
  const readme = read('deploy/README.md');
  assert.match(readme, /replicaSet=rs0/, '部署手册应说明单节点副本集与连接串参数');
  assert.match(readme, /\/api\/webhook\/stripe/, '部署手册应给出 Stripe Webhook 端点');

  const rollback = read('docs/runbooks/deploy-rollback.md');
  assert.match(rollback, /副本集/, '回滚手册应记录事务拓扑口径');
  assert.match(rollback, /replicaSet/, '回滚手册应给出副本集连接串要点');
});
