'use strict';

/**
 * L74 自举套件矩阵契约。
 *
 * 目的：防止「新增 *_SELF_BOOT 守卫套件但忘记接入统一自举运行器」的漂移，
 * 并保证各套件占用的端口在矩阵内互不冲突（可安全串行/并行执行）。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { SUITES } = require('../scripts/selfboot-tests.cjs');

function discoverGatedEnvs() {
  const dir = __dirname;
  const envs = new Set();
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.test.js') || file === path.basename(__filename)) continue;
    const src = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const match of src.matchAll(/process\.env\.([A-Z][A-Z0-9_]*_SELF_BOOT)/g)) {
      envs.add(match[1]);
    }
  }
  return [...envs].sort();
}

test('L74 矩阵完整性：所有 *_SELF_BOOT 套件均已登记且无多余条目', () => {
  const discovered = discoverGatedEnvs();
  const registered = SUITES.map((entry) => entry.env).sort();
  assert.deepEqual(registered, discovered, '自举套件矩阵与代码中的 SELF_BOOT 开关不一致');
  assert.equal(new Set(registered).size, registered.length, '矩阵中 env 不得重复');
});

test('L74 矩阵条目：文件存在、env 被文件引用、端口为数字', () => {
  for (const entry of SUITES) {
    const file = path.join(__dirname, entry.file);
    assert.ok(fs.existsSync(file), `矩阵文件不存在：${entry.file}`);
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(src.includes(entry.env), `${entry.file} 未引用 ${entry.env}`);
    for (const port of entry.ports) {
      assert.equal(typeof port, 'number', `${entry.file} 端口必须为数字`);
    }
    assert.ok(entry.ports.length > 0, `${entry.file} 必须声明占用端口`);
  }
});

test('L74 端口唯一性：矩阵内不得有两个套件占用同一端口', () => {
  const seen = new Map();
  for (const entry of SUITES) {
    for (const port of entry.ports) {
      assert.equal(seen.has(port), false, `端口 ${port} 同时被 ${seen.get(port)} 与 ${entry.file} 占用`);
      seen.set(port, entry.file);
    }
  }
});
