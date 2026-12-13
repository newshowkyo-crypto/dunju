#!/usr/bin/env node
'use strict';

/**
 * L93/L107：按保留期清理历史发件 outbox（EmailOutbox），并处置缺日期与近期明文记录。
 *
 * 背景：非隔离环境只保存 toHash/toMasked，30 天后 MongoDB TTL 也会自动清理；
 * 本脚本用于合规处置的可预览、可审计执行。
 *
 * L107 口径：
 * - 默认 --dry-run 预览；--apply 才删除/脱敏；
 * - 截止 = now - olderThanDays（可用 --now 固定，保证重跑可核）；
 * - 分类盘点：超期（按受众）、缺日期、含明文收件地址；
 * - 缺日期记录不随到期范围删除，必须显式 --include-undated；
 * - 明文收件地址必须显式 --scrub-plaintext 才清空（to=''）；
 * - 报告只输出计数、库名与分类等安全标识，不含任何邮箱/正文。
 *
 * CLI：
 *   MONGO_URI=mongodb://127.0.0.1:27017/lumedrama \
 *     node api/scripts/prune-email-outbox.cjs [--older-than-days N] [--now ISO] \
 *       [--audience all|client|admin|unattributed] [--include-undated] [--scrub-plaintext] \
 *       [--dry-run|--apply]
 *
 * 生产保护：NODE_ENV=production 永不执行；生产分类库名必须显式 ALLOW_PRODUCTION_PRUNE=1。
 */

const mongoose = require('mongoose');
const { OUTBOX_RETENTION_DAYS, verifyMaintenanceTarget } = require('./lib/email-maintenance');

const DAY_MS = 24 * 60 * 60 * 1000;
const AUDIENCES = ['all', 'client', 'admin', 'unattributed'];

function fail(message, code) {
  console.error(`[prune-email-outbox] ${message}`);
  process.exitCode = code || 1;
}

function parseArgs(argv) {
  const args = {
    olderThanDays: OUTBOX_RETENTION_DAYS,
    now: null,
    audience: 'all',
    includeUndated: false,
    scrubPlaintext: false,
    apply: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--apply') args.apply = true;
    else if (item === '--dry-run') args.apply = false;
    else if (item === '--include-undated') args.includeUndated = true;
    else if (item === '--scrub-plaintext') args.scrubPlaintext = true;
    else if (item === '--help' || item === '-h') args.help = true;
    else if (item === '--older-than-days') {
      const raw = argv[i + 1];
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 1 || !Number.isInteger(value)) {
        throw new Error(`--older-than-days 需要正整数（收到 ${raw}）`);
      }
      args.olderThanDays = value;
      i += 1;
    } else if (item === '--now') {
      const raw = argv[i + 1];
      const parsed = new Date(raw);
      if (!raw || Number.isNaN(parsed.getTime())) {
        throw new Error(`--now 需要合法 ISO 时间（收到 ${raw}）`);
      }
      args.now = parsed;
      i += 1;
    } else if (item === '--audience') {
      const raw = argv[i + 1];
      if (!AUDIENCES.includes(raw)) {
        throw new Error(`--audience 只支持 ${AUDIENCES.join('|')}（收到 ${raw}）`);
      }
      args.audience = raw;
      i += 1;
    } else {
      throw new Error(`未知参数 ${item}`);
    }
  }
  return args;
}

function audienceCondition(audience) {
  if (audience === 'all') return {};
  if (audience === 'unattributed') {
    return { $or: [{ audience: { $exists: false } }, { audience: null }] };
  }
  return { audience };
}

async function count(collection, filter) {
  try {
    return await collection.countDocuments(filter);
  } catch {
    return 0;
  }
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    fail(err.message, 64);
    return;
  }
  if (args.help) {
    console.log(
      '用法: MONGO_URI=<uri> node api/scripts/prune-email-outbox.cjs [--older-than-days N] [--now ISO] [--audience all|client|admin|unattributed] [--include-undated] [--scrub-plaintext] [--dry-run|--apply]'
    );
    return;
  }

  const uri = process.env.MONGO_URI;
  if (!uri || typeof uri !== 'string') {
    fail('缺少 MONGO_URI', 78);
    return;
  }

  // 关闭隐式建索引/建集合：预览只读盘点，--apply 才按批准范围写入。
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  try {
    const target = verifyMaintenanceTarget({
      connection: mongoose.connection,
      mongoUri: uri,
      nodeEnv: process.env.NODE_ENV,
      allowFlagName: 'ALLOW_PRODUCTION_PRUNE',
    });
    if (!target.allowed) {
      fail(target.reasons.join('；'), 78);
      return;
    }

    // mongoose 默认复数化为小写集合名（EmailOutbox -> emailoutboxes）。
    const collection = mongoose.connection.collection('emailoutboxes');
    const resolvedNow = args.now ? args.now : new Date();
    const cutoff = new Date(resolvedNow.getTime() - args.olderThanDays * DAY_MS);
    const audience = audienceCondition(args.audience);

    // 到期范围只覆盖带合法日期的记录；缺日期记录单独盘点、单独批准。
    const agedFilter = { createdAt: { $type: 'date', $lt: cutoff }, ...audience };
    const undatedFilter = { createdAt: { $not: { $type: 'date' } }, ...audience };
    const plaintextFilter = {
      to: { $exists: true, $nin: ['', null] },
      ...audience,
    };

    const matched = {
      aged: await count(collection, agedFilter),
      undated: await count(collection, undatedFilter),
      plaintext: await count(collection, plaintextFilter),
      byAudience: {
        client: await count(collection, { ...agedFilter, audience: 'client' }),
        admin: await count(collection, { ...agedFilter, audience: 'admin' }),
        unattributed: await count(collection, {
          ...agedFilter,
          $or: [{ audience: { $exists: false } }, { audience: null }],
        }),
      },
    };

    const deleted = { aged: 0, undated: 0 };
    let scrubbed = 0;
    if (args.apply) {
      if (matched.aged > 0) {
        deleted.aged = Number((await collection.deleteMany(agedFilter)).deletedCount || 0);
      }
      if (args.includeUndated && matched.undated > 0) {
        deleted.undated = Number((await collection.deleteMany(undatedFilter)).deletedCount || 0);
      }
      if (args.scrubPlaintext && matched.plaintext > 0) {
        scrubbed = Number(
          (await collection.updateMany(plaintextFilter, { $set: { to: '' } })).modifiedCount || 0
        );
      }
    }

    const remaining = {
      total: await count(collection, {}),
      undated: await count(collection, { createdAt: { $not: { $type: 'date' } } }),
      plaintext: await count(collection, { to: { $exists: true, $nin: ['', null] } }),
    };

    console.log(
      JSON.stringify(
        {
          mode: args.apply ? 'apply' : 'dry-run',
          olderThanDays: args.olderThanDays,
          now: resolvedNow.toISOString(),
          cutoff: cutoff.toISOString(),
          audience: args.audience,
          includeUndated: !!args.includeUndated,
          scrubPlaintext: !!args.scrubPlaintext,
          database: target.database,
          matched,
          deleted,
          scrubbed,
          remaining,
        },
        null,
        2
      )
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  fail(err && err.stack ? err.stack : String(err), 1);
});
