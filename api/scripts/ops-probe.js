'use strict';

/**
 * L50 运维探针（本地可跑，无需平台凭据）：
 * 依次检查 /api/health、/api/ready，再用 OPS_TOKEN 拉取 /api/ops/status 业务信号。
 *
 * 用法：
 *   node scripts/ops-probe.js --base http://127.0.0.1:81 --ops-token <token>
 *   node scripts/ops-probe.js --base http://127.0.0.1:181 --ops-token "$OPS_TOKEN"
 *
 * 退出码：
 *   0 健康（health/ready 通过且无告警）
 *   2 有告警或 ready 未就绪（服务在运行但需人工复核）
 *   1 无法连接 / 鉴权失败 / 探针未配置（失败关闭）
 */

const DEFAULT_BASE = 'http://127.0.0.1:81';
const DEFAULT_TIMEOUT_MS = 5000;

function parseArgs(argv) {
  // 凭证中心 active「监控运维」投影（HEALTH_CHECK_URL / OPS_TOKEN）作为默认值；
  // 显式命令行参数始终优先。
  const args = {
    base: process.env.HEALTH_CHECK_URL || DEFAULT_BASE,
    opsToken: process.env.OPS_TOKEN || '',
    timeoutMs: DEFAULT_TIMEOUT_MS,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--base') {
      args.base = value;
      i += 1;
    } else if (key === '--ops-token') {
      args.opsToken = value || '';
      i += 1;
    } else if (key === '--timeout-ms') {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) args.timeoutMs = n;
      i += 1;
    } else if (key === '--help' || key === '-h') {
      args.help = true;
    }
  }
  return args;
}

async function probe(base, path, { token, timeoutMs } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}${path}`, {
      signal: controller.signal,
      headers: token ? { 'x-ops-token': token } : {},
    });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { ok: res.ok, status: res.status, body };
  } catch (error) {
    return { ok: false, status: 0, error: String(error.message || error), body: null };
  } finally {
    clearTimeout(timer);
  }
}

function summarize({ health, ready, status }) {
  const alerts = Array.isArray(status?.alerts) ? status.alerts : [];
  let exitCode = 0;
  if (!health.ok) exitCode = 1;
  else if (!ready.ok) exitCode = 2;
  else if (!status || !status.ok) exitCode = status ? 2 : 1;
  else if (alerts.length > 0) exitCode = 2;
  return {
    ok: exitCode === 0,
    exitCode,
    health: { ok: health.ok, status: health.status },
    ready: { ok: ready.ok, status: ready.status },
    opsStatus: status
      ? {
          ok: Boolean(status.ok),
          status: status.status,
          dbReady: status.data?.dbReady ?? null,
          migrationPending: status.data?.migration?.pending ?? null,
          failedPayments24h: status.data?.payments?.failed24h ?? null,
          openDisputes: status.data?.disputes?.open ?? null,
          missingMedia: status.data?.media?.missing ?? null,
        }
      : null,
    alerts,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(
      '用法: node scripts/ops-probe.js --base http://127.0.0.1:81 --ops-token <token>\n' +
        '退出码: 0 健康 / 2 告警或未就绪 / 1 不可用或鉴权失败\n'
    );
    process.exitCode = 0;
    return;
  }

  const base = args.base.replace(/\/$/, '');
  const [health, ready] = await Promise.all([
    probe(base, '/api/health', { timeoutMs: args.timeoutMs }),
    probe(base, '/api/ready', { timeoutMs: args.timeoutMs }),
  ]);

  let status = null;
  if (health.ok && ready.ok) {
    if (!args.opsToken) {
      process.stdout.write(
        `${JSON.stringify({
          ok: false,
          exitCode: 1,
          health: { ok: health.ok, status: health.status },
          ready: { ok: ready.ok, status: ready.status },
          error: 'missing --ops-token：无法读取业务探针',
        })}\n`
      );
      process.exitCode = 1;
      return;
    }
    const result = await probe(base, '/api/ops/status', { token: args.opsToken, timeoutMs: args.timeoutMs });
    if (result.status === 503) {
      process.stdout.write(
        `${JSON.stringify({
          ok: false,
          exitCode: 1,
          health: { ok: health.ok, status: health.status },
          ready: { ok: ready.ok, status: ready.status },
          error: 'OPS_TOKEN 未配置，业务探针 fail-closed',
        })}\n`
      );
      process.exitCode = 1;
      return;
    }
    if (!result.ok) {
      process.stdout.write(
        `${JSON.stringify({
          ok: false,
          exitCode: 1,
          health: { ok: health.ok, status: health.status },
          ready: { ok: ready.ok, status: ready.status },
          error: `业务探针返回 ${result.status}`,
        })}\n`
      );
      process.exitCode = 1;
      return;
    }
    const body = result.body;
    status = body?.data
      ? { ok: body.status === true, status: result.status, alerts: Array.isArray(body.data.alerts) ? body.data.alerts : [], data: body.data }
      : null;
  }

  const summary = summarize({ health, ready, status });
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  // Windows 下避免 process.exit 与管道关闭竞争（libuv assert），改用退出码自然退出。
  process.exitCode = summary.exitCode;
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${JSON.stringify({ ok: false, exitCode: 1, error: String(error.message || error) })}\n`);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, summarize };
