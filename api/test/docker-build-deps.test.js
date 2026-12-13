'use strict';

/**
 * P0 Docker VM 构建回归：前端镜像构建阶段必须安装 devDependencies。
 *
 * 背景：frontend/Dockerfile 构建阶段先 `ENV NODE_ENV=production`，若后续仅执行
 * `npm ci`，npm 会跳过 devDependencies，导致 tailwindcss/postcss 缺失、
 * `next build` 报 "Cannot find module 'tailwindcss'"（P0 Docker VM 实测失败）。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const dockerfile = fs.readFileSync(path.join(ROOT, 'frontend', 'Dockerfile'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'frontend', 'package.json'), 'utf8'));
const postcss = fs.readFileSync(path.join(ROOT, 'frontend', 'postcss.config.js'), 'utf8');

const dockerfileAdmin = fs.readFileSync(path.join(ROOT, 'admin', 'Dockerfile'), 'utf8');

function buildStage(source) {
  const start = source.indexOf('AS build');
  assert.ok(start >= 0, '缺少 build 阶段');
  const end = source.indexOf('# 运行期依赖', start);
  assert.ok(end > start, '缺少运行期依赖分界注释');
  return source.slice(start, end);
}

test('P0 前端镜像构建阶段显式安装 devDependencies', () => {
  const stage = buildStage(dockerfile);
  const ciLine = stage.split('\n').find((line) => /npm\s+ci/.test(line));
  assert.ok(ciLine, '构建阶段缺少 npm ci');
  assert.match(
    ciLine,
    /--include=dev|NODE_ENV=development/,
    `构建阶段 npm ci 未强制包含 devDependencies：${ciLine.trim()}`
  );
});

test('P0 prod-deps 安装目录与运行期 COPY 来源一致', () => {
  for (const [name, source] of [['frontend', dockerfile], ['admin', dockerfileAdmin]]) {
    const start = source.indexOf('AS prod-deps');
    assert.ok(start >= 0, `${name} 缺少 prod-deps 阶段`);
    const end = source.indexOf('# 运行阶段', start);
    assert.ok(end > start, `${name} 缺少运行镜像分界注释`);
    const stage = source.slice(start, end);
    assert.match(stage, /WORKDIR\s+\/app/, `${name} prod-deps 未设置 WORKDIR /app，node_modules 会落到错误路径`);
    const install = /cd\s+(\S+)\s+&&\s+npm\s+ci/.exec(stage);
    assert.ok(install, `${name} prod-deps 缺少 npm ci`);
    const copyIdx = source.indexOf('--from=prod-deps', start);
    assert.ok(copyIdx >= 0, `${name} 缺少从 prod-deps 复制 node_modules`);
    const copy = /--from=prod-deps\s+\/app\/([^\s]+)\/node_modules/.exec(source.slice(copyIdx));
    assert.ok(copy, `${name} 缺少从 prod-deps 复制 node_modules`);
    assert.equal(
      copy[1],
      install[1],
      `${name} prod-deps 安装目录（${install[1]}）与 COPY 来源（${copy[1]}）不一致`
    );

    const runtimeStart = source.indexOf('# 运行阶段');
    assert.ok(runtimeStart > start, `${name} 缺少运行阶段`);
    const runtimeWorkdir = /WORKDIR\s+(\S+)/.exec(source.slice(runtimeStart));
    assert.ok(runtimeWorkdir, `${name} 运行阶段未设置 WORKDIR`);
    assert.equal(
      runtimeWorkdir[1],
      '/app',
      `${name} 运行阶段首个 WORKDIR 必须为 /app，否则 ./<name>/ 会落到根目录`
    );
  }
});

test('P0 前端构建工具声明在 devDependencies 且被 PostCSS 使用', () => {
  assert.ok(pkg.devDependencies?.tailwindcss, 'tailwindcss 应位于 devDependencies');
  assert.ok(pkg.devDependencies?.postcss, 'postcss 应位于 devDependencies');
  assert.match(postcss, /tailwindcss/, 'postcss 配置需引用 tailwindcss');
});
