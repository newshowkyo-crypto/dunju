'use strict';

/**
 * L34 交付契约：语言包键/变量校验脚本。
 *
 * - 首发语言（en/zh）缺键与变量差异必须为 0（当前 zh 的 episode.unlockButton
 *   缺 {coins} 占位，作为真实 RED）；
 * - 其余语言产出补译清单与审核状态，未审核语言默认不进入发布清单；
 * - 发布清单可由批准列表开启（机制验证，不代填真实市场批准）；
 * - CI 接入（verify.yml 含 check:locales）与 package 脚本。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'frontend', 'scripts', 'check-locales.cjs');
const WORKFLOW = path.join(ROOT, '.github', 'workflows', 'verify.yml');
const PKG = path.join(ROOT, 'frontend', 'package.json');

test('L34：脚本、package 脚本与 CI 步骤均已接入', () => {
  assert.ok(fs.existsSync(SCRIPT), '缺少 frontend/scripts/check-locales.cjs');
  const pkg = JSON.parse(fs.readFileSync(PKG, 'utf8'));
  assert.equal(pkg.scripts['check:locales'], 'node scripts/check-locales.cjs');
  const wf = fs.readFileSync(WORKFLOW, 'utf8');
  assert.match(wf, /check:locales/);
});

test('L34：纯函数——占位符提取与逐语言差异比较', () => {
  const { extractVars, diffLanguage } = require(SCRIPT);
  assert.deepEqual(extractVars('Unlock · {coins} coins'), ['coins']);
  assert.deepEqual(extractVars('{a} {b} {a}'), ['a', 'b']);

  const base = { 'k.a': 'Hello {name}', 'k.b': 'World' };
  const same = { 'k.a': '你好 {name}', 'k.b': '世界' };
  assert.deepEqual(diffLanguage(base, same), { missing: [], extra: [], varDiff: [] });

  const broken = { 'k.a': '你好', 'k.c': '多余' };
  const diff = diffLanguage(base, broken);
  assert.deepEqual(diff.missing.sort(), ['k.b']);
  assert.deepEqual(diff.extra, ['k.c']);
  assert.equal(diff.varDiff.length, 1);
  assert.equal(diff.varDiff[0].key, 'k.a');
  assert.deepEqual(diff.varDiff[0].expected, ['name']);
  assert.deepEqual(diff.varDiff[0].actual, []);
});

test('L34：真实目录审计——首发语言缺键/变量差异为 0', () => {
  const { auditLocales } = require(SCRIPT);
  const report = auditLocales({ root: ROOT });
  assert.equal(report.format, 'lumedrama-locale-audit@1');
  assert.equal(report.languages.en.missing.length, 0);
  assert.equal(report.languages.zh.missing.length, 0);
  assert.equal(report.languages.en.varDiff.length, 0);
  assert.equal(report.languages.zh.varDiff.length, 0);
  assert.equal(report.gate.ok, true);
  assert.ok(report.usedKeys.count > 100);
  assert.ok(report.usedKeys.unknown.length === 0, `代码使用但词库缺失：${report.usedKeys.unknown.join(',')}`);
});

test('L34：其余语言有补译清单与审核状态，发布清单默认只含首发', () => {
  const { auditLocales, resolvePublishList } = require(SCRIPT);
  const report = auditLocales({ root: ROOT });
  const nonLaunch = Object.entries(report.languages).filter(([code]) => !report.launch.includes(code));
  assert.ok(nonLaunch.length >= 20);
  for (const [code, info] of nonLaunch) {
    assert.ok(typeof info.status === 'string' && info.status.length > 0, `${code} 缺审核状态`);
    if (info.missing.length > 0) assert.ok(info.plan === true || info.enabled === false);
  }
  const defaultList = resolvePublishList(report, {});
  assert.deepEqual(defaultList, ['en', 'zh']);
  const approved = resolvePublishList(report, { approve: ['vi'] });
  assert.deepEqual(approved, ['en', 'zh', 'vi']);
});

test('L34：词库中 22 个语言均有键集且非空', () => {
  const { auditLocales } = require(SCRIPT);
  const report = auditLocales({ root: ROOT });
  assert.equal(Object.keys(report.languages).length, 22);
  for (const [code, info] of Object.entries(report.languages)) {
    assert.ok(info.keys > 0, `${code} 词库为空`);
  }
});
