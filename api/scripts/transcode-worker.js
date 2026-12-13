'use strict';

/**
 * L86 转码 worker 启停入口。
 *
 * 队列台账与执行逻辑在 workers/transcode.js；本脚本只负责进程生命周期：
 *   --once            执行一轮后退出（排障、cron、测试）
 *   （默认）常驻       按 TRANSCODE_WORKER_INTERVAL_MS 轮询，直到收到 SIGTERM/SIGINT
 *
 * 用法：
 *   node scripts/transcode-worker.js --once
 *   node scripts/transcode-worker.js --interval-ms 15000
 *   TRANSCODE_WORKER_INTERVAL_MS=15000 node scripts/transcode-worker.js
 *
 * 必需环境：MONGO_URI；本地通道另需 FFMPEG_BIN/FFPROBE_BIN（或 PATH 可见）。
 * 输出为每行一条 JSON（不含任何凭据），便于日志采集。
 * 退出码：0 正常结束；1 数据库不可用或启动失败。
 */

require('dotenv').config();

const { connectDB, disconnectDB } = require('../config/db');
const worker = require('../workers/transcode');

const USAGE = [
  '用法: node scripts/transcode-worker.js [--once] [--interval-ms <ms>]',
  '  --once             执行一轮后退出的单发模式',
  '  --interval-ms <ms> 常驻轮询间隔（默认 TRANSCODE_WORKER_INTERVAL_MS 或 15000）',
].join('\n');

function parseArgs(argv) {
  const args = { once: false, intervalMs: 0, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const key = String(argv[i]);
    if (key === '--once') args.once = true;
    else if (key === '--help' || key === '-h') args.help = true;
    else if (key === '--interval-ms') {
      const value = Number(argv[i + 1]);
      if (!Number.isFinite(value) || value <= 0) throw new Error('--interval-ms 必须为正整数');
      args.intervalMs = value;
      i += 1;
    } else {
      throw new Error(`未知参数: ${key}`);
    }
  }
  return args;
}

function emit(payload) {
  process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), ...payload })}\n`);
}

function resolveIntervalMs(args) {
  if (args.intervalMs) return args.intervalMs;
  const fromEnv = Number(process.env.TRANSCODE_WORKER_INTERVAL_MS);
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : 15_000;
}

/** 执行一轮；任务级失败已由 failJob 落账，进程继续。返回本轮结果或 null。 */
async function runOnceSafe() {
  try {
    const result = await worker.runOnce();
    emit({ event: 'run', state: result?.state, reason: result?.reason || '', skipped: !!result?.skipped });
    return result;
  } catch (err) {
    emit({ event: 'run-error', message: String(err?.message || err) });
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  try {
    await connectDB();
  } catch (err) {
    emit({ event: 'startup-failed', scope: 'database', message: String(err?.message || err) });
    return 1;
  }

  const envStatus = worker.environmentStatus(process.env);
  emit({
    event: 'start',
    mode: args.once ? 'once' : 'daemon',
    driver: envStatus.driver,
    configured: envStatus.configured,
    blockedReason: envStatus.blockedReason || '',
  });

  if (args.once) {
    await runOnceSafe();
    await disconnectDB();
    emit({ event: 'exit', mode: 'once' });
    return 0;
  }

  let stopping = false;
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    emit({ event: 'shutdown', signal });
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
  // Windows 上 SIGTERM 为无条件终止、监听器不会执行；提供 stdin 文本指令
  // （stop/shutdown）作为可移植的优雅停机通道，便于本机与容器编排验证。
  let stdinBuf = '';
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    stdinBuf += String(chunk);
    if (/\b(stop|shutdown)\b/i.test(stdinBuf)) stop('stdin');
  });

  const intervalMs = resolveIntervalMs(args);
  while (!stopping) {
    await runOnceSafe();
    const deadline = Date.now() + intervalMs;
    while (!stopping && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(1, deadline - Date.now()))));
    }
  }

  await disconnectDB();
  emit({ event: 'exit', mode: 'daemon' });
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch(async (err) => {
    emit({ event: 'fatal', message: String(err?.message || err) });
    try {
      await disconnectDB();
    } catch { /* 忽略关闭期错误 */ }
    process.exit(1);
  });
