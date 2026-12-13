import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../../lib/store';
import { useUI } from '../../lib/ui';
// L24：金额显示与结算/钱包同币种口径
import { formatMoney, displayCurrencyFromSetting } from '../../lib/money';
import {
  fetchVipPlans,
  fetchCoinPlans,
  processStripeVipPayment,
  processStripePayment,
} from '../../lib/api';
import useCheckout from '../../lib/useCheckout';
import StripeCard, { OfferNotice, PaymentNotice } from '../../components/StripeCard';
// L30：支付渠道状态目录（可用/待联调/关闭）
import PaymentChannels from '../../components/PaymentChannels';
// L42：退款/退订入口连接正式客服邮箱（未配置时如实说明）
import SupportContact from '../../components/SupportContact';
// L46：下单归因（与结算页同口径，重试不重复计）
import { trackOrderEvent } from '../../lib/analytics';

function BackIcon({ className = 'w-5 h-5' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="m12 19-7-7 7-7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M19 12H5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CrownIcon({ className = 'w-3 h-3' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z" />
      <path d="M5 21h14" />
    </svg>
  );
}

function CheckIcon({ className = 'w-3.5 h-3.5' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      aria-hidden="true"
    >
      <path d="M20 6 9 17l-5-5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function BoltIcon({ className = 'w-3.5 h-3.5' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />
    </svg>
  );
}

function ChevronDownIcon({ className = 'w-4 h-4' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CoinIcon({ large = false }) {
  return <i className={`mb-coin${large ? ' mb-coin--lg' : ''}`} aria-hidden="true" />;
}

const fmtPrice = (value, cur = {}) =>
  formatMoney({ amount: value, currencyCode: cur.code || '', symbol: cur.symbol || '' });

// L69：展示优先消费服务端地区报价（整数最小单位 + 该行币种），未装饰时回退站点口径。
const planCur = (plan, siteCur) => ({
  code: plan?.currencyCode || siteCur?.code || '',
  symbol: plan?.currencySymbol ?? siteCur?.symbol ?? '',
});
const effMinor = (plan) => {
  const offer = Number(plan?.offerAmountMinor);
  const list = Number(plan?.amountMinor);
  if (Number.isFinite(offer) && offer > 0) return offer;
  if (Number.isFinite(list)) return list;
  return null;
};
const fmtPlanValue = (plan, value, siteCur) => {
  const cur = planCur(plan, siteCur);
  return formatMoney({
    amount: value,
    currencyCode: cur.code,
    symbol: cur.symbol,
    amountIsMinor: true,
  });
};
const fmtPlan = (plan, siteCur) => {
  const minor = effMinor(plan);
  return minor != null ? fmtPlanValue(plan, minor, siteCur) : fmtPrice(effPrice(plan), planCur(plan, siteCur));
};
const planCurrencyCode = (plan, siteCur) => planCur(plan, siteCur).code.toLowerCase();

// 与原版 y() 一致
const planDays = (plan) => {
  const validity = Number(plan.validity) || 1;
  const type = String(plan.validityType || 'month').toLowerCase();
  if (type.startsWith('year')) return 365 * validity;
  if (type.startsWith('week')) return 7 * validity;
  if (type.startsWith('day')) return validity;
  return 30 * validity;
};

// 与原版 N() 一致
const planSub = (plan, t) => {
  const validity = Number(plan.validity) || 1;
  const type = String(plan.validityType || 'month').toLowerCase();
  if (type.startsWith('year')) return validity > 1 ? t('vip.unitYears', { n: validity }) : t('vip.unitYear');
  if (type.startsWith('week')) return validity > 1 ? t('vip.unitWeeks', { n: validity }) : t('vip.unitWeek');
  if (type.startsWith('day')) return t('vip.unitOnce');
  return validity === 1 ? t('vip.unitMonth') : t('vip.unitMonths', { n: validity });
};

// 与原版 g() 一致
const planName = (plan, t) => {
  if (plan.tags) return String(plan.tags).replace(/^VIP/i, '').trim() || plan.tags;
  const validity = Number(plan.validity) || 1;
  const type = String(plan.validityType || 'month').toLowerCase();
  if (type.startsWith('year')) return t('vip.yearly');
  if (type.startsWith('week')) return t('vip.weekly');
  if (type.startsWith('day')) return t('vip.daysPlan', { n: validity });
  if (validity === 1) return t('vip.monthlyCard');
  if (validity === 3) return t('vip.quarterlyCard');
  if (validity === 6) return t('vip.halfYearCard');
  return t('vip.monthsPlan', { n: validity });
};

// 与原版 w() 一致
const effPrice = (plan) => Number(plan?.offerPrice > 0 ? plan.offerPrice : plan?.price) || 0;

// 与原版 k() 一致
const savePct = (plan) => {
  const list = Number(plan.amountMinor ?? plan.price);
  const price = effMinor(plan) ?? effPrice(plan);
  return price > 0 && list > price ? Math.round(((list - price) / list) * 100) : 0;
};

// 与原版 C() 一致：推荐位 = 月卡（validityType=month 且 validity=1），否则首张
const isRecommended = (plan, plans) => {
  const months = plans.filter(
    (p) => String(p.validityType).toLowerCase().startsWith('month') && Number(p.validity) === 1
  );
  return months.length ? plan._id === months[0]._id : plan._id === plans[0]?._id;
};

export default function VipPage() {
  const { t, user, isAuth, settings, isAnonymous } = useApp();
  // L24：站点报价币种，展示与结算/钱包一致
  const siteCur = displayCurrencyFromSetting(settings);
  const { openLogin } = useUI();
  const router = useRouter();

  const [vipPlans, setVipPlans] = useState([]);
  const [coinPlans, setCoinPlans] = useState([]);
  const [selectedVipId, setSelectedVipId] = useState(null);
  const [selectedCoinId, setSelectedCoinId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const checkout = useCheckout();
  const submitting = checkout.busy;
  const blocked = submitting || !!checkout.pending;
  const reload = () => setRevision((n) => n + 1);
  const [showVipStripe, setShowVipStripe] = useState(false);
  const [showCoinStripe, setShowCoinStripe] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setFailed(false);
    Promise.all([
      fetchVipPlans().catch(() => ({})),
      fetchCoinPlans().catch(() => ({})),
    ]).then(([vipRes, coinRes]) => {
      if (!alive) return;
      // L69：缺报价/已撤销市场由服务端标 available=false，前端不渲染这些方案，
      // 避免回退站点主单位价格伪造本区金额。
      const vipOK = vipRes?.status && Array.isArray(vipRes.vipPlan);
      const coinOK = coinRes?.status && Array.isArray(coinRes.data);
      setFailed(!vipOK || !coinOK);
      const vips = (vipOK ? vipRes.vipPlan : []).filter((p) => p.available !== false);
      const coins = (coinOK ? coinRes.data : []).filter((p) => p.available !== false);
      setVipPlans(vips);
      setCoinPlans(coins);
      if (vips.length) {
        setSelectedVipId((id) => vips.some((p) => p._id === id) ? id :
          (vips.find((p) => isRecommended(p, vips)) || vips[0])._id);
      }
      if (coins.length) {
        const sorted = coins
          .slice()
          .sort(
            (a, b) =>
              (b.coin || 0) + (b.bonusCoin || 0) - ((a.coin || 0) + (a.bonusCoin || 0))
          );
        // 线上原版实测（2026-11-14）：默认选中币最多的一张（pk--best is-on，支付按钮 US$49.99 · 650 币），
        // 与 /shopping 默认选第二张不同，两页各自独立。
        const pick = sorted[0];
        setSelectedCoinId((id) => coins.some((p) => p._id === id) ? id : pick._id);
      }
      setShowCoinStripe(false);
      setShowVipStripe(false);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [revision, user?._id]);

  const heroPlan = useMemo(
    () => vipPlans.find((p) => isRecommended(p, vipPlans)) || vipPlans[0] || null,
    [vipPlans]
  );
  const rowPlans = useMemo(
    () => vipPlans.filter((p) => p._id !== heroPlan?._id),
    [vipPlans, heroPlan]
  );
  const selectedVip = vipPlans.find((p) => p._id === selectedVipId) || heroPlan;
  const selectedCoin = coinPlans.find((p) => p._id === selectedCoinId) || coinPlans[0];

  const stripeKey = settings?.stripePublishableKey || '';
  const hasStripeKey = typeof stripeKey === 'string' && stripeKey.startsWith('pk_');
  // L16：可售状态以服务端 payments.stripe.enabled 为准（开关 + 服务端支付配置）
  const paymentsEnabled = settings?.payments?.stripe?.enabled === true;
  const canCheckout = paymentsEnabled && hasStripeKey;
  // L30：未接通渠道只展示状态，不产生购买入口
  const paymentProviders = Array.isArray(settings?.payments?.providers)
    ? settings.payments.providers
    : [];

  const balance = user?.coins ?? user?.coin ?? 0;

  const benefits = [t('vip.benefitExclusive'), t('vip.benefitEpisodeCoin')];

  // 与原版 en() 一致：未登录/匿名 -> 打开登录并中断
  const requireUser = () => {
    if (isAuth && !isAnonymous) return true;
    openLogin('/account/vip');
    return false;
  };

  const pickVip = (id) => {
    if (blocked) return;
    checkout.reset();
    setSelectedVipId(id);
    setShowVipStripe(false);
  };

  const pickCoin = (id) => {
    if (blocked) return;
    checkout.reset();
    setSelectedCoinId(id);
    setShowCoinStripe(false);
  };

  const vipPrice = selectedVip ? effMinor(selectedVip) ?? effPrice(selectedVip) : 0;
  const coinPrice = selectedCoin ? effMinor(selectedCoin) ?? effPrice(selectedCoin) : 0;
  const coinTotal = selectedCoin ? (selectedCoin.coin || 0) + (selectedCoin.bonusCoin || 0) : 0;

  const bestCoin = useMemo(
    () =>
      coinPlans.length
        ? coinPlans
            .slice()
            .sort(
              (a, b) =>
                (b.coin || 0) + (b.bonusCoin || 0) - ((a.coin || 0) + (a.bonusCoin || 0))
            )[0]
        : null,
    [coinPlans]
  );

  const submitVip = (e) => {
    e.preventDefault();
    if (!selectedVip || !canCheckout || !requireUser()) return;
    checkout.pay('vip', async (payment) => {
      const res = await processStripeVipPayment({
        vipPlanId: selectedVip._id,
        currency: planCurrencyCode(selectedVip, siteCur),
        ...payment,
      });
      const orderId = res?.data?.orderId;
      if (orderId) void trackOrderEvent(orderId);
      return res;
    });
  };

  const submitCoin = (e) => {
    e.preventDefault();
    if (!selectedCoin || !canCheckout || !requireUser()) return;
    checkout.pay('coin', async (payment) => {
      const res = await processStripePayment({
        coinPlanId: selectedCoin._id,
        currency: planCurrencyCode(selectedCoin, siteCur),
        ...payment,
      });
      const orderId = res?.data?.orderId;
      if (orderId) void trackOrderEvent(orderId);
      return res;
    });
  };

  return (
    <div className="mpage">
      <header className="mbar">
        <button
          type="button"
          className="mbar__back"
          onClick={() => window.history.state?.idx > 0 ? router.back() : router.replace('/')}
          aria-label={t('common.back')}
        >
          <BackIcon />
        </button>
        <span className="mbar__t">{t('vip.pageTitle')}</span>
        <button
          type="button"
          className="mbar__bal"
          onClick={() => router.push('/shopping')}
          aria-label={t('navigation.coins')}
        >
          <CoinIcon />
          <span>{balance}</span>
        </button>
      </header>

      <div className="mbhero mbhero--m">
        <CrownIcon className="membership-emblem" />
        <h1>{t('vip.heroTitle')}</h1>
        <p>{t('vip.heroSub')}</p>
      </div>

      <PaymentNotice checkout={checkout} />
      {loading && <div role="status" className="membership-wait">
        <p>{t('common.loading')}</p>
        <div aria-hidden="true" /><div aria-hidden="true" />
      </div>}
      {!loading && (failed || !vipPlans.length) &&
        <OfferNotice failed={failed} onRetry={reload} vipOnly={coinPlans.length > 0} />}

      {!loading && vipPlans.length > 0 && (
        <div className="mplans">
          {heroPlan && (
            <button
              type="button"
              className={`mplan mplan--hero${selectedVipId === heroPlan._id ? ' is-on' : ''}`}
              disabled={blocked} onClick={() => pickVip(heroPlan._id)}
              aria-pressed={selectedVipId === heroPlan._id}
            >
              <span className="mplan__flag">
                <CrownIcon />
                {t('vip.planLabel')}
              </span>
              <span className="mplan__radio" />
              <span className="mplan__name">{planName(heroPlan, t)}</span>
              <span className="mplan__price">
                {fmtPlan(heroPlan, siteCur)}
                <small>{planSub(heroPlan, t)}</small>
                {savePct(heroPlan) > 0 && (
                  <span className="mplan__save">{t('vip.savePct', { n: savePct(heroPlan) })}</span>
                )}
              </span>
              {(Number(heroPlan.bonusCoin) || 0) > 0 && (
                <span className="mplan__coins">
                  <CoinIcon />
                  {t('vip.coinsGift', { n: Number(heroPlan.bonusCoin) || 0 })}
                </span>
              )}
              <span className="mplan__day">
                {t('vip.perDay', {
                  price: fmtPlanValue(
                    heroPlan,
                    (effMinor(heroPlan) ?? effPrice(heroPlan)) /
                      Math.max(1, planDays(heroPlan)),
                    siteCur
                  ),
                })}
              </span>
              <ul>
                {benefits.map((b) => (
                  <li key={b}>
                    <CheckIcon className="mplan__check" />
                    {b}
                  </li>
                ))}
              </ul>
            </button>
          )}
          {rowPlans.length > 0 && (
            <div className="mplans__row">
              {rowPlans.map((plan, i) => {
                const save = savePct(plan);
                const on = selectedVipId === plan._id;
                const span = i === 0 && rowPlans.length === 3;
                return (
                  <button
                    key={plan._id}
                    type="button"
                    className={`mplan${on ? ' is-on' : ''}${span ? ' mplan--span' : ''}`}
                    disabled={blocked} onClick={() => pickVip(plan._id)}
                    aria-pressed={on}
                  >
                    <span className="mplan__radio" />
                    <span className="mplan__name">{planName(plan, t)}</span>
                    <span className="mplan__price">
                      {fmtPlan(plan, siteCur)}
                      <small>{planSub(plan, t)}</small>
                      {save > 0 && (
                        <span className="mplan__save">{t('vip.savePct', { n: save })}</span>
                      )}
                    </span>
                    {(Number(plan.bonusCoin) || 0) > 0 ? (
                      <span className="mplan__coins">
                        <CoinIcon />
                        {t('vip.coinsGift', { n: Number(plan.bonusCoin) || 0 })}
                      </span>
                    ) : (
                      <span className="mplan__coins">
                        <CoinIcon />
                        {t('vip.coinsIncluded')}
                      </span>
                    )}
                    <span className="mplan__day">
                      {t('vip.perDay', {
                        price: fmtPlanValue(
                          plan,
                          (effMinor(plan) ?? effPrice(plan)) /
                            Math.max(1, planDays(plan)),
                          siteCur
                        ),
                      })}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {!loading && selectedVip && (
        <section className="mbpay card">
          <p className="card__t">{t('vip.yourOrder')}</p>
          <div className="orderline">
            <span>
              {planName(selectedVip, t)} · {t('vip.memberAccess')}
            </span>
            <b>{fmtPlanValue(selectedVip, vipPrice, siteCur)}</b>
          </div>
          {(Number(selectedVip.bonusCoin) || 0) > 0 && (
            <div className="orderline">
              <span>{t('vip.orderBonus')}</span>
              <b>+{Number(selectedVip.bonusCoin) || 0}</b>
            </div>
          )}
          <hr className="v-hr" />
          <div className="orderline">
            <span>{t('vip.payToday')}</span>
            <b className="orderline__total">{fmtPlanValue(selectedVip, vipPrice, siteCur)}</b>
          </div>
          <p className="v-note paynote">
            {t('vip.singlePayment')}
          </p>
          {!showVipStripe && (
            <button
              type="button"
              className="paybtn"
              onClick={() => {
                if (!selectedVip) return;
                if (!requireUser()) return;
                if (canCheckout) {
                  setShowVipStripe(true);
                  setShowCoinStripe(false);
                }
              }}
              disabled={!canCheckout || blocked || checkout.notice?.tone === 'success'}
            >
              {t('vip.agreePay', { price: fmtPlanValue(selectedVip, vipPrice, siteCur) })}
            </button>
          )}
          {showVipStripe && canCheckout && (
            <div className="mbpay__stripe">
              <form
                onSubmit={submitVip}
                className="bg-surface-elevated rounded-2xl border border-white/10 p-6"
              >
                <h3 className="font-semibold mb-1">
                  {t('vip.checkoutSummary', { name: planName(selectedVip, t), amount: fmtPlanValue(selectedVip, vipPrice, siteCur) })}
                </h3>
                {selectedVip.tags && (
                  <p className="text-sm text-white/50 mb-4">{selectedVip.tags}</p>
                )}
                <div className="bg-black/40 rounded-lg p-3 mb-4 border border-white/10">
                  <StripeCard stripeKey={stripeKey} onReady={checkout.setCard} />
                </div>
                <button
                  type="submit"
                  disabled={blocked || !checkout.card || checkout.notice?.tone === 'success'}
                  className="btn-demo w-full py-3 disabled:opacity-60"
                >
                  {submitting ? t('common.loading') : t('vip.subscribe')}
                </button>
              </form>
            </div>
          )}
          {!canCheckout && (
            <p className="mpage__warn">
              {paymentsEnabled ? t('common.stripeNotConfigured') : t('common.paymentDisabled')}
            </p>
          )}
          <PaymentChannels providers={paymentProviders} t={t} />
          <p className="v-note paynote paynote--stmt">{t('vip.billingNote')}</p>
          <p className="v-note paynote paynote--after">
            {t('vip.paymentTerms')}{' '}
            <Link href="/terms-of-service">{t('settings.termsOfService')}</Link>
          </p>
          <details className="payrefund">
            <summary>{t('vip.faqRefundQ')}</summary>
            <p>{t('vip.faqRefundA')}</p>
          </details>
          <SupportContact />
        </section>
      )}

      {!loading && coinPlans.length > 0 && (
        <>
          <h2 className="mbsect">
            {t('vip.orBuyCoins')}
            <span className="mbsect__sub">{t('vip.orBuyCoinsSub')}</span>
          </h2>
          <div className="mpacks">
            <div className="pkgrid">
              {bestCoin && (
                <button
                  type="button"
                  className={`pk pk--best${selectedCoinId === bestCoin._id ? ' is-on' : ''}`}
                  disabled={blocked} onClick={() => pickCoin(bestCoin._id)}
                  aria-pressed={selectedCoinId === bestCoin._id}
                >
                  {bestCoin.bonusCoin > 0 && (
                    <span className="pk__flag">
                      <BoltIcon className="w-3 h-3" />
                      {t('vip.extraCoins', { n: bestCoin.bonusCoin })}
                    </span>
                  )}
                  <span className="mplan__radio" />
                  <span className="pk__main">
                    <span className="pk__coins">
                      <CoinIcon large />
                      {(bestCoin.coin || 0) + (bestCoin.bonusCoin || 0)}
                      {bestCoin.bonusCoin > 0 && (
                        <span className="pk__bonus">
                          {t('vip.bonusTag', { n: bestCoin.bonusCoin })}
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="pk__price">{fmtPlan(bestCoin, siteCur)}</span>
                </button>
              )}
              {coinPlans.length > 1 && (
                <div className="pkrow">
                  {coinPlans
                    .filter((p) => p._id !== bestCoin?._id)
                    .map((plan, i) => {
                      const total = (plan.coin || 0) + (plan.bonusCoin || 0);
                      const on = selectedCoinId === plan._id;

                      return (
                        <button
                          key={plan._id}
                          type="button"
                          className={`pk${on ? ' is-on' : ''}`}
                          disabled={blocked} onClick={() => pickCoin(plan._id)}
                          aria-pressed={on}
                        >
                          <span className="pk__coins">
                            <CoinIcon />
                            {total}
                          </span>
                          {plan.bonusCoin > 0 ? (
                            <span className="pk__bonus">
                              {t('vip.bonusTag', { n: plan.bonusCoin })}
                            </span>
                          ) : (
                            <span className="pk__bonus pk__bonus--none" />
                          )}
                          <span className="pk__price">{fmtPlan(plan, siteCur)}</span>
                        </button>
                      );
                    })}
                </div>
              )}
            </div>
            {!showCoinStripe && (
              <button
                type="button"
                className="paybtn"
                onClick={() => {
                  if (!selectedCoin) return;
                if (!requireUser()) return;
                if (canCheckout) {
                  setShowCoinStripe(true);
                  setShowVipStripe(false);
                }
              }}
              disabled={!canCheckout || blocked || checkout.notice?.tone === 'success'}
              >
                {t('vip.agreePayCoins', {
                  price: fmtPlanValue(selectedCoin, coinPrice, siteCur),
                  n: coinTotal,
                })}
              </button>
            )}
            {showCoinStripe && canCheckout && selectedCoin && (
              <div className="mbpay__stripe">
                <form
                  onSubmit={submitCoin}
                  className="bg-surface-elevated rounded-2xl border border-white/10 p-6"
                >
                  <h3 className="font-semibold mb-4">
                    {t('shopping.coinCheckoutTitle', { amount: fmtPlanValue(selectedCoin, coinPrice, siteCur), coins: coinTotal })}
                  </h3>
                  <div className="bg-black/40 rounded-lg p-3 mb-4 border border-white/10">
                    <StripeCard stripeKey={stripeKey} onReady={checkout.setCard} />
                  </div>
                  <button
                    type="submit"
                    disabled={blocked || !checkout.card || checkout.notice?.tone === 'success'}
                    className="btn-primary w-full disabled:opacity-60"
                  >
                    {submitting
                      ? t('wallet.processing')
                      : t('shopping.coinCheckoutCta', { amount: fmtPlanValue(selectedCoin, coinPrice, siteCur) })}
                  </button>
                </form>
              </div>
            )}
            <p className="v-note paynote paynote--stmt">{t('vip.billingNote')}</p>
            <p className="v-note paynote paynote--after">
              {t('vip.paymentTerms')}{' '}
              <Link href="/terms-of-service">{t('settings.termsOfService')}</Link>
            </p>
          </div>
        </>
      )}

      <h2 className="mbsect">{t('vip.faqTitle')}</h2>
      <div className="faq">
        <details>
          <summary>
            {t('vip.faqRefundQ')}
            <ChevronDownIcon />
          </summary>
          <p>{t('vip.faqRefundA')}</p>
        </details>
        <details>
          <summary>
            {t('vip.faqBillQ')}
            <ChevronDownIcon />
          </summary>
          <p>{t('vip.faqBillA')}</p>
        </details>
        <details>
          <summary>
            {t('vip.faqCancelQ')}
            <ChevronDownIcon />
          </summary>
          <p>{t('vip.faqCancelA')}</p>
        </details>
        <SupportContact />
      </div>
    </div>
  );
}
