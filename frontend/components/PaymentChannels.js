import React from 'react';

// L30：支付渠道状态列表（后台与消费者端共用同一份后端目录）。
// 仅 purchasable=true 的渠道会由调用方渲染购买入口；其余渠道只做状态展示，
// 明确「待联调 / 未接通」，避免出现没有闸门或订单闭环的按钮。
export default function PaymentChannels({ providers = [], t }) {
  if (!Array.isArray(providers) || providers.length === 0) return null;
  return (
    <div className="paychannels" role="list" aria-label={t('payment.channelsTitle')}>
      <p className="paychannels__title">{t('payment.channelsTitle')}</p>
      <ul className="paychannels__list">
        {providers.map((p) => (
          <li key={p.id} className={`paychannel paychannel--${p.state}`} role="listitem">
            <span className="paychannel__name">{p.name}</span>
            <span className="paychannel__state">{t(`payment.state.${p.state}`)}</span>
            <span className="paychannel__meta">
              {t('payment.mode')}: {p.backendMode}
              {' · '}
              {t('payment.market')}: {p.market?.currencyCode || '-'}
            </span>
            {!p.purchasable && (
              <span className="paychannel__note">{t('payment.noButton')}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
