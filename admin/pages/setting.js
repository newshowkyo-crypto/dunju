import { useEffect, useState } from 'react';
import { styled } from '@mui/material/styles';
import MuiSwitch from '@mui/material/Switch';
import Tooltip from '@mui/material/Tooltip';
import IconButton from '@mui/material/IconButton';
import SvgIcon from '@mui/material/SvgIcon';
import FormControlLabel from '@mui/material/FormControlLabel';
import Layout from '../components/Layout';
import MultiButton from '../components/MultiButton';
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

// 原版开关内的对勾 / 叉号 SVG（内联 data URI，与采集稿逐字一致）
const CHECK_ICON = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20" fill="none"><path d="M16.5992 5.06724L16.5992 5.06719C16.396 4.86409 16.1205 4.75 15.8332 4.75C15.546 4.75 15.2705 4.86409 15.0673 5.06719L15.0673 5.06721L7.91657 12.2179L4.93394 9.23531C4.83434 9.13262 4.71537 9.05067 4.58391 8.9942C4.45174 8.93742 4.30959 8.90754 4.16575 8.90629C4.0219 8.90504 3.87925 8.93245 3.74611 8.98692C3.61297 9.04139 3.49202 9.12183 3.3903 9.22355C3.28858 9.32527 3.20814 9.44622 3.15367 9.57936C3.0992 9.7125 3.07179 9.85515 3.07304 9.99899C3.07429 10.1428 3.10417 10.285 3.16095 10.4172C3.21742 10.5486 3.29937 10.6676 3.40205 10.7672L7.15063 14.5158L7.15066 14.5158C7.35381 14.7189 7.62931 14.833 7.91657 14.833C8.20383 14.833 8.47933 14.7189 8.68249 14.5158L8.68251 14.5158L16.5992 6.5991L16.5992 6.59907C16.8023 6.39592 16.9164 6.12042 16.9164 5.83316C16.9164 5.54589 16.8023 5.27039 16.5992 5.06724Z" fill="white" stroke="white" strokeWidth="0.5"/></svg>')`;
const CROSS_ICON = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20" fill="none"><path d="M14.1665 5.83301L5.83325 14.1663" stroke="white" strokeWidth="2.5" strokeLinecap="round"/><path d="M5.83325 5.83301L14.1665 14.1663" stroke="white" strokeWidth="2.5" strokeLinecap="round"/></svg>')`;

// 原版 styled Switch（payment-setting 内开关）
const StyledSwitch = styled(MuiSwitch)(({ theme }) => ({
  width: '67px',
  padding: 7,
  '& .MuiSwitch-switchBase': {
    margin: 1,
    padding: 0,
    top: '8px',
    transform: 'translateX(10px)',
    '&.Mui-checked': {
      color: '#fff',
      transform: 'translateX(40px)',
      top: '8px',
      '& .MuiSwitch-thumb:before': { backgroundImage: CHECK_ICON },
    },
  },
  '& + .MuiSwitch-track': {
    opacity: 1,
    backgroundColor: theme.palette.mode === 'dark' ? '#8796A5' : '#FCF3F4',
  },
  '& .MuiSwitch-thumb': {
    backgroundColor: theme.palette.mode === 'dark' ? '#0FB515' : 'red',
    width: 24,
    height: 24,
    '&:before': {
      content: "''",
      position: 'absolute',
      width: '100%',
      height: '100%',
      left: 0,
      top: 0,
      backgroundRepeat: 'no-repeat',
      backgroundPosition: 'center',
      backgroundImage: CROSS_ICON,
    },
  },
  '& .MuiSwitch-track': {
    borderRadius: '52px',
    border: '0.5px solid rgba(0, 0, 0, 0.14)',
    background: ' #FFEDF0',
    boxShadow: '0px 0px 2px 0px rgba(0, 0, 0, 0.08) inset',
    opacity: 1,
    width: '79px',
    height: '28px',
  },
}));

// 原版 Tooltip（白底、阴影、箭头）
const StyledTooltip = styled(({ className, ...props }) => (
  <Tooltip {...props} classes={{ popper: className }} />
))(({ theme }) => ({
  '& .MuiTooltip-tooltip': {
    backgroundColor: '#fff',
    color: '#1f1f1f',
    boxShadow: '0px 4px 12px rgba(0,0,0,0.15)',
    fontSize: '13px',
    borderRadius: '8px',
    padding: '12px 14px',
    maxWidth: 350,
  },
  '& .MuiTooltip-arrow': { color: '#fff' },
}));

// MUI InfoOutlined 图标（原版 @mui/icons-material 未安装，这里内联同路径）
function InfoIcon(props) {
  return (
    <SvgIcon fontSize="small" color="action" {...props}>
      <path d="M11 7h2v2h-2zm0 4h2v6h-2zm1-9C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2m0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8" />
    </SvgIcon>
  );
}

// 原版 h6 右侧的信息提示按钮
function InfoTip({ label, description }) {
  return (
    <StyledTooltip
      arrow
      placement="bottom"
      title={
        <div>
          <h6 style={{ margin: '0 0 8px 0', fontWeight: '600' }}>{label}</h6>
          {description && (
            <p style={{ margin: 0, fontSize: '13px', lineHeight: '1.4' }}>{description}</p>
          )}
        </div>
      }
    >
      <IconButton size="small" aria-label={label} title={label}>
        <InfoIcon />
      </IconButton>
    </StyledTooltip>
  );
}

// 原版每个 tab 外层卡片：cardHeader（标题 + 提交）+ payment-setting-box
function TabCard({ t, title, onSubmit, children }) {
  return (
    <div className="payment-setting card1 p-0 mt-3">
      <div className="cardHeader">
        <div className=" align-items-center d-flex flex-wrap justify-content-between p-3">
          <div>
            <p className="m-0 fs-5 fw-medium">{title}</p>
          </div>
          <Button
            btnName={t.common.submit}
            type="button"
            onClick={onSubmit}
            newClass="submit-btn"
            style={{ borderRadius: '5px', width: '88px' }}
          />
        </div>
      </div>
      <div className="payment-setting-box p-3">{children}</div>
    </div>
  );
}

// ===================== 通用设置 =====================
function GeneralTab({ t, setting, reloadSetting }) {
  const [freeEpisodesForNonVip, setFreeEpisodesForNonVip] = useState('');
  const [durationOfShorts, setDurationOfShorts] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [privacyPolicyLink, setPrivacyPolicyLink] = useState('');
  const [termsOfUsePolicyLink, setTermsOfUsePolicyLink] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [resendApiKey, setResendApiKey] = useState('');
  const [storageLocal, setStorageLocal] = useState(false);
  const [storageAws, setStorageAws] = useState(false);
  const [storageDo, setStorageDo] = useState(false);

  useEffect(() => {
    if (setting) {
      setFreeEpisodesForNonVip(setting.freeEpisodesForNonVip ?? '');
      setDurationOfShorts(setting.durationOfShorts ?? '');
      // 原版：JSON.stringify(setting.privateKey)
      setPrivateKey(setting.privateKey != null ? JSON.stringify(setting.privateKey) : '');
      setPrivacyPolicyLink(setting.privacyPolicyLink ?? '');
      setTermsOfUsePolicyLink(setting.termsOfUsePolicyLink ?? '');
      setContactEmail(setting.contactEmail ?? '');
      setResendApiKey(setting.resendApiKey ?? '');
      setStorageLocal(!!setting.storage?.local);
      setStorageAws(!!setting.storage?.awsS3);
      setStorageDo(!!setting.storage?.digitalOcean);
    }
  }, [setting]);

  const submit = () => {
    const body = {
      freeEpisodesForNonVip,
      durationOfShorts,
      settingId: setting?._id || '',
      privateKey,
      privacyPolicyLink,
      termsOfUsePolicyLink,
      contactEmail,
      resendApiKey,
      storage: { local: storageLocal, awsS3: storageAws, digitalOcean: storageDo },
    };
    api
      .put('/api/admin/setting/updateSetting', body)
      .then((res) => {
        if (res.status) reloadSetting();
      })
      .catch((err) => toast.error(err.message));
  };

  return (
    <TabCard t={t} title={t.setting.generalSetting} onSubmit={submit}>
      <div className="">
        <div className="row">
          <div className="col-6">
            <div className="withdrawal-box payment-box">
              <h6>{t.setting.firebaseNotificationSetting}</h6>
              <div className="row">
                <div className="row">
                  <div className="col-12 withdrawal-input">
                    <div className="row">
                      <div className="col-12">
                        <div className="inputData text-start">
                          <label
                            htmlFor="firebaseKey"
                            style={{ color: 'black', fontWeight: '600', marginBottom: '5px' }}
                          >
                            {t.setting.privateKeyJson}
                          </label>
                          <textarea
                            id="firebaseKey"
                            rows="10"
                            cols="60"
                            placeholder={t.setting.enterFirebaseKey}
                            name="firebaseKey"
                            value={privateKey}
                            onChange={(e) => setPrivateKey(e.target.value)}
                          />
                          <p className="errorMessage text-start text-danger d-none" id="error-firebaseKey"></p>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="col-6">
            <div className="mb-4">
              <div className="withdrawal-box payment-box">
                <h6>{t.setting.nonVipAccessSetting}</h6>
                <div className="row">
                  <div className="row">
                    <div className="col-12 withdrawal-input border-setting">
                      <Input
                        label={t.setting.freeEpisodesForNonVip}
                        name="freeEpisodesForNonVip"
                        type="text"
                        value={freeEpisodesForNonVip || ''}
                        placeholder={t.setting.enterFreeEpisodesLimit}
                        onChange={(e) => setFreeEpisodesForNonVip(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div className="mb-4">
              <div className="withdrawal-box payment-box">
                <h6>{t.setting.episodeDurationSetting}</h6>
                <div className="row">
                  <div className="row">
                    <div className="col-12 withdrawal-input border-setting">
                      <Input
                        label={t.setting.durationOfShorts}
                        name="durationOfShorts"
                        type="text"
                        value={durationOfShorts || ''}
                        placeholder={t.setting.enterDurationOfShorts}
                        onChange={(e) => setDurationOfShorts(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="col-6" style={{ marginTop: '20px' }}>
            <div className="mb-4">
              <div className="withdrawal-box payment-box">
                <h6>{t.setting.appSetting}</h6>
                <div className="row">
                  <div className="row">
                    <div className="col-6 withdrawal-input border-setting">
                      <Input
                        label={t.setting.privacyPolicyLink}
                        name="privacyPolicyLink"
                        type="text"
                        value={privacyPolicyLink || ''}
                        placeholder={t.setting.enterPrivacyPolicyLink}
                        onChange={(e) => setPrivacyPolicyLink(e.target.value)}
                      />
                    </div>
                    <div className="col-6 withdrawal-input">
                      {/* 原版输入框 name=privacyPolicyText，提交字段为 termsOfUsePolicyLink */}
                      <Input
                        label={t.setting.termsAndCondition}
                        name="privacyPolicyText"
                        value={termsOfUsePolicyLink || ''}
                        type="text"
                        placeholder={t.setting.enterTermsAndConditionLink}
                        onChange={(e) => setTermsOfUsePolicyLink(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div className="mb-4">
              <div className="withdrawal-box payment-box">
                <h6 className="d-flex justify-content-between align-items-center">
                  {t.setting.emailSetting}
                  <InfoTip
                    label={t.setting.emailSetting}
                    description="Resend API Key / OTP / reset email"
                  />
                </h6>
                <div className="row">
                  <div className="row">
                    <div className="col-12 withdrawal-input border-setting">
                      <Input
                        label={t.setting.enterResendApiKey}
                        name="resendApiKey"
                        type="text"
                        value={resendApiKey || ''}
                        placeholder={t.setting.enterResendApiKey}
                        onChange={(e) => setResendApiKey(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="col-6" style={{ marginTop: '20px' }}>
            <div className="mb-4">
              <div className="withdrawal-box payment-box">
                <h6 className="d-flex justify-content-between align-items-center">
                  {t.setting.supportEmailSetting}
                  <InfoTip
                    label={t.setting.supportEmailSetting}
                    description="Support email for users"
                  />
                </h6>
                <div className="row">
                  <div className="row">
                    <div className="withdrawal-input border-setting">
                      {/* 原版输入框 name=supportEmail，提交字段为 contactEmail */}
                      <Input
                        label={t.setting.supportEmail}
                        name="supportEmail"
                        type="email"
                        value={contactEmail || ''}
                        placeholder={t.setting.enterSupportEmail}
                        onChange={(e) => setContactEmail(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </TabCard>
  );
}

// ===================== 存储设置 =====================
function StorageTab({ t, setting, reloadSetting }) {
  const [doEndpoint, setDoEndpoint] = useState('');
  const [doHostname, setDoHostname] = useState('');
  const [doSecretKey, setDoSecretKey] = useState('');
  const [doAccessKey, setDoAccessKey] = useState('');
  const [doBucketName, setDoBucketName] = useState('');
  const [doRegion, setDoRegion] = useState('');
  const [awsEndpoint, setAwsEndpoint] = useState('');
  const [awsHostname, setAwsHostname] = useState('');
  const [awsAccessKey, setAwsAccessKey] = useState('');
  const [awsSecretKey, setAwsSecretKey] = useState('');
  const [awsBucketName, setAwsBucketName] = useState('');
  const [awsRegion, setAwsRegion] = useState('');
  const [storageLocal, setStorageLocal] = useState(false);
  const [storageAws, setStorageAws] = useState(false);
  const [storageDo, setStorageDo] = useState(false);
  const [storageType, setStorageType] = useState('');

  useEffect(() => {
    if (setting) {
      setDoEndpoint(setting.doEndpoint ?? '');
      setDoAccessKey(setting.doAccessKey ?? '');
      setDoSecretKey(setting.doSecretKey ?? '');
      setDoHostname(setting.doHostname ?? '');
      setDoBucketName(setting.doBucketName ?? '');
      setDoRegion(setting.doRegion ?? '');
      setAwsEndpoint(setting.awsEndpoint ?? '');
      setAwsAccessKey(setting.awsAccessKey ?? '');
      setAwsSecretKey(setting.awsSecretKey ?? '');
      setAwsHostname(setting.awsHostname ?? '');
      setAwsBucketName(setting.awsBucketName ?? '');
      setAwsRegion(setting.awsRegion ?? '');
      setStorageLocal(!!setting.storage?.local);
      setStorageAws(!!setting.storage?.awsS3);
      setStorageDo(!!setting.storage?.digitalOcean);
    }
  }, [setting]);

  // 原版：点击开关时把三个布尔置为互斥，并记录选中的 type
  const selectStorage = (type) => {
    setStorageLocal(type === 'local');
    setStorageAws(type === 'awsS3');
    setStorageDo(type === 'digitalOcean');
    setStorageType(type);
  };

  const submit = () => {
    const body = {
      doEndpoint,
      doAccessKey,
      doSecretKey,
      doHostname,
      doBucketName,
      doRegion,
      awsEndpoint,
      awsAccessKey,
      awsSecretKey,
      awsHostname,
      awsBucketName,
      awsRegion,
      settingId: setting?._id || '',
    };
    api
      .put('/api/admin/setting/updateSetting', body)
      .then((res) => {
        if (res.status) reloadSetting();
      })
      .catch((err) => toast.error(err.message));
  };

  const saveStorage = () => {
    api
      .put('/api/admin/setting/handleStorageSwitch', {
        settingId: setting?._id || '',
        type: storageType,
      })
      .then((res) => {
        if (res.status) reloadSetting();
      })
      .catch((err) => toast.error(err.message));
  };

  return (
    <TabCard t={t} title={t.setting.storageSetting} onSubmit={submit}>
      <div className="row">
        <div className="col-6">
          <div className="mb-4">
            <div className="withdrawal-box payment-box">
              <h6 className="d-flex align-items-center justify-content-between">
                {t.setting.digitalOceanSetting}
                <InfoTip label={t.setting.digitalOceanSetting} description="DigitalOcean Spaces S3-compatible storage" />
              </h6>
              <div className="row">
                <div className="row">
                  <div className="col-6 withdrawal-input border-setting">
                    <Input
                      label={t.setting.endpoint}
                      name="doEndpoint"
                      type="text"
                      value={doEndpoint || ''}
                      placeholder={t.setting.endpoint}
                      onChange={(e) => setDoEndpoint(e.target.value)}
                    />
                    <p className="text-danger">{t.setting.doEndpointExample}</p>
                  </div>
                  <div className="col-6 withdrawal-input">
                    <Input
                      label={t.setting.hostName}
                      name="doHostname"
                      value={doHostname || ''}
                      type="text"
                      placeholder={t.setting.hostName}
                      onChange={(e) => setDoHostname(e.target.value)}
                    />
                    <p className="text-danger ">{t.setting.doHostnameExample}</p>
                  </div>
                  <div className="col-6 withdrawal-input">
                    <Input
                      label={t.setting.secretKey}
                      name="doSecretKey"
                      type="text"
                      value={doSecretKey || ''}
                      placeholder={t.setting.secretKey}
                      onChange={(e) => setDoSecretKey(e.target.value)}
                    />
                  </div>
                  <div className="col-6 withdrawal-input">
                    <Input
                      label={t.setting.accessKey}
                      name="doAccessKey"
                      value={doAccessKey || ''}
                      type="text"
                      placeholder={t.setting.accessKey}
                      onChange={(e) => setDoAccessKey(e.target.value)}
                    />
                  </div>
                  <div className="col-6 withdrawal-input">
                    <Input
                      label={t.setting.bucketName}
                      name="doBucketName"
                      type="text"
                      value={doBucketName || ''}
                      placeholder={t.setting.bucketName}
                      onChange={(e) => setDoBucketName(e.target.value)}
                    />
                  </div>
                  <div className="col-6 withdrawal-input">
                    <Input
                      label={t.setting.region}
                      name="doRegion"
                      value={doRegion || ''}
                      type="text"
                      placeholder={t.setting.region}
                      onChange={(e) => setDoRegion(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="col-6">
          <div className="mb-4">
            <div className="withdrawal-box payment-box">
              <h6 className="d-flex align-items-center justify-content-between">
                {t.setting.awsSetting}
                <InfoTip label={t.setting.awsSetting} description="Amazon S3 storage" />
              </h6>
              <div className="row">
                <div className="row">
                  <div className="col-6 withdrawal-input border-setting">
                    <Input
                      label={t.setting.endpoint}
                      name="awsEndpoint"
                      type="text"
                      value={awsEndpoint || ''}
                      placeholder={t.setting.endpoint}
                      onChange={(e) => setAwsEndpoint(e.target.value)}
                    />
                    <p className="text-danger">{t.setting.awsEndpointExample}</p>
                  </div>
                  <div className="col-6 withdrawal-input">
                    <Input
                      label={t.setting.hostName}
                      name="awsHostname"
                      value={awsHostname || ''}
                      type="text"
                      placeholder={t.setting.hostName}
                      onChange={(e) => setAwsHostname(e.target.value)}
                    />
                    <p className="text-danger">{t.setting.awsHostnameExample}</p>
                  </div>
                  <div className="col-6 withdrawal-input">
                    <Input
                      label={t.setting.accessKey}
                      name="awsAccessKey"
                      value={awsAccessKey || ''}
                      type="text"
                      placeholder={t.setting.accessKey}
                      onChange={(e) => setAwsAccessKey(e.target.value)}
                    />
                  </div>
                  <div className="col-6 withdrawal-input">
                    <Input
                      label={t.setting.secretKey}
                      name="awsSecretKey"
                      type="text"
                      value={awsSecretKey || ''}
                      placeholder={t.setting.secretKey}
                      onChange={(e) => setAwsSecretKey(e.target.value)}
                    />
                  </div>
                  <div className="col-6 withdrawal-input">
                    <Input
                      label={t.setting.bucketName}
                      name="awsBucketName"
                      type="text"
                      value={awsBucketName || ''}
                      placeholder={t.setting.bucketName}
                      onChange={(e) => setAwsBucketName(e.target.value)}
                    />
                  </div>
                  <div className="col-6 withdrawal-input">
                    <Input
                      label={t.setting.region}
                      name="awsRegion"
                      value={awsRegion || ''}
                      type="text"
                      placeholder={t.setting.region}
                      onChange={(e) => setAwsRegion(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="col-6">
          <div className="mb-4">
            <div className="withdrawal-box payment-box">
              <h6 className="d-flex align-items-center justify-content-between">
                {t.setting.storageSetting}
                <InfoTip label={t.setting.storageSetting} description="Select the active storage driver" />
              </h6>
              <div className="row">
                <div className="col-12 withdrawal-input border-setting">
                  <div className="d-flex justify-content-between align-items-center">
                    <span className="">local</span>
                    <FormControlLabel
                      control={<StyledSwitch sx={{ m: 1 }} checked={storageLocal} />}
                      label=""
                      onClick={() => selectStorage('local')}
                    />
                  </div>
                  <div className="d-flex justify-content-between align-items-center">
                    <span>AWS S3</span>
                    <FormControlLabel
                      control={<StyledSwitch sx={{ m: 1 }} checked={storageAws} />}
                      label=""
                      onClick={() => selectStorage('awsS3')}
                    />
                  </div>
                  <div className="d-flex justify-content-between align-items-center">
                    <span>Digital Ocean Space</span>
                    <FormControlLabel
                      control={<StyledSwitch sx={{ m: 1 }} checked={storageDo} />}
                      label=""
                      onClick={() => selectStorage('digitalOcean')}
                    />
                  </div>
                </div>
                <div className="col-12 mt-3 d-flex justify-content-end ">
                  <Button
                    btnName={t.common.save}
                    type="button"
                    onClick={saveStorage}
                    newClass="submit-btn"
                    style={{ borderRadius: '0.5rem', width: '88px', marginLeft: '10px' }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </TabCard>
  );
}

// ===================== 字幕翻译设置 =====================
function SubtitleTab({ t, setting, reloadSetting }) {
  const [subtitleSwitch, setSubtitleSwitch] = useState(false);
  const [aliyunAccessKeyId, setAliyunAccessKeyId] = useState('');
  const [aliyunAccessKeySecret, setAliyunAccessKeySecret] = useState('');
  const [targetLangs, setTargetLangs] = useState([]);

  useEffect(() => {
    if (setting) {
      setSubtitleSwitch(!!setting.subtitleSwitch);
      setAliyunAccessKeyId(setting.aliyunTranslateAccessKeyId || '');
      setAliyunAccessKeySecret(setting.aliyunTranslateAccessKeySecret || '');
      setTargetLangs(setting.subtitleTargetLanguages || []);
    }
  }, [setting]);

  const toggleLang = (code) => {
    setTargetLangs((list) =>
      list.includes(code) ? list.filter((x) => x !== code) : [...list, code]
    );
  };

  const submit = () => {
    const body = {
      subtitleSwitch,
      aliyunTranslateAccessKeyId: aliyunAccessKeyId,
      aliyunTranslateAccessKeySecret: aliyunAccessKeySecret,
      subtitleTargetLanguages: targetLangs,
      settingId: setting?._id || '',
    };
    api
      .put('/api/admin/setting/updateSetting', body)
      .then((res) => {
        if (res.status) reloadSetting();
      })
      .catch((err) => toast.error(err.message));
  };

  return (
    <TabCard t={t} title={t.setting.subtitleSetting} onSubmit={submit}>
      <div className="row">
        <div className="col-6">
          <div className="mb-4">
            <div className="withdrawal-box payment-box">
              <h6 className="d-flex align-items-center justify-content-between">
                {t.setting.subtitleSetting}
              </h6>
              <div className="col-12 withdrawal-input border-setting">
                <div className="d-flex justify-content-between align-items-center">
                  <span>{t.setting.subtitleSwitchDesc}</span>
                  <FormControlLabel
                    control={<StyledSwitch sx={{ m: 1 }} checked={subtitleSwitch} />}
                    label=""
                    onClick={() => setSubtitleSwitch((v) => !v)}
                  />
                </div>
              </div>
              <p className="text-danger mt-2">{t.setting.subtitleSwitchTip}</p>
            </div>
          </div>
          <div className="mb-4">
            <div className="withdrawal-box payment-box">
              <h6 className="d-flex align-items-center justify-content-between">
                {t.setting.subtitleTargetLanguages}
              </h6>
              <div className="col-12 withdrawal-input border-setting">
                <div className="row">
                  {LANGS.map((l) => (
                    <div className="col-3" key={l.code}>
                      <FormControlLabel
                        sx={{ margin: 0 }}
                        control={
                          <input
                            type="checkbox"
                            className="m-0"
                            checked={targetLangs.includes(l.code)}
                            onChange={() => toggleLang(l.code)}
                          />
                        }
                        label={t.setting[l.label]}
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="col-6">
          <div className="mb-4">
            <div className="withdrawal-box payment-box">
              <h6 className="d-flex align-items-center justify-content-between">
                {t.setting.aliyunTranslateSetting}
              </h6>
              <div className="row">
                <div className="col-6 withdrawal-input">
                  <Input
                    label={t.setting.aliyunTranslateAccessKeyId}
                    name="aliyunTranslateAccessKeyId"
                    type="text"
                    value={aliyunAccessKeyId || ''}
                    placeholder={t.setting.aliyunTranslateAccessKeyId}
                    onChange={(e) => setAliyunAccessKeyId(e.target.value)}
                  />
                </div>
                <div className="col-6 withdrawal-input">
                  <Input
                    label={t.setting.aliyunTranslateAccessKeySecret}
                    name="aliyunTranslateAccessKeySecret"
                    type="text"
                    value={aliyunAccessKeySecret || ''}
                    placeholder={t.setting.aliyunTranslateAccessKeySecret}
                    onChange={(e) => setAliyunAccessKeySecret(e.target.value)}
                  />
                  <p className="text-danger">{t.setting.aliyunTranslateExample}</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </TabCard>
  );
}

// ===================== 支付设置 =====================
// L30：渠道状态目录（与客户端同一份后端数据），未接通渠道明确标注不可购买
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

function PaymentTab({ t, setting, reloadSetting }) {
  const [razorPayId, setRazorPayId] = useState('');
  const [razorSecretKey, setRazorSecretKey] = useState('');
  const [stripePublishableKey, setStripePublishableKey] = useState('');
  const [stripeSecretKey, setStripeSecretKey] = useState('');
  const [flutterWaveId, setFlutterWaveId] = useState('');

  useEffect(() => {
    if (setting) {
      setRazorPayId(setting.razorPayId || '');
      setRazorSecretKey(setting.razorSecretKey || '');
      setStripePublishableKey(setting.stripePublishableKey || '');
      setStripeSecretKey(setting.stripeSecretKey || '');
      setFlutterWaveId(setting.flutterWaveId || '');
    }
  }, [setting]);

  // 原版：调用 handleSwitch 切换 setting[type]，成功后重新拉取设置
  const handleSwitch = (type) => {
    api
      .put('/api/admin/setting/handleSwitch', { settingId: setting?._id || '', type })
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          reloadSetting();
        } else toast.error(res.message);
      })
      .catch((err) => toast.error(err.message));
  };

  const submit = () => {
    const body = {
      razorPayId,
      razorSecretKey,
      stripeSecretKey,
      stripePublishableKey,
      flutterWaveId,
      settingId: setting?._id || '',
    };
    api
      .put('/api/admin/setting/updateSetting', body)
      .then((res) => {
        if (res.status) reloadSetting();
        else toast.error(res.message);
      })
      .catch((err) => toast.error(err.message));
  };

  return (
    <TabCard t={t} title={t.setting.paymentSetting} onSubmit={submit}>
      <div className="withdrawal-box provider-list">
        <h6>{t.setting.providerStatus}</h6>
        <p className="provider-list__hint">{t.setting.providerSummaryHint}</p>
        {(setting?.paymentProviders || []).map((provider) => (
          <ProviderStatus key={provider.id} provider={provider} t={t} />
        ))}
      </div>
      <div className="row">
        <div className="col-6">
          <div className="withdrawal-box">
            <h6 className="d-flex align-items-center justify-content-between">
              {t.setting.razorPaySetting}
              <InfoTip label={t.setting.razorPaySetting} description="Razorpay payment gateway" />
            </h6>
            <div className="row  withdrawal-input">
              <div className="col-12 mt-1 d-flex justify-content-between align-items-center">
                <button className="payment-content-button">
                  <span>{t.setting.razorPaySwitchDesc}</span>
                </button>
                <FormControlLabel
                  control={
                    <StyledSwitch sx={{ m: 1 }} checked={setting?.razorPaySwitch === true} />
                  }
                  label=""
                  onClick={() => handleSwitch('razorPaySwitch')}
                />
              </div>
              <div className="col-6 withdrawal-input">
                <Input
                  label={t.setting.razorPayId}
                  name="razorPayId"
                  type="text"
                  value={razorPayId || ''}
                  placeholder={t.setting.razorPayId}
                  onChange={(e) => setRazorPayId(e.target.value)}
                />
              </div>
              <div className="col-6 withdrawal-input">
                {/* 原版此输入框 name 误写为 durationOfShorts，这里用正确字段名 */}
                <Input
                  label={t.setting.razorSecretKey}
                  name="razorSecretKey"
                  type="text"
                  value={razorSecretKey || ''}
                  placeholder={t.setting.razorSecretKey}
                  onChange={(e) => setRazorSecretKey(e.target.value)}
                />
              </div>
            </div>
          </div>
        </div>
        <div className="col-6">
          <div className="withdrawal-box">
            <h6 className="d-flex align-items-center justify-content-between">
              {t.setting.stripeSetting}
              <InfoTip label={t.setting.stripeSetting} description="Stripe payment gateway" />
            </h6>
            <div className="row  withdrawal-input">
              <div className="col-12 mt-1 d-flex justify-content-between align-items-center ">
                <button className="payment-content-button">
                  <span>{t.setting.stripeSwitchDesc}</span>
                </button>
                <FormControlLabel
                  control={
                    <StyledSwitch sx={{ m: 1 }} checked={setting?.stripeSwitch === true} />
                  }
                  label=""
                  onClick={() => handleSwitch('stripeSwitch')}
                />
              </div>
              <div className="col-6 withdrawal-input">
                <Input
                  label={t.setting.stripePublishableKey}
                  name="stripePublishableKey"
                  type="text"
                  value={stripePublishableKey || ''}
                  placeholder={t.setting.stripePublishableKey}
                  onChange={(e) => setStripePublishableKey(e.target.value)}
                />
              </div>
              <div className="col-6 withdrawal-input">
                <Input
                  label={t.setting.stripeSecretKey}
                  name="stripeSecretKey"
                  type="text"
                  value={stripeSecretKey || ''}
                  placeholder={t.setting.stripeSecretKey}
                  onChange={(e) => setStripeSecretKey(e.target.value)}
                />
              </div>
            </div>
          </div>
        </div>
        <div className="col-6 mt-2">
          <div className="withdrawal-box">
            <h6 className="d-flex align-items-center justify-content-between">
              {t.setting.flutterwaveSetting}
              <InfoTip label={t.setting.flutterwaveSetting} description="Flutterwave payment gateway" />
            </h6>
            <div className="row withdrawal-input">
              <div className="col-12 mt-1 d-flex justify-content-between align-items-center ">
                <button className="payment-content-button">
                  <span>{t.setting.flutterWaveSwitchDesc}</span>
                </button>
                <FormControlLabel
                  control={
                    <StyledSwitch sx={{ m: 1 }} checked={setting?.flutterWaveSwitch === true} />
                  }
                  label=""
                  onClick={() => handleSwitch('flutterWaveSwitch')}
                />
              </div>
              <div className="col-12 withdrawal-input">
                <Input
                  label={t.setting.flutterWaveId}
                  name="flutterWaveId"
                  type="text"
                  value={flutterWaveId || ''}
                  placeholder={t.setting.flutterWaveKey}
                  onChange={(e) => setFlutterWaveId(e.target.value)}
                />
              </div>
            </div>
          </div>
        </div>
        <div className="col-6 mt-2">
          <div className="withdrawal-box">
            <h6 className="d-flex align-items-center justify-content-between">
              {t.setting.googlePlaySetting}
              <InfoTip label={t.setting.googlePlaySetting} description="Google Play billing" />
            </h6>
            <div className="row  withdrawal-input">
              <div className="col-12 mt-1 d-flex justify-content-between align-items-center">
                <button className="payment-content-button">
                  <span>{t.setting.googlePlaySwitchDesc}</span>
                </button>
                <FormControlLabel
                  control={
                    <StyledSwitch sx={{ m: 1 }} checked={setting?.googlePlaySwitch === true} />
                  }
                  label=""
                  onClick={() => handleSwitch('googlePlaySwitch')}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </TabCard>
  );
}

// ===================== 广告设置 =====================
function AdsTab({ t, setting, reloadSetting }) {
  const [androidGoogleReward, setAndroidGoogleReward] = useState('');
  const [androidGoogleNative, setAndroidGoogleNative] = useState('');
  const [iosGoogleReward, setIosGoogleReward] = useState('');
  const [iosGoogleNative, setIosGoogleNative] = useState('');

  useEffect(() => {
    if (setting) {
      setAndroidGoogleReward(setting.android?.google?.reward ?? '');
      setAndroidGoogleNative(setting.android?.google?.native ?? '');
      setIosGoogleReward(setting.ios?.google?.reward ?? '');
      setIosGoogleNative(setting.ios?.google?.native ?? '');
    }
  }, [setting]);

  const submit = () => {
    const body = {
      androidGoogleReward,
      androidGoogleNative,
      iosGoogleReward,
      iosGoogleNative,
      settingId: setting?._id || '',
    };
    api
      .put('/api/admin/setting/updateSetting', body)
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          reloadSetting();
        } else toast.error(res.message);
      })
      .catch((err) => toast.error(err.message));
  };

  return (
    <TabCard t={t} title={t.setting.adsSetting} onSubmit={submit}>
      <div className="row ">
        <div className="col-6">
          <div className="withdrawal-box">
            <h6 className="d-flex align-items-center justify-content-between">
              {t.setting.android}
              <InfoTip label={t.setting.android} description="Android Google AdMob units" />
            </h6>
            <div className="row  withdrawal-input">
              <Input
                label={t.setting.androidGoogleReward}
                name="androidGoogleReward"
                type="text"
                value={androidGoogleReward}
                placeholder={t.setting.enterDetail}
                onChange={(e) => setAndroidGoogleReward(e.target.value)}
              />
              <div className="col-12 withdrawal-input border-setting">
                <Input
                  label={t.setting.androidGoogleNative}
                  name="androidGoogleNative"
                  type="text"
                  value={androidGoogleNative}
                  placeholder={t.setting.enterDetail}
                  onChange={(e) => setAndroidGoogleNative(e.target.value)}
                />
              </div>
            </div>
          </div>
        </div>
        <div className="col-6">
          <div className="withdrawal-box">
            <h6 className="d-flex align-items-center justify-content-between">
              {t.setting.ios}
              <InfoTip label={t.setting.ios} description="iOS Google AdMob units" />
            </h6>
            <div className="row  withdrawal-input">
              <Input
                label={t.setting.iosGoogleReward}
                name="iosGoogleReward"
                type="text"
                value={iosGoogleReward}
                onChange={(e) => setIosGoogleReward(e.target.value)}
                placeholder={t.setting.enterDetail}
              />
              <div className="col-12 withdrawal-input border-setting">
                <Input
                  label={t.setting.iosGoogleNative}
                  name="iosGoogleNative"
                  type="text"
                  value={iosGoogleNative}
                  placeholder={t.setting.enterDetail}
                  onChange={(e) => setIosGoogleNative(e.target.value)}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </TabCard>
  );
}

// ===================== 可选能力（默认关闭，需负责人批准） =====================
const FEATURE_FLAG_ITEMS = [
  { key: 'subscriptions', labelKey: 'featureFlagSubscriptions' },
  { key: 'additionalProviders', labelKey: 'featureFlagAdditionalProviders' },
  { key: 'dubbing', labelKey: 'featureFlagDubbing' },
  { key: 'socialLogin', labelKey: 'featureFlagSocialLogin' },
  { key: 'rewardedAds', labelKey: 'featureFlagRewardedAds' },
  { key: 'nativeApps', labelKey: 'featureFlagNativeApps' },
  { key: 'additionalMarkets', labelKey: 'featureFlagAdditionalMarkets' },
];

function FeatureFlagsTab({ t, setting, reloadSetting }) {
  // G4/G8：只切换单一嵌套叶子；默认全部关闭，后台显示“未启用 / 待批准”
  const handleSwitch = (key) => {
    api
      .put('/api/admin/setting/handleSwitch', {
        settingId: setting?._id || '',
        type: `featureFlags.${key}`,
      })
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          reloadSetting();
        } else toast.error(res.message);
      })
      .catch((err) => toast.error(err.message));
  };

  return (
    <TabCard t={t} title={t.setting.featureFlagsSetting}>
      <div className="withdrawal-box provider-list">
        <h6>{t.setting.featureFlagsSetting}</h6>
        <p className="provider-list__hint">{t.setting.featureFlagsHint}</p>
        {FEATURE_FLAG_ITEMS.map(({ key, labelKey }) => {
          const enabled = setting?.featureFlags?.[key] === true;
          return (
            <div className="row" key={key}>
              <div className="col-12 mt-1 d-flex justify-content-between align-items-center">
                <button className="payment-content-button">
                  <span>{t.setting[labelKey] || key}</span>
                </button>
                <div className="d-flex align-items-center">
                  <span
                    className="me-2"
                    style={{
                      fontSize: '12px',
                      fontWeight: 600,
                      color: enabled ? '#1a7f37' : '#9a6700',
                    }}
                  >
                    {enabled ? t.setting.featureFlagEnabled : t.setting.featureFlagPendingApproval}
                  </span>
                  <FormControlLabel
                    control={<StyledSwitch sx={{ m: 1 }} checked={enabled} />}
                    label=""
                    onClick={() => handleSwitch(key)}
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </TabCard>
  );
}

// ===================== 举报原因 =====================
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
            btnIcon={<TablerIcon name="pencil" size={18} className="text-secondary" />}
            onClick={() => openModal(row)}
          />
          <Button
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
        <Switch value={row.isDefault} onChange={() => setDefault(row)} disabled={row.isDefault} />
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
            btnIcon={<TablerIcon name="pencil" size={18} className="text-secondary" />}
            onClick={() => openModal(row)}
          />
          <Button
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

// ===================== 页面入口 =====================
export default function Setting() {
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [tab, setTab] = useState('generalSetting');
  const [setting, setSetting] = useState(null);
  const [reasons, setReasons] = useState([]);
  const [currencies, setCurrencies] = useState([]);

  const loadSetting = () => {
    api.get('/api/admin/setting/fetchSettingByAdmin').then((res) => {
      if (res.status && res.data) setSetting(res.data);
    });
  };
  const loadReasons = () => {
    api.get('/api/admin/reportReason/get').then((res) => {
      if (res.status) setReasons(res.data || []);
    });
  };
  const loadCurrencies = () => {
    api.get('/api/admin/currency/fetchCurrency').then((res) => {
      if (res.status) setCurrencies(res.data || []);
    });
  };

  useEffect(() => {
    loadSetting();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (tab === 'reportReason') loadReasons();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);
  useEffect(() => {
    if (tab === 'currency') loadCurrencies();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  // 原版 multiButton 7 个 tab + 可选能力开关（词典键与状态键不同名）
  const TABS = [
    { key: 'generalSetting' },
    { key: 'storageSetting' },
    { key: 'subtitleSetting' },
    { key: 'paymentSetting' },
    { key: 'adsSetting' },
    { key: 'featureFlags', labelKey: 'featureFlagsSetting' },
    { key: 'reportReason' },
    { key: 'currency' },
  ];
  const labelOf = (item) => t.setting[item.labelKey || item.key];
  const labels = TABS.map(labelOf);

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="userPage">
        <MultiButton
          value={labelOf(TABS.find((x) => x.key === tab))}
          setValue={(v) => {
            const item = TABS.find((x) => labelOf(x) === v);
            if (item) setTab(item.key);
          }}
          labels={labels}
        />
        {tab === 'generalSetting' && (
          <GeneralTab t={t} setting={setting} reloadSetting={loadSetting} />
        )}
        {tab === 'storageSetting' && (
          <StorageTab t={t} setting={setting} reloadSetting={loadSetting} />
        )}
        {tab === 'subtitleSetting' && (
          <SubtitleTab t={t} setting={setting} reloadSetting={loadSetting} />
        )}
        {tab === 'paymentSetting' && (
          <PaymentTab t={t} setting={setting} reloadSetting={loadSetting} />
        )}
        {tab === 'adsSetting' && (
          <AdsTab t={t} setting={setting} reloadSetting={loadSetting} />
        )}
        {tab === 'featureFlags' && (
          <FeatureFlagsTab t={t} setting={setting} reloadSetting={loadSetting} />
        )}
        {tab === 'reportReason' && (
          <ReportReasonTab t={t} reasons={reasons} loadReasons={loadReasons} />
        )}
        {tab === 'currency' && (
          <CurrencyTab
            t={t}
            lang={lang}
            currencies={currencies}
            loadCurrencies={loadCurrencies}
          />
        )}
      </div>
    </Layout>
  );
}
