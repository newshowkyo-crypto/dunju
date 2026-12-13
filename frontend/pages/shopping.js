import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { useUI } from '../lib/ui';
import {
  fetchCoinPlans,
  fetchVipPlans,
  processStripePayment,
  processStripeVipPayment,
} from '../lib/api';
import useCheckout from '../lib/useCheckout';
import StripeCard, { OfferNotice, PaymentNotice } from '../components/StripeCard';
// L30：支付渠道状态目录（可用/待联调/关闭）
import PaymentChannels from '../components/PaymentChannels';
// L42：退款/退订入口连接正式客服邮箱（未配置时如实说明）
import SupportContact from '../components/SupportContact';
import { formatMoney, displayCurrencyFromSetting } from '../lib/money';
// L46：下单归因（服务端成功转化按订单去重，浏览器重试不重复计）
import { trackOrderEvent } from '../lib/analytics';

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
      <path d="M19 12H5" strokeLinecap="round" />
    </svg>
  );
}

function CrownIcon({ className = 'w-4 h-4' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z" />
      <path d="M5 21h14" />
    </svg>
  );
}

function SparkleIcon({ className = 'w-3 h-3' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
    </svg>
  );
}

function CheckIcon({ className = 'w-4 h-4' }) {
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

function CoinIcon({ large = false }) {
  return <i className={`mb-coin${large ? ' mb-coin--lg' : ''}`} aria-hidden="true" />;
}

const fmtPrice = (value, cur = {}) =>
  formatMoney({ amount: value, currencyCode: cur.code || '', symbol: cur.symbol || '' });

// L69：展示优先消费服务端地区报价（整数最小单位 + 该行币种），
// 未装饰的旧响应回退站点币种主单位，绝不把 JPY/VND 静默当 USD。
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
const fmtPlan = (plan, siteCur) => {
  const cur = planCur(plan, siteCur);
  const minor = effMinor(plan);
  if (minor != null)
    return formatMoney({
      amount: minor,
      currencyCode: cur.code,
      symbol: cur.symbol,
      amountIsMinor: true,
    });
  return fmtPrice(effPrice(plan), cur);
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
const planCurrencyCode = (plan, siteCur) => planCur(plan, siteCur).code.toLowerCase();

const effPrice = (plan) => Number(plan?.offerPrice > 0 ? plan.offerPrice : plan?.price) || 0;

const totalCoins = (plan) => (plan?.coin || 0) + (plan?.bonusCoin || 0);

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

const planSub = (plan, t, fmt = fmtPrice) => {
  const validity = Number(plan.validity) || 1;
  const type = String(plan.validityType || 'month').toLowerCase();
  const price = effMinor(plan) ?? effPrice(plan);
  if (type.startsWith('year')) return t('shopping.approxMonth', { price: fmt(price / Math.max(1, 12 * validity)) });
  if (type.startsWith('day')) return t('vip.unitOnce');
  if (type.startsWith('week')) return t('vip.unitWeek');
  if (validity === 1) return t('vip.unitMonth');
  return t('vip.unitMonths', { n: validity });
};

const savePct = (plan) => {
  const list = Number(plan.amountMinor ?? plan.price);
  const price = effMinor(plan) ?? effPrice(plan);
  return price > 0 && list > price ? Math.round(((list - price) / list) * 100) : 0;
};

export default function Shopping() {
  const { t, user, isAuth, settings, isAnonymous } = useApp();
  // L24：站点报价币种（服务端 setting.currency），金额显示与结算/钱包同口径
  const siteCur = displayCurrencyFromSetting(settings);
  const { openLogin } = useUI();
  const router = useRouter();

  const [vipPlans, setVipPlans] = useState([]);
  const [coinPlans, setCoinPlans] = useState([]);
  const [mode, setMode] = useState('coin');
  const [selectedVipId, setSelectedVipId] = useState(null);
  const [selectedCoinId, setSelectedCoinId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const checkout = useCheckout();
  const submitting = checkout.busy;
  const blocked = submitting || !!checkout.pending;
  const reload = () => setRevision((n) => n + 1);
  const [showStripe, setShowStripe] = useState(false);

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
      const sorted = coins.slice().sort((a, b) => totalCoins(b) - totalCoins(a));
      setSelectedCoinId((id) => coins.some((p) => p._id === id) ? id : (sorted[1] || sorted[0])?._id);
      setSelectedVipId((id) => vips.some((p) => p._id === id) ? id : vips[0]?._id);
      setMode((previous) => !coins.length ? 'vip' : !vips.length ? 'coin' : previous);
      setShowStripe(false);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [revision, user?._id]);

  // 储值金币：最多币的一张独占整行（pk--best），其余进 pkrow
  const bestCoin = coinPlans.length
    ? coinPlans.slice().sort((a, b) => totalCoins(b) - totalCoins(a))[0]
    : null;
  const restCoins = coinPlans.length && coinPlans.length !== 1
    ? coinPlans.filter((p) => p._id !== bestCoin?._id)
    : [];

  const selectedVip = vipPlans.find((p) => p._id === selectedVipId) || null;
  const selectedCoin = coinPlans.find((p) => p._id === selectedCoinId) || null;

  const perkCoins = mode === 'vip' ? Number(selectedVip?.bonusCoin) || 0 : 0;

  const stripeKey = settings?.stripePublishableKey || '';
  const hasStripeKey = typeof stripeKey === 'string' && stripeKey.startsWith('pk_');
  // L16：可售状态以服务端 payments.stripe.enabled 为准（开关 + 服务端支付配置）；
  // 仅有 publishable key 不再视为可结算。
  const paymentsEnabled = settings?.payments?.stripe?.enabled === true;
  const canCheckout = paymentsEnabled && hasStripeKey;
  // L30：未接通渠道只展示状态，不产生购买入口
  const paymentProviders = Array.isArray(settings?.payments?.providers)
    ? settings.payments.providers
    : [];

  const agreeLabel =
    mode === 'vip'
      ? t('vip.agreePay', { price: fmtPlan(selectedVip, siteCur) })
      : t('shopping.agreePay', { price: fmtPlan(selectedCoin, siteCur) });

  const balance = user?.coins ?? user?.coin ?? 0;

  // 与原版 ee() 一致：未登录/匿名 -> 跳登录并中断
  const requireUser = () => {
    if (isAuth && !isAnonymous) return true;
    openLogin('/shopping');
    return false;
  };

  const pickVip = (id) => {
    if (blocked) return;
    checkout.reset();
    setSelectedVipId(id);
    setMode('vip');
    setShowStripe(false);
  };

  const pickCoin = (id) => {
    if (blocked) return;
    checkout.reset();
    setSelectedCoinId(id);
    setMode('coin');
    setShowStripe(false);
  };

  const submitStripe = () => {
    if (!canCheckout || !requireUser() || !(mode === 'vip' ? selectedVip : selectedCoin)) return;
    checkout.pay(mode, async (payment) => {
      const res = mode === 'vip'
        ? await processStripeVipPayment({
            vipPlanId: selectedVip._id,
            currency: planCurrencyCode(selectedVip, siteCur),
            ...payment,
          })
        : await processStripePayment({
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
    <div className="shop-page">
      <header className="shop-bar">
        <button
          type="button"
          className="shop-bar__back"
          onClick={() => window.history.state?.idx > 0 ? router.back() : router.replace('/')}
          aria-label={t('common.back')}
        >
          <BackIcon />
        </button>
        <div className="shop-bar__titles">
          <h1 className="shop-bar__t">{t('shopping.pageTitle')}</h1>
          <p className="shop-bar__s">{t('shopping.balance', { n: balance })}</p>
        </div>
      </header>

      <div className="shop-body">
        <PaymentNotice checkout={checkout} />
        {loading && <p className="shop-loading" role="status">{t('common.loading')}</p>}
        {!loading && (failed || (!coinPlans.length && !vipPlans.length)) &&
          <OfferNotice failed={failed} onRetry={reload} />}
        {!loading && vipPlans.length > 0 && (
          <section className={`paymem${mode === 'vip' ? ' paymem--on' : ''}`}>
            <p className="paymem__t">
              <CrownIcon className="w-4 h-4" />
              <span>{t('vip.pageTitle')}</span>
              <span className="mftag mftag--pack">
                <SparkleIcon />
                {t('vip.unitOnce')}
              </span>
            </p>
            <div className="paymem__plans" role="group" aria-label={t('vip.pageTitle')}>
              {vipPlans.map((plan) => {
                const on = mode === 'vip' && selectedVipId === plan._id;
                const save = savePct(plan);
                return (
                  <button
                    key={plan._id}
                    type="button"
                    aria-pressed={on}
                    className={`paymem__plan${on ? ' is-on' : ''}`}
                    disabled={blocked} onClick={() => pickVip(plan._id)}
                  >
                    {save > 0 && (
                      <span className="paymem__flag paymem__flag--save">
                        {t('vip.savePct', { n: save })}
                      </span>
                    )}
                    <span className="paymem__name">{planName(plan, t)}</span>
                    <span className="paymem__price">{fmtPlan(plan, siteCur)}</span>
                    <span className="paymem__sub">
                      {planSub(plan, t, (v) => fmtPlanValue(plan, v, siteCur))}
                    </span>
                  </button>
                );
              })}
            </div>
            <ul className="paymem__perks">
              <li className="paymem__perk--lead">
                <CheckIcon />
                <span>{t('shopping.perkExclusive')}</span>
              </li>
              {perkCoins > 0 ? (
                <li>
                  <CoinIcon />
                  <span>{t('shopping.perkCoins', { n: perkCoins })}</span>
                </li>
              ) : null}
            </ul>
            <Link href="/account/vip" className="paymem__more">
              {t('home.viewPlans')}
            </Link>
          </section>
        )}

        {!loading && coinPlans.length > 0 && <p className="v-pack__or">{t(vipPlans.length ? 'shopping.orCoins' : 'shopping.coinPackages')}</p>}

        {!loading && coinPlans.length > 0 && (
          <div className="pkgrid shop-packs">
            {bestCoin && (
              <button
                type="button"
                className={`pk pk--best${mode === 'coin' && selectedCoinId === bestCoin._id ? ' is-on' : ''}`}
                disabled={blocked} onClick={() => pickCoin(bestCoin._id)}
                aria-pressed={mode === 'coin' && selectedCoinId === bestCoin._id}
              >
                {bestCoin.bonusCoin > 0 && (
                  <span className="pk__flag">
                    <BoltIcon className="w-3 h-3" />
                    {t('vip.extraCoins')}
                  </span>
                )}
                <span className="mplan__radio" />
                <span className="pk__main">
                  <span className="pk__coins">
                    <CoinIcon large />
                    {totalCoins(bestCoin)}
                    {bestCoin.bonusCoin > 0 && (
                      <span className="pk__bonus">{t('vip.bonusTag', { n: bestCoin.bonusCoin })}</span>
                    )}
                  </span>
                </span>
                <span className="pk__price">{fmtPlan(bestCoin, siteCur)}</span>
              </button>
            )}
            {restCoins.length > 0 && (
              <div className="pkrow">
                {restCoins.map((plan) => {
                  const on = mode === 'coin' && selectedCoinId === plan._id;

                  const coins = totalCoins(plan);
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
                        {coins}
                      </span>
                      {plan.bonusCoin > 0 ? (
                        <span className="pk__bonus">{t('vip.bonusTag', { n: plan.bonusCoin })}</span>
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
        )}

        {!loading && (selectedCoin || selectedVip) && (
          <>
            {!showStripe && (
              <button
                type="button"
                className="paybtn shop-pay"
                disabled={!canCheckout || blocked || checkout.notice?.tone === 'success'}
                onClick={() => {
                  if (mode === 'vip' && !selectedVip) return;
                  if (mode === 'coin' && !selectedCoin) return;
                  if (!requireUser()) return;
                  if (canCheckout) setShowStripe(true);
                }}
              >
                {agreeLabel}
              </button>
            )}

            {showStripe && canCheckout && mode === 'coin' && selectedCoin && (
              <div className="shop-stripe">
                <div className="bg-surface-elevated rounded-2xl border border-white/10 p-6">
                  <h3 className="font-semibold mb-4">
                    {t('shopping.coinCheckoutTitle', {
                      amount: fmtPlan(selectedCoin, siteCur),
                      coins: totalCoins(selectedCoin),
                    })}
                  </h3>
                  <div className="bg-black/40 rounded-lg p-3 mb-4 border border-white/10">
                    <StripeCard stripeKey={stripeKey} onReady={checkout.setCard} />
                  </div>
                  <button
                    type="button"
                    onClick={submitStripe}
                    disabled={blocked || !checkout.card || checkout.notice?.tone === 'success'}
                    className="btn-primary w-full disabled:opacity-60"
                  >
                    {submitting
                      ? t('wallet.processing')
                      : t('shopping.coinCheckoutCta', { amount: fmtPlan(selectedCoin, siteCur) })}
                  </button>
                </div>
              </div>
            )}

            {showStripe && canCheckout && mode === 'vip' && selectedVip && (
              <div className="shop-stripe">
                <div className="bg-surface-elevated rounded-2xl border border-white/10 p-6">
                  <h3 className="font-semibold mb-1">
                    {t('vip.checkoutSummary', {
                      name: planName(selectedVip, t),
                      amount: fmtPlan(selectedVip, siteCur),
                    })}
                  </h3>
                  {selectedVip.tags && (
                    <p className="text-sm text-white/50 mb-4">{selectedVip.tags}</p>
                  )}
                  <div className="bg-black/40 rounded-lg p-3 mb-4 border border-white/10">
                    <StripeCard stripeKey={stripeKey} onReady={checkout.setCard} />
                  </div>
                  <button
                    type="button"
                    onClick={submitStripe}
                    disabled={blocked || !checkout.card || checkout.notice?.tone === 'success'}
                    className="btn-demo w-full py-3 disabled:opacity-60"
                  >
                    {submitting ? t('common.loading') : t('vip.subscribe')}
                  </button>
                </div>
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
          </>
        )}
      </div>
    </div>
  );
}
