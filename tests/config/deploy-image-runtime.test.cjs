'use strict';

/**
 * L104 镜像构建与 staging 运行配置契约。
 *
 * 覆盖 L89 复查发现的四类问题：
 *   1) 三份 Dockerfile 的 build 上下文必须解析到仓库根（首个 Compose 文件在 deploy/）；
 *   2) admin/frontend 多阶段构建缺命名 build 阶段，且运行期要复制 next.config 依赖；
 *   3) 转码 profile 要有真实 worker 入口、staging 独立上传卷和可用 FFmpeg 运行时；
 *   4) H5 容器内 SSR 与浏览器 API 源分离，合成 staging 配置通过 api 的真实生产校验，
 *      同时保留正式 URL 校验（HTTP/回环仍必须拒绝）。
 *
 * 运行：node --test "tests/config/*.test.cjs"
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

test('L104 三份 Dockerfile 的构建上下文解析到仓库根且阶段完整', () => {
  const compose = read('deploy/compose.yaml');
  const contexts = [...compose.matchAll(/context:\s*(\S+)/g)].map((match) => match[1]);
  assert.ok(contexts.length >= 4, `compose 应声明 api/admin/frontend/transcode-worker 四个构建上下文，实际 ${contexts.length}`);
  for (const context of contexts) {
    const resolved = path.resolve(ROOT, 'deploy', context);
    assert.equal(resolved, ROOT, `build context "${context}" 解析为 ${resolved}，不是仓库根（首个 compose 在 deploy/）`);
  }

  for (const file of ['api/Dockerfile', 'admin/Dockerfile', 'frontend/Dockerfile']) {
    assert.ok(exists(file), `缺少 ${file}`);
  }

  // admin/frontend 必须显式命名 build 阶段，并从中复制产物（源码当前只有 base/prod-deps/runtime）
  for (const [file, app] of [['admin/Dockerfile', 'admin'], ['frontend/Dockerfile', 'frontend']]) {
    const dockerfile = read(file);
    assert.match(dockerfile, /FROM \$\{NODE_IMAGE\} AS build/, `${file} 缺少命名 build 阶段`);
    assert.match(
      dockerfile,
      new RegExp(`COPY[^\\n]*--from=build /app/${app}/[.]next`),
      `${file} 运行期未从 build 阶段复制 .next`
    );
    assert.match(
      dockerfile,
      new RegExp(`COPY[^\\n]*--from=prod-deps /app/${app}/node_modules`),
      `${file} 运行期未从 prod-deps 复制生产依赖`
    );
  }

  // api 保持单阶段生产镜像：仅运行期依赖
  const api = read('api/Dockerfile');
  assert.match(api, /npm ci --omit=dev/, 'api 镜像应只安装运行期依赖');
  assert.doesNotMatch(api, /AS build/, 'api 单阶段镜像不应伪造 build 阶段');
});

test('L104 运行阶段具备 next.config 运行依赖与转码 FFmpeg 来源', () => {
  // next.config.js 在 next start 启动时仍会加载，需 scripts/public-env.cjs 与 lib/locale.js
  const admin = read('admin/Dockerfile');
  assert.match(admin, /COPY[^\n]*scripts/, 'admin 运行期缺 scripts（next.config 依赖 public-env）');
  assert.match(admin, /COPY[^\n]*frontend\/lib/, 'admin 运行期缺 frontend/lib/locale（next.config 依赖）');

  const frontend = read('frontend/Dockerfile');
  assert.match(frontend, /COPY[^\n]*scripts/, 'frontend 运行期缺 scripts（next.config 依赖 public-env）');
  assert.match(frontend, /COPY[^\n]*frontend\/lib/, 'frontend 运行期缺 lib/locale（next.config 依赖）');

  for (const [file, port] of [['admin/Dockerfile', '82'], ['frontend/Dockerfile', '83']]) {
    assert.match(read(file), new RegExp(`ENV PORT=${port}`), `${file} 应声明端口 ${port}`);
  }

  // 转码 profile 复用 api 镜像，worker 需要容器内可用的 ffmpeg/ffprobe
  assert.match(read('api/Dockerfile'), /ffmpeg/, 'api 镜像需内置 ffmpeg（转码 profile 与 api 共用镜像）');
});

test('L104 转码 worker 有真实入口且 staging 上传卷一致', () => {
  const compose = read('deploy/compose.yaml');
  const workerBlock = compose.split('transcode-worker:')[1].split('\n  admin:')[0];
  assert.match(workerBlock, /command:[^\n]*scripts\/transcode-worker\.js/, 'transcode-worker 必须覆盖默认启动命令为 worker 入口');

  const staging = read('deploy/compose.staging.yaml');
  const stagingWorker = staging.split('transcode-worker:')[1] ?? '';
  assert.match(stagingWorker, /staging-api-uploads/, 'staging 覆盖必须让 worker 与 api 共用 staging 上传卷');
});

test('L104 SSR/浏览器 API 源分离且合成 staging 通过真实生产校验', () => {
  const { syntheticStagingConfig } = require('../deploy/compose-smoke.cjs');
  const { validate } = require('../../api/config/env.js');

  const config = syntheticStagingConfig();
  const result = validate(config);
  assert.equal(result.ok, true, `合成 staging 配置应通过生产校验，实际错误：${JSON.stringify(result.errors)}`);

  assert.equal(config.SERVER_API_BASE, 'http://api:81', '容器内 SSR 应使用内网 API 源');
  assert.match(config.NEXT_PUBLIC_API_BASE, /^https:\/\//, '浏览器 API 源应为公开 HTTPS');
  assert.notEqual(config.SERVER_API_BASE, config.NEXT_PUBLIC_API_BASE, 'SSR 与浏览器 API 源必须分离');

  const serverFetch = read('frontend/lib/server-fetch.js');
  assert.match(serverFetch, /SERVER_API_BASE/, 'server-fetch 应支持独立的 SSR API 源');

  // 正式 URL 口径保留：HTTP/回环仍必须被生产校验拒绝
  assert.equal(validate({ ...config, UPLOAD_BASE: 'http://127.0.0.1:181' }).ok, false, '生产校验不得接受 HTTP 回环 UPLOAD_BASE');
  assert.equal(validate({ ...config, FRONTEND_URL: 'http://localhost' }).ok, false, '生产校验不得接受 HTTP 回环站点源');
});
