import { useEffect, useState } from 'react';
import Layout from '../components/Layout';
import MultiButton from '../components/MultiButton';
import Table from '../components/Table';
import Pagination from '../components/Pagination';
import Modal from '../components/Modal';
import Input from '../components/Input';
import Button from '../components/Button';
import TablerIcon from '../components/TablerIcon';
import { toast } from '../components/Toast';
import { api } from '../lib/api';
import { i18n } from '../lib/i18n';
import useLang from '../lib/useLang';

// 日期显示 DD/MM/YYYY，空值 -
const fmtDate = (d) => {
  if (!d) return '-';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '-';
  return dt.toLocaleDateString('en-GB');
};

// 原版 multiButton 三个 tab：广告金币奖励 / 每日金币奖励 / 登录奖励
const TABS = ['adsCoinReward', 'dailyCoinReward', 'loginReward'];
const DAYS = ['1', '2', '3', '4', '5', '6', '7'];

// 原版天数选择器（selector-custom > label + select.form-select）
function DaySelector({ id, label, placeholder, value, onChange, disabled, errorMessage }) {
  return (
    <div className="selector-custom">
      <label htmlFor={id} className="label-selector-custom m-0">
        {label}
      </label>
      <div style={{ minWidth: 120 }} className="form-group">
        <div className="form-outline w-100">
          <select
            id="formControlLg"
            className="form-select py-2 text-capitalize"
            value={value || ''}
            onChange={onChange}
            style={{ borderRadius: '5px', maxHeight: '200px' }}
            disabled={disabled}
          >
            <option value="" disabled>
              {placeholder}
            </option>
            {DAYS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>
      </div>
      {errorMessage && <p className="errorMessage">{errorMessage}</p>}
    </div>
  );
}

export default function Reward() {
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [tabKey, setTabKey] = useState('adsCoinReward');
  const labels = TABS.map((k) => t.reward[k]);
  const tabLabel = t.reward[tabKey];

  const [setting, setSetting] = useState(null);
  const [adRewards, setAdRewards] = useState([]);
  const [dailyRewards, setDailyRewards] = useState([]);

  // 广告金币奖励 tab
  const [maxAdPerDay, setMaxAdPerDay] = useState('');
  const [maxAdPerDayError, setMaxAdPerDayError] = useState('');
  const [adPage, setAdPage] = useState(1);
  const [adSize, setAdSize] = useState(20);
  const [adModal, setAdModal] = useState(null);
  const [adForm, setAdForm] = useState({ adLabel: '', adDisplayInterval: '', coinEarnedFromAd: '' });
  const [adErrors, setAdErrors] = useState({});

  // 每日金币奖励 tab
  const [dailyPage, setDailyPage] = useState(1);
  const [dailySize, setDailySize] = useState(20);
  const [dailyModal, setDailyModal] = useState(null);
  const [dailyForm, setDailyForm] = useState({ day: '', dailyRewardCoin: '' });
  const [dailyErrors, setDailyErrors] = useState({});

  // 登录奖励 tab
  const [loginRewardCoins, setLoginRewardCoins] = useState('');
  const [loginError, setLoginError] = useState('');

  const loadSetting = () => {
    api.get('/api/admin/setting/fetchSettingByAdmin').then((res) => {
      if (res.status && res.data) {
        setSetting(res.data);
        setMaxAdPerDay(res.data.maxAdPerDay != null ? String(res.data.maxAdPerDay) : '');
        setLoginRewardCoins(res.data.loginRewardCoins != null ? String(res.data.loginRewardCoins) : '');
      }
    });
  };

  const loadAdRewards = () => {
    api.get('/api/admin/adReward/getAdReward').then((res) => {
      if (res.status) setAdRewards(res.data || []);
    });
  };

  const loadDailyRewards = () => {
    api.get('/api/admin/dailyReward/getDailyReward').then((res) => {
      if (res.status) setDailyRewards(res.data || []);
    });
  };

  useEffect(() => {
    loadSetting();
    loadAdRewards();
    loadDailyRewards();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 广告金币奖励：提交「每日广告展示上限」
  const submitMaxAdPerDay = () => {
    if (maxAdPerDay === '') {
      setMaxAdPerDayError(t.reward.amountIsRequired);
      return;
    }
    const body = { maxAdPerDay: parseInt(maxAdPerDay, 10), settingId: setting?._id || '' };
    api
      .put(`/api/admin/setting/updateSetting?settingId=${setting?._id || ''}`, body)
      .then((res) => {
        if (res.status) toast.success(res.message);
        else toast.error(res.message);
      })
      .catch((err) => toast.error(err.message));
  };

  // 广告金币奖励：新增 / 编辑
  const openAdModal = (row) => {
    setAdForm(
      row
        ? {
            adLabel: row.adLabel || '',
            adDisplayInterval: row.adDisplayInterval != null ? String(row.adDisplayInterval) : '',
            coinEarnedFromAd: row.coinEarnedFromAd != null ? String(row.coinEarnedFromAd) : '',
          }
        : { adLabel: '', adDisplayInterval: '', coinEarnedFromAd: '' }
    );
    setAdErrors({});
    setAdModal({ mode: row ? 'edit' : 'add', row });
  };

  const submitAd = () => {
    const e = {};
    if (!adForm.adLabel) e.adLabel = t.reward.pleaseEnterLabel;
    if (!adForm.adDisplayInterval) e.adDisplayInterval = t.reward.pleaseEnterDisplayInterval;
    if (!adForm.coinEarnedFromAd) e.coinEarnedFromAd = t.reward.pleaseEnterCoin;
    setAdErrors(e);
    if (Object.keys(e).length) return;
    const body = {
      adLabel: adForm.adLabel,
      adDisplayInterval: Number(adForm.adDisplayInterval),
      coinEarnedFromAd: Number(adForm.coinEarnedFromAd),
    };
    const req =
      adModal.mode === 'edit'
        ? api.put('/api/admin/adReward/updateAdReward', { ...body, adRewardId: adModal.row._id })
        : api.post('/api/admin/adReward/storeAdReward', body);
    req
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          setAdModal(null);
          loadAdRewards();
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  const removeAd = (row) => {
    if (!window.confirm(t.common.areYouSure)) return;
    api
      .del(`/api/admin/adReward/deleteAdReward?adRewardId=${row._id}`)
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          loadAdRewards();
        } else {
          toast.error(res.message);
        }
      })
      .catch(() => toast.error(t.reward.failedToDeleteReward));
  };

  // 每日金币奖励：新增 / 编辑
  const openDailyModal = (row) => {
    setDailyForm(
      row
        ? {
            day: row.day != null ? String(row.day) : '',
            dailyRewardCoin: row.dailyRewardCoin != null ? String(row.dailyRewardCoin) : '',
          }
        : { day: '', dailyRewardCoin: '' }
    );
    setDailyErrors({});
    setDailyModal({ mode: row ? 'edit' : 'add', row });
  };

  const submitDaily = () => {
    const e = {};
    if (!dailyForm.day) e.day = t.reward.pleaseEnterDay;
    if (!dailyForm.dailyRewardCoin) e.dailyRewardCoin = t.reward.pleaseEnterDailyRewardCoin;
    setDailyErrors(e);
    if (Object.keys(e).length) return;
    const req =
      dailyModal.mode === 'edit'
        ? api.put('/api/admin/dailyReward/updateDailyReward', {
            dailyRewardCoin: Number(dailyForm.dailyRewardCoin),
            dailyRewardCoinId: dailyModal.row._id,
          })
        : api.post('/api/admin/dailyReward/storeDailyReward', {
            day: Number(dailyForm.day),
            dailyRewardCoin: Number(dailyForm.dailyRewardCoin),
          });
    req
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          setDailyModal(null);
          loadDailyRewards();
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  const removeDaily = (row) => {
    if (!window.confirm(t.common.areYouSure)) return;
    api
      .del(`/api/admin/dailyReward/deleteDailyReward?dailyRewardCoinId=${row._id}`)
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          loadDailyRewards();
        } else {
          toast.error(res.message);
        }
      })
      .catch(() => toast.error(t.reward.failedToDeleteReward));
  };

  // 登录奖励：提交
  const submitLoginReward = () => {
    if (loginRewardCoins === '') {
      setLoginError(t.reward.amountIsRequired);
      return;
    }
    const n = parseInt(loginRewardCoins, 10);
    if (isNaN(n) || n <= 0) {
      setLoginError(t.reward.amountInvalid);
      return;
    }
    const body = { loginRewardCoins: n, settingId: setting?._id || '' };
    api
      .put(`/api/admin/setting/updateSetting?settingId=${setting?._id || ''}`, body)
      .then((res) => {
        if (res.status) toast.success(res.message);
        else toast.error(res.message);
      })
      .catch((err) => toast.error(err.message));
  };

  const adRows = adRewards.slice((adPage - 1) * adSize, adPage * adSize);
  const dailyRows = dailyRewards.slice((dailyPage - 1) * dailySize, dailyPage * dailySize);

  const adColumns = [
    {
      Header: t.common.no,
      Cell: ({ index }) => <span>{(adPage - 1) * adSize + parseInt(index, 10) + 1}</span>,
    },
    {
      Header: t.reward.label,
      Cell: ({ row }) => (
        <div className="userProfile">
          <span>{row.adLabel}</span>
        </div>
      ),
    },
    {
      Header: t.reward.displayInterval,
      Cell: ({ row }) => (
        <div className="userProfile">
          <span>{row.adDisplayInterval}</span>
        </div>
      ),
    },
    {
      Header: t.reward.coinEarned,
      Cell: ({ row }) => (
        <div className="userProfile">
          <span>{row.coinEarnedFromAd}</span>
        </div>
      ),
    },
    {
      Header: t.common.action,
      Cell: ({ row }) => (
        <div className="action-button">
          <Button
            btnIcon={<TablerIcon name="pencil" size={18} className="text-secondary" />}
            onClick={() => openAdModal(row)}
          />
          <Button
            btnIcon={<TablerIcon name="trash" size={18} className="text-secondary" />}
            onClick={() => removeAd(row)}
          />
        </div>
      ),
    },
  ];

  const dailyColumns = [
    {
      Header: t.common.no,
      Cell: ({ index }) => <span>{(dailyPage - 1) * dailySize + parseInt(index, 10) + 1}</span>,
    },
    {
      Header: t.reward.dailyReward,
      Cell: ({ row }) => (
        <div className="userProfile">
          <span>{row.dailyRewardCoin}</span>
        </div>
      ),
    },
    {
      Header: t.reward.day,
      Cell: ({ row }) => (
        <div className="userProfile">
          <span>{row.day}</span>
        </div>
      ),
    },
    {
      Header: t.reward.createdAt,
      Cell: ({ row }) => (
        <div className="userProfile">
          <span>{fmtDate(row.createdAt)}</span>
        </div>
      ),
    },
    {
      Header: t.common.action,
      Cell: ({ row }) => (
        <div className="action-button">
          <Button
            btnIcon={<TablerIcon name="pencil" size={18} className="text-secondary" />}
            onClick={() => openDailyModal(row)}
          />
          <Button
            btnIcon={<TablerIcon name="trash" size={18} className="text-secondary" />}
            onClick={() => removeDaily(row)}
          />
        </div>
      ),
    },
  ];

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="userPage">
        <div>
          <MultiButton
            value={tabLabel}
            setValue={(v) => {
              const k = TABS.find((x) => t.reward[x] === v);
              if (k) setTabKey(k);
            }}
            labels={labels}
          />

          {tabKey === 'adsCoinReward' && (
            <>
              <div className="mt-3">
                <div className="  ">
                  <div className="card1">
                    <div className="cardHeader p-3">
                      <div className="align-items-center d-flex justify-content-between w-100">
                        <h5 className=" m-0">{t.reward.adsCoinReward}</h5>
                        <Button
                          btnName={t.common.submit}
                          type="button"
                          onClick={submitMaxAdPerDay}
                          newClass="submit-btn"
                        />
                      </div>
                    </div>
                    <div className=" p-3 withdrawal-input mt-1">
                      <Input
                        label={t.reward.maximumAdsPerDay}
                        name="maxAdPerDay"
                        type="number"
                        value={maxAdPerDay}
                        placeholder={t.reward.enterAmount}
                        errorMessage={maxAdPerDayError}
                        onChange={(e) => {
                          setMaxAdPerDay(e.target.value);
                          setMaxAdPerDayError(
                            e.target.value ? '' : t.reward.maximumAdsPerDayIsRequired
                          );
                        }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="user-table real-user mb-3 mt-3">
                <div className="user-table-top">
                  <div className="col-12 d-flex justify-content-between align-items-center">
                    <div style={{ width: '100%' }}>
                      <h5
                        style={{
                          fontWeight: '500',
                          fontSize: '20px',
                          marginTop: '5px',
                          marginBottom: '4px',
                        }}
                      >
                        {t.reward.adsCoinReward}
                      </h5>
                    </div>
                    <div className="new-fake-btn">
                      <Button
                        btnIcon={<TablerIcon name="plus" size={20} className="" />}
                        btnName={t.reward.new}
                        onClick={() => openAdModal(null)}
                      />
                    </div>
                  </div>
                </div>
                <div className="">
                  <Table
                    columns={adColumns}
                    rows={adRows}
                    rowKey="_id"
                    colSpan={16}
                    emptyText={t.common.noDataFound}
                  />
                  <Pagination
                    type="client"
                    total={adRewards.length}
                    rowsPerPage={adSize}
                    activePage={adPage}
                    onPageChange={setAdPage}
                    onRowsPerPageChange={(n) => {
                      setAdSize(n);
                      setAdPage(1);
                    }}
                    lang={lang}
                  />
                </div>
              </div>

              <Modal
                open={!!adModal}
                onClose={() => setAdModal(null)}
                title={adModal?.mode === 'edit' ? t.reward.editAdsCoinReward : t.reward.addAdsCoinReward}
                footer={
                  <div className="m-3 d-flex justify-content-end">
                    <Button btnName={t.common.close} newClass="close-model-btn" onClick={() => setAdModal(null)} />
                    <Button
                      btnName={t.common.submit}
                      type="button"
                      newClass="submit-btn"
                      style={{ borderRadius: '0.5rem', width: '80px', marginLeft: '10px' }}
                      onClick={submitAd}
                    />
                  </div>
                }
              >
                <form>
                  <div className="row sound-add-box" style={{ overflowX: 'hidden' }}>
                    <Input
                      type="text"
                      label={t.reward.label}
                      name="adLabel"
                      id="adLabel"
                      value={adForm.adLabel}
                      errorMessage={adErrors.adLabel}
                      onChange={(e) => {
                        setAdForm({ ...adForm, adLabel: e.target.value });
                        setAdErrors({ ...adErrors, adLabel: '' });
                      }}
                    />
                    <Input
                      type="number"
                      label={t.reward.displayInterval}
                      name="adDisplayInterval"
                      id="adDisplayInterval"
                      value={adForm.adDisplayInterval}
                      errorMessage={adErrors.adDisplayInterval}
                      onChange={(e) => {
                        setAdForm({ ...adForm, adDisplayInterval: e.target.value });
                        setAdErrors({ ...adErrors, adDisplayInterval: '' });
                      }}
                    />
                    <Input
                      type="number"
                      label={t.reward.coinEarned}
                      name="coinEarnedFromAd"
                      id="coinEarnedFromAd"
                      value={adForm.coinEarnedFromAd}
                      errorMessage={adErrors.coinEarnedFromAd}
                      onChange={(e) => {
                        setAdForm({ ...adForm, coinEarnedFromAd: e.target.value });
                        setAdErrors({ ...adErrors, coinEarnedFromAd: '' });
                      }}
                    />
                  </div>
                </form>
              </Modal>
            </>
          )}

          {tabKey === 'dailyCoinReward' && (
            <>
              <div className="user-table real-user mb-3 mt-3">
                <div className="payment-setting-box">
                  <div className="user-table-top">
                    <div className="col-12 d-flex justify-content-between align-items-center">
                      <div style={{ width: '100%' }}>
                        <h5
                          style={{
                            fontWeight: '500',
                            fontSize: '20px',
                            marginTop: '5px',
                            marginBottom: '4px',
                          }}
                        >
                          {t.reward.dailyCoinReward}
                        </h5>
                      </div>
                      <div className="new-fake-btn">
                        <Button
                          btnIcon={<TablerIcon name="plus" size={20} className="" />}
                          btnName={t.reward.new}
                          onClick={() => {
                            if (dailyRewards.length === 7) {
                              toast.error(t.reward.allSevenDaysExist);
                            } else if (dailyRewards.length < 7) {
                              openDailyModal(null);
                            }
                          }}
                        />
                      </div>
                    </div>
                  </div>
                  <div className="">
                    <div className="col-1fake2">
                      <Table
                        columns={dailyColumns}
                        rows={dailyRows}
                        rowKey="_id"
                        colSpan={16}
                        emptyText={t.common.noDataFound}
                      />
                      <Pagination
                        type="client"
                        total={dailyRewards.length}
                        rowsPerPage={dailySize}
                        activePage={dailyPage}
                        onPageChange={setDailyPage}
                        onRowsPerPageChange={(n) => {
                          setDailySize(n);
                          setDailyPage(1);
                        }}
                        lang={lang}
                      />
                    </div>
                  </div>
                </div>
              </div>

              <Modal
                open={!!dailyModal}
                onClose={() => setDailyModal(null)}
                title={
                  dailyModal?.mode === 'edit'
                    ? t.reward.editDailyCoinReward
                    : t.reward.addDailyCoinReward
                }
                footer={
                  <div className="m-3 d-flex justify-content-end">
                    <Button
                      btnName={t.common.close}
                      newClass="close-model-btn"
                      onClick={() => setDailyModal(null)}
                    />
                    <Button
                      btnName={t.common.submit}
                      type="button"
                      newClass="submit-btn"
                      style={{ borderRadius: '0.5rem', width: '80px', marginLeft: '10px' }}
                      onClick={submitDaily}
                    />
                  </div>
                }
              >
                <form>
                  <div className="row sound-add-box" style={{ overflowX: 'hidden' }}>
                    <DaySelector
                      id="day"
                      label={t.reward.day}
                      name="day"
                      placeholder={t.reward.selectDay}
                      value={dailyForm.day}
                      disabled={dailyModal?.mode === 'edit'}
                      errorMessage={dailyErrors.day}
                      onChange={(e) => {
                        setDailyForm({ ...dailyForm, day: e.target.value });
                        setDailyErrors({ ...dailyErrors, day: '' });
                      }}
                    />
                    <div className="mt-3">
                      <Input
                        type="number"
                        label={t.reward.dailyRewardCoin}
                        name="dailyRewardCoin"
                        id="dailyRewardCoin"
                        value={dailyForm.dailyRewardCoin}
                        errorMessage={dailyErrors.dailyRewardCoin}
                        onChange={(e) => {
                          setDailyForm({ ...dailyForm, dailyRewardCoin: e.target.value });
                          setDailyErrors({ ...dailyErrors, dailyRewardCoin: '' });
                        }}
                      />
                    </div>
                  </div>
                </form>
              </Modal>
            </>
          )}

          {tabKey === 'loginReward' && (
            <div className="  userPage withdrawal-page p-0" style={{ marginTop: '20px' }}>
              <div className="">
                <div className="card1">
                  <div className="cardHeader p-3">
                    <div className="align-items-center d-flex justify-content-between w-100">
                      <h5 className="m-0">{t.reward.loginReward}</h5>
                      <Button
                        btnName={t.common.submit}
                        type="button"
                        onClick={submitLoginReward}
                        newClass="submit-btn"
                        style={{ borderRadius: '0.5rem', width: '88px', marginLeft: '10px' }}
                      />
                    </div>
                  </div>
                  <div className="col-12 p-3 withdrawal-input">
                    <Input
                      label={t.reward.loginRewardCoin}
                      name="loginRewardCoins"
                      type="number"
                      value={loginRewardCoins}
                      errorMessage={loginError}
                      placeholder={t.reward.enterLoginRewardCoin}
                      onChange={(e) => {
                        setLoginRewardCoins(e.target.value);
                        setLoginError('');
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </Layout>
  );
}
