import React from 'react';

// 后台保留联调详情，消费者仅看到当前可购买的渠道。
export default function PaymentChannels({ providers = [], t }) {
  const available = Array.isArray(providers) ? providers.filter((p) => p.purchasable && p.state === 'available') : [];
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
