import React from 'react';
import { useApp } from '../lib/store';

// L42：结算/退订/退款入口连接到已定义的客服流程（Setting.contactEmail）。
// 未配置正式邮箱时如实说明，不给出不可用的mailto。
export default function SupportContact({ className = '', noteClassName = '' }) {
  const { t, settings, settingsFailed, reloadSettings } = useApp();
  const email = String(settings?.contactEmail || '').trim();

  if (settingsFailed) return <p className={`v-note paynote ${noteClassName}`}>
    {t('content.loadFailed')} <button type="button" className="reader-retry" onClick={reloadSettings}>{t('common.retry')}</button>
  </p>;
  if (!settings) return <p role="status" className={`v-note paynote ${noteClassName}`}>{t('common.loading')}</p>;
  if (!email) {
    return <p className={`v-note paynote ${noteClassName}`}>{t('settings.supportNotConfigured')}</p>;
  }

  const subject = encodeURIComponent(t('settings.supportSubject'));
  const href = `mailto:${encodeURIComponent(email)}?subject=${subject}`;
  return (
    <p className={`v-note paynote ${noteClassName}`}>
      {t('settings.contactSupport')}:{' '}
      <a dir="ltr" className={className || 'text-[#ff5a78] underline'} href={href}>
        {email}
      </a>
    </p>
  );
}
