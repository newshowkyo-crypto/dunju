import { useId, useState } from 'react';
import { useApp } from '../lib/store';
import { useSiteBrand } from '../lib/brand';
import { assetUrl } from '../lib/api';

export function AuthBrand() {
  const { t, settings } = useApp();
  const { name, logo } = useSiteBrand(settings);
  const fallback = '/assets/brand/lume.svg';
  return <div className="access-brand">
    <img src={assetUrl(logo) || fallback} alt="" width="34" height="34"
      onError={(e) => { if (e.currentTarget.getAttribute('src') !== fallback) e.currentTarget.src = fallback; }} />
    <span>{name || t('appName')}</span>
  </div>;
}

export function AuthField({ label, type = 'text', issue, hint, ...input }) {
  const { t } = useApp();
  const [visible, setVisible] = useState(false);
  const id = useId();
  const password = type === 'password';
  return <div className="access-field">
    <label htmlFor={id}>{label}</label>
    <div>
      <input {...input} id={id} type={password && visible ? 'text' : type}
        aria-invalid={!!issue} aria-describedby={issue || hint ? id + '-help' : undefined} />
      {password && <button type="button" aria-label={t(visible ? 'auth.hide' : 'auth.show') + ' · ' + label}
        aria-controls={id} onClick={() => setVisible((value) => !value)}>
        <svg width="21" height="21" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none" aria-hidden="true">
          <path d="M2 12Q12 -4 22 12Q12 28 2 12Z" /><circle cx="12" cy="12" r="3.4" />
          {visible && <path d="M3 3l18 18" strokeWidth="2.5" />}
        </svg>
      </button>}
    </div>
    {(issue || hint) && <small id={id + '-help'} role={issue ? 'alert' : undefined}>{issue || hint}</small>}
  </div>;
}
