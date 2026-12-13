import { useEffect, useState } from 'react';
import Link from 'next/link';
import Layout from '../components/Layout';
import Table from '../components/Table';
import Pagination from '../components/Pagination';
import Modal from '../components/Modal';
import Input from '../components/Input';
import Button from '../components/Button';
import TablerIcon from '../components/TablerIcon';
import Switch from '../components/Switch';
import { toast } from '../components/Toast';
import { api } from '../lib/api';
import { i18n } from '../lib/i18n';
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

function ProviderStatus({ provider, t }) {
  const stateKey =
    provider.state === 'available'
      ? 'providerAvailable'
      : provider.state === 'pending'
        ? 'providerPending'
        : 'providerOff';
  return (
    <div className="provider-status">
      <div className="provider-status__head">
        <span className="provider-status__name">{provider.name}</span>
        <span className={`provider-badge provider-badge--${provider.state}`}>
          {t.setting[stateKey]}
        </span>
        <span className="provider-status__purchase">
          {provider.purchasable ? t.setting.providerPurchasable : t.setting.providerNotPurchasable}
        </span>
      </div>
      <div className="provider-status__meta">
        {t.setting.providerMode}: {provider.backendMode} · {t.setting.providerMarket}:{' '}
        {provider.market?.currencyCode || '-'} ·{' '}
        {provider.orderLoop ? t.setting.providerOrderLoop : t.setting.providerNoOrderLoop}
      </div>
      <div className="provider-status__evidence">
        {t.setting.providerEvidence}: {provider.evidence.join('；')}
      </div>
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
  ['reportReason', 'flag'], ['currency', 'currency-exchange'],
];
const STORAGE = ['local', 'awsS3', 'digitalOcean'];
const SETTINGS_URL = '/api/admin/setting/';
const STORAGE_KEY = 'ops.setting.section';

async function readSettings() {
  const res = await api.get(SETTINGS_URL + 'fetchSettingByAdmin');
  if (!res.status || !res.data?._id) throw new Error();
  return res.data;
}

function SettingsForm({ t, lang, tab, setting, setSetting, draft, setDraft, busy, setBusy }) {
  const zh = lang === 'zh';
  const copy = t.setting;
  const [result, setResult] = useState(null);
  const dirty = Object.keys(draft).length > 0;
  const change = (key, value) => {
    setResult(null);
    setDraft((prev) => {
      const next = { ...prev, [key]: value };
      if (JSON.stringify(value) === JSON.stringify(setting[key] ?? '')) delete next[key];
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
          setResult({ error: true, message: zh ? '私钥应为非空 JSON 对象' : 'Enter a non-empty JSON object for the private key.' });
          return;
        }
      }
      if (secrets.length && !window.confirm(zh ? '将替换已配置的密钥，确认保存？' : 'Replace the configured secrets?')) return;
    } else if (!window.confirm(zh ? '更改将立即生效，确认切换？' : 'Apply this switch immediately?')) return;
    setBusy(true);
    setResult(null);
    let written = false;
    try {
      const res = field
        ? await api.put(SETTINGS_URL + 'handleSwitch', { settingId: setting._id, field, value })
        : await api.put(SETTINGS_URL + 'updateSetting?settingId=' + setting._id, values);
      if (!res.status) {
        setResult({ error: true, message: res.message || (zh ? '保存失败' : 'Save failed') });
        return;
      }
      written = true;
      const fresh = await readSettings();
      if (field && field.split('.').reduce((obj, key) => obj?.[key], fresh) !== value) throw new Error();
      setSetting(fresh);
      setDraft({});
      setResult({ message: zh ? '已保存并重新读取' : 'Saved and reloaded' });
    } catch {
      const message = written
        ? (zh ? '已提交，回读失败。请刷新核实后再操作。' : 'Submitted. Reload to verify the saved values.')
        : (zh ? '未收到确认，请检查网络并刷新核实' : 'No response. Check your connection and reload.');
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
          {secret && <small className={configured ? 'cfg-good' : ''}>{configured ? (zh ? '已配置' : 'Configured') : (zh ? '未配置' : 'Not set')}</small>}
        </span>
        <input name={key} type={secret ? 'password' : 'text'} autoComplete={secret ? 'new-password' : 'off'}
          placeholder={secret ? (zh ? '留空保留原值' : 'Leave blank to keep') : ''}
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
  const instant = tab === 'featureFlagsSetting';
  return (
    <form className="cfg-form" onSubmit={(e) => { e.preventDefault(); if (dirty) persist(); }}>
      <fieldset disabled={busy}>
        {tab === 'generalSetting' && <>
          {group(zh ? '站点与客服' : 'Brand & support', <>
            {input('siteName', zh ? '站点名称' : 'Site name')}
            {input('contactEmail', copy.supportEmail, { type: 'email' })}
            {input('siteLogo', zh ? '站点标志链接' : 'Logo URL', { ...website, placeholder: 'https://…' })}
            {input('footerCopyright', zh ? '页脚版权信息' : 'Footer copyright')}
          </>)}
          {group(zh ? '观看规则' : 'Viewing rules', <>
            {input('freeEpisodesForNonVip', copy.freeEpisodesForNonVip, { type: 'number', required: true, min: 0, max: 100000 })}
            {input('durationOfShorts', copy.durationOfShorts, { type: 'number', required: true, min: 1, max: 86400 })}
          </>)}
          <section className="cfg-group reward-line">
            <div><h2>{zh ? '奖励管理' : 'Rewards'}</h2>
              <p>{zh ? '配置七天签到、注册与邀请奖励、广告任务和重置时区。' : 'Configure check-ins, registration, referrals, ads and the reset time zone.'}</p>
            </div>
            <Link className="reward-action" href="/reward" onClick={(e) => {
              if (dirty && !window.confirm(zh ? '放弃未保存的更改？' : 'Discard unsaved changes?')) e.preventDefault();
            }}>{zh ? '管理奖励' : 'Manage rewards'}</Link>
          </section>
          {group(zh ? '协议与政策' : 'Policies', <>
            {input('privacyPolicyLink', copy.privacyPolicyLink, website)}
            {input('termsOfUsePolicyLink', copy.termsAndCondition, website)}
          </>)}
          {group(zh ? '通知与邮件' : 'Notifications & email', <>
            {input('privateKey', 'Firebase · ' + copy.privateKeyJson)}
            {input('resendApiKey', 'Resend API Key')}
          </>, zh ? '仅显示配置状态。留空不会替换已有密钥。' : 'Only the status is shown. Blank fields keep existing secrets.')}
        </>}
        {tab === 'storageSetting' && <>
          {group(zh ? '文件存储位置' : 'File storage', <div className="cfg-options">
            {STORAGE.map((key, i) => <label key={key}>
              <input type="radio" name="storage" checked={!!driver?.[key]}
                onChange={() => change('storage', Object.fromEntries(STORAGE.map((k) => [k, k === key])))} />
              {[zh ? '本地' : 'Local', 'AWS S3', 'DigitalOcean'][i]}
            </label>)}
          </div>, zh ? '切换存储方式不会迁移已有文件。' : 'Changing the storage provider does not migrate existing files.')}
          {['aws', 'do'].map((prefix) => group(prefix === 'aws' ? copy.awsSetting : copy.digitalOceanSetting,
            ['endpoint', 'hostName', 'bucketName', 'region', 'accessKey', 'secretKey'].map((name) => {
              const key = name === 'hostName' ? 'Hostname' : name[0].toUpperCase() + name.slice(1);
              return input(prefix + key, copy[name], { ...(copy[prefix + key + 'Example'] ? { placeholder: copy[prefix + key + 'Example'] } : {}) });
            })))}
        </>}
        {tab === 'subtitleSetting' && <>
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
          </div>, copy.subtitleSwitchTip)}
        </>}
        {tab === 'paymentSetting' && <>
          {group(copy.providerStatus, (setting.paymentProviders || []).map((provider) =>
            <ProviderStatus key={provider.name} t={t} provider={provider} />), copy.providerSummaryHint)}
          {group(copy.stripeSetting, <>{toggle('stripeSwitch', copy.stripeSwitchDesc)}{input('stripePublishableKey')}{input('stripeSecretKey')}</>)}
          {group(copy.razorPaySetting, <>{toggle('razorPaySwitch', copy.razorPaySwitchDesc)}{input('razorPayId')}{input('razorSecretKey')}</>)}
          {group(copy.flutterwaveSetting, <>{toggle('flutterWaveSwitch', copy.flutterWaveSwitchDesc)}{input('flutterWaveId')}</>)}
          {group(copy.googlePlaySetting, toggle('googlePlaySwitch', copy.googlePlaySwitchDesc))}
        </>}
        {tab === 'adsSetting' && ['android', 'ios'].map((platform) =>
          group(copy[platform], ['Reward', 'Native'].map((suffix) => {
            const key = platform + 'Google' + suffix;
            return input(key, copy[key], { platform, slot: suffix.toLowerCase(), maxLength: 200 });
          })))}
        {instant && group(copy.featureFlagsSetting, FEATURE_FLAG_ITEMS.map(({ key, labelKey }) =>
          toggle('featureFlags.' + key, copy[labelKey])), copy.featureFlagsHint)}
      </fieldset>
      <div className="cfg-actions" data-active={dirty || busy || !!result}>
        <span role={result?.error ? 'alert' : 'status'}>
          {busy ? (zh ? '提交中…' : 'Saving…') : result?.message ?? (dirty
            ? (zh ? '有未保存的更改' : 'Unsaved changes')
            : instant || ['paymentSetting', 'subtitleSetting'].includes(tab)
              ? (zh ? '开关确认后立即生效' : 'Switches apply on confirmation')
              : (zh ? '暂无更改' : 'No changes'))}
        </span>
        {!instant && <>
          <button type="button" disabled={!dirty || busy} onClick={() => { setDraft({}); setResult(null); }}>{zh ? '撤销' : 'Reset'}</button>
          <button className="ops-primary" disabled={!dirty || busy} type="submit">{zh ? '保存更改' : 'Save changes'}</button>
        </>}
      </div>
    </form>
  );
}

function ReportReasonTab({ t, reasons, loadReasons }) {
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState({ title: '' });
  const [errors, setErrors] = useState({});

  const openModal = (row) => {
    setForm(row ? { title: row.title || '' } : { title: '' });
    setErrors({});
    setModal({ mode: row ? 'edit' : 'add', row });
  };

  const submit = () => {
    if (!form.title) {
      setErrors({ title: t.setting.titleRequired });
      return;
    }
    const req =
      modal.mode === 'edit'
        ? api.put('/api/admin/reportReason/update', {
            data: { title: form.title },
            reportReasonId: modal.row._id,
          })
        : api.post('/api/admin/reportReason/store', { title: form.title });
    req
      .then((res) => {
        if (res.status) {
          setModal(null);
          loadReasons();
        }
      })
      .catch((err) => toast.error(err.message));
  };

  const remove = (row) => {
    if (!window.confirm(t.common.areYouSure)) return;
    api
      .del(`/api/admin/reportReason/delete?reportReasonId=${row._id}`)
      .then((res) => {
        if (res.status) loadReasons();
      })
      .catch((err) => toast.error(err.message));
  };

  const columns = [
    { Header: t.common.no, Cell: ({ index }) => <span>{index + 1}</span> },
    {
      Header: t.setting.title,
      Cell: ({ row }) => <span className="text-capitalize">{row.title}</span>,
    },
    {
      Header: t.common.action,
      Cell: ({ row }) => (
        <div className="action-button">
          <Button
            label={t.common.edit + ' · ' + (row.name || row.title || row.productKey || row.code || row._id)}
            btnIcon={<TablerIcon name="pencil" size={18} className="text-secondary" />}
            onClick={() => openModal(row)}
          />
          <Button
            label={t.common.delete + ' · ' + (row.name || row.title || row.productKey || row.code || row._id)}
            btnIcon={<TablerIcon name="trash" size={18} className="text-secondary" />}
            onClick={() => remove(row)}
          />
        </div>
      ),
    },
  ];

  return (
    <>
      <div className="user-table real-user mb-3">
        <div className="user-table-top">
          <div style={{ width: '100%' }}>
            <h5
              style={{
                fontWeight: '500',
                fontSize: '20px',
                marginTop: '5px',
                marginBottom: '4px',
              }}
            >
              {t.setting.reportReason}
            </h5>
          </div>
          <div className="col-6 d-flex justify-content-end">
            <div className="ms-auto">
              <div className="new-fake-btn d-flex ">
                <Button
                  btnIcon={<TablerIcon name="plus" size={20} className="" />}
                  btnName={t.setting.new}
                  onClick={() => openModal(null)}
                />
              </div>
            </div>
          </div>
        </div>
        <Table
          columns={columns}
          rows={reasons}
          rowKey="_id"
          colSpan={3}
          emptyText={t.common.noDataFound}
        />
      </div>

      <Modal
        open={!!modal}
        onClose={() => setModal(null)}
        title={modal?.mode === 'edit' ? t.setting.editReason : t.setting.addReason}
        footer={
          <div className="m-3 d-flex justify-content-end">
            <Button btnName={t.common.close} newClass="close-model-btn" onClick={() => setModal(null)} />
            <Button
              btnName={modal?.mode === 'edit' ? t.setting.update : t.common.submit}
              type="button"
              newClass="submit-btn"
              style={{ borderRadius: '0.5rem', width: '88px', marginLeft: '10px' }}
              onClick={submit}
            />
          </div>
        }
      >
        <form>
          <div className="row sound-add-box" style={{ overflowX: 'hidden' }}>
            <div className="col-12 mt-2">
              <Input
                label={t.setting.title}
                name="Title"
                placeholder={t.setting.enterTitle}
                value={form.title}
                type="text"
                errorMessage={errors.title}
                onChange={(e) => {
                  setForm({ ...form, title: e.target.value });
                  setErrors({ ...errors, title: '' });
                }}
              />
            </div>
          </div>
        </form>
      </Modal>
    </>
  );
}

// ===================== 货币 =====================
function CurrencyTab({ t, lang, currencies, loadCurrencies }) {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState({ name: '', symbol: '', currencyCode: '', countryCode: '' });
  const [errors, setErrors] = useState({});

  const openModal = (row) => {
    setForm(
      row
        ? {
            name: row.name || '',
            symbol: row.symbol || '',
            currencyCode: row.currencyCode || '',
            countryCode: row.countryCode || '',
          }
        : { name: '', symbol: '', currencyCode: '', countryCode: '' }
    );
    setErrors({});
    setModal({ mode: row ? 'edit' : 'add', row });
  };

  const submit = () => {
    const e = {};
    if (!form.name) e.name = t.currency.nameRequired;
    if (!form.symbol) e.symbol = t.currency.symbolRequired;
    if (!form.currencyCode) e.currencyCode = t.currency.currencyCodeRequired;
    if (!form.countryCode) e.countryCode = t.currency.countryCodeRequired;
    setErrors(e);
    if (Object.keys(e).length) return;
    const body = { ...form, currencyId: modal.row?._id };
    const req =
      modal.mode === 'edit'
        ? api.put('/api/admin/currency/update', body)
        : api.post('/api/admin/currency/create', form);
    req
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          setModal(null);
          loadCurrencies();
        } else toast.error(res.message);
      })
      .catch((err) => toast.error(err.message));
  };

  const remove = (row) => {
    if (!window.confirm(t.common.areYouSure)) return;
    api
      .del(`/api/admin/currency/delete?currencyId=${row._id}`)
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          loadCurrencies();
        } else toast.error(res.message);
      })
      .catch(() => toast.error(t.setting.failedToDeleteReward));
  };

  const setDefault = (row) => {
    if (row.isDefault) return;
    api
      .put(`/api/admin/currency/setdefault?currencyId=${row._id}`)
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          setTimeout(() => loadCurrencies(), 1000);
        } else toast.error(res.message);
      })
      .catch((err) => toast.error(err.message));
  };

  // 原版为 server 分页（API 返回全量，前端切片）
  const rows = currencies.slice((page - 1) * size, page * size);

  const columns = [
    { Header: t.common.no, Cell: ({ index }) => <span>{index + 1}</span> },
    {
      Header: t.setting.name,
      Cell: ({ row }) => <span className="text-capitalize">{row.name}</span>,
    },
    {
      Header: t.setting.symbol,
      Cell: ({ row }) => <span className="text-capitalize">{row.symbol}</span>,
    },
    {
      Header: t.setting.currencyCode,
      Cell: ({ row }) => <span className="text-capitalize">{row.currencyCode}</span>,
    },
    {
      Header: t.setting.countryCode,
      Cell: ({ row }) => <span className="text-capitalize">{row.countryCode}</span>,
    },
    {
      Header: t.setting.default,
      Cell: ({ row }) => (
        <Switch label={t.setting.default + ' · ' + row.currencyCode} value={row.isDefault} onChange={() => setDefault(row)} disabled={row.isDefault} />
      ),
    },
    {
      Header: t.setting.createdDate,
      Cell: ({ row }) => (
        <span className="text-capitalize">{fmtLongDate(row.createdAt)}</span>
      ),
    },
    {
      Header: t.common.action,
      Cell: ({ row }) => (
        <div className="action-button">
          <Button
            label={t.common.edit + ' · ' + (row.name || row.title || row.productKey || row.code || row._id)}
            btnIcon={<TablerIcon name="pencil" size={18} className="text-secondary" />}
            onClick={() => openModal(row)}
          />
          <Button
            label={t.common.delete + ' · ' + (row.name || row.title || row.productKey || row.code || row._id)}
            btnIcon={<TablerIcon name="trash" size={18} className="text-secondary" />}
            onClick={() => remove(row)}
          />
        </div>
      ),
    },
  ];

  return (
    <>
      <div className="user-table real-user mb-3">
        <div className="user-table-top">
          <div style={{ width: '100%' }}>
            <h5
              style={{
                fontWeight: '500',
                fontSize: '20px',
                marginTop: '5px',
                marginBottom: '4px',
              }}
            >
              {t.setting.currency}
            </h5>
          </div>
          <div className="col-6 d-flex justify-content-end">
            <div className="ms-auto ">
              <div className="new-fake-btn d-flex ">
                <Button
                  btnIcon={<TablerIcon name="plus" size={20} className="" />}
                  btnName={t.setting.new}
                  onClick={() => openModal(null)}
                />
              </div>
            </div>
          </div>
        </div>
        <Table
          columns={columns}
          rows={rows}
          rowKey="_id"
          colSpan={8}
          emptyText={t.common.noDataFound}
        />
        <Pagination
          type="server"
          total={currencies.length}
          rowsPerPage={size}
          activePage={page}
          onPageChange={setPage}
          onRowsPerPageChange={(n) => {
            setSize(n);
            setPage(1);
          }}
          lang={lang}
        />
      </div>

      <Modal
        open={!!modal}
        onClose={() => setModal(null)}
        title={modal?.mode === 'edit' ? t.currency.editCurrency : t.currency.addCurrency}
        footer={
          <div className="m-3 d-flex justify-content-end">
            <Button btnName={t.common.close} newClass="close-model-btn" onClick={() => setModal(null)} />
            <Button
              btnName={t.common.submit}
              type="button"
              newClass="submit-btn"
              style={{ borderRadius: '0.5rem', width: '80px', marginLeft: '10px' }}
              onClick={submit}
            />
          </div>
        }
      >
        <form>
          <div className="row sound-add-box" style={{ overflowX: 'hidden' }}>
            <Input
              type="text"
              label={t.currency.name}
              name="name"
              value={form.name}
              errorMessage={errors.name}
              onChange={(e) => {
                setForm({ ...form, name: e.target.value });
                setErrors({ ...errors, name: '' });
              }}
            />
            <Input
              label={t.currency.symbol}
              name="symbol"
              value={form.symbol}
              errorMessage={errors.symbol}
              onChange={(e) => {
                setForm({ ...form, symbol: e.target.value });
                setErrors({ ...errors, symbol: '' });
              }}
            />
            <Input
              label={t.currency.currencyCode}
              name="currencyCode"
              value={form.currencyCode}
              errorMessage={errors.currencyCode}
              onChange={(e) => {
                setForm({ ...form, currencyCode: e.target.value });
                setErrors({ ...errors, currencyCode: '' });
              }}
            />
            <Input
              label={t.currency.countryCode}
              name="countryCode"
              value={form.countryCode}
              errorMessage={errors.countryCode}
              onChange={(e) => {
                setForm({ ...form, countryCode: e.target.value });
                setErrors({ ...errors, countryCode: '' });
              }}
            />
          </div>
        </form>
      </Modal>
    </>
  );
}


export default function Setting() {
  const [lang, setLang] = useLang('zh');
  const zh = lang === 'zh';
  const t = i18n[lang];
  const [tab, setTab] = useState('generalSetting');
  const [setting, setSetting] = useState(null);
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [rows, setRows] = useState(null);
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision((n) => n + 1);
  const list = tab === 'reportReason' || tab === 'currency';
  const dirty = Object.keys(draft).length > 0;
  const label = (key) => key === 'featureFlagsSetting' ? (zh ? '功能开关' : 'Features') : t.setting[key];
  const discard = () => !dirty || window.confirm(zh ? '放弃未保存的更改？' : 'Discard unsaved changes?');
  function select(key) {
    if (key === tab || busy || !discard()) return;
    setDraft({});
    setTab(key);
    setFailed(false);
    setRows(null);
    setSetting(null);
    localStorage.setItem(STORAGE_KEY, key);
  }
  useEffect(() => {
    const previous = localStorage.getItem(STORAGE_KEY);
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
        const res = await api.get(tab === 'currency' ? '/api/admin/currency/fetchCurrency' : '/api/admin/reportReason/get');
        if (!res.status) throw new Error();
        if (active) setRows(res.data || []);
      } else {
        const data = await readSettings();
        if (active) setSetting(data);
      }
    }
    load().catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [tab, revision, list]);

  const title = zh ? '站点设置' : 'Site settings';
  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <header className="ops-heading">
        <h1>{title}</h1>
        <Link href="/credentials" onClick={(e) => { if (busy || !discard()) e.preventDefault(); }}>
          <i className="bi bi-shield-lock" aria-hidden="true" /> {zh ? '凭据中心' : 'Credentials'}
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
        {zh ? '无法读取设置，请检查访问权限和网络。' : 'Could not load settings. Check your access and connection.'}
        <button onClick={reload}>{zh ? '重试' : 'Retry'}</button>
      </div> : !(list ? rows : setting) ? <div className="ops-feedback" role="status">{zh ? '读取设置中…' : 'Loading…'}</div>
        : tab === 'reportReason' ? <ReportReasonTab t={t} reasons={rows} loadReasons={reload} />
        : tab === 'currency' ? <CurrencyTab t={t} lang={lang} currencies={rows} loadCurrencies={reload} />
        : <SettingsForm key={tab} {...{ t, lang, tab, setting, setSetting, draft, setDraft, busy, setBusy }} />}
    </Layout>
  );
}
