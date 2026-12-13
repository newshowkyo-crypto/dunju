'use strict';

/**
 * L79/L91 依赖维护政策回归（V79 审计、V91 Express 5 迁移）。
 *
 * 锁定官方 registry 审计后的决定，防止无意回退：
 *  - multer 主版本 >= 2（1.x LTS 已停更，上传与错误处理契约已由 deps-upgrade 覆盖）；
 *  - bcryptjs 主版本 >= 3（2.4.3 为 2017 年版本；3.x 保持 require 与 $2a$/$2b$ 兼容）；
 *  - express ^5.3.0（L91 隔离副本回归通过后迁移；原 4.22.x 为 latest-4 维护线）；
 *  - minimatch override 修掉 nodemon 传递公告（dev-only）。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const API_DIR = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(API_DIR, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(API_DIR, 'package-lock.json'), 'utf8'));

function majorOf(range) {
  const m = /(\d+)\./.exec(String(range || '').replace(/^\^/, ''));
  return m ? Number(m[1]) : null;
}

test('L79 multer/bcryptjs 主版本保持已批准升级线', () => {
  assert.ok(majorOf(pkg.dependencies.multer) >= 2, 'multer 必须保持在 2.x 及以上');
  assert.ok(majorOf(pkg.dependencies.bcryptjs) >= 3, 'bcryptjs 必须保持在 3.x 及以上');
});

test('L91 express 已迁移到 5.x 且 engines 与运行一致', () => {
  assert.equal(majorOf(pkg.dependencies.express), 5);
  assert.match(pkg.engines.node, />=22/);
  const running = Number(process.versions.node.split('.')[0]);
  assert.ok(running >= 22, `本机 Node ${running} 低于 engines 下限`);
});

test('L79 minimatch override 生效且锁文件无旧范围残留', () => {
  assert.ok(pkg.overrides && pkg.overrides.minimatch, '缺少 minimatch override');
  assert.ok(
    majorOf(pkg.overrides.minimatch) >= 11,
    'minimatch override 需指向已修复的 11.x+'
  );
  const locked = lock.packages?.['node_modules/minimatch'];
  assert.ok(locked, '锁文件中缺少 minimatch');
  const lockedMajor = Number(String(locked.version).split('.')[0]);
  assert.ok(lockedMajor >= 11, `锁内 minimatch 仍为旧版：${locked.version}`);
});

test('L79 直接依赖版本范围与锁文件一致，无漂移', () => {
  for (const name of ['multer', 'bcryptjs', 'express']) {
    const entry = lock.packages?.[`node_modules/${name}`];
    assert.ok(entry, `锁文件缺少 ${name}`);
    // 解析锁内实际版本（package-lock 中 version 为实际安装值）
    assert.ok(/^\d+\.\d+\.\d+/.test(entry.version), `${name} 锁内版本异常：${entry.version}`);
    const declared = String(pkg.dependencies[name]).replace(/^\^/, '');
    assert.equal(
      entry.version.split('.')[0],
      declared.split('.')[0],
      `${name} 主版本与声明范围不一致`
    );
  }
});
