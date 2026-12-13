'use strict';

/**
 * L34 语言包键与变量校验。
 *
 * 口径：
 * - 基线语言 = locale.js 的 FALLBACK_CODE（en）；键集差异 = 缺键/多键；
 * - 变量差异 = 同键占位符集合（{name}）不一致，逐条列出 expected/actual；
 * - 首发语言（默认 en、zh）缺键与变量差异必须为 0，否则门禁失败；
 * - 其余语言产出补译清单（--plan）与审核状态；发布清单默认只含首发，
 *   经批准列表（--policy 或 resolvePublishList({approve})）才开启其他语言；
 * - 源码扫描收集实际使用的字面量键，代码用到而词库缺失的键会点名报告。
 *
 * CLI：node scripts/check-locales.cjs [--json <out>] [--plan <out>] [--publish <out>] [--policy <json>] [--no-gate]
 * 退出码：0 门禁通过；1 门禁失败（可 --no-gate 跳过）；2 参数/环境错误。
 */

const fs = require('node:fs');
const path = require('node:path');

const REPORT_FORMAT = 'lumedrama-locale-audit@1';
const PLAN_FORMAT = 'lumedrama-locale-plan@1';
const DEFAULT_LAUNCH = ['en', 'zh'];
const SCAN_DIRS = ['pages', 'components', 'lib'];
const KEY_PATTERN = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;

function repoRoot(fromDir = __dirname) {
  return path.resolve(fromDir, '..', '..');
}

function loadLocaleModule(root) {
  return require(path.join(root, 'frontend', 'lib', 'locale.js'));
}

function loadCatalog(root) {
  return JSON.parse(fs.readFileSync(path.join(root, 'frontend', 'lib', 'i18nData.json'), 'utf8'));
}

/** 拍平词库为点分键；数组视为叶子值（与 i18n.js flatKeys 口径一致）。 */
function flattenDict(dict, prefix = '', out = {}) {
  for (const [key, value] of Object.entries(dict || {})) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      flattenDict(value, full, out);
    } else {
      out[full] = value;
    }
  }
  return out;
}

/** 提取占位符并去重排序，保证比较稳定。 */
function extractVars(text) {
  const matches = String(text ?? '').match(/\{[A-Za-z0-9_]+\}/g) || [];
  return [...new Set(matches.map((m) => m.slice(1, -1)))].sort();
}

/** 逐语言差异：缺键、多键、变量（占位符）不一致。 */
function diffLanguage(baseFlat, targetFlat) {
  const baseKeys = Object.keys(baseFlat);
  const targetKeys = Object.keys(targetFlat);
  const missing = baseKeys.filter((k) => !(k in targetFlat));
  const extra = targetKeys.filter((k) => !(k in baseFlat));
  const varDiff = [];
  for (const key of baseKeys) {
    if (!(key in targetFlat)) continue;
    const expected = extractVars(baseFlat[key]);
    const actual = extractVars(targetFlat[key]);
    if (expected.join(',') !== actual.join(',')) {
      varDiff.push({ key, expected, actual });
    }
  }
  return { missing, extra, varDiff };
}

/** 扫描源码中实际使用的字面量翻译键。 */
function collectUsedKeys(root, dirs = SCAN_DIRS) {
  const used = new Set();
  const missingFiles = [];
  for (const dir of dirs) {
    const abs = path.join(root, 'frontend', dir);
    if (!fs.existsSync(abs)) {
      missingFiles.push(dir);
      continue;
    }
    const walk = (current) => {
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === '.next') continue;
          walk(full);
        } else if (/\.(js|jsx|cjs|mjs)$/.test(entry.name)) {
          const source = fs.readFileSync(full, 'utf8');
          const pattern = /\b(?:t|translate)\(\s*['"]([A-Za-z0-9_.]+)['"]/g;
          let match;
          while ((match = pattern.exec(source)) !== null) {
            if (KEY_PATTERN.test(match[1])) used.add(match[1]);
          }
        }
      }
    };
    walk(abs);
  }
  return { used: [...used].sort(), missingDirs: missingFiles };
}

function resolveReviewStatus(code, policy = {}) {
  if (policy.status && policy.status[code]) return policy.status[code];
  // 既有部分翻译的语言给出更准确的状态标签，其余统一待审。
  if (code === 'zht' || code === 'vi') return 'partial-review';
  return 'pending-review';
}

/**
 * 生成审计报告。
 * @param {{root?: string, policy?: object}} options
 */
function auditLocales({ root = repoRoot(), policy = {} } = {}) {
  const locale = loadLocaleModule(root);
  const catalog = loadCatalog(root);
  const langs = locale.LANGS;
  const baseline = locale.FALLBACK_CODE;
  const launch = (policy.launchLangs && policy.launchLangs.length ? policy.launchLangs : DEFAULT_LAUNCH)
    .filter((code) => langs.some((l) => l.code === code));

  const baseFlat = flattenDict(catalog[baseline] || {});
  const languages = {};
  const reasons = [];

  for (const lang of langs) {
    if (!(lang.code in catalog)) {
      reasons.push(`语言 ${lang.code} 在 LANGS 中但词库缺失，禁止开启`);
      languages[lang.code] = {
        tag: lang.tag, keys: 0, missing: [], extra: [], varDiff: [],
        status: 'missing-catalog', enabled: false, plan: false,
      };
      continue;
    }
    const flat = flattenDict(catalog[lang.code]);
    const diff = diffLanguage(baseFlat, flat);
    const status = resolveReviewStatus(lang.code, policy);
    const approvedExtra = Array.isArray(policy.approve) ? policy.approve : [];
    languages[lang.code] = {
      tag: lang.tag,
      keys: Object.keys(flat).length,
      missing: diff.missing,
      extra: diff.extra,
      varDiff: diff.varDiff,
      status,
      // 发布清单：首发恒开；其余需显式批准且词库可用。
      enabled: launch.includes(lang.code) || (approvedExtra.includes(lang.code) && Object.keys(flat).length > 0),
      plan: !launch.includes(lang.code) && (diff.missing.length > 0 || diff.varDiff.length > 0),
    };
  }

  const used = collectUsedKeys(root);
  const unknown = used.used.filter((key) => !(key in baseFlat));
  if (unknown.length) reasons.push(`源码使用但基线词库缺失的键：${unknown.slice(0, 20).join(', ')}`);

  for (const code of launch) {
    const info = languages[code];
    if (!info) continue;
    if (info.missing.length) reasons.push(`${code} 缺键 ${info.missing.length} 个`);
    if (info.varDiff.length) reasons.push(`${code} 变量差异 ${info.varDiff.length} 处`);
  }

  return {
    format: REPORT_FORMAT,
    baseline,
    launch,
    languages,
    usedKeys: { count: used.used.length, unknown, sample: used.used.slice(0, 50) },
    scan: { dirs: SCAN_DIRS, missingDirs: used.missingDirs },
    gate: { ok: reasons.length === 0, reasons },
  };
}

/** 发布清单：首发 + 已批准且词库可用的语言。 */
function resolvePublishList(report, { approve = [] } = {}) {
  const approved = new Set([...(report.launch || []), ...approve]);
  return Object.entries(report.languages)
    .filter(([code, info]) => approved.has(code) && info.keys > 0 && info.status !== 'missing-catalog')
    .map(([code]) => code);
}

/** 补译计划：仅含与基线有差距的非首发语言。 */
function buildPlan(report, { generatedAt = new Date().toISOString() } = {}) {
  const languages = Object.entries(report.languages)
    .filter(([code, info]) => !report.launch.includes(code) && (info.missing.length > 0 || info.varDiff.length > 0))
    .map(([code, info]) => ({
      code,
      tag: info.tag,
      status: info.status,
      missingCount: info.missing.length,
      missing: info.missing,
      varDiff: info.varDiff,
    }));
  return {
    format: PLAN_FORMAT,
    generatedAt,
    baseline: report.baseline,
    languages,
    totalMissing: languages.reduce((sum, l) => sum + l.missingCount, 0),
  };
}

// ---- CLI ----

if (require.main === module) {
  const args = process.argv.slice(2);
  const value = (name) => {
    const i = args.indexOf(name);
    return i !== -1 ? args[i + 1] : null;
  };
  const flag = (name) => args.includes(name);
  try {
    let policy = {};
    if (value('--policy')) policy = JSON.parse(fs.readFileSync(path.resolve(value('--policy')), 'utf8'));
    const report = auditLocales({ root: repoRoot(), policy });
    if (value('--json')) {
      fs.mkdirSync(path.dirname(path.resolve(value('--json'))), { recursive: true });
      fs.writeFileSync(value('--json'), JSON.stringify(report, null, 2));
    }
    if (value('--plan')) {
      const plan = buildPlan(report);
      fs.mkdirSync(path.dirname(path.resolve(value('--plan'))), { recursive: true });
      fs.writeFileSync(value('--plan'), JSON.stringify(plan, null, 2));
    }
    if (value('--publish')) {
      const publish = {
        format: 'lumedrama-locale-publish@1',
        generatedAt: new Date().toISOString(),
        baseline: report.baseline,
        languages: resolvePublishList(report, { approve: policy.approve || [] }),
      };
      fs.mkdirSync(path.dirname(path.resolve(value('--publish'))), { recursive: true });
      fs.writeFileSync(value('--publish'), JSON.stringify(publish, null, 2));
    }
    console.log(JSON.stringify({
      ok: report.gate.ok,
      launch: report.launch,
      gateReasons: report.gate.reasons,
      usedKeys: report.usedKeys.count,
      unknownKeys: report.usedKeys.unknown,
      languages: Object.fromEntries(Object.entries(report.languages).map(([code, info]) => [
        code, { keys: info.keys, missing: info.missing.length, varDiff: info.varDiff.length, status: info.status, enabled: info.enabled },
      ])),
    }));
    process.exitCode = flag('--no-gate') ? 0 : (report.gate.ok ? 0 : 1);
  } catch (error) {
    console.error(`[CheckLocales] ${error.message}`);
    process.exitCode = 2;
  }
}

module.exports = {
  REPORT_FORMAT,
  PLAN_FORMAT,
  DEFAULT_LAUNCH,
  flattenDict,
  extractVars,
  diffLanguage,
  collectUsedKeys,
  auditLocales,
  resolvePublishList,
  buildPlan,
};
