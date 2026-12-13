import React from 'react';
import { useApp } from '../lib/store';

export function checkoutOptions(settings) {
  const stripeKey = settings?.stripePublishableKey || '';
  const stripe = settings?.payments?.stripe;
  const canCheckout = stripe?.enabled === true && stripe?.webEnabled === true
    && typeof stripeKey === 'string' && /^pk_(test|live)_[A-Za-z0-9]+$/.test(stripeKey);
  return { stripeKey, canCheckout };
}

// 后台保留联调详情，消费者仅看到当前可购买的渠道。
export default function PaymentChannels() {
  const { t, settings, settingsFailed } = useApp();
  // 配置读取失败时由同一区块的 SupportContact 提供重试。
  if (!settings || settingsFailed) return null;
  if (!checkoutOptions(settings).canCheckout) {
    return <p className="mpage__warn" role="status">{t('common.paymentDisabled')}</p>;
  }
  const providers = settings.payments.providers;
  const available = Array.isArray(providers) ? providers.filter((p) => p?.id === 'stripe' && p.purchasable && p.state === 'available') : [];
  if (!available.length) return null;
  return (
    <div className="paychannels">
      <p className="paychannels__title">{t('payment.channelsTitle')}</p>
      <ul className="paychannels__list" aria-label={t('payment.channelsTitle')}>
        {available.map((p) => (
          <li key={p.id} className={`paychannel paychannel--${p.state}`} role="listitem">
            <span className="paychannel__name">{p.name}</span>
            <span className="paychannel__state">{t(`payment.state.${p.state}`)}</span>
            {p.market?.currencyCode && <span className="paychannel__meta">{p.market.currencyCode}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
