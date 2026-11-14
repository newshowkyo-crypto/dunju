import { useState } from 'react';
import Layout from '../components/Layout';
import MultiButton from '../components/MultiButton';
import { i18n } from '../lib/i18n';
import useLang from '../lib/useLang';

// 原版 settingPage：仅渲染标题 + 5 个 tab（无内容）
const TABS = ['Setting', 'Ads Setting', 'Payment Setting', 'Report Reason', 'Withdraw Setting'];

export default function SettingPage() {
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [tab, setTab] = useState('Setting');

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="userPage">
        <div>
          <div className="dashboardHeader primeHeader mb-3 p-0">
            <div>
              <div className="row align-items-center" style={{ color: 'white' }}>
                <div className="text-black col-12">
                  <div className="boxBetween ">
                    <div className="title">
                      <h4
                        className="mb-0  text-capitalize text-nowrap"
                        style={{ fontSize: 20, fontWeight: 500 }}
                      >
                        Setting
                      </h4>
                    </div>
                  </div>
                </div>
                <div className="d-flex align-items-center justify-content-between mt-3">
                  <div className="multi-user-btn ">
                    <MultiButton value={tab} setValue={setTab} labels={TABS} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Layout>
  );
}
