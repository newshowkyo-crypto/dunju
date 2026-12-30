'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const DEPLOY = path.join(ROOT, 'deploy');

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('L108 VPS 环境模板必填项齐全且保持占位，不含真实密钥形态', () => {
  const template = read('deploy/.env.template');
  for (const key of [
    'H5_DOMAIN', 'API_DOMAIN', 'ADMIN_DOMAIN', 'FRONTEND_URL', 'ADMIN_URL',
    'NEXT_PUBLIC_API_BASE', 'VPS_TLS_MODE', 'ACME_EMAIL', 'MONGO_URI',
    'JWT_SECRET', 'CLIENT_KEY', 'ADMIN_KEY', 'CREDENTIAL_MASTER_KEY', 'OPS_TOKEN',
    'CORS_ALLOW_ORIGINS', 'ADMIN_ACCESS_HOSTS', 'ALERT_WEBHOOK_URL', 'ALERT_ALLOW_SEND',
  ]) {
    assert.match(template, new RegExp(`^${key}=`, 'm'), `.env.template 缺少 ${key}`);
  }
  assert.doesNotMatch(template, /sk_live_[A-Za-z0-9]/, '模板不得包含真实支付密钥');
  assert.doesNotMatch(template, /whsec_[A-Za-z0-9]{20,}/, '模板不得包含真实 Webhook 密钥');
  assert.equal(fs.existsSync(path.join(DEPLOY, '.env.product')), false, '真实环境文件不得入库');
});

test('L108 VPS 覆盖编排只暴露代理端口并挂载反代配置与状态卷', () => {
  const vps = read('deploy/compose.vps.yaml');
  assert.match(vps, /caddy:/, '必须加入反向代理服务');
  assert.match(vps, /image:\s*caddy:/, '反向代理需固定镜像');
  assert.match(vps, /"80:80"/, '代理必须发布 80');
  assert.match(vps, /"443:443"/, '代理必须发布 443');
  assert.match(vps, /api:\s*\n\s*ports:\s*!override\s*\[\]/, 'api 直连端口必须被移除');
  assert.match(vps, /frontend:\s*\n\s*ports:\s*!override\s*\[\]/, 'frontend 直连端口必须被移除');
  assert.match(vps, /\$\{VPS_CADDYFILE[^}]*\}:\/etc\/caddy\/Caddyfile:ro/, 'Caddyfile 必须显式挂载且只读');
  assert.match(vps, /caddy_data:/, '必须持久化 Caddy 证书数据');
  assert.match(vps, /caddy_config:/, '必须持久化 Caddy 配置状态');
});

test('VPS 代理只接收生产 Caddyfile 引用的站点与证书变量', () => {
  const template = read('deploy/vps/Caddyfile.template');
  const required = new Set([...template.matchAll(/\{\$(\w+)\}/g)].map(([, key]) => key));
  const caddy = read('deploy/compose.vps.yaml').split(/^  caddy:$/m)[1].split(/^(?:\S|  \w)/m)[0];
  assert.doesNotMatch(caddy, /^    env_file:/m, '代理不得加载包含业务密钥的整个环境文件');
  const env = caddy.split(/^    environment:$/m)[1]?.split(/^    \S/m)[0] || '';
  const variables = [...env.matchAll(/^      (\w+): +(.+)$/gm)];
  assert.deepEqual(new Set(variables.map(([, key]) => key)), required);
  for (const [, key, value] of variables) assert.equal(value, '${' + key + ':-}', key);
});

test('VPS 前台同源转发剧集、播放和上传资源，保留独立 API 和后台边界', () => {
  assert.match(read('deploy/compose.vps.yaml'), /frontend:\s+ports: !override \[\]\s+build:\s+args:\s+NEXT_PUBLIC_H5_SAME_ORIGIN: "1"/);
  for (const [file, host] of [['template', '{$H5_DOMAIN}'], ['localtest', 'h5.local.test']]) {
    const block = read('deploy/vps/Caddyfile.' + file).split(host + ' {')[1].split('\n}')[0];
    assert.match(block, /reverse_proxy \/api\/client\/\* api:81/);
    assert.match(block, /reverse_proxy \/uploads\/\* api:81/);
    assert.doesNotMatch(block, /reverse_proxy \/api\/(?:\*|admin|webhook)/);
    assert.match(block, /reverse_proxy frontend:83/);
  }
});

test('VPS 管理请求走后台域名，媒体仍使用公共 API 地址', async (t) => {
  assert.match(read('deploy/compose.vps.yaml'), /admin:\s+build:\s+args:\s+NEXT_PUBLIC_ADMIN_SAME_ORIGIN: "1"/);
  for (const [file, host] of [['template', '{$ADMIN_DOMAIN}'], ['localtest', 'admin.local.test']]) {
    const block = read('deploy/vps/Caddyfile.' + file).split(host + ' {')[1].split('\n}')[0];
    assert.match(block, /reverse_proxy \/api\/admin\/\* api:81\s+reverse_proxy admin:82/);
  }
  const url = require('node:url').pathToFileURL(path.join(ROOT, 'admin/lib/api.js'));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (address) => {
    calls.push(address);
    return { status: 200, json: async () => ({ status: true }) };
  });
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = { ...original, NEXT_PUBLIC_API_BASE: 'https://api.example.test', NEXT_PUBLIC_ADMIN_KEY: 'test' };
  for (const [flag, expected] of [['1', ''], ['0', 'https://api.example.test']]) {
    process.env.NEXT_PUBLIC_ADMIN_SAME_ORIGIN = flag;
    const client = await import(url.href + '?sameOrigin=' + flag);
    await client.api.get('/api/admin/admin/getProfile');
    assert.equal(calls.at(-1), expected + '/api/admin/admin/getProfile');
    assert.equal(client.API_BASE_URL, process.env.NEXT_PUBLIC_API_BASE);
  }
});

test('L108 Caddy 模板覆盖 H5/API/后台路由、Webhook、HSTS 与本地自签验收', () => {
  const prod = read('deploy/vps/Caddyfile.template');
  assert.match(prod, /\{\$H5_DOMAIN\}[\s\S]*reverse_proxy frontend:83/, 'H5 必须反代 frontend');
  assert.match(prod, /\{\$API_DOMAIN\}[\s\S]*reverse_proxy api:81/, 'API 必须反代 api');
  assert.match(prod, /\{\$ADMIN_DOMAIN\}[\s\S]*reverse_proxy admin:82/, '后台必须反代 admin');
  assert.match(prod, /webhook\/stripe/, '模板必须注明 Stripe Webhook 通道');
  assert.match(prod, /Strict-Transport-Security/, 'H5 必须下发 HSTS');
  assert.match(prod, /X-Frame-Options DENY/, '后台必须禁止被嵌套');

  const local = read('deploy/vps/Caddyfile.localtest');
  assert.match(local, /tls internal/, '本机验收必须使用自签并显式标注');
  assert.match(local, /h5\.local\.test/, '本机验收需 H5 域名');
  assert.match(local, /api\.local\.test/, '本机验收需 API 域名');
  assert.match(local, /admin\.local\.test/, '本机验收需后台域名');
});

test('L108 VPS CLI 可解析且拒绝未确认的破坏性子命令', () => {
  const cli = path.join(DEPLOY, 'vps', 'vps.cjs');
  const syntax = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.equal(syntax.status, 2, '无子命令应返回 2');
  assert.match(syntax.stderr, /未知命令/, '应给出用法提示');

  const rollback = spawnSync(process.execPath, [cli, 'rollback', '--snapshot', './does-not-exist'], { encoding: 'utf8' });
  assert.notEqual(rollback.status, 0, '缺少 --yes / 快照时必须失败');
  assert.match(`${rollback.stdout}\n${rollback.stderr}`, /--yes|--snapshot|用法/, '失败原因必须可读');
});

test('L108 VPS 备份卷归属与 CLI 路径/探测回归', () => {
  const vps = read('deploy/compose.vps.yaml');
  assert.match(vps, /vps-backups:/, '必须有持久备份卷');
  assert.match(vps, /vps-backup-init:/, '需要一次性初始化服务修正卷属主');
  assert.match(vps, /chown -R 1000:1000 \/backups/, '备份卷需交给 node(1000)');
  assert.match(vps, /vps-backups:\/app\/api\/backups/, '备份目录必须在 node 可写的 /app/api 下');

  const local = read('deploy/vps/Caddyfile.localtest');
  assert.doesNotMatch(local, /^:443\s*\{/m, '本地验收配置不得加入无证书的通配 TLS 站点');

  const cli = read('deploy/vps/vps.cjs');
  assert.match(cli, /const BACKUP_DIR = '\/app\/api\/backups'/, 'CLI 备份目录常量必须一致');
  assert.match(cli, /function resolveCliPath/, '快照/恢复相对路径需按调用者 cwd 绝对化');
  assert.match(cli, /function tlsProbeScript/, 'TLS 探测必须显式指定 SNI 连到 caddy');
});

test('L108 VPS runbook 覆盖预检、迁移、媒体、worker、TLS、备份回滚与阻塞登记', () => {
  const migration = read('docs/runbooks/vps-migration.md');
  for (const token of ['preflight', 'migrate', 'sync-email-indexes', 'api-uploads', 'transcode-worker', 'VPS_TLS_MODE', 'alert-smoke', 'rollback', 'BLOCKED']) {
    assert.ok(migration.includes(token), `vps-migration.md 缺少 ${token}`);
  }
  const goLive = read('docs/runbooks/go-live.md');
  for (const token of ['READY_FOR_CREDENTIALS', 'LIVE', '凭证中心', 'snapshot', 'verify', '回滚']) {
    assert.ok(goLive.includes(token), `go-live.md 缺少 ${token}`);
  }
});
