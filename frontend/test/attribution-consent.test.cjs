'use strict';

/**
 * L83 归因载荷与同意口径单元回归入口。
 *
 * lib/analytics.js / lib/consent.js 使用无扩展名相对导入（Next/Webpack 可解析，
 * 原生 Node ESM 不可），因此通过 test/_l83_loader.mjs 解析钩子调起
 * attribution-consent.harness.mjs；本文件保证 `node --test "test/*.test.cjs"`
 * 常规全量运行也能覆盖该用例。真实行为断言全部在 harness 中执行。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');

test('L83 归因载荷与同意口径（harness 实跑）', () => {
  const runner = path.join(__dirname, '_l83_loader.mjs');
  const harness = path.join(__dirname, 'attribution-consent.harness.mjs');
  // Node 在 Windows 下对 --test/--loader 参数按 cwd 解析，统一使用相对正斜杠路径
  const env = { ...process.env };
  // 父进程处于 node --test 时该变量会让子进程误判为递归测试运行，必须移除
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(
    process.execPath,
    [
      '--experimental-loader',
      `./${path.relative(ROOT, runner).split(path.sep).join('/')}`,
      '--test',
      `./${path.relative(ROOT, harness).split(path.sep).join('/')}`,
    ],
    { cwd: ROOT, encoding: 'utf8', timeout: 60000, env }
  );
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  assert.equal(result.status, 0, `harness 未通过：\n${output}`);
  const passMatch = output.match(/pass (\d+)/);
  assert.ok(passMatch && Number(passMatch[1]) >= 8, `L83+L96 harness 应至少 8 通过：\n${output}`);
  assert.doesNotMatch(output, /fail [1-9]/, `不应有失败：\n${output}`);
});
