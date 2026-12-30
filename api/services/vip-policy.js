'use strict';

/**
 * L28 VIP 期限与一次性购买权益（唯一口径）。
 *
 * - 期限计算固定采用 UTC 日历：月/年叠加时把「日」收敛到目标月的最后一天，
 *   避免 1/31 + 1 个月溢出到 3/3；未到期的续购在现有到期日基础上顺延（叠加），
 *   已过期则从当前时间重新起算。
 * - grantVip 以 PaymentHistory.uniqueId=<paymentIntentId> 幂等，重复投递不叠加。
 * - vipStatus 与播放策略（playback-policy.isVipActive）同口径：planExpiry > now。
 * - revokeVipForRefund：退款撤权只针对「最近一次授予」的订单；若之后还有其他
 *   有效授予则保留最新到期日，否则清空会员字段，并留下复核记录与历史流水。
 */

const User = require('../models/User');
const VipPlan = require('../models/VipPlan');
const PaymentHistory = require('../models/PaymentHistory');
const RefundRecord = require('../models/RefundRecord');
const ReconcileReview = require('../models/ReconcileReview');
const { supportsTransactions } = require('./ledger');
const { formatDate } = require('../utils/coin');
const { toMinorUnits, currencyScale } = require('../lib/market-pricing');

const DAY_MS = 24 * 60 * 60 * 1000;

function daysInMonth(year, monthIndex) {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/** 固定期限计算：day/month/year，月末收敛，返回 UTC Date。 */
function computeVipExpiry(plan, from = new Date()) {
  const base = from instanceof Date ? from : new Date(from);
  if (Number.isNaN(base.getTime())) throw new Error('Invalid VIP start time');
  const validity = Number(plan?.validity) || 0;
  if (!Number.isFinite(validity) || validity <= 0) {
    throw new Error(`Invalid VIP validity: ${plan?.validity}`);
  }
  const type = String(plan?.validityType || 'month').toLowerCase();

  if (type.startsWith('day')) {
    return new Date(base.getTime() + validity * DAY_MS);
  }

  const totalMonths = type.startsWith('year') ? validity * 12 : validity;
  const target = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), 1));
  target.setUTCMonth(target.getUTCMonth() + totalMonths);
  const clampedDay = Math.min(base.getUTCDate(), daysInMonth(target.getUTCFullYear(), target.getUTCMonth()));
  target.setUTCDate(clampedDay);
  // 保留原时分秒，避免叠加后时刻漂移
  target.setUTCHours(base.getUTCHours(), base.getUTCMinutes(), base.getUTCSeconds(), base.getUTCMilliseconds());
  return target;
}

function isExpired(user, at = new Date()) {
  if (!user || !user.plan || !user.planExpiry) return true;
  const expiry = user.planExpiry instanceof Date ? user.planExpiry : new Date(user.planExpiry);
  return Number.isNaN(expiry.getTime()) || expiry.getTime() <= at.getTime();
}

/** 对外状态：与播放授权同口径（planExpiry > now）。 */
function vipStatus(user, at = new Date()) {
  const active = !isExpired(user, at);
  const expiry = user?.planExpiry ? new Date(user.planExpiry) : null;
  return {
    plan: user?.plan || '',
    planExpiry: expiry,
    active,
    isVip: active,
    daysRemaining: active && expiry ? Math.max(0, Math.ceil((expiry.getTime() - at.getTime()) / DAY_MS)) : 0,
  };
}

const pendingGrants = new Map();

/**
 * 开通/续购 VIP：未到期则在原到期日上叠加；已过期从当前时间起算。
 * 同一 paymentIntentId 重放只生效一次。
 */
async function grantVip(input) {
  // 同一用户的并发购买会在写入时冲突，事务重试需重新检查支付号和到期日。
  const write = (session) => grantVipInSession(input, session);
  if (await supportsTransactions()) return User.db.transaction(write);

  // 独立 MongoDB 仅在本进程内按用户排队。前一笔失败也要让下一笔重新查账、读取期限。
  const key = String(input.userId);
  const previous = pendingGrants.get(key);
  const run = () => write(null);
  const pending = previous ? previous.then(run, run) : run();
  pendingGrants.set(key, pending);
  try {
    return await pending;
  } finally {
    if (pendingGrants.get(key) === pending) pendingGrants.delete(key);
  }
}

async function grantVipInSession({ userId, plan, paymentIntentId, order = null, from = new Date() }, session) {
  const existing = paymentIntentId
    ? await PaymentHistory.findOne({ uniqueId: paymentIntentId }).session(session).lean()
    : null;
  if (existing) {
    const user = await User.findById(userId).session(session).lean();
    return { duplicate: true, user, planExpiry: user?.planExpiry || null };
  }

  const user = await User.findById(userId).session(session);
  if (!user) throw new Error(`User not found: ${userId}`);

  // L69：优先使用订单锁定的有效期与标签，绝不回读当前 VipPlan。
  const benefits = order?.benefits && order.productType === 'vip' ? order.benefits : null;
  const validity = Number(benefits?.validity ?? plan.validity) || 0;
  const validityType = String(benefits?.validityType ?? plan.validityType ?? 'month');
  const tags = String(benefits?.tags ?? plan.tags ?? 'vip');

  const stacked = !isExpired(user, from);
  const base = stacked ? new Date(user.planExpiry) : from;
  const expiry = computeVipExpiry({ validity, validityType }, base);

  // 账单金额：新链路按订单报价快照；旧调用保持既有主单位 × 100 口径。
  let amountMinor = order?.amountMinor ?? null;
  if (amountMinor == null) {
    const code = String(order?.currencyCode || '').toUpperCase();
    const major = Number(plan.offerPrice > 0 ? plan.offerPrice : plan.price) || 0;
    amountMinor = currencyScale(code) != null ? toMinorUnits(code, major) : Math.round(major * 100);
  }

  const payment = new PaymentHistory({
    user: userId,
    planType: 'vip',
    planId: plan._id,
    price: order?.legacy?.price ?? plan.price,
    offerPrice: order?.legacy?.offerPrice ?? plan.offerPrice ?? plan.price,
    paymentGateway: order?.paymentGateway || 'stripe',
    uniqueId: paymentIntentId || '',
    date: formatDate(),
    status: 'success',
    planExpiry: expiry,
    // 授予金额快照（最小单位），供退款撤权判定该授予是否已全额退回
    amountMinor,
    currencyCode: order?.currencyCode || '',
  });
  // 无事务时在修改会员前排除无效账单，避免同一支付重试时重复延期。
  if (!session) await payment.validate();
  user.plan = tags || 'vip';
  user.planExpiry = expiry;
  user.vipPlanEndDate = expiry;
  user.isVip = true;
  await user.save({ session });
  await payment.save({ session });

  return { duplicate: false, user: user.toObject(), planExpiry: expiry, stacked };
}

/**
 * 退款撤权：被退订单对应的授予不再计入，用户保留「其余授予中最晚的未到期到期日」；
 * 若没有仍有效的其余授予，则清空会员字段。历史流水与复核记录保留。
 * 返回 { revoked, restored, review }。
 */
async function revokeVipForRefund({ userId, order, operator = '' }) {
  const user = await User.findById(userId);
  if (!user) throw new Error(`User not found: ${userId}`);

  const grants = await PaymentHistory.find({ user: userId, planType: 'vip' }).lean();
  const refundedIntent = String(order.paymentIntentId || '');
  const refundedGrant = grants.find((g) => String(g.uniqueId || '') === refundedIntent);
  if (!refundedGrant) return { revoked: false, reason: 'grant-not-found', user };

  // 其余授予中排除已全额退款的，再按到期日取最晚者；仍在未来才值得恢复
  const now = new Date();
  const refundRows = await RefundRecord.find({ userId, status: 'succeeded' }).lean();
  const refundedByIntent = new Map();
  for (const row of refundRows) {
    const key = String(row.paymentIntentId || '');
    refundedByIntent.set(key, (refundedByIntent.get(key) || 0) + Number(row.amountMinor || 0));
  }
  const grantGross = (g) => {
    if (g.amountMinor != null && Number.isFinite(Number(g.amountMinor))) return Number(g.amountMinor);
    const price = Number(g.offerPrice > 0 ? g.offerPrice : g.price) || 0;
    return Math.round(price * 100);
  };
  const candidates = grants.filter((g) => {
    if (String(g.uniqueId || '') === refundedIntent || !g.planExpiry) return false;
    const refunded = refundedByIntent.get(String(g.uniqueId || '')) || 0;
    return refunded < grantGross(g);
  });
  const fallback =
    candidates.sort(
      (a, b) => new Date(b.planExpiry).getTime() - new Date(a.planExpiry).getTime()
    )[0] || null;

  let restored = false;
  if (fallback && new Date(fallback.planExpiry).getTime() > now.getTime()) {
    user.planExpiry = new Date(fallback.planExpiry);
    user.vipPlanEndDate = user.planExpiry;
    user.isVip = true;
    restored = true;
  } else {
    user.plan = '';
    user.planExpiry = null;
    user.vipPlanEndDate = null;
    user.isVip = false;
  }
  await user.save();

  const review = await ReconcileReview.create({
    subjectType: 'order',
    subjectId: String(order._id),
    note: restored
      ? 'VIP refund revoked current grant; restored later grant expiry'
      : 'VIP refund revoked entitlement; history kept',
    operator,
  });

  return { revoked: true, restored, review, user: await User.findById(userId).lean() };
}

module.exports = {
  DAY_MS,
  daysInMonth,
  computeVipExpiry,
  isExpired,
  vipStatus,
  grantVip,
  revokeVipForRefund,
};
