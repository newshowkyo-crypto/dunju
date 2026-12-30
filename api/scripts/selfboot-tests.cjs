'use strict';

/**
 * L74 统一自举套件运行器。
 *
 * 背景：历史全量 `npm test` 中，带 `*_SELF_BOOT` 守卫的集成套件在未设置开关时
 * 会把「需要隔离库」的用例记为 skip（默认全量 69 个 skip 全部来源于此），
 * 关键支付/退款/媒体/策略用例因此从未在 CI 执行。本运行器串行执行这些套件，
 * 逐个注入各自的自举开关与端口 env，核对退出码和测试统计。
 *
 * 用法（仓库根目录或 api 目录均可）：
 *   node scripts/selfboot-tests.cjs                  # 串行跑全部自举套件
 *   node scripts/selfboot-tests.cjs --only payment   # 仅跑文件名含 payment 的套件
 *   node scripts/selfboot-tests.cjs --json out.json  # 额外输出汇总 JSON
 *
 * 退出码：每套都执行了测试且全部通过为 0，含跳过或统计不完整为 1。
 * 端口唯一性由 api/test/selfboot-matrix.test.js 契约保证。
 */

const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const API_DIR = path.resolve(__dirname, '..');

// [file, env, ports, extraEnv]
// ports 为该套件占用的全部端口（用于矩阵唯一性校验与文档）；
// extraEnv 用于显式固定端口，避免不同套件默认端口相同导致并发冲突。
const SUITES = [
  { file: 'reward-policy.test.js', env: 'REWARD_POLICY_SELF_BOOT', ports: [18119], extraEnv: { REWARD_POLICY_PORT: '18119' } },
  { file: 'ad-policy.test.js', env: 'AD_POLICY_SELF_BOOT', ports: [18120], extraEnv: { AD_POLICY_PORT: '18120' } },
  { file: 'playback-policy.test.js', env: 'PLAYBACK_POLICY_SELF_BOOT', ports: [18121], extraEnv: { PLAYBACK_PORT: '18121' } },
  { file: 'media-stream.test.js', env: 'MEDIA_STREAM_SELF_BOOT', ports: [18123], extraEnv: { L22_API_PORT: '18123' } },
  { file: 'market-display.test.js', env: 'MARKET_DISPLAY_SELF_BOOT', ports: [18124], extraEnv: { L24_API_PORT: '18124' } },
  { file: 'payment-intent.test.js', env: 'MARKET_PAYMENT_SELF_BOOT', ports: [18125, 18126, 18127], extraEnv: {} },
  { file: 'payment-fulfillment.test.js', env: 'MARKET_FULFILL_SELF_BOOT', ports: [18128], extraEnv: {} },
  { file: 'payment-reconcile.test.js', env: 'MARKET_RECONCILE_SELF_BOOT', ports: [18129], extraEnv: {} },
  { file: 'gateway-refunds.test.js', env: 'MARKET_REFUND_SELF_BOOT', ports: [18130], extraEnv: { L70_API_PORT: '18130' } },
  { file: 'payment-providers.test.js', env: 'PAYMENT_PROVIDERS_SELF_BOOT', ports: [18131], extraEnv: {} },
  { file: 'vip-term.test.js', env: 'VIP_TERM_SELF_BOOT', ports: [18132], extraEnv: { L28_API_PORT: '18132' } },
  { file: 'market-checkout.test.js', env: 'MARKET_CHECKOUT_SELF_BOOT', ports: [18169], extraEnv: { L69_API_PORT: '18169' } },
  { file: 'market-admin.test.js', env: 'MARKET_ADMIN_SELF_BOOT', ports: [18170], extraEnv: {} },
];

function parseStats(text) {
  const stats = {};
  for (const key of ['tests', 'pass', 'fail', 'skipped']) {
    const match = text.match(new RegExp(`^ℹ ${key} (\\d+)$`, 'm'));
    stats[key] = match ? Number(match[1]) : null;
  }
  return stats;
}

function suitePassed({ code, signal, stats }) {
  return code === 0 && !signal && stats.tests > 0 && stats.pass === stats.tests
    && stats.fail === 0 && stats.skipped === 0;
}

function runSuite(entry, spawn = spawnSync) {
  const env = {
    ...process.env,
    [entry.env]: '1',
    FORCE_COLOR: '0',
    // test-db.js 只保留前 20 个字符，必须把随机部分完整放入这个范围。
    TEST_RUN_ID: `sb-${randomBytes(8).toString('hex')}`,
    ...entry.extraEnv,
  };
  const result = spawn(process.execPath, ['--test', '--test-reporter=spec', `test/${entry.file}`], {
    cwd: API_DIR,
    env,
    encoding: 'utf8',
    timeout: 300000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  const stats = parseStats(output);
  return { entry, code: result.status, signal: result.signal, stats, output };
}

function main() {
  const args = process.argv.slice(2);
  const onlyIndex = args.indexOf('--only');
  const only = onlyIndex !== -1 ? args[onlyIndex + 1] : null;
  const jsonIndex = args.indexOf('--json');
  const jsonPath = jsonIndex !== -1 ? args[jsonIndex + 1] : null;

  const selected = only ? SUITES.filter((entry) => entry.file.includes(only)) : SUITES;
  if (selected.length === 0) {
    console.error(`没有匹配 --only=${only} 的自举套件`);
    process.exit(2);
  }

  const results = [];
  for (const entry of selected) {
    console.log(`\n===== selfboot ${entry.file} (${entry.env}=1) =====`);
    const result = runSuite(entry);
    process.stdout.write(result.output);
    if (result.code !== 0) process.stderr.write(`[selfboot] ${entry.file} 退出码 ${result.code}${result.signal ? ` 信号 ${result.signal}` : ''}\n`);
    else if (!suitePassed(result)) process.stderr.write(`[selfboot] ${entry.file} 未全部通过或统计不完整\n`);
    results.push({
      file: entry.file,
      env: entry.env,
      code: result.code,
      signal: result.signal,
      stats: result.stats,
    });
  }

  const failed = results.filter((r) => !suitePassed(r));
  const summary = {
    total: results.length,
    failed: failed.length,
    suites: results,
  };
  console.log(`\n[selfboot] 汇总：${results.length - failed.length}/${results.length} 通过，失败 ${failed.length}`);
  if (jsonPath) {
    fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2) + '\n', 'utf8');
  }
  process.exit(failed.length ? 1 : 0);
}

module.exports = { SUITES, parseStats, runSuite, suitePassed };

if (require.main === module) {
  main();
}
