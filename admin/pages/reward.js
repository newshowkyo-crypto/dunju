import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import Layout from '../components/Layout';
import Modal from '../components/Modal';
import TablerIcon from '../components/TablerIcon';
import { api } from '../lib/api';
import { i18n, uiText, operatorLocale } from '../lib/i18n';
import useLang from '../lib/useLang';

const days = [1, 2, 3, 4, 5, 6, 7];
const resources = {
  daily: '/api/admin/dailyReward/getDailyReward',
  ads: '/api/admin/adReward/getAdReward',
  settings: '/api/admin/setting/fetchSettingByAdmin',
};

export default function Reward() {
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const tr = (cn, en) => uiText(lang, cn, en);
  const router = useRouter();
  const tabs = {
    daily: tr('每日签到', 'Daily check-in'),
    accounts: tr('注册与邀请', 'Registration & referrals'),
    ads: tr('广告奖励', 'Ad rewards'),
  };
  const tab = Object.hasOwn(tabs, router.query.tab) ? router.query.tab : 'daily';
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [editor, setEditor] = useState(null);
  const [formError, setFormError] = useState('');
  const requests = useRef(0);
  const dirty = Object.keys(draft).length > 0;

  const read = useCallback(async () => {
    const seq = ++requests.current;
    const rows = await Promise.all(Object.values(resources).map((url) => api.get(url)));
    if (seq !== requests.current) return;
    if (rows.some((row) => !row?.status) || !rows[2].data?._id) throw new Error();
    const fresh = { daily: rows[0].data || [], ads: rows[1].data || [], settings: rows[2].data };
    setData(fresh);
    setFailed(false);
    return fresh;
  }, []);

  useEffect(() => {
    read().catch(() => setFailed(true));
    return () => { requests.current += 1; };
  }, [read]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  useEffect(() => {
    setDraft({});
    setFeedback(null);
    setEditor(null);
  }, [tab]);

  const settings = data?.settings || {};
  const daily = data?.daily || [];
  const ads = data?.ads || [];
  const value = (key) => draft[key] ?? settings[key] ?? '';
  const change = (key, v) => {
    setFeedback(null);
    setDraft((prev) => {
      const next = { ...prev, [key]: v };
      if (v === settings[key]) delete next[key];
      return next;
    });
  };
  const num = (n) => Number(n || 0).toLocaleString(operatorLocale(lang));
  const dayLabel = (day) => tr('第 {n} 天', 'Day {n}').replace('{n}', day);
  const edit = (kind, row, remove = false) => {
    setFormError('');
    setEditor({ kind, row, remove });
  };
  const current = editor?.row;
  const isDay = editor?.kind === 'daily';
  const dailyTotal = daily.reduce((n, item) => n + item.dailyRewardCoin, 0);
  const zone = value('dailyRewardTimezone') || 'UTC';
  const missing = days.filter((day) => !daily.some((item) => item.day === day));

  async function save(e) {
    e.preventDefault();
    if (busy || !data) return;
    const form = new FormData(e.currentTarget);
    let write;
    let verify;
    const invalid = tr('请检查填写内容，修正后再保存。', 'Check the values and try again.');
    if (!editor) {
      if (!dirty) return;
      if (draft.dailyRewardTimezone !== undefined) {
        try { new Intl.DateTimeFormat('en', { timeZone: draft.dailyRewardTimezone }).format(); }
        catch { setFeedback({ error: true, message: tr('请输入有效时区，例如 Asia/Shanghai。', 'Enter a valid time zone such as Asia/Shanghai.') }); return; }
      }
      if ((draft.adRewardSwitch || draft.adUnlockSwitch) &&
        !window.confirm(tr('开启前请核实广告平台接入和奖励凭证。确定启用？', 'Verify ad integration and reward validation before enabling. Continue?'))) return;
      write = () => api.put('/api/admin/setting/updateSetting?settingId=' + settings._id, draft);
      verify = (fresh) => Object.entries(draft).every(([key, v]) => fresh.settings[key] === v);
    } else {
      const id = current._id;
      const root = isDay ? '/api/admin/dailyReward/' : '/api/admin/adReward/';
      const type = isDay ? 'DailyReward' : 'AdReward';
      const idKey = isDay ? 'dailyRewardCoinId' : 'adRewardId';
      if (editor.remove) {
        write = () => api.del(root + 'delete' + type + '?' + idKey + '=' + id);
        verify = (fresh) => fresh[editor.kind].every((item) => item._id !== id);
      } else {
        const fields = isDay ? { dailyRewardCoin: Number(form.get('dailyRewardCoin')) } : {
          adLabel: String(form.get('adLabel')).trim(),
          adDisplayInterval: Number(form.get('adDisplayInterval')),
          coinEarnedFromAd: Number(form.get('coinEarnedFromAd')),
        };
        if (!isDay && (!fields.adLabel || ads.some((ad) => ad._id !== id && ad.adLabel === fields.adLabel))) {
          setFormError(tr('请使用不重复的广告标签。', 'Use a unique ad label.')); return;
        }
        if (isDay && !id) fields.day = current.day;
        write = () => id ? api.put(root + 'update' + type, { ...fields, [idKey]: id })
          : api.post(root + 'store' + type, fields);
        verify = (fresh) => fresh[editor.kind].some((row) =>
          (!id || row._id === id) && Object.entries(fields).every(([key, v]) => row[key] === v));
      }
    }
    setBusy(true);
    setFeedback(null);
    setFormError('');
    let written = false;
    try {
      const result = await write();
      if (!result?.status) {
        const message = result?.message === 'Reward day already exists'
          ? tr('这一天已配置，请重新读取后编辑。', 'This day is configured. Refresh and edit the existing rule.') : invalid;
        if (editor) setFormError(message);
        else setFeedback({ error: true, message });
        return;
      }
      written = true;
      const fresh = await read();
      if (!fresh || !verify(fresh)) throw new Error();
      if (editor) setEditor(null);
      else setDraft({});
      setFeedback({ message: tr('已保存并核对生效值', 'Saved and verified') });
    } catch {
      const message = written ? tr('已提交，回读失败。请重新读取后核对。', 'Submitted. Reload to verify the result.')
        : tr('未收到确认，请重新读取后核对。', 'No confirmation. Reload before trying again.');
      setEditor(null);
      setFeedback({ error: true, message });
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const field = (key, label, min = 0, max = 10000000) => (
    <label className="cfg-input">
      <span>{label}</span>
      <input required type="number" min={min} max={max} step="1" name={key} value={value(key)}
        onChange={(e) => change(key, e.target.value === '' ? '' : e.target.valueAsNumber)} />
    </label>
  );
  const toggle = (key, label) => (
    <label className="cfg-toggle">
      <span>{label}</span>
      <input type="checkbox" role="switch" checked={!!value(key)} name={key} onChange={(e) => change(key, e.target.checked)} />
    </label>
  );
  const action = (label, onClick, danger = false) => (
    <button type="button" disabled={busy} className={danger ? 'reward-danger' : 'reward-action'} onClick={onClick}>{label}</button>
  );
  const editText = tr('编辑', 'Edit');
  const deleteText = tr('删除', 'Delete');
  const addText = tr('新增', 'Add');
  const editing = current?._id ? editText : addText;
  const cancel = tr('取消', 'Cancel');
  const submit = tr('保存', 'Save');
  const coins = tr('金币', 'coins');

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="reward-admin">
        <div className="ops-heading">
          <h1>{tr('奖励管理', 'Rewards')}</h1>
          <Link href="/setting" onClick={(e) => {
            if (busy || (dirty && !window.confirm(tr('放弃未保存的修改？', 'Discard unsaved changes?')))) e.preventDefault();
          }}>{tr('系统设置', 'Settings')}</Link>
        </div>
        <nav className="reward-nav" aria-label={tr('奖励类型', 'Reward type')}>
          {Object.entries(tabs).map(([key, title]) => (
            <button type="button" key={key} aria-current={key === tab ? 'page' : undefined} disabled={busy}
              onClick={() => {
                if (key === tab) return;
                if (dirty && !window.confirm(tr('放弃未保存的修改？', 'Discard unsaved changes?'))) return;
                setDraft({});
                setFeedback(null);
                router.push({ pathname: '/reward', query: { tab: key } }, undefined, { shallow: true });
              }}>{title}</button>
          ))}
        </nav>
        {failed && <div className="ops-feedback" role="alert">
          {feedback?.message || tr('奖励配置加载失败', 'Could not load reward settings')}
          <button type="button" onClick={() => read().then(() => { setDraft({}); setFeedback(null); }).catch(() => setFailed(true))}>
            {tr('重新读取', 'Reload')}
          </button>
        </div>}
        {!data && !failed && <p role="status">{tr('加载中…', 'Loading…')}</p>}
        {data && <form className="cfg-form" onSubmit={save}>
          <fieldset disabled={busy || failed}>
            {tab === 'daily' && <>
              <section className="cfg-group">
                <div className="reward-line">
                  <h2>{tr('七天签到周期', 'Seven-day check-in')}</h2>
                  <strong>{num(dailyTotal)} {coins}</strong>
                </div>
                <p>{tr('连续签到满七天后从第 1 天重新开始。中断后也从第 1 天计算。', 'The sequence starts over after day seven or after a missed day.')}</p>
                <div className="reward-week">
                  {days.map((day) => {
                    const row = daily.find((item) => item.day === day);
                    return <button key={day} type="button" data-ready={!!row} onClick={() => edit('daily', row || { day })}>
                      <span>{dayLabel(day)}</span>
                      {row ? <><strong>{num(row.dailyRewardCoin)}</strong><span>{coins}</span></> :
                        <><TablerIcon name="plus" size={21} /><span>{tr('待配置', 'Set up')}</span></>}
                    </button>;
                  })}
                </div>
                {missing.length > 0 && <p className="reward-note">{tr('缺少第 {days} 天规则。缺少规则的当天无法签到。', 'Missing days {days}. Check-in stops on an unconfigured day.').replace('{days}', missing.join(uiText(lang, '、', ', ')))}</p>}
              </section>
              <section className="cfg-group">
                <h2>{tr('每日重置', 'Daily reset')}</h2>
                <p>{tr('签到与广告次数使用同一时区，每日零点重置。', 'Check-ins and ad limits reset together at midnight in this time zone.')}</p>
                <div className="cfg-fields">
                  <label className="cfg-input">
                    <span>{tr('运营时区', 'Time zone')}</span>
                    <input required name="dailyRewardTimezone" maxLength={64} list="reward-zones" value={value('dailyRewardTimezone')}
                      onChange={(e) => change('dailyRewardTimezone', e.target.value)} />
                    <datalist id="reward-zones">
                      {['UTC','Asia/Shanghai','Asia/Bangkok','America/New_York','America/Los_Angeles','Europe/London'].map((tz) => <option key={tz} value={tz} />)}
                    </datalist>
                  </label>
                </div>
              </section>
            </>}
            {tab === 'accounts' && <>
              <section className="cfg-group">
                <h2>{tr('注册奖励', 'Welcome reward')}</h2>
                <p>{tr('仅新账号注册成功时发放一次。', 'Granted once to a newly registered user.')}</p>
                <div className="cfg-fields">
                  {toggle('loginRewardSwitch', tr('启用注册奖励', 'Enable welcome reward'))}
                  {field('loginRewardCoins', tr('每个新账号获得金币', 'Coins per new account'))}
                </div>
              </section>
              <section className="cfg-group">
                <h2>{tr('邀请奖励', 'Referral reward')}</h2>
                <p>{tr('好友提交有效邀请码后双方各得一次奖励。', 'Each account earns the reward when a friend confirms a valid code.')}</p>
                <div className="cfg-fields">
                  {toggle('referralRewardSwitch', tr('启用邀请奖励', 'Enable referrals'))}
                  {field('referralRewardCoins', tr('每人获得金币', 'Coins per person'))}
                </div>
                <p className="reward-note">{tr('每次有效邀请合计发放 ', 'Total per referral · ')}
                  {num(value('referralRewardSwitch') ? 2 * value('referralRewardCoins') : 0)} {coins}</p>
              </section>
            </>}
            {tab === 'ads' && <>
              <section className="cfg-group">
                <h2>{tr('广告开关与限额', 'Ad availability and limits')}</h2>
                <p>{tr('启用前需核实广告平台和奖励凭证。每日零点重置，时区为 ', 'Check integration and reward validation before enabling. Midnight reset in ')}{zone}</p>
                <div className="cfg-fields">
                  {toggle('adRewardSwitch', tr('观看广告获得金币', 'Reward ads with coins'))}
                  {toggle('adUnlockSwitch', tr('观看广告解锁剧集', 'Unlock episodes with ads'))}
                  {field('maxAdPerDay', tr('每天每人领取上限', 'Daily limit per account'), 1, 100)}
                </div>
              </section>
              <section className="cfg-group">
                <div className="reward-line">
                  <h2>{tr('广告任务', 'Ad tasks')} · {ads.length}</h2>
                  {action(addText, () => edit('ads', {}))}
                </div>
                {!ads.length && <p>{tr('暂无广告任务', 'No ad tasks yet')}</p>}
                {ads.map((ad) => <div className="reward-line reward-ad" key={ad._id}>
                  <div><strong>{ad.adLabel}</strong>
                    <p>{tr('展示间隔 ', 'Interval ')}{ad.adDisplayInterval} s · {num(ad.coinEarnedFromAd)} {coins}</p>
                  </div>
                  <div>{action(editText, () => edit('ads', ad))}{action(deleteText, () => edit('ads', ad, true), true)}</div>
                </div>)}
              </section>
            </>}
          </fieldset>
          <div className="cfg-actions" data-active={dirty || busy || !!feedback}>
            <span role={feedback?.error ? 'alert' : 'status'}>
              {busy ? tr('提交中…', 'Saving…') : feedback?.message || (dirty ? tr('有未保存的更改', 'Unsaved changes') : '')}
            </span>
            <button type="button" disabled={!dirty || busy} onClick={() => { setDraft({}); setFeedback(null); }}>{tr('撤销修改', 'Discard')}</button>
            <button className="ops-primary" disabled={!dirty || busy || failed}>{tr('保存设置', 'Save settings')}</button>
          </div>
        </form>}
        <Modal open={!!editor} onClose={() => !busy && setEditor(null)} width={460}
          title={(editor?.remove ? deleteText : editing) + ' · ' + (isDay ? dayLabel(current.day) : tr('广告任务', 'Ad task'))}>
          {editor && <form key={editor.kind + (current._id || current.day || '')} onSubmit={save} className="reward-editor">
            {editor.remove ? <p>{isDay ? tr('删除后，这一天将无法签到。确认删除？', 'Check-in will be unavailable on this day. Delete the rule?')
              : tr('确定删除广告任务？', 'Delete this ad task?')} {current.adLabel}</p> : isDay ? (
              <label>{tr('签到金币', 'Check-in coins')}
                <input required autoFocus type="number" min="0" step="1" name="dailyRewardCoin" defaultValue={current.dailyRewardCoin} />
              </label>
            ) : <>
              <label>{tr('广告标签', 'Ad label')}<input required autoFocus name="adLabel" maxLength={100} defaultValue={current.adLabel} /></label>
              <label>{tr('展示间隔（秒）', 'Interval in seconds')}<input required type="number" min="0" step="1" name="adDisplayInterval" defaultValue={current.adDisplayInterval} /></label>
              <label>{tr('奖励金币', 'Reward coins')}<input required min="1" type="number" step="1" name="coinEarnedFromAd" defaultValue={current.coinEarnedFromAd} /></label>
            </>}
            {formError && <p role="alert">{formError}</p>}
            <div className="reward-line">
              {isDay && current._id && !editor.remove && action(deleteText, () => edit('daily', current, true), true)}
              <button type="button" disabled={busy} onClick={() => setEditor(null)}>{cancel}</button>
              <button type="submit" disabled={busy} className={editor.remove ? 'reward-delete' : 'reward-submit'}>
                {editor.remove ? deleteText : submit}
              </button>
            </div>
          </form>}
        </Modal>
      </div>
    </Layout>
  );
}
