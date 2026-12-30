'use strict';

/**
 * L17 钱包与解锁统一账本。
 *
 * 设计要点：
 * - 单一写入口：金币余额变动、解锁记录全部经本模块，带业务幂等键（bizKey）；
 * - 条件余额更新：扣款使用 `{ coins: { $gte: amount } }` 原子条件，杜绝并发透支；
 * - 事务优先：拓扑支持（副本集）时用 MongoDB 多文档事务把「扣款 + 流水 + 解锁」
 *   绑成一个原子单元；独立实例（无副本集）自动降级为顺序执行 + 唯一键补偿，
 *   保证不出现「扣了钱没有流水」的静默结果；
 * - 重试幂等：同一 bizKey 重复提交只生效一次（唯一稀疏索引兜底并发窗口）；
 * - 旧重复记录：findDuplicateCoinGroups / repairDuplicateCoinGroups 以
 *   「保留原始行 + 追加 type=9 修正行」的方式修复，审计轨迹不删除。
 */

const mongoose = require('mongoose');
const User = require('../models/User');
const CoinHistory = require('../models/CoinHistory');
const UnlockHistory = require('../models/UnlockHistory');
const PaymentHistory = require('../models/PaymentHistory');
const { formatDate } = require('../utils/coin');

const LEDGER_FIX_TYPE = 9; // 与 L04 migrate 的修复流水类型一致

let topologyCache = null;

/** 仅在确认当前连接的拓扑后决定是否使用事务。探测异常要中止写入，允许下次重试。 */
async function supportsTransactions() {
  const db = mongoose.connection.db;
  if (topologyCache && topologyCache.db === db) return topologyCache.supported;
  const hello = await db.admin().command({ hello: 1 });
  topologyCache = { db, supported: Boolean(hello.setName) };
  return topologyCache.supported;
}

function sess(query, txn) {
  return txn ? query.session(txn) : query;
}

/**
 * 在事务中执行 fn(txn)；独立实例降级为 fn(null)。
 * fn 抛错时事务整体回滚（副本集路径）。
 */
async function withLedgerTransaction(fn) {
  if (!(await supportsTransactions())) return fn(null);
  const conn = mongoose.connection;
  const client = typeof conn.getClient === 'function' ? conn.getClient() : conn.client;
  const session = client.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } catch (err) {
    // 并发下同 bizKey 的唯一键冲突：事务已被 MongoDB 中止回滚，等价于重复请求
    if (isDuplicateKeyError(err)) {
      return { ok: true, duplicate: true, history: null, entry: null };
    }
    throw err;
  } finally {
    await session.endSession();
  }
}

function isDuplicateKeyError(err) {
  return Boolean(err && (err.code === 11000 || err.code === 11001));
}

// ---- 事务内原语（txn 可为 null=降级路径） ----

async function debitCoinsInTxn(
  { userId, amount, type, bizKey = null, videoId = null, movieSeries = null, memo = '' },
  txn
) {
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) throw new Error(`Invalid debit amount: ${amount}`);

  if (bizKey) {
    const existing = await sess(CoinHistory.findOne({ bizKey }), txn).lean();
    if (existing) return { ok: true, duplicate: true, history: existing };
  }

  const res = await sess(
    User.updateOne({ _id: userId, coins: { $gte: amt } }, { $inc: { coins: -amt, coin: -amt } }),
    txn
  );
  if (!res.modifiedCount) return { ok: false, code: 'INSUFFICIENT' };

  let row;
  try {
    row = new CoinHistory({
      userId,
      type,
      coin: -amt,
      videoId: videoId || null,
      movieSeries: movieSeries || null,
      bizKey,
      memo,
      date: formatDate(),
    });
    if (txn) row.$session(txn);
    await row.save();
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      if (txn) throw err; // 事务路径：整体回滚本次扣款
      // 降级路径：补偿本次扣款后按重复处理
      await User.updateOne({ _id: userId }, { $inc: { coins: amt, coin: amt } });
      const existing = bizKey ? await CoinHistory.findOne({ bizKey }).lean() : null;
      return { ok: true, duplicate: true, history: existing };
    }
    if (!txn) {
      // 降级路径：写入流水失败时补偿扣款，避免「扣了钱没流水」
      await User.updateOne({ _id: userId }, { $inc: { coins: amt, coin: amt } });
    }
    throw err;
  }
  return { ok: true, duplicate: false, history: row };
}

async function creditCoinsInTxn(
  {
    userId,
    amount,
    type,
    bizKey = null,
    videoId = null,
    movieSeries = null,
    price = 0,
    offerPrice = 0,
    paymentGateway = '',
    uniqueId = '',
    extraIncrements = {},
    memo = '',
  },
  txn
) {
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) throw new Error(`Invalid credit amount: ${amount}`);
  if (bizKey) {
    const existing = await sess(CoinHistory.findOne({ bizKey }), txn).lean();
    if (existing) return { ok: true, duplicate: true, history: existing };
  }

  const inc = { coins: amt, coin: amt, ...extraIncrements };
  await sess(User.updateOne({ _id: userId }, { $inc: inc }), txn);

  try {
    const row = new CoinHistory({
      userId,
      type,
      coin: amt,
      videoId: videoId || null,
      movieSeries: movieSeries || null,
      price: price || 0,
      offerPrice: offerPrice || 0,
      paymentGateway: paymentGateway || '',
      uniqueId: uniqueId || '',
      bizKey,
      memo,
      date: formatDate(),
    });
    if (txn) row.$session(txn);
    await row.save();
    return { ok: true, duplicate: false, history: row };
  } catch (err) {
    if (!txn && isDuplicateKeyError(err)) {
      // 降级路径：补偿入账并按重复处理
      const dec = { coins: -amt, coin: -amt };
      for (const [k, v] of Object.entries(extraIncrements)) dec[k] = -Number(v || 0);
      await User.updateOne({ _id: userId }, { $inc: dec });
      const existing = bizKey ? await CoinHistory.findOne({ bizKey }).lean() : null;
      return { ok: true, duplicate: true, history: existing };
    }
    throw err;
  }
}

async function insertUnlockInTxn(
  { userId, shortVideo, coinSpent = 0, unlockType = 'coin', bizKey = null, memo = '' },
  txn
) {
  if (bizKey) {
    const existing = await sess(UnlockHistory.findOne({ bizKey }), txn).lean();
    if (existing) return { ok: true, duplicate: true, entry: existing };
  }
  const entry = new UnlockHistory({
    user: userId,
    shortVideo,
    coinSpent: Number(coinSpent) || 0,
    unlockType,
    bizKey,
    memo,
    date: formatDate(),
  });
  if (txn) entry.$session(txn);
  try {
    await entry.save();
    return { ok: true, duplicate: false, entry };
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      if (txn) throw err;
      const existing = bizKey ? await UnlockHistory.findOne({ bizKey }).lean() : null;
      return { ok: true, duplicate: true, entry: existing };
    }
    throw err;
  }
}

/**
 * 仅记账不动画币余额的修正行（用于旧重复记录修复）。
 * 与 L04 migrate 同口径：余额视为业务真实值，修正流水口径追上余额。
 */
async function appendAdjustmentInTxn(
  { userId, amount, type = LEDGER_FIX_TYPE, bizKey = null, uniqueId = '', memo = '' },
  txn
) {
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt === 0) throw new Error(`Invalid adjustment amount: ${amount}`);
  if (bizKey) {
    const existing = await sess(CoinHistory.findOne({ bizKey }), txn).lean();
    if (existing) return { ok: true, duplicate: true, history: existing };
  }
  try {
    const row = new CoinHistory({
      userId,
      type,
      coin: amt,
      uniqueId: uniqueId || '',
      bizKey,
      memo: memo || 'ledger-adjustment',
      date: formatDate(),
    });
    if (txn) row.$session(txn);
    await row.save();
    return { ok: true, duplicate: false, history: row };
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      if (txn) throw err;
      const existing = bizKey ? await CoinHistory.findOne({ bizKey }).lean() : null;
      return { ok: true, duplicate: true, history: existing };
    }
    throw err;
  }
}

// ---- 公开原语（自动包裹事务） ----

function debitCoins(params) {
  return withLedgerTransaction((txn) => debitCoinsInTxn(params, txn));
}

function creditCoins(params) {
  return withLedgerTransaction((txn) => creditCoinsInTxn(params, txn));
}

function appendLedgerAdjustment(params) {
  return withLedgerTransaction((txn) => appendAdjustmentInTxn(params, txn));
}

function recordUnlockEntry(params) {
  return withLedgerTransaction((txn) => insertUnlockInTxn(params, txn));
}

// ---- 复合操作 ----

/**
 * 付费解锁单集：先确认未解锁，再在同一事务内扣款 + 写流水 + 写解锁记录。
 * 重复请求（同用户同剧集）不再扣款。
 */
function unlockPaidVideo({ userId, shortVideoId, cost }) {
  return withLedgerTransaction(async (txn) => {
    const existing = await sess(
      UnlockHistory.findOne({ user: userId, shortVideo: shortVideoId }),
      txn
    ).lean();
    if (existing) return { ok: true, duplicate: true, entry: existing, history: null };

    const debit = await debitCoinsInTxn(
      {
        userId,
        amount: cost,
        type: CoinHistory.COIN_TYPE.UNLOCK_VIDEO,
        bizKey: `coin-unlock:${userId}:${shortVideoId}`,
        videoId: shortVideoId,
        memo: 'paid-unlock',
      },
      txn
    );
    if (!debit.ok) return debit; // INSUFFICIENT：尚未产生任何写入

    const unlock = await insertUnlockInTxn(
      {
        userId,
        shortVideo: shortVideoId,
        coinSpent: cost,
        unlockType: 'coin',
        bizKey: `unlock-coin:${userId}:${shortVideoId}`,
        memo: 'paid-unlock',
      },
      txn
    );
    return { ok: true, duplicate: false, history: debit.history, entry: unlock.entry };
  });
}

/**
 * 批量自动解锁：汇总应付 -> 一笔条件扣款 -> 每条解锁记录（各自幂等键）。
 * 已解锁的剧集跳过且不计费；整体处于同一事务，失败全回滚。
 */
function unlockEpisodesAuto({ userId, videos }) {
  return withLedgerTransaction(async (txn) => {
    const ids = videos.map((v) => v._id);
    const unlocked = await sess(
      UnlockHistory.find({ user: userId, shortVideo: { $in: ids } }).select('shortVideo'),
      txn
    ).lean();
    const unlockedSet = new Set(unlocked.map((r) => String(r.shortVideo)));
    const targets = videos.filter((v) => !unlockedSet.has(String(v._id)));
    if (!targets.length) {
      const user = await sess(User.findById(userId), txn).lean();
      return { ok: true, duplicate: true, unlocked: [], userCoin: user?.coin ?? 0 };
    }

    const totalCost = targets.reduce((sum, v) => sum + (Number(v.coin) || 0), 0);
    const batchKey = `auto-unlock:${userId}:${targets
      .map((v) => String(v._id))
      .sort()
      .join(',')}`;
    const debit = await debitCoinsInTxn(
      {
        userId,
        amount: totalCost,
        type: CoinHistory.COIN_TYPE.AUTO_UNLOCK,
        bizKey: batchKey,
        memo: 'auto-unlock-batch',
      },
      txn
    );
    if (!debit.ok) return debit;

    for (const v of targets) {
      await insertUnlockInTxn(
        {
          userId,
          shortVideo: v._id,
          coinSpent: Number(v.coin) || 0,
          unlockType: 'auto',
          bizKey: `auto-unlock-item:${userId}:${v._id}`,
          memo: 'auto-unlock-batch',
        },
        txn
      );
    }
    const user = await sess(User.findById(userId), txn).lean();
    return {
      ok: true,
      duplicate: false,
      history: debit.history,
      unlocked: targets.map((v) => v._id),
      userCoin: user?.coin ?? 0,
    };
  });
}

/**
 * 每日签到发奖：同一用户同一天只发一次（bizKey 幂等），
 * 用户余额、rewardCoin、dailyCheckIn 与流水在同一事务内更新。
 */
function creditDailyCheckIn({ userId, reward, today, streak }) {
  return withLedgerTransaction(async (txn) => {
    const bizKey = `check-in:${userId}:${today}`;
    const existing = await sess(CoinHistory.findOne({ bizKey }), txn).lean();
    if (existing) {
      const user = await sess(User.findById(userId), txn).lean();
      return { ok: true, duplicate: true, history: existing, user };
    }
    await sess(
      User.updateOne(
        { _id: userId },
        {
          $inc: { coins: reward, coin: reward, rewardCoin: reward },
          $set: { dailyCheckIn: { lastDate: today, streak } },
        }
      ),
      txn
    );
    const row = new CoinHistory({
      userId,
      type: CoinHistory.COIN_TYPE.DAILY_CHECK_IN,
      coin: reward,
      bizKey,
      memo: 'daily-check-in',
      date: formatDate(),
    });
    if (txn) row.$session(txn);
    await row.save();
    const user = await sess(User.findById(userId), txn).lean();
    return { ok: true, duplicate: false, history: row, user };
  });
}

/**
 * 支付成功后的金币履约：用户余额 + purchasedCoin、套餐流水、CoinHistory
 * 在同一事务内写入；同一 paymentIntent 重放只入账一次。
 */
function creditCoinPurchase({ userId, plan, paymentIntentId, order = null }) {
  return withLedgerTransaction(async (txn) => {
    const bizKey = `coin-purchase:${paymentIntentId}`;
    const existing = await sess(CoinHistory.findOne({ bizKey }), txn).lean();
    if (existing) {
      const user = await sess(User.findById(userId), txn).lean();
      return { ok: true, duplicate: true, history: existing, user };
    }

    // L69：优先使用订单锁定权益，绝不回读当前 CoinPlan。
    const benefits = order?.benefits && order.productType === 'coin' ? order.benefits : null;
    const coin = Number(benefits?.coin ?? plan.coin);
    const bonusCoin = Number(benefits?.bonusCoin ?? plan.bonusCoin);
    const amount = coin + bonusCoin;
    await sess(
      User.updateOne(
        { _id: userId },
        { $inc: { coins: amount, coin: amount, purchasedCoin: amount } }
      ),
      txn
    );

    const row = new CoinHistory({
      userId,
      type: CoinHistory.COIN_TYPE.COIN_PLAN,
      coin: amount,
      price: order?.legacy?.price ?? plan.price,
      offerPrice: order?.legacy?.offerPrice ?? plan.offerPrice ?? plan.price,
      paymentGateway: order?.paymentGateway || 'stripe',
      uniqueId: paymentIntentId,
      bizKey,
      memo: 'coin-purchase',
      date: formatDate(),
    });
    if (txn) row.$session(txn);
    try {
      await row.save();
    } catch (err) {
      if (txn || !isDuplicateKeyError(err)) throw err;
      // 单机模式没有事务回滚。同步响应和回调都读到空流水时，撤销输掉唯一键竞争的那笔增量。
      await User.updateOne(
        { _id: userId },
        { $inc: { coins: -amount, coin: -amount, purchasedCoin: -amount } }
      );
      const history = await CoinHistory.findOne({ bizKey }).lean();
      if (!history) throw err;
      const user = await User.findById(userId).lean();
      return { ok: true, duplicate: true, history, user };
    }

    const payment = new PaymentHistory({
      user: userId,
      planType: 'coin',
      planId: plan._id,
      price: order?.legacy?.price ?? plan.price,
      offerPrice: order?.legacy?.offerPrice ?? plan.offerPrice ?? plan.price,
      coin,
      bonusCoin,
      paymentGateway: order?.paymentGateway || 'stripe',
      uniqueId: paymentIntentId,
      date: formatDate(),
      status: 'success',
      currencyCode: order?.currencyCode || '',
      amountMinor: order?.amountMinor ?? null,
    });
    if (txn) payment.$session(txn);
    await payment.save();

    const user = await sess(User.findById(userId), txn).lean();
    return { ok: true, duplicate: false, history: row, payment, user };
  });
}

// ---- 旧重复记录处理（保留审计轨迹） ----

/** 按（userId, uniqueId, type）分组找出重复的金币流水。 */
async function findDuplicateCoinGroups() {
  return CoinHistory.aggregate([
    { $match: { uniqueId: { $exists: true, $nin: ['', null] } } },
    {
      $group: {
        _id: { userId: '$userId', uniqueId: '$uniqueId', type: '$type' },
        rows: { $push: '$$ROOT' },
        count: { $sum: 1 },
      },
    },
    { $match: { count: { $gt: 1 } } },
  ]);
}

/**
 * 修复重复流水：每组仅保留首条的净影响，对其余重复行金额的合计补一条
 * type=9 修正流水（bizKey 幂等，可重复执行）；原始行全部保留，审计轨迹完整。
 */
async function repairDuplicateCoinGroups({ dryRun = false, version = 'l17' } = {}) {
  const groups = await findDuplicateCoinGroups();
  const repairs = [];
  for (const group of groups) {
    const rows = group.rows.sort(
      (a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0)
    );
    const [first, ...extras] = rows;
    const extraSum = extras.reduce((sum, r) => sum + Number(r.coin || 0), 0);
    const correction = -extraSum;
    const bizKey = `dup-fix:${version}:${group._id.userId}:${group._id.uniqueId}:${group._id.type}`;
    repairs.push({
      key: group._id,
      duplicateRows: extras.length,
      firstCoin: Number(first.coin || 0),
      extraSum,
      correction,
      bizKey,
    });
    if (dryRun || correction === 0) continue;

    // 仅补修正流水，不动用户余额（余额为业务真实值，见 L04 口径）
    await appendLedgerAdjustment({
      userId: group._id.userId,
      amount: correction,
      type: LEDGER_FIX_TYPE,
      bizKey,
      uniqueId: `dup-fix-${version}-${group._id.uniqueId}`,
      memo: 'duplicate-repair',
    });
  }
  return repairs;
}

module.exports = {
  LEDGER_FIX_TYPE,
  supportsTransactions,
  withLedgerTransaction,
  debitCoins,
  creditCoins,
  appendLedgerAdjustment,
  recordUnlockEntry,
  unlockPaidVideo,
  unlockEpisodesAuto,
  creditDailyCheckIn,
  creditCoinPurchase,
  findDuplicateCoinGroups,
  repairDuplicateCoinGroups,
  _internals: { debitCoinsInTxn, creditCoinsInTxn, insertUnlockInTxn },
};
