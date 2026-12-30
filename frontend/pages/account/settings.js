import { downloadLinks } from '../../lib/download';
import { useState } from 'react';
import Link from 'next/link';
import AccountLayout from '../../components/AccountLayout';
import ConsentSettings from '../../components/ConsentSettings';
import { useApp } from '../../lib/store';
import { useUI } from '../../lib/ui';
import { getLangMeta, getLanguageChoices } from '../../lib/locale';
import { api, getToken, LEGAL_LINKS } from '../../lib/api';
import { ChevronRightSmall } from '../../components/Icons';

function ExportData() {
  const { t, user } = useApp();
  const [state, setState] = useState('');
  const download = async () => {
    if (state === 'busy') return;
    const token = getToken();
    setState('busy');
    const read = async (params) => {
      const res = await api.post('/api/client/user/requestDataExport', params);
      if (!res.status || !res.data?.snapshot || !res.data.pageInfo || !token || token !== getToken()) throw Error();
      return res.data;
    };
    try {
      const { snapshot, pageInfo } = await read({});
      for (const [collection, first] of Object.entries(pageInfo)) {
        let page = first;
        const seen = new Set();
        while (page.hasMore) {
          if (!page.nextCursor || seen.has(page.nextCursor)) throw Error();
          seen.add(page.nextCursor);
          const more = await read({ collection, cursor: page.nextCursor });
          snapshot[collection].push(...more.snapshot[collection]);
          page = more.pageInfo[collection];
        }
        if (first.total !== snapshot[collection].length) throw Error();
      }
      const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'my-data-' + new Date().toISOString().slice(0, 10) + '.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setState('done');
    } catch {
      if (token === getToken()) setState('failed');
    }
  };
  return user && <>
    <button disabled={state === 'busy'} onClick={download}>
      {t('settings.exportData')}<span>{state === 'busy' ? t('common.loading') : 'JSON ↓'}</span>
    </button>
    {state === 'failed' && <p role="alert">{t('settings.exportFailed')}</p>}
    {state === 'done' && <p role="status">{t('settings.exportStarted')}</p>}
  </>;
}

export default function SettingsPage() {
  const { t, user, settings, settingsFailed, reloadSettings, lang, setLang, mounted, sessionRevision } = useApp();
  const { openLogout, openLogin } = useUI();
  const [privacy, setPrivacy] = useState(false);
  const support = String(settings?.contactEmail || '').trim();
  const languages = getLanguageChoices(settings?.enabledLocales);
  const links = [
    [t('settings.termsOfService'), settings?.termsOfUsePolicyLink, LEGAL_LINKS.terms],
    [t('settings.privacyPolicy'), settings?.privacyPolicyLink, LEGAL_LINKS.privacy],
  ];
  return (
    <AccountLayout active="settings" title={t('account.settings')}>
      <div className="viewer-settings">
        <section>
          <h2>{t('profile.managePref')}</h2>
          <label>
            {t('settings.language')}
            <select value={lang} onChange={(e) => setLang(e.target.value)}>
              {!languages.some((v) => v.code === lang) &&
                <option value={lang} hidden>{getLangMeta(lang).name}</option>}
              {languages.map((v) => <option value={v.code} key={v.code} lang={v.tag}>{v.name}</option>)}
            </select>
          </label>
          <button onClick={() => setPrivacy(true)}>{t('privacy.title')}<ChevronRightSmall /></button>
          {user && <>
            <Link href="/login?mode=forgot">{t('profile.changePassword')}<ChevronRightSmall /></Link>
            <ExportData key={`${user._id}-${sessionRevision}`} />
          </>}
        </section>
        <section>
          <h2>{t('settings.contactUs')}</h2>
          {support ? <a href={'mailto:' + encodeURIComponent(support) + '?subject=' + encodeURIComponent(t('settings.supportSubject'))}>
            {t('settings.contactSupport')}<span dir="ltr">{support}</span>
          </a> : settingsFailed ? <button onClick={reloadSettings}>{t('content.loadFailed')}<span>{t('common.retry')}</span></button>
          : <p>{settings ? t('settings.supportNotConfigured') : t('common.loading')}</p>}
          {downloadLinks(settings).available && <Link href="/mobile">{t('navigation.download')}<ChevronRightSmall /></Link>}
          {links.map(([label, url, fallback]) => <a key={label} target="_blank" rel="noopener noreferrer"
            href={/^https?:\/\//i.test(url || '') ? url : fallback}>{label}<span aria-hidden="true">↗</span></a>)}
        </section>
        {mounted && <section>
          {user ? <button onClick={openLogout}>{t('nav.signOut')}<ChevronRightSmall /></button>
            : <button onClick={() => openLogin('/account/settings')}>{t('nav.signIn')}<ChevronRightSmall /></button>}
          <Link className={user ? 'viewer-danger' : ''} href="/account/delete">
            {t(user ? 'settings.deleteAccount' : 'settings.findReceipt')}<ChevronRightSmall />
          </Link>
        </section>}
      </div>
      <ConsentSettings open={privacy} onClose={() => setPrivacy(false)} />
    </AccountLayout>
  );
}
