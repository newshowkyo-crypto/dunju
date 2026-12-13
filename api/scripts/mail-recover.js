'use strict';

/**
 * G2 邮件 outbox 恢复入口。
 *
 * 用途：把 pending/retrying 且已到期的记录重新投递（幂等键不变，供应商侧同样幂等）。
 *   --once             执行一轮后退出（排障、cron）
 *   （默认）常驻       按 MAIL_RECOVERY_INTERVAL_MS 轮询，直到 SIGTERM/SIGINT/输入 stop
 *
 * 必需环境：MONGO_URI；真实通道（凭证中心 active 或 RESEND_API_KEY/SMTP_*）；
 * 非隔离记录的重试需要 CREDENTIAL_MASTER_KEY（≥32）解密加密信封。
 * 输出每行一条 JSON（不含邮箱、链接、密钥），退出码 0 正常 / 1 启动失败。
 */

require('dotenv').config();

const { connectDB, disconnectDB } = require('../config/db');
const mailer = require('../lib/mailer');

const USAGE = [
  '用法: node scripts/mail-recover.js [--once] [--interval-ms <ms>] [--limit <n>]',
  '  --once             执行一轮后退出的单发模式',
  '  --interval-ms <ms> 常驻轮询间隔（默认 MAIL_RECOVERY_INTERVAL_MS 或 60000）',
  '  --limit <n>        单轮最多认领记录数（默认 20，上限 200）',
].join('\n');

function parseArgs(argv) {
  const args = { once: false, intervalMs: 0, limit: 20, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const key = String(argv[i]);
    if (key === '--once') args.once = true;
    else if (key === '--help' || key === '-h') args.help = true;
    else if (key === '--interval-ms') {
      const value = Number(argv[i + 1]);
      if (!Number.isFinite(value) || value <= 0) throw new Error('--interval-ms 必须为正整数');
      args.intervalMs = value;
      i += 1;
    } else if (key === '--limit') {
      const value = Number(argv[i + 1]);
      if (!Number.isInteger(value) || value <= 0) throw new Error('--limit 必须为正整数');
      args.limit = Math.min(200, value);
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

async function runOnceSafe(args) {
  try {
    const result = await mailer.recoverPendingEmails({ limit: args.limit });
    emit({
      event: 'recover',
      scanned: result.scanned,
      delivered: result.delivered,
      failed: result.failed,
      results: result.results.map((item) => ({ id: item.id, status: item.status, attempts: item.attempts, delivered: item.delivered })),
    });
    return result;
  } catch (err) {
    emit({ event: 'recover-error', message: String(err?.message || err) });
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

  const channel = mailer.resolveMailChannel(process.env);
  emit({
    event: 'start',
    mode: args.once ? 'once' : 'daemon',
    channel: channel.channel || 'none',
    configured: channel.configured,
    reason: channel.reason || '',
  });

  if (args.once) {
    await runOnceSafe(args);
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
  // Windows 上 SIGTERM 不会触发监听器，提供 stdin 文本指令作为优雅停机通道。
  let stdinBuf = '';
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    stdinBuf += String(chunk);
    if (/\b(stop|shutdown)\b/i.test(stdinBuf)) stop('stdin');
  });

  const intervalMs = args.intervalMs || (Number(process.env.MAIL_RECOVERY_INTERVAL_MS) > 0 ? Number(process.env.MAIL_RECOVERY_INTERVAL_MS) : 60_000);
  while (!stopping) {
    await runOnceSafe(args);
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
