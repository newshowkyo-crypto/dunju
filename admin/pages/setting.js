import { useEffect, useState } from 'react';
import Link from 'next/link';
import Layout from '../components/Layout';
import ContentEditor from '../components/ContentEditor';
import Table from '../components/Table';
import Pagination from '../components/Pagination';
import Modal from '../components/Modal';
import Button from '../components/Button';
import TablerIcon from '../components/TablerIcon';
import { toast } from '../components/Toast';
import { api } from '../lib/api';
import { i18n, uiText } from '../lib/i18n';
import { LOCALE_LABELS, LOCALE_TAGS } from '../lib/locales';
import { FEATURED_LOCALES, getLanguageChoices } from '../../frontend/lib/locale';
import useLang from '../lib/useLang';

// 原版 moment().format('DD MMMM YYYY') 的替代（后台未安装 moment）
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const fmtLongDate = (d) => {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '';
  return `${String(dt.getDate()).padStart(2, '0')} ${MONTHS[dt.getMonth()]} ${dt.getFullYear()}`;
};

// 原版字幕目标语言（21 种，顺序与采集稿一致）
const LANGS = [
  { code: 'zh', label: 'langZh' },
  { code: 'zht', label: 'langZht' },
  { code: 'en', label: 'langEn' },
  { code: 'es', label: 'langEs' },
  { code: 'tr', label: 'langTr' },
  { code: 'pt', label: 'langPt' },
  { code: 'ja', label: 'langJa' },
  { code: 'sw', label: 'langSw' },
  { code: 'ru', label: 'langRu' },
  { code: 'ko', label: 'langKo' },
  { code: 'te', label: 'langTe' },
  { code: 'ta', label: 'langTa' },
  { code: 'it', label: 'langIt' },
  { code: 'mr', label: 'langMr' },
  { code: 'ur', label: 'langUr' },
  { code: 'id', label: 'langId' },
  { code: 'hi', label: 'langHi' },
  { code: 'bn', label: 'langBn' },
  { code: 'fr', label: 'langFr' },
  { code: 'de', label: 'langDe' },
  { code: 'ar', label: 'langAr' },
];

function CheckoutStatus({ setting, lang }) {
  const web = setting.webCheckout;
  if (!web) return <section className="cfg-group" role="alert">{uiText(lang, '未取得 H5 支付状态', 'H5 checkout status unavailable')}</section>;
  const stripe = setting.paymentProviders?.find((item) => item.id === 'stripe');
  const lookup = (cn, en) => uiText(lang, cn, en);
  const source = {
    setting: lookup('本站覆盖', 'Site override'),
    runtime: lookup('环境变量', 'Environment'),
    credentials: lookup('凭据中心', 'Credentials'),
  };
  const issue = {
    missing: lookup('缺少公钥', 'Key missing'),
    invalid: lookup('公钥格式错误', 'Invalid key'),
    mismatch: lookup('与环境不符', 'Mode mismatch'),
  };
  const ready = {
    enabled: lookup('已启用', 'Enabled'),
    off: lookup('已关闭', 'Off'),
    unset: lookup('未配置', 'Not set'),
  };
  const rows = [
    [lookup('服务端支付', 'Payment API'), stripe?.purchasable, !setting.stripeSwitch ? ready.off
      : stripe?.purchasable ? ready.enabled : lookup('检查服务端密钥', 'Check secret key')],
    [lookup('前端公钥', 'Publishable key'), !web.issue, issue[web.issue] || source[web.source]],
    [lookup('回调签名密钥', 'Webhook signing key'), web.webhookConfigured, web.webhookConfigured ? lookup('已配置', 'Configured') : ready.unset],
  ];
  return (
    <section className="cfg-group cfg-checkout" aria-live="polite">
      <header>
        <h2>{lookup('H5 结账', 'H5 checkout')} · Stripe</h2>
        <b>{web.mode === 'live' ? lookup('正式环境', 'Live') : lookup('测试环境', 'Test')}</b>
        <strong data-ready={web.enabled}>{web.enabled ? lookup('付款入口已启用', 'Checkout enabled') : lookup('付款入口不可用', 'Checkout unavailable')}</strong>
      </header>
      <dl>{rows.map(([label, ok, value]) =>
        <div key={label} data-ready={Boolean(ok)}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <p>{web.issue && web.source === 'setting'
        ? lookup('请更正或清空本站公钥，保存后重新读取运行环境的配置。', 'Correct or clear the site override and save to reload the runtime key.')
        : lookup('这里显示已保存的配置。上线前请核验支付、回调与到账记录。', 'Saved settings only. Verify payment, webhook delivery and fulfillment before launch.')}</p>
    </section>
  );
}

function ProviderStatus({ provider, t }) {
  const pending = provider.state === 'pending';
  return (
    <div className="provider-status">
      <span className="provider-status__name">{provider.name}</span>
      <span className={pending ? 'provider-badge provider-badge--pending' : 'provider-badge provider-badge--off'}>
        {pending ? t.setting.providerPending : t.setting.providerOff}
      </span>
    </div>
  );
}

const FEATURE_FLAG_ITEMS = [
  { key: 'subscriptions', labelKey: 'featureFlagSubscriptions' },
  { key: 'additionalProviders', labelKey: 'featureFlagAdditionalProviders' },
  { key: 'dubbing', labelKey: 'featureFlagDubbing' },
  { key: 'socialLogin', labelKey: 'featureFlagSocialLogin' },
  { key: 'rewardedAds', labelKey: 'featureFlagRewardedAds' },
  { key: 'nativeApps', labelKey: 'featureFlagNativeApps' },
  { key: 'additionalMarkets', labelKey: 'featureFlagAdditionalMarkets' },
];

const SECTIONS = [
  ['generalSetting', 'sliders'], ['storageSetting', 'hdd-stack'],
  ['subtitleSetting', 'translate'], ['paymentSetting', 'credit-card'],
  ['adsSetting', 'badge-ad'], ['featureFlagsSetting', 'toggles'],
  ['channels', 'link-45deg'], ['content', 'file-earmark-text'], ['reportReason', 'flag'], ['currency', 'currency-exchange'],
];
const STORAGE = ['local', 'awsS3', 'digitalOcean'];
const SETTINGS_URL = '/api/admin/setting/';
const STORAGE_KEY = 'ops.setting.section';

async function readSettings() {
  const res = await api.get(SETTINGS_URL + 'fetchSettingByAdmin');
  if (!res.status || !res.data?._id) throw new Error();
  return res.data;
}

function MenuLanguages({ selected, onChange, lang }) {
  const active = selected?.length ? selected : LOCALE_TAGS;
  const all = active.length === LOCALE_TAGS.length;
  const count = active.length;
  const featured = count === FEATURED_LOCALES.length && FEATURED_LOCALES.every((tag) => active.includes(tag));
  function toggle(tag, checked) {
    const next = LOCALE_TAGS.filter((item) => item === tag ? checked : active.includes(item));
    if (next.length) onChange(next.length === LOCALE_TAGS.length ? [] : next);
  }
  return (
    <details className="cfg-group cfg-languages">
      <summary>
        <span>{uiText(lang, '前台语言菜单', 'Site language menu')}</span>
        <b>{count} / {LOCALE_TAGS.length}</b>
        <i className="bi bi-chevron-down" aria-hidden="true" />
      </summary>
      <p>{uiText(lang, '至少选择一种界面语言。保存后刷新前台，顶部和账号设置会显示这些选项。剧名和简介需另行录入译文，字幕按剧集上传。', 'Select at least one interface language. Save and refresh the site to update the header and account menu. Add translated titles and descriptions separately and upload subtitles per episode.')}</p>
      <div className="cfg-language-tools">
        <span>{uiText(lang, '菜单预览', 'Menu preview')}</span>
        <button type="button" aria-pressed={featured} disabled={featured}
          onClick={() => onChange(LOCALE_TAGS.filter((tag) => FEATURED_LOCALES.includes(tag)))}>
          {uiText(lang, '常用 8 国', '8 key markets')}
        </button>
        <button type="button" disabled={all} onClick={() => onChange([])}>{uiText(lang, '全部显示', 'Show all')}</button>
      </div>
      <div className="cfg-language-preview" aria-live="polite">
        {getLanguageChoices(active).map(({ tag }) =>
          <bdi lang={tag} key={tag}>{LOCALE_LABELS[tag]}</bdi>)}
      </div>
      <div className="cfg-options">
        {getLanguageChoices().map(({ tag }) => (
          <label key={tag}>
            <input type="checkbox" name="enabledLocales" value={tag} checked={active.includes(tag)}
              disabled={count === 1 && active.includes(tag)} onChange={(e) => toggle(tag, e.target.checked)} />
            <bdi lang={tag}>{LOCALE_LABELS[tag]}</bdi>
            <small>{tag}</small>
          </label>
        ))}
      </div>
    </details>
  );
}

function SettingsForm({ t, lang, tab, setting, setSetting, draft, setDraft, busy, setBusy, select, guard }) {
  const copy = t.setting;
  const [result, setResult] = useState(null);
  const dirty = Object.keys(draft).length > 0;
  const change = (key, value) => {
    setResult(null);
    setDraft((prev) => {
      const next = { ...prev, [key]: value };
      const clearInvalid = key === 'stripePublishableKey' && setting.webCheckout?.source === 'setting'
        && setting.webCheckout.issue === 'invalid';
      if (!clearInvalid && JSON.stringify(value) === JSON.stringify(setting[key] ?? '')) delete next[key];
      return next;
    });
  };

  async function persist(field, value) {
    if (busy) return;
    const values = { ...draft };
    if (!field) {
      const secrets = Object.keys(values).filter((key) => setting.configuredSecrets?.[key]);
      if (values.privateKey) {
        try {
          const json = JSON.parse(values.privateKey);
          if (!json || typeof json !== 'object' || Array.isArray(json) || !Object.keys(json).length) throw new Error();
          values.privateKey = json;
        } catch {
          setResult({ error: true, message: uiText(lang, '私钥应为非空 JSON 对象', 'Enter a non-empty JSON object for the private key.') });
          return;
        }
      }
      if (secrets.length && !window.confirm(uiText(lang, '将替换已配置的密钥，确认保存？', 'Replace the configured secrets?'))) return;
    } else {
      const impact = field === 'featureFlags.nativeApps'
        ? (uiText(lang, '将改变 H5 的商店入口。继续？', 'Change store links on the website?'))
        : field === 'stripeSwitch'
          ? (uiText(lang, '将改变 Stripe 收款设置。继续？', 'Change Stripe checkout settings?'))
          : (uiText(lang, '仅更新配置，不会自动接通服务。继续？', 'Save this setting? It will not connect the service.'));
      if (!window.confirm(impact)) return;
    }
    setBusy(true);
    setResult(null);
    let written = false;
    try {
      const res = field
        ? await api.put(SETTINGS_URL + 'handleSwitch', { settingId: setting._id, field, value })
        : await api.put(SETTINGS_URL + 'updateSetting?settingId=' + setting._id, values);
      if (!res.status) {
        setResult({ error: true, message: res.message || (uiText(lang, '保存失败', 'Save failed')) });
        return;
      }
      written = true;
      const fresh = await readSettings();
      if (field && field.split('.').reduce((obj, key) => obj?.[key], fresh) !== value) throw new Error();
      if (tab === 'channels' && !field && Object.keys(values).some((key) => fresh[key] !== values[key])) throw new Error();
      if (!field && values.enabledLocales &&
        JSON.stringify(values.enabledLocales) !== JSON.stringify(fresh.enabledLocales)) throw new Error();
      if (!field && Object.hasOwn(values, 'stripePublishableKey')
        && fresh.stripePublishableKey !== values.stripePublishableKey.trim()) throw new Error();
      setSetting(fresh);
      setDraft({});
      setResult({ message: uiText(lang, '已保存并重新读取', 'Saved and reloaded') });
    } catch {
      const message = written
        ? (uiText(lang, '已提交，回读失败。请刷新核实后再操作。', 'Submitted. Reload to verify the saved values.'))
        : (uiText(lang, '未收到确认，请检查网络并刷新核实', 'No response. Check your connection and reload.'));
      setResult({ error: true, message });
    } finally {
      setBusy(false);
    }
  }

  function input(key, label = copy[key], options = {}) {
    const secret = Object.hasOwn(setting.configuredSecrets || {}, key);
    const configured = setting.configuredSecrets?.[key];
    const { platform, slot, ...props } = options;
    const current = draft[platform] ?? setting[platform];
    const value = platform ? current?.google?.[slot] : draft[key] ?? setting[key];
    return (
      <label className="cfg-input" key={key}>
        <span>{label}
          {secret && <small className={configured ? 'cfg-good' : ''}>{configured ? (uiText(lang, '已配置', 'Configured')) : (uiText(lang, '未配置', 'Not set'))}</small>}
        </span>
        <input name={key} type={secret ? 'password' : 'text'} autoComplete={secret ? 'new-password' : 'off'}
          placeholder={secret ? (uiText(lang, '留空保留原值', 'Leave blank to keep')) : ''}
          {...props} value={secret ? draft[key] ?? '' : value ?? ''}
          onChange={({ target }) => {
            if (platform) change(platform, { google: { ...current.google, [slot]: target.value } });
            else change(key, target.type === 'number' && target.value !== '' ? target.valueAsNumber : target.value);
          }} />
      </label>
    );
  }
  function toggle(key, label) {
    const on = Boolean(key.split('.').reduce((obj, name) => obj?.[name], setting));
    return (
      <label key={key} className="cfg-toggle">
        <span>{label}</span>
        <input type="checkbox" role="switch" name={key} checked={on} disabled={dirty}
          onChange={() => persist(key, !on)} />
      </label>
    );
  }
  function group(title, content, note) {
    return (
      <section className="cfg-group" key={title}>
        <h2>{title}</h2>
        {note && <p>{note}</p>}
        <div className="cfg-fields">{content}</div>
      </section>
    );
  }
  const langs = draft.subtitleTargetLanguages ?? setting.subtitleTargetLanguages ?? [];
  const driver = draft.storage ?? setting.storage;
  const website = { type: 'url', pattern: 'https?://.+' };
  const channel = (key) => draft[key] ?? setting[key] ?? '';
  const stores = [['appStoreUrl', 'App Store', 'apps.apple.com'], ['googlePlayUrl', 'Google Play', 'play.google.com']];
  const contacts = [['tgChannel', 'Telegram · ' + (uiText(lang, '频道', 'Channel'))],
    ['tgSupport', 'Telegram · ' + (uiText(lang, '客服', 'Support'))], ['waSupport', 'WhatsApp']];
  const instant = tab === 'featureFlagsSetting';
  const tr = (cn, en) => uiText(lang, cn, en);
  const mail = setting.mailChannel;
  const storeCount = stores.filter(([key]) => setting[key]).length;
  const onOff = (value) => value ? tr('已开启', 'On') : tr('已关闭', 'Off');
  function scope(title, detail, href, action, icon) {
    return <section className="cfg-group cfg-scope">
      <i className={'bi bi-' + icon} aria-hidden="true" />
      <div><h2>{title}</h2><p>{detail}</p></div>
      <Link href={href} onClick={guard}>{action}<i className="bi bi-arrow-up-right" aria-hidden="true" /></Link>
    </section>;
  }
  return (
    <form className="cfg-form" onSubmit={(e) => { e.preventDefault(); if (dirty) persist(); }}>
      <fieldset disabled={busy}>
        {tab === 'generalSetting' && <>
          {group(uiText(lang, '站点与客服', 'Brand & support'), <>
            {input('siteName', uiText(lang, '站点名称', 'Site name'))}
            {input('contactEmail', copy.supportEmail, { type: 'email' })}
            {input('siteLogo', uiText(lang, '站点标志链接', 'Logo URL'), { ...website, placeholder: 'https://…' })}
            {input('footerCopyright', uiText(lang, '页脚版权信息', 'Footer copyright'))}
          </>)}
          <MenuLanguages lang={lang} selected={draft.enabledLocales ?? setting.enabledLocales}
            onChange={(value) => change('enabledLocales', value)} />
          {group(uiText(lang, '观看规则', 'Viewing rules'), <>
            {input('freeEpisodesForNonVip', copy.freeEpisodesForNonVip, { type: 'number', required: true, min: 0, max: 100000 })}
            {input('durationOfShorts', copy.durationOfShorts, { type: 'number', required: true, min: 1, max: 86400 })}
          </>)}
          <section className="cfg-group reward-line">
            <div><h2>{uiText(lang, '奖励管理', 'Rewards')}</h2>
              <p>{uiText(lang, '配置七天签到、注册与邀请奖励、广告任务和重置时区。', 'Configure check-ins, registration, referrals, ads and the reset time zone.')}</p>
            </div>
            <Link className="reward-action" href="/reward" onClick={(e) => {
              if (dirty && !window.confirm(uiText(lang, '放弃未保存的更改？', 'Discard unsaved changes?'))) e.preventDefault();
            }}>{uiText(lang, '管理奖励', 'Manage rewards')}</Link>
          </section>
          {group(uiText(lang, '协议与政策', 'Policies'), <>
            {input('privacyPolicyLink', copy.privacyPolicyLink, website)}
            {input('termsOfUsePolicyLink', copy.termsAndCondition, website)}
          </>)}
          {scope(mail ? tr('邮件通道已配置', 'Mail configured') + ' · ' + (mail === 'smtp' ? 'SMTP' : 'Resend')
            : tr('未配置发信通道', 'No mail channel configured'),
          mail ? tr('请用测试邮箱核验注册验证和密码重置邮件是否送达。', 'Verify delivery of signup and password reset emails with a test account.')
            : tr('当前只记录发信请求，用户收不到验证或重置密码的邮件。请核对发件地址和通道凭据。', 'Messages stay in the outbox. Check the sender address and credentials before offering email verification or password reset.'),
          '/credentials?group=smtp', tr('邮件凭据', 'Mail credentials'), 'envelope')}
          <details className="cfg-group cfg-legacy">
            <summary>{tr('旧版通知与邮件配置', 'Legacy notification settings')}</summary>
            <p>{tr('仅兼容历史配置。这里的 Resend 密钥不会用于站点发信，留空保留原值。', 'For legacy data only. Site email does not use this Resend key. Blank fields keep existing values.')}</p>
            <div className="cfg-fields">
            {input('privateKey', 'Firebase · ' + copy.privateKeyJson)}
            {input('resendApiKey', 'Resend API Key')}
            </div>
          </details>
        </>}
        {tab === 'channels' && <>
          {group(uiText(lang, '应用下载', 'App downloads'), <>
            {stores.map(([key, title, host]) => input(key, title, {
              type: 'url', maxLength: 2000, pattern: 'https://' + host.replaceAll('.', '[.]') + '/.+', placeholder: 'https://' + host + '/…',
            }))}
            {toggle('featureFlags.nativeApps', uiText(lang, '显示下载入口', 'Show download links'))}
          </>, uiText(lang, '先保存商店地址，再启用下载。只接受官方应用详情页的 HTTPS 链接。地址留空时会尝试使用构建时配置。', 'Save the store URLs before enabling downloads. Use official HTTPS listings. Empty URLs fall back to build settings.'))}
          <section className="cfg-group channel-preview">
            <h2>{uiText(lang, '手机页脚预览', 'Mobile footer preview')}</h2>
            <p>{dirty ? (uiText(lang, '含未保存的更改', 'Includes unsaved edits')) : (uiText(lang, '当前后台配置', 'Saved settings'))}</p>
            <div>
              {contacts.map(([key, label]) => channel(key + 'Url') && <strong key={key}>
                {channel(key + 'Title') || label}<small>{channel(key + 'Subtitle')}</small>
              </strong>)}
              {setting.featureFlags?.nativeApps && stores.map(([key, name]) => channel(key) && <span key={key}>{name}</span>)}
              <span>{uiText(lang, '服务条款', 'Terms')}</span><span>{uiText(lang, '隐私政策', 'Privacy')}</span>
              {channel('footerDisclaimer') && <small>{channel('footerDisclaimer')}</small>}
              {setting.footerCopyright && <small>{setting.footerCopyright}</small>}
            </div>
          </section>
          {contacts.map(([key, label]) => <div key={key}>{group(label, <>
            {input(key + 'Url', uiText(lang, '链接', 'URL'), { type: 'url', maxLength: 2000, pattern: 'https://.+', placeholder: 'https://…' })}
            {input(key + 'Title', uiText(lang, '按钮标题', 'Button label'), { maxLength: 80, placeholder: label })}
            {input(key + 'Subtitle', uiText(lang, '说明', 'Subtitle'), { maxLength: 120 })}
          </>, uiText(lang, '留空链接即可隐藏入口。', 'Clear the URL to hide this link.'))}</div>)}
          {group(uiText(lang, '页脚说明', 'Footer note'), input('footerDisclaimer', uiText(lang, '说明文字', 'Note'), { maxLength: 500 }))}
        </>}
        {tab === 'storageSetting' && <>
          {scope(tr('后台上传先写入本地', 'Uploads start on local storage'),
            tr('对象存储使用运行环境和凭据中心的配置。请核对驱动、权限和测试结果。', 'Object storage uses the runtime configuration. Check the driver, permissions and test results.'),
            '/credentials?group=storage', tr('存储凭据', 'Storage credentials'), 'hdd-stack')}
          {group(uiText(lang, '旧版存储偏好', 'Legacy storage preference'), <div className="cfg-options">
            {STORAGE.map((key, i) => <label key={key}>
              <input type="radio" name="storage" checked={!!driver?.[key]}
                onChange={() => change('storage', Object.fromEntries(STORAGE.map((k) => [k, k === key])))} />
              {[uiText(lang, '本地', 'Local'), 'AWS S3', 'DigitalOcean'][i]}
            </label>)}
          </div>, tr('保存以下偏好不会切换运行中的驱动或迁移文件。', 'Saving these preferences does not change the running driver or migrate files.'))}
          {['aws', 'do'].map((prefix) => group(prefix === 'aws' ? copy.awsSetting : copy.digitalOceanSetting,
            ['endpoint', 'hostName', 'bucketName', 'region', 'accessKey', 'secretKey'].map((name) => {
              const key = name === 'hostName' ? 'Hostname' : name[0].toUpperCase() + name.slice(1);
              return input(prefix + key, copy[name], { ...(copy[prefix + key + 'Example'] ? { placeholder: copy[prefix + key + 'Example'] } : {}) });
            })))}
        </>}
        {tab === 'subtitleSetting' && <>
          {scope(tr('字幕由运营上传', 'Upload subtitle tracks'),
            tr('当前版本按剧集上传各语言字幕。下方保存翻译偏好，不会自动生成译文。', 'Upload each language in the episode editor. These preferences do not generate translated tracks.'),
            '/episodeList', tr('管理剧集', 'Episodes'), 'translate')}
          {group(copy.aliyunTranslateSetting, <>
            {toggle('subtitleSwitch', copy.subtitleSwitchDesc)}
            {input('aliyunTranslateAccessKeyId')}
            {input('aliyunTranslateAccessKeySecret')}
          </>, copy.aliyunTranslateExample)}
          {group(copy.subtitleTargetLanguages + ' · ' + langs.length, <div className="cfg-options">
            {LANGS.map(({ code, label }) => <label key={code}>
              <input type="checkbox" checked={langs.includes(code)} onChange={(e) => change('subtitleTargetLanguages',
                e.target.checked ? [...langs, code] : langs.filter((item) => item !== code))} />
              {copy[label]}
            </label>)}
          </div>, tr('选择要保留的翻译目标语言。', 'Select target languages to save.'))}
        </>}
        {tab === 'paymentSetting' && <>
          <CheckoutStatus setting={setting} lang={lang} />
          {group(copy.stripeSetting, <>
            {toggle('stripeSwitch', uiText(lang, '启用 Stripe 支付', 'Enable Stripe payments'))}
            {input('stripePublishableKey', uiText(lang, '本站公钥覆盖（可选）', 'Site publishable key (optional)'), {
              placeholder: uiText(lang, '留空使用凭据中心或环境变量', 'Blank uses runtime key'),
              pattern: 'pk_(test|live)_[A-Za-z0-9]+',
              title: uiText(lang, '请使用 pk_test_ 或 pk_live_ 开头的公钥', 'Use a pk_test_ or pk_live_ publishable key'),
            })}
            {setting.webCheckout?.source === 'setting' &&
              <button type="button" className="cfg-clear-key" onClick={() => change('stripePublishableKey', '')}>
                {uiText(lang, '清空覆盖并等待保存', 'Clear override before saving')}
              </button>}
          </>, uiText(lang, '服务端密钥和回调密钥请在凭据中心管理。本站公钥优先于凭据中心及环境变量。', 'Manage the secret and webhook signing keys in Credentials. A site key takes precedence over the runtime key.'))}
          {group(uiText(lang, '其他渠道', 'Other channels'), (setting.paymentProviders || []).filter((item) => item.id !== 'stripe').map((provider) =>
            <ProviderStatus key={provider.id} t={t} provider={provider} />),
          uiText(lang, '以下渠道尚未接入 H5 收款。保存配置不会向用户开放付款入口。', 'Saving these settings does not enable H5 checkout for these providers.'))}
          {group(copy.razorPaySetting, <>{toggle('razorPaySwitch', copy.razorPaySwitchDesc)}{input('razorPayId')}{input('razorSecretKey')}</>)}
          {group(copy.flutterwaveSetting, <>{toggle('flutterWaveSwitch', copy.flutterWaveSwitchDesc)}{input('flutterWaveId')}</>)}
          {group(copy.googlePlaySetting, toggle('googlePlaySwitch', copy.googlePlaySwitchDesc))}
        </>}
        {tab === 'adsSetting' && scope(tr('H5 广告入口', 'Website ad settings'),
          tr('金币奖励', 'Reward') + ' · ' + onOff(setting.ads?.rewardEnabled) + ' / ' + tr('剧集解锁', 'Unlock') + ' · ' + onOff(setting.ads?.unlockEnabled)
            + tr('。下方广告位仅供移动应用使用。', '. Ad units below are for mobile apps.'),
          '/reward', tr('奖励设置', 'Rewards'), 'gift')}
        {tab === 'adsSetting' && ['android', 'ios'].map((platform) =>
          group(copy[platform], ['Reward', 'Native'].map((suffix) => {
            const key = platform + 'Google' + suffix;
            return input(key, copy[key], { platform, slot: suffix.toLowerCase(), maxLength: 200 });
          })))}
        {instant && <>
          {group(tr('H5 应用下载', 'App links on the website'), <>
            {toggle('featureFlags.nativeApps', tr('显示下载入口', 'Show download links'))}
            <div className="cfg-store-status">
              <span>{storeCount ? tr('已保存商店链接', 'Saved store links') + ' · ' + storeCount
                : tr('尚未保存商店链接，请核对构建时配置。', 'No stored links. Check the build configuration.')}</span>
              <button type="button" onClick={() => select('channels')}>{tr('下载与页脚', 'Apps & footer')} →</button>
            </div>
          </>, tr('开启后，H5 刷新时只显示已配置且有效的商店链接。', 'When enabled, valid store links appear on refresh.'))}
          {group(tr('预留配置', 'Reserved settings'), FEATURE_FLAG_ITEMS.filter(({ key }) => key !== 'nativeApps')
            .map(({ key, labelKey }) => toggle('featureFlags.' + key, copy[labelKey])),
          tr('以下开关仅记录配置。订阅、配音和社交登录尚未接入。收款、广告与地区报价分别由支付设置、奖励和市场报价管理。',
            'These flags only store preferences. Subscriptions, dubbing and social login are pending integration. Use Payments, Rewards and Markets for live settings.'))}
        </>}
      </fieldset>
      <div className="cfg-actions" data-active={dirty || busy || !!result}>
        <span role={result?.error ? 'alert' : 'status'}>
          {busy ? (uiText(lang, '提交中…', 'Saving…')) : result?.message ?? (dirty
            ? (uiText(lang, '有未保存的更改', 'Unsaved changes'))
            : instant || ['paymentSetting', 'subtitleSetting', 'channels'].includes(tab)
              ? (uiText(lang, '开关确认后单独保存', 'Switches are saved separately after confirmation'))
              : (uiText(lang, '暂无更改', 'No changes')))}
        </span>
        {!instant && <>
          <button type="button" disabled={!dirty || busy} onClick={() => { setDraft({}); setResult(null); }}>{uiText(lang, '撤销', 'Reset')}</button>
          <button className="ops-primary" disabled={!dirty || busy} type="submit">{uiText(lang, '保存更改', 'Save changes')}</button>
        </>}
      </div>
    </form>
  );
}

function ReportReasonTab({ t, lang, reasons, loadReasons, busy, setBusy }) {
  const tr = (zh, en) => uiText(lang, zh, en);
  const [modal, setModal] = useState(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const open = (row, remove = false) => {
    setValue(row?.title || '');
    setNotice('');
    setError('');
    setModal({ id: row?._id, remove });
  };
  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    const { id, remove } = modal;
    const title = value.trim();
    if (!remove && !title) return setError(t.setting.titleRequired);
    if (!remove && reasons.some((v) => v._id !== id && v.title === title)) {
      return setError(tr('该原因已存在，请检查列表。', 'This reason already exists.'));
    }
    setBusy(true);
    setError('');
    try {
      const res = remove ? await api.del('/api/admin/reportReason/delete?reportReasonId=' + id) :
        id ? await api.put('/api/admin/reportReason/update?reportReasonId=' + id, { title }) :
          await api.post('/api/admin/reportReason/store', { title });
      if (!res.status || (!remove && (res.data?.title !== title || (id && res.data?._id !== id)))) throw Error();
      setModal(null);
      setNotice(remove ? tr('原因已删除，历史举报已保留。', 'Removed. Previous reports are unchanged.')
        : tr('已保存，用户下次打开举报窗口时可见。', 'Saved. Visible next time the report dialog opens.'));
      loadReasons();
    } catch {
      setError(tr('未收到确认，请刷新列表核对后再试。', 'Could not confirm. Refresh the list before retrying.'));
    } finally {
      setBusy(false);
    }
  };

  const columns = [
    { Header: t.common.no, Cell: ({ index }) => index + 1 },
    { Header: t.setting.title, Cell: ({ row }) => <span dir="auto">{row.title}</span> },
    { Header: t.common.action, Cell: ({ row }) => <div className="action-button">
      <Button label={t.common.edit + ' · ' + row.title} btnIcon={<TablerIcon name="pencil" size={18} />}
        onClick={() => open(row)} />
      <Button label={t.common.delete + ' · ' + row.title} btnIcon={<TablerIcon name="trash" size={18} />}
        onClick={() => open(row, true)} />
    </div> },
  ];

  return (
    <>
      <div className="ops-heading">
        <h2>{t.setting.reportReason} · {reasons.length}</h2>
        <button className="ops-primary plans-add" onClick={() => open(null)}>
          <TablerIcon name="plus" size={18} />{t.setting.addReason}
        </button>
      </div>
      <section className="cfg-group plan-context">
        <div className="reward-line">
          <h2>{tr('推荐流举报选项', 'Feed report options')}</h2>
          <div><Link href="/reports">{tr('查看举报', 'Review reports')} →</Link></div>
        </div>
        <p>{tr('用户可以选择以下原因或填写具体情况。所有地区使用相同的选项，修改不影响历史举报。',
          'Viewers can choose a reason or enter details. Options are shared across regions. Earlier reports stay unchanged.')}</p>
      </section>
      {notice && <p className="ops-result" role="status">{notice}</p>}
      <div className="user-table">
        <Table columns={columns} rows={reasons} lang={lang}
          emptyText={tr('还没有预设原因，用户可以填写举报内容。', 'No preset reasons. Viewers can still describe the issue.')} />
      </div>
      <Modal open={!!modal} onClose={() => !busy && setModal(null)} width={460}
        title={modal?.remove ? t.common.delete : modal?.id ? t.setting.editReason : t.setting.addReason}>
        <form className="reward-editor" id="report-reason-editor" onSubmit={submit}>
          {modal?.remove ? <>
            <strong dir="auto">{value}</strong>
            <p>{tr('确认删除该选项？已提交的举报会保留。', 'Remove this option? Existing reports will be kept.')}</p>
          </> : <label>{t.setting.title}
            <input autoFocus required maxLength={500} dir="auto" disabled={busy} value={value}
              placeholder={t.setting.enterTitle} onChange={(e) => { setError(''); setValue(e.target.value); }} />
            <small>{value.length} / 500</small>
          </label>}
          {error && <p role="alert">{error}</p>}
          <div className="reward-line">
            <button type="button" disabled={busy} onClick={() => setModal(null)}>{t.common.close}</button>
            <button type="submit" disabled={busy} className={modal?.remove ? 'reward-delete' : 'reward-submit'}>
              {modal?.remove ? t.common.delete : t.common.save}
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}

// ===================== 货币 =====================
function CurrencyTab({ t, lang, currencies, site, loadCurrencies, busy, setBusy }) {
  const tr = (cn, en) => uiText(lang, cn, en);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [modal, setModal] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const current = Math.min(page, Math.max(1, Math.ceil(currencies.length / size)));
  const { row, action } = modal || {};
  const active = tr('当前站点币种', 'Current site currency');
  const apply = tr('设为站点币种', 'Use for site prices');
  const effect = tr('影响未单独配置地区报价的套餐。价格数字保持原值，不会自动换汇。已有订单不变。',
    'Plans without regional pricing keep their numeric prices. No automatic conversion. Existing orders stay unchanged.');
  const edit = (action, row = {}) => { setError(''); setNotice(''); setModal({ action, row }); };
  const name = (v) => [v.currencyCode, v.name].join(' · ');
  const op = { apply, remove: t.common.delete, add: tr('新增货币', 'Add currency'), edit: t.common.edit };
  const columns = [
    { Header: tr('货币', 'Currency'), Cell: ({ row }) => <strong>{row.currencyCode} · {row.symbol}</strong> },
    { Header: tr('名称', 'Name'), body: 'name' },
    { Header: tr('国家或地区', 'Region'), body: 'countryCode' },
    { Header: tr('站点报价', 'Site pricing'), Cell: ({ row }) => row.isDefault
      ? <strong className="txn-credit">{tr('已生效', 'Active')}</strong>
      : <button className="reward-action" onClick={() => edit('apply', row)}>{apply}</button> },
    { Header: t.common.action, Cell: ({ row }) => (
      <div className="action-button">
        <Button label={op.edit + ' · ' + name(row)} btnIcon={<TablerIcon name="pencil" size={18} />} onClick={() => edit('edit', row)} />
        <Button label={op.remove + ' · ' + name(row)} btnIcon={<TablerIcon name="trash" size={18} />}
          disabled={row.isDefault} onClick={() => edit('remove', row)} />
      </div>
    ) },
  ];
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    const body = Object.fromEntries(new FormData(e.currentTarget));
    if (body.currencyCode) body.currencyCode = body.currencyCode.toUpperCase();
    const base = '/api/admin/currency/';
    setBusy(true);
    setError('');
    try {
      const result = await ({
        add: () => api.post(base + 'create', body),
        edit: () => api.put(base + 'update/' + row._id, body),
        remove: () => api.del(base + 'delete/' + row._id),
        apply: () => api.put(base + 'setdefault/' + row._id, {}),
      }[action])();
      if (!result.status) {
        setError(tr('未能保存，请核对货币代码和当前默认货币。', 'Check the code and current default currency.'));
        return;
      }
      const fresh = await api.get(base + 'fetchCurrency');
      const candidate = fresh.data?.find((v) => v._id === result.data?._id);
      if (!fresh.status || (action === 'remove' ? !!candidate : !candidate)
        || (action === 'apply' && (!candidate.isDefault || fresh.site?.currencyCode !== row.currencyCode))) throw new Error();
      setModal(null);
      if (action === 'add') setPage(1);
      loadCurrencies();
      setNotice((candidate?.currencyCode || row.currencyCode) + ' · ' + tr('已保存并核对', 'Saved and verified'));
    } catch {
      setModal(null);
      loadCurrencies();
      toast.error(tr('未收到保存确认，请重新核对列表。', 'No confirmation. Check the list before retrying.'));
    } finally { setBusy(false); }
  }

  return <>
    <section className="cfg-group">
      <div className="reward-line">
        <h2>{active} · {site?.currencyCode || '—'} {site?.symbol}</h2>
        <button className="reward-action" onClick={() => edit('add')}>{op.add}</button>
      </div>
      <p>{effect}</p>
      {site && !currencies.some((v) => v.isDefault) && <p className="txn-note">
        {tr('站点当前使用独立保存的币种。下方列表尚未匹配。', 'The site uses a saved currency outside this list.')}
      </p>}
    </section>
    {notice && <p className="ops-result" role="status">{notice}</p>}
    <div className="user-table">
      <Table rows={currencies.slice((current - 1) * size, current * size)} columns={columns}
        emptyText={tr('暂无其他货币，可新增后切换。', 'Add a currency to switch site pricing.')} />
      <Pagination lang={lang} total={currencies.length} type="client" activePage={current} rowsPerPage={size}
        onPageChange={setPage} onRowsPerPageChange={(value) => { setPage(1); setSize(value); }} />
    </div>
    <Modal open={!!modal} title={op[action]} width={480} onClose={() => !busy && setModal(null)}>
      {modal && <form onSubmit={save} className="reward-editor">
        {action === 'apply' ? <>
          <strong>{site?.currencyCode || '—'} → {name(row)}</strong>
          <p>{effect}</p>
        </> : action === 'remove' ? <p>{tr('确认删除', 'Delete')} {name(row)}?</p> : <>
          <label>{tr('货币名称', 'Currency name')}<input autoFocus name="name" required maxLength={64} defaultValue={row.name} /></label>
          <label>{tr('货币符号', 'Symbol')}<input name="symbol" required maxLength={64} defaultValue={row.symbol} /></label>
          <label>{tr('三位货币代码', 'Three-letter code')}
            <input name="currencyCode" required maxLength={3} pattern="[a-zA-Z]{3}" placeholder="USD"
              readOnly={row.isDefault} defaultValue={row.currencyCode} />
          </label>
          <label>{tr('国家或地区代码', 'Region code')}<input name="countryCode" maxLength={64} defaultValue={row.countryCode} /></label>
          {row.isDefault && <p>{tr('更改代码前，请先切换到其他站点币种。', 'Switch the site currency before changing this code.')}</p>}
        </>}
        {error && <p role="alert">{error}</p>}
        <div className="reward-line">
          <button type="button" disabled={busy} onClick={() => setModal(null)}>{t.common.close}</button>
          <button type="submit" disabled={busy} className={action === 'remove' ? 'reward-delete' : 'reward-submit'}>
            {action === 'apply' || action === 'remove' ? op[action] : t.common.submit}
          </button>
        </div>
      </form>}
    </Modal>
  </>;
}

export default function Setting() {
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [tab, setTab] = useState('generalSetting');
  const [setting, setSetting] = useState(null);
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [rows, setRows] = useState(null);
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision((n) => n + 1);
  const list = tab === 'content' || tab === 'reportReason' || tab === 'currency';
  const dirty = Object.keys(draft).length > 0;
  const label = (key) => key === 'channels' ? (uiText(lang, '下载与页脚', 'Apps & footer'))
    : key === 'content' ? (uiText(lang, '帮助与专题', 'Help & articles'))
    : key === 'featureFlagsSetting' ? (uiText(lang, '功能开关', 'Features')) : t.setting[key];
  const discard = () => !dirty || window.confirm(uiText(lang, '放弃未保存的更改？', 'Discard unsaved changes?'));
  const guard = (event) => { if (busy || !discard()) event.preventDefault(); };
  function select(key) {
    if (key === tab || busy || !discard()) return;
    setDraft({});
    setTab(key);
    setFailed(false);
    setRows(null);
    setSetting(null);
    localStorage.setItem(STORAGE_KEY, key);
    const url = new URL(window.location.href);
    if (url.searchParams.has('tab')) {
      url.searchParams.set('tab', key);
      window.history.replaceState(window.history.state, '', url);
    }
  }
  useEffect(() => {
    const previous = new URLSearchParams(window.location.search).get('tab') || localStorage.getItem(STORAGE_KEY);
    if (SECTIONS.some(([key]) => key === previous)) setTab(previous);
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    let active = true;
    setFailed(false);
    async function load() {
      if (list) {
        const res = await api.get(tab === 'content' ? '/api/admin/contentpage'
          : tab === 'currency' ? '/api/admin/currency/fetchCurrency' : '/api/admin/reportReason/get');
        if (!res.status) throw new Error();
        if (active) {
          setRows(res.data || []);
          if (tab === 'content') setSetting({ defaultLocale: res.defaultLocale });
          if (tab === 'currency') setSetting(res.site || null);
        }
      } else {
        const data = await readSettings();
        if (active) setSetting(data);
      }
    }
    load().catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [tab, revision, list]);

  const title = uiText(lang, '站点设置', 'Site settings');
  return (
    <Layout t={t} lang={lang} setLang={setLang} canLeave={() => !busy && discard()}>
      <header className="ops-heading">
        <h1>{title}</h1>
        <Link href={tab === 'paymentSetting' ? '/credentials?group=payment' : '/credentials'} onClick={guard}>
          <i className="bi bi-shield-lock" aria-hidden="true" /> {uiText(lang, '凭据中心', 'Credentials')}
        </Link>
      </header>
      <nav className="cfg-nav" aria-label={title}>
        {SECTIONS.map(([key, icon]) => (
          <button key={key} type="button" aria-current={tab === key ? 'page' : undefined}
            disabled={busy} onClick={() => select(key)}>
            <i className={'bi bi-' + icon} aria-hidden="true" />{label(key)}
          </button>
        ))}
        <select value={tab} disabled={busy} aria-label={title} onChange={(e) => select(e.target.value)}>
          {SECTIONS.map(([key]) => <option value={key} key={key}>{label(key)}</option>)}
        </select>
      </nav>
      {failed ? <div className="ops-feedback" role="alert">
        {uiText(lang, '无法读取设置，请检查访问权限和网络。', 'Could not load settings. Check your access and connection.')}
        <button onClick={reload}>{uiText(lang, '重试', 'Retry')}</button>
      </div> : !(list ? rows : setting) ? <div className="ops-feedback" role="status">{uiText(lang, '读取设置中…', 'Loading…')}</div>
        : tab === 'content' ? <ContentEditor {...{ lang, busy, setBusy, rows, setRows, draft, setDraft, discard, reload }}
          primary={setting.defaultLocale} />
        : tab === 'reportReason' ? <ReportReasonTab {...{ t, lang, busy, setBusy }} reasons={rows} loadReasons={reload} />
        : tab === 'currency' ? <CurrencyTab t={t} lang={lang} currencies={rows} site={setting} loadCurrencies={reload} busy={busy} setBusy={setBusy} />
        : <SettingsForm key={tab} {...{ t, lang, tab, setting, setSetting, draft, setDraft, busy, setBusy, select, guard }} />}
    </Layout>
  );
}
