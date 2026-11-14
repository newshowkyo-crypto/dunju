import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { useUI } from '../lib/ui';
import {
  fetchCoinPlans,
  fetchVipPlans,
  fetchProfile,
  processStripePayment,
  processStripeVipPayment,
} from '../lib/api';
import StripeCard from '../components/StripeCard';

// 复刻原版模块 4570（/shopping：会员 + 储值金币合并页）
// 结构、字段、取值与文案全部按原版打包产物 pages/shopping-2ab75d4ba85f1096.js 逆向对齐：
//   planList()    —— 会员卡三格选取（月卡=推荐 / 季卡或按天卡 / 年卡=省 n%）
//   savePct()     —— 由 validity+validityType 折算天数得出折扣角标
//   fmtPrice()    —— 整数不带小数、非整数两位小数，前缀 US$
//   planName()    —— 有 tags 时去掉前缀 VIP 作为卡名，否则按时长回落 i18n
//   totalCoins()  —— coin + bonusCoin
//   sub()         —— 年卡折月均价，按天卡=一次性付款，其余按时长单位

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

const fmtPrice = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 'US$0';
  return `US$${n % 1 === 0 ? n.toFixed(0) : n.toFixed(2)}`;
};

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

const planSub = (plan, t) => {
  const validity = Number(plan.validity) || 1;
  const type = String(plan.validityType || 'month').toLowerCase();
  const price = effPrice(plan);
  if (type.startsWith('year')) return t('shopping.approxMonth', { price: fmtPrice(price / Math.max(1, 12 * validity)) });
  if (type.startsWith('day')) return t('vip.unitOnce');
  if (type.startsWith('week')) return t('vip.unitWeek');
  if (validity === 1) return t('vip.unitMonth');
  return t('vip.unitMonths', { n: validity });
};

// 与原版 days()/savePct() 一致：年=365*n、周=7*n、天=n、其余=30*n
const planDays = (plan) => {
  const validity = Number(plan.validity) || 1;
  const type = String(plan.validityType || 'month').toLowerCase();
  if (type.startsWith('year')) return 365 * validity;
  if (type.startsWith('week')) return 7 * validity;
  if (type.startsWith('day')) return validity;
  return 30 * validity;
};

const savePct = (plan) => {
  const days = planDays(plan);
  if (days >= 360) return 17;
  if (days >= 150) return 22;
  if (days >= 80) return 12;
  return 0;
};

// 与原版 planList() 一致
const buildPlanList = (plans) => {
  if (!plans.length) return [];
  const month = plans.find(
    (p) => String(p.validityType).toLowerCase().startsWith('month') && Number(p.validity) === 1
  );
  const year = plans.find((p) => String(p.validityType).toLowerCase().startsWith('year'));
  const mid =
    plans.find(
      (p) =>
        p._id !== month?._id &&
        p._id !== year?._id &&
        (Number(p.validity) === 3 || String(p.validityType).toLowerCase().startsWith('day'))
    ) ||
    plans.find((p) => p._id !== month?._id && p._id !== year?._id);
  const out = [];
  if (month) out.push({ plan: month, flag: 'rec' });
  if (mid) out.push({ plan: mid, flag: null });
  if (year) out.push({ plan: year, flag: 'save' });
  if (out.length) return out.slice(0, 3);
  return plans.slice(0, 3).map((p, i) => ({ plan: p, flag: i === 0 ? 'rec' : null }));
};

export default function Shopping() {
  const { t, user, isAuth, settings, setUser } = useApp();
  const { openLogin } = useUI();
  const router = useRouter();

  const [vipPlans, setVipPlans] = useState([]);
  const [coinPlans, setCoinPlans] = useState([]);
  const [mode, setMode] = useState('coin');
  const [selectedVipId, setSelectedVipId] = useState(null);
  const [selectedCoinId, setSelectedCoinId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showStripe, setShowStripe] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [cardElement, setCardElement] = useState(null);
  const [stripeError, setStripeError] = useState('');
  const [stripeSuccess, setStripeSuccess] = useState('');

  useEffect(() => {
    let alive = true;
    Promise.all([
      fetchVipPlans().catch(() => ({})),
      fetchCoinPlans().catch(() => ({})),
    ]).then(([vipRes, coinRes]) => {
      if (!alive) return;
      const vips = (vipRes?.status && vipRes.vipPlan) || [];
      const coins = (coinRes?.status && coinRes.data) || [];
      setVipPlans(vips);
      setCoinPlans(coins);
      if (coins.length) {
        const sorted = coins.slice().sort((a, b) => totalCoins(b) - totalCoins(a));
        setSelectedCoinId((sorted.length >= 2 ? sorted[1] : sorted[0])._id);
        setMode('coin');
      } else if (vips.length) {
        setSelectedVipId(vips[0]._id);
        setMode('vip');
      }
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, []);

  const planList = useMemo(() => buildPlanList(vipPlans), [vipPlans]);

  // 金CTA主推：优先按天卡，其次月卡，最后任一
  const featured =
    vipPlans.find((p) => String(p.validityType).toLowerCase().startsWith('day')) ||
    vipPlans.find(
      (p) => Number(p.validity) === 1 && String(p.validityType).toLowerCase().startsWith('month')
    ) ||
    vipPlans[0] ||
    null;

  // 储值金币：最多币的一张独占整行（pk--best），其余进 pkrow
  const bestCoin = coinPlans.length
    ? coinPlans.slice().sort((a, b) => totalCoins(b) - totalCoins(a))[0]
    : null;
  const restCoins = coinPlans.length && coinPlans.length !== 1
    ? coinPlans.filter((p) => p._id !== bestCoin?._id)
    : [];

  const selectedVip = vipPlans.find((p) => p._id === selectedVipId) || null;
  const selectedCoin = coinPlans.find((p) => p._id === selectedCoinId) || null;

  // 线上原版实测（2026-11-14，模块 4570）：n = 选中会员方案的 bonusCoin，为 0 时整行不渲染；
  // 回落到第一个会员方案（与原版 G?.bonusCoin || Q[0]?.plan?.bonusCoin 一致）。
  const perkCoins =
    Number(selectedVip?.bonusCoin) || Number(vipPlans[0]?.bonusCoin) || 0;

  const stripeKey = settings?.stripePublishableKey || '';
  const hasStripeKey = typeof stripeKey === 'string' && stripeKey.startsWith('pk_');

  const agreePrice = mode === 'vip' ? effPrice(selectedVip) : effPrice(selectedCoin);
  const agreeLabel =
    mode === 'vip'
      ? t('vip.agreePay', { price: fmtPrice(agreePrice) })
      : t('shopping.agreePay', { price: fmtPrice(agreePrice) });

  const balance = user?.coin ?? 0;

  // 与原版 ee() 一致：未登录/匿名 -> 跳登录并中断
  const requireUser = () => {
    if (isAuth && !user?.isAnonymouse) return true;
    openLogin('/shopping');
    return false;
  };

  const pickVip = (id) => {
    setSelectedVipId(id);
    setMode('vip');
    setShowStripe(false);
  };

  const pickCoin = (id) => {
    setSelectedCoinId(id);
    setMode('coin');
    setShowStripe(false);
  };

  const submitStripe = async () => {
    if (submitting) return;
    if (!selectedVip && !selectedCoin) return;
    setSubmitting(true);
    setStripeError('');
    setStripeSuccess('');
    try {
      let paymentMethodId = '';
      if (cardElement) {
        const stripe = window.Stripe && window.Stripe(stripeKey);
        if (stripe) {
          const res = await stripe.createPaymentMethod({
            type: 'card',
            card: cardElement,
            billing_details: {
              name: user?.name || user?.email || 'Customer',
              email: user?.email,
              address: { line1: mode === 'vip' ? 'Web VIP' : 'Web purchase', country: 'US' },
            },
          });
          if (res?.error) {
            setStripeError(res.error.message);
            setSubmitting(false);
            return;
          }
          paymentMethodId = res?.paymentMethod?.id || '';
        }
      }

      const billing = {
        name: user?.name || user?.email,
        email: user?.email,
        address: { line1: mode === 'vip' ? 'Web VIP' : 'Web purchase', country: 'US' },
      };

      const res =
        mode === 'vip'
          ? await processStripeVipPayment({
              vipPlanId: selectedVip._id,
              currency: 'usd',
              paymentGateway: 'stripe',
              payment_method_id: paymentMethodId,
              billing_details: billing,
            })
          : await processStripePayment({
              coinPlanId: selectedCoin._id,
              currency: 'usd',
              paymentGateway: 'stripe',
              payment_method_id: paymentMethodId,
              billing_details: billing,
            });

      if (res?.requires_action && res?.payment_intent_client_secret) {
        const stripe = window.Stripe && window.Stripe(stripeKey);
        const { error: confirmError } = await stripe.confirmCardPayment(
          res.payment_intent_client_secret
        );
        if (confirmError) {
          setStripeError(confirmError.message);
        } else {
          setStripeSuccess(mode === 'vip' ? 'VIP activated!' : t('wallet.paymentSuccess'));
          const profile = await fetchProfile(user._id);
          if (profile?.status && profile?.data) setUser(profile.data);
        }
      } else if (res?.status) {
        setStripeSuccess(
          res.message || (mode === 'vip' ? 'VIP activated!' : t('wallet.paymentSuccess'))
        );
        const profile = await fetchProfile(user._id);
        if (profile?.status && profile?.data) setUser(profile.data);
      } else {
        setStripeError(res?.message || 'Payment failed');
      }
    } catch (e) {
      setStripeError(e?.response?.data?.message || e?.message || 'Payment failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="shop-page">
      <header className="shop-bar">
        <button
          type="button"
          className="shop-bar__back"
          onClick={() => (typeof router.back === 'function' ? router.back() : router.push('/'))}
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
        {featured && (
          <button type="button" className="shop-goldcta" onClick={() => pickVip(featured._id)}>
            <span className="shop-goldcta__t">
              {planName(featured, t)} · {fmtPrice(effPrice(featured))}
            </span>
            <span className="shop-goldcta__s">
              {String(featured.validityType).toLowerCase().startsWith('day')
                ? t('shopping.featuredVipOnce')
                : t('shopping.featuredVipSub')}
            </span>
          </button>
        )}

        {planList.length > 0 && (
          <section className={`paymem${mode === 'vip' ? ' paymem--on' : ''}`}>
            <p className="paymem__t">
              <CrownIcon className="w-4 h-4" />
              <span>{t('vip.pageTitle')}</span>
              <span className="mftag mftag--pack">
                <SparkleIcon />
                {t('home.vipExclusiveTag')}
              </span>
            </p>
            <div className="paymem__plans" role="radiogroup" aria-label={t('vip.pageTitle')}>
              {planList.map(({ plan, flag }) => {
                const on = mode === 'vip' && selectedVipId === plan._id;
                const save = savePct(plan);
                return (
                  <button
                    key={plan._id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    className={`paymem__plan${on ? ' is-on' : ''}`}
                    onClick={() => pickVip(plan._id)}
                  >
                    {flag === 'rec' && <span className="paymem__flag">{t('shopping.recommend')}</span>}
                    {flag === 'save' && save > 0 && (
                      <span className="paymem__flag paymem__flag--save">
                        {t('vip.savePct', { n: save })}
                      </span>
                    )}
                    <span className="paymem__name">{planName(plan, t)}</span>
                    <span className="paymem__price">{fmtPrice(effPrice(plan))}</span>
                    <span className="paymem__sub">{planSub(plan, t)}</span>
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

        {coinPlans.length > 0 && <p className="v-pack__or">{t('shopping.orCoins')}</p>}

        {loading && <p className="shop-loading">{t('common.loading')}</p>}

        {!loading && coinPlans.length > 0 && (
          <div className="pkgrid shop-packs">
            {bestCoin && (
              <button
                type="button"
                className={`pk pk--best${mode === 'coin' && selectedCoinId === bestCoin._id ? ' is-on' : ''}`}
                onClick={() => pickCoin(bestCoin._id)}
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
                  <span className="pk__per">
                    {t('vip.approxEps', { n: Math.max(1, Math.floor(totalCoins(bestCoin) / 5)) })}
                  </span>
                </span>
                <span className="pk__price">{fmtPrice(effPrice(bestCoin))}</span>
              </button>
            )}
            {restCoins.length > 0 && (
              <div className="pkrow">
                {restCoins.map((plan, i) => {
                  const on = mode === 'coin' && selectedCoinId === plan._id;
                  const hot = i === 0;
                  const coins = totalCoins(plan);
                  return (
                    <button
                      key={plan._id}
                      type="button"
                      className={`pk${on ? ' is-on' : ''}${hot ? ' pk--hot' : ''}`}
                      onClick={() => pickCoin(plan._id)}
                      aria-pressed={on}
                    >
                      {hot && <span className="pk__flag pk__flag--hot">{t('vip.hot')}</span>}
                      <span className="pk__coins">
                        <CoinIcon />
                        {coins}
                      </span>
                      {plan.bonusCoin > 0 ? (
                        <span className="pk__bonus">{t('vip.bonusTag', { n: plan.bonusCoin })}</span>
                      ) : (
                        <span className="pk__bonus pk__bonus--none" />
                      )}
                      <span className="pk__per">
                        {t('vip.approxEps', { n: Math.max(1, Math.floor(coins / 5)) })}
                      </span>
                      <span className="pk__price">{fmtPrice(effPrice(plan))}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {!loading && coinPlans.length === 0 && vipPlans.length === 0 && (
          <p className="shop-loading">{t('common.noPackages')}</p>
        )}

        {(selectedCoin || selectedVip) && (
          <>
            {!showStripe && (
              <button
                type="button"
                className="paybtn shop-pay"
                onClick={() => {
                  if (mode === 'vip' && !selectedVip) return;
                  if (mode === 'coin' && !selectedCoin) return;
                  if (!requireUser()) return;
                  if (hasStripeKey) setShowStripe(true);
                }}
              >
                {agreeLabel}
              </button>
            )}

            {showStripe && hasStripeKey && mode === 'coin' && selectedCoin && (
              <div className="shop-stripe">
                <div className="bg-surface-elevated rounded-2xl border border-white/10 p-6">
                  <h3 className="font-semibold mb-4">
                    Pay ${effPrice(selectedCoin)} for {selectedCoin.coin} coins
                  </h3>
                  <div className="bg-black/40 rounded-lg p-3 mb-4 border border-white/10">
                    <StripeCard stripeKey={stripeKey} onReady={setCardElement} />
                  </div>
                  {stripeError && <p className="text-red-400 text-sm mb-3">{stripeError}</p>}
                  {stripeSuccess && <p className="text-green-400 text-sm mb-3">{stripeSuccess}</p>}
                  <button
                    type="button"
                    onClick={submitStripe}
                    disabled={submitting}
                    className="btn-primary w-full disabled:opacity-60"
                  >
                    {submitting
                      ? t('wallet.processing')
                      : `${t('wallet.pay')} $${effPrice(selectedCoin)}`}
                  </button>
                </div>
              </div>
            )}

            {showStripe && hasStripeKey && mode === 'vip' && selectedVip && (
              <div className="shop-stripe">
                <div className="bg-surface-elevated rounded-2xl border border-white/10 p-6">
                  <h3 className="font-semibold mb-1">
                    {selectedVip.validity} {selectedVip.validityType} VIP — ${effPrice(selectedVip)}
                  </h3>
                  {selectedVip.tags && (
                    <p className="text-sm text-white/50 mb-4">{selectedVip.tags}</p>
                  )}
                  <div className="bg-black/40 rounded-lg p-3 mb-4 border border-white/10">
                    <StripeCard stripeKey={stripeKey} onReady={setCardElement} />
                  </div>
                  {stripeError && <p className="text-red-400 text-sm mb-3">{stripeError}</p>}
                  {stripeSuccess && <p className="text-green-400 text-sm mb-3">{stripeSuccess}</p>}
                  <button
                    type="button"
                    onClick={submitStripe}
                    disabled={submitting}
                    className="btn-demo w-full py-3 disabled:opacity-60"
                  >
                    {submitting ? t('common.loading') : t('vip.subscribe')}
                  </button>
                </div>
              </div>
            )}

            {!hasStripeKey && <p className="mpage__warn">{t('common.stripeNotConfigured')}</p>}

            <p className="v-note paynote paynote--card">{t('shopping.cardHint')}</p>
            <p className="v-note paynote paynote--stmt">{t('vip.billingNote')}</p>
            <p className="v-note paynote paynote--after">
              {t('vip.agreeTerms')}{' '}
              <Link href="/cms">{t('settings.termsOfService')}</Link>
            </p>
            <details className="payrefund">
              <summary>{t('vip.faqRefundQ')}</summary>
              <p>{t('vip.faqRefundA')}</p>
            </details>
          </>
        )}
      </div>
    </div>
  );
}
