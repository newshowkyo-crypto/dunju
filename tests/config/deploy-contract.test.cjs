'use strict';

/**
 * L06 可复现生产构建与 CI 静态契约：Dockerfile/compose/工作流/lint 配置/已知 CSS 警告修复。
 * 运行：node --test "tests/config/*.test.cjs"
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

test('交付文件齐备：三份 Dockerfile、compose、CI 工作流、部署手册', () => {
  for (const file of [
    'api/Dockerfile',
    'admin/Dockerfile',
    'frontend/Dockerfile',
    'deploy/compose.yaml',
    '.github/workflows/verify.yml',
    'deploy/README.md',
    '.dockerignore',
  ]) {
    assert.ok(exists(file), `缺少 ${file}`);
  }
});

test('Dockerfile：固定 Node 运行时、非 root 进程、依赖安装可复现、无 latest 标签', () => {
  for (const [file, port] of [['api/Dockerfile', '81'], ['admin/Dockerfile', '82'], ['frontend/Dockerfile', '83']]) {
    const dockerfile = read(file);
    assert.match(dockerfile, /ARG NODE_IMAGE=node:24-bookworm-slim/, `${file} 应固定 Node 24 基础镜像`);
    assert.doesNotMatch(dockerfile, /:latest/, `${file} 不得使用 latest 标签`);
    assert.match(dockerfile, /USER node/, `${file} 必须以非 root 用户运行`);
    assert.match(dockerfile, /npm ci/, `${file} 应使用 lockfile 安装`);
    assert.match(dockerfile, new RegExp(`ENV PORT=${port}`), `${file} 应声明端口 ${port}`);
    assert.doesNotMatch(dockerfile, /\.env\b(?!.*example)/, `${file} 不应复制真实 .env`);
  }
});

test('compose：服务/卷分离，必填密钥走环境注入且缺失即报错', () => {
  const compose = read('deploy/compose.yaml');
  for (const service of ['mongo:', 'api:', 'admin:', 'frontend:']) {
    assert.ok(compose.includes(service), `compose 缺少服务 ${service}`);
  }
  assert.match(compose, /mongo-data:\/data\/db/, 'MongoDB 数据应落在命名卷');
  assert.match(compose, /api-uploads:\/app\/api\/uploads/, '上传素材应落在命名卷');
  assert.match(compose, /^volumes:/m, 'compose 应声明命名卷');
  for (const key of ['MONGO_URI', 'JWT_SECRET', 'CLIENT_KEY', 'ADMIN_KEY']) {
    assert.ok(compose.includes(`\${${key}:?`), `compose 应要求通过环境注入 ${key}`);
  }
  assert.doesNotMatch(compose, /sk_live|pk_live|BEGIN [A-Z ]*PRIVATE KEY/, 'compose 不得内嵌真实密钥');
});

test('CI 工作流：覆盖安装/测试/lint/构建/冒烟/容器校验，并有发布门禁', () => {
  const workflow = read('.github/workflows/verify.yml');
  for (const step of ['npm ci', 'npm test', 'npm run lint', 'npm run build', 'web.spec.cjs --boot', 'docker compose -f deploy/compose.yaml build']) {
    assert.ok(workflow.includes(step), `工作流缺少步骤：${step}`);
  }
  assert.match(workflow, /^ +run: node --test --test-concurrency=1 "tests\/config\/\*\.test\.cjs"$/m, 'CI 应执行配置与部署契约测试');
  assert.match(workflow, /^ +run: FRONTEND_LOCALE_SELF_BOOT=1 node --test --test-concurrency=1 "test\/\*\.test\.cjs"$/m, 'CI 应执行包含语言路由自举的 H5 全量测试');
  assert.match(workflow, /release-gate/, '应有发布门禁任务');
  assert.match(workflow, /禁止发布/, '门禁应在失败时阻止发布');
  assert.match(workflow, /node-version: '24'/, 'CI 应与本地验证一致的 Node 24');
});

test('lint 已恢复：两站提供 lint 脚本与 next/core-web-vitals 配置', () => {
  for (const dir of ['admin', 'frontend']) {
    const pkg = JSON.parse(read(`${dir}/package.json`));
    assert.equal(pkg.scripts.lint, 'next lint', `${dir} 应有 lint 脚本`);
    const config = JSON.parse(read(`${dir}/.eslintrc.json`));
    assert.ok(JSON.stringify(config).includes('next/core-web-vitals'), `${dir} 应继承 next/core-web-vitals`);
  }
});

test('Autoprefixer 警告源已修复：CSS 不再使用 justify-content:end', () => {
  const css = read('admin/styles/orig-admin.css');
  assert.doesNotMatch(css, /justify-content:\s*end\b/, 'justify-content:end 会触发 Autoprefixer 兼容性告警，应改为 flex-end');
});


test('后台首屏无需第三方字体和原始大图', () => {
  for (const file of ['orig-admin.css', 'globals.css', 'operations.css']) {
    assert.doesNotMatch(read('admin/styles/' + file), /fonts\.(googleapis|gstatic)\.com/);
  }
  for (const name of ['Layout', 'OperatorAccess']) {
    const image = read('admin/components/' + name + '.js').match(/<img src="(\/media\/[^"]+)"/);
    assert.ok(image, '品牌图使用本地资源');
    assert.ok(fs.statSync(path.join(ROOT, 'admin/public', image[1])).size < 32 * 1024, '品牌图不超过 32 KiB');
  }
});
