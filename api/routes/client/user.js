const { isVipActive } = require('../../services/playback-policy');
const express = require('express');
const User = require('../../models/User');
const Admin = require('../../models/Admin');
const Setting = require('../../models/Setting');
const CoinHistory = require('../../models/CoinHistory');
const ledger = require('../../services/ledger');
const { creditCoins, withLedgerTransaction } = ledger;
const { dayKey } = require('../../lib/reward-calendar');
const { assertAdRewardAllowed } = require('../../lib/ad-policy');
const { clientAuth, clientUserAuth, clientOptionalAuth } = require('../../middlewares/auth');
// L35：失败响应统一携带稳定错误码，前端按 code 取词库文案
const { CODES, sendClientError } = require('../../lib/client-errors');
const { signClientToken } = require('../../lib/session');
// L44：数据导出/删除与合规留存（服务端唯一口径）
const {
  requestExport,
  requestDeletion,
  recoverDeletion,
  getRequestStatus,
  getRequestStatusById,
  contactHashOf,
} = require('../../services/data-requests');
// L42：邮箱验证/找回——真实通道未配置时只落隔离 outbox，且如实返回 delivered=false
const { sendEmail } = require('../../lib/mailer');
// L94：邮件链接统一使用显式配置的 H5 站点源，缺失/跨域失败关闭。
const { mailOrigin } = require('../../lib/site-urls');
const { issueToken, consumeToken, restoreToken, peekToken } = require('../../services/email-tokens');
// L106：最终账号写入统一按提交时邮箱/凭证版本/状态条件原子提交，失败区分可恢复与待确认。
const { commitUserVerification, commitUserPasswordReset } = require('../../services/account-credentials');
const { PUBLIC_COMMIT_ERROR } = require('../../lib/credential-commit');
// L80：找回节流 + 原子密码写入（避免读-改-写竞争）
const { rateLimitHit } = require('../../lib/throttle');
// L93：公开找回合同与数据最小化（哈希标识/掩码）
const { neutralForgotResponse } = require('../../lib/public-responses');
const { hashIdentifier } = require('../../lib/privacy');
const { logger } = require('../../lib/logger');
// L92：新口令统一按 bcrypt 72 字节上限校验（登录比较不受限，存量超长口令仍可登录）
const { validateNewClientPassword } = require('../../lib/password-policy');

const router = express.Router();

// L94：链接源改为已配置站点地址；不再回退到 API 端口或任意本机地址。
function frontendOrigin() {
  return mailOrigin('client');
}

// L18：注册欢迎金只由服务端开关与规则金额决定；关闭/零额时不发放、不记账。
// 幂等键绑定用户，重放不会重复入账。
async function grantRegisterReward(user) {
  const setting = (await Setting.findOne().lean()) ?? Setting.initialSwitches;
  const enabled = setting.loginRewardSwitch !== false;
  const configured = Number(setting.loginRewardCoins ?? 5000);
  const reward = enabled && Number.isFinite(configured) && configured > 0 ? configured : 0;
  if (reward > 0) {
    await creditCoins({
      userId: user._id,
      amount: reward,
      type: CoinHistory.COIN_TYPE.LOGIN_REWARD,
      bizKey: `register-reward:${user._id}`,
      uniqueId: user.uniqueId || '',
      memo: 'register-reward',
    });
    // 发放状态需落库（user 已在创建时保存，这里必须显式更新）
    await User.updateOne({ _id: user._id }, { $set: { loginRewardClaimed: true } });
    user.coins = reward;
    user.coin = reward;
  }
  user.loginRewardClaimed = reward > 0;
  return reward;
}

// L15：注册/登录输入限长，邮箱格式稳定校验
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function validateCredentials({ name, email, password }, { requireName = false } = {}) {
  if (typeof email !== 'string' || !EMAIL_PATTERN.test(email) || email.length > 200) {
    return { code: CODES.INVALID_DETAILS, message: 'Please provide a valid email' };
  }
  if (typeof password !== 'string' || password.length < 1 || password.length > 128) {
    return { code: CODES.INVALID_DETAILS, message: 'Please provide a valid password' };
  }
  if (requireName && (typeof name !== 'string' || !name.trim() || name.length > 60)) {
    return { code: CODES.NAME_REQUIRED, message: 'Name is required' };
  }
  if (name !== undefined && (typeof name !== 'string' || name.length > 60)) {
    return { code: CODES.NAME_INVALID, message: 'Name is invalid' };
  }
  return null;
}

const publicUser = (u) => ({
  _id: u._id,
  name: u.name,
  email: u.email,
  image: u.image || u.profileImage || '',
  coins: u.coins,
  coin: u.coins ?? u.coin,
  rewardCoin: u.rewardCoin || 0,
  purchasedCoin: u.purchasedCoin || 0,
  plan: u.plan || '',
  planExpiry: u.planExpiry || null,
  isVip: isVipActive(u),
  vipPlanEndDate: u.vipPlanEndDate || null,
  referralCode: u.referralCode || '',
  hasAppliedReferral: !!u.referredBy,
  uniqueId: u.uniqueId || '',
  isAnonymouse: !!u.isAnonymouse,
  emailVerified: u.emailVerified !== false,
  ...(u.operatorId ? { operatorLogin: mailOrigin('admin') + '/login' } : {}),
});

// 对齐原版 user/loginOrSignUp
// 返回：{ status, message, data: { token, user } }
router.post('/loginOrSignUp', clientAuth, async (req, res) => {
  try {
    const { name, email, password, intent } = req.body || {};
    if (intent !== undefined && !['login', 'register'].includes(intent)) {
      return sendClientError(res, 400, CODES.INVALID_DETAILS, 'Invalid intent');
    }
    const inputError = validateCredentials({ name, email, password });
    if (inputError) {
      return sendClientError(res, 400, inputError.code, inputError.message);
    }

    let user = await User.findOne({ email });
    let operatorVersion;
    const isNew = !user;
    // Existing clients omit intent. Explicit login must never create an account.
    if ((intent === 'login' && isNew) || (intent === 'register' && !isNew)) {
      return sendClientError(res, 400, CODES.INVALID_CREDENTIALS, 'Oops ! Invalid details!');
    }

    if (isNew) {
      if (typeof name !== 'string' || !name.trim() || name.length > 60) {
        return sendClientError(res, 400, CODES.NAME_REQUIRED, 'Name is required');
      }
      const referralCode = 'REF' + Math.random().toString(36).slice(2, 10).toUpperCase();
      if (!validateNewClientPassword(password).ok) {
        return sendClientError(res, 400, CODES.INVALID_DETAILS, 'Please provide a valid password');
      }
      user = await User.create({
        name,
        email,
        password,
        coins: 0,
        referralCode,
        loginRewardClaimed: false,
        // L42：新注册账号默认未验证（存量数据沿用模型默认 true）
        emailVerified: false,
      });
      await grantRegisterReward(user);
    } else if (user.operatorId) {
      // A viewer session can never authorize an admin request. Only explicit
      // sign-in may use the credential of a provisioned, active operator.
      const operator = intent === 'login' && !user.isBlocked && await Admin.findOne({
        _id: user.operatorId, email: user.email, isActive: { $ne: false },
      });
      if (!operator || !await operator.comparePassword(password)) {
        return sendClientError(res, 400, CODES.INVALID_CREDENTIALS, 'Oops ! Invalid details!');
      }
      operatorVersion = operator.sessionVersion ?? 0;
    } else {
      const isMatch = await user.comparePassword(password);
      if (!isMatch) return sendClientError(res, 400, CODES.INVALID_CREDENTIALS, 'Oops ! Invalid details!');
      if (user.isBlocked) return sendClientError(res, 403, CODES.ACCOUNT_BLOCKED, 'Account blocked');
    }

    res.json({
      status: true,
      message: isNew ? 'Registered successfully' : 'Login successful',
      data: { token: signClientToken(user, process.env, operatorVersion), user: publicUser(user) },
    });
  } catch (err) {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
  }
});

// L13：登出即撤销会话（自增 sessionVersion，旧 token 立即失效）
router.post('/logout', clientUserAuth, async (req, res) => {
  try {
    await User.updateOne({ _id: req.user.id }, { $inc: { sessionVersion: 1 } });
    res.json({ status: true, message: 'Logged out successfully' });
  } catch (err) {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
  }
});
// 注：原版先经 Firebase Auth 取得 token 再调用本接口；复刻版无 Firebase，
// 因此直接以 key 校验放行，账号由本地 User 集合维护。
router.post('/authenticateOrRegister', clientAuth, async (req, res) => {
  try {
    const { name, email, password } = req.body || {};
    const inputError = validateCredentials({ name, email, password });
    if (inputError) {
      return sendClientError(res, 400, inputError.code, inputError.message);
    }
    let user = await User.findOne({ email });
    if (user?.operatorId) return sendClientError(res, 400, CODES.INVALID_CREDENTIALS, 'Oops ! Invalid details!');
    if (!user) {
      const referralCode = 'REF' + Math.random().toString(36).slice(2, 10).toUpperCase();
      if (!validateNewClientPassword(password).ok) {
        return sendClientError(res, 400, CODES.INVALID_DETAILS, 'Please provide a valid password');
      }
      user = await User.create({
        name: name || 'User',
        email,
        password,
        coins: 0,
        referralCode,
        loginRewardClaimed: false,
        emailVerified: false,
      });
      await grantRegisterReward(user);
    } else {
      const isMatch = await user.comparePassword(password);
      if (!isMatch) return sendClientError(res, 400, CODES.INVALID_CREDENTIALS, 'Oops ! Invalid details!');
    }
    // L13：被封禁账号不得继续登录换新会话
    if (user.isBlocked) {
      return sendClientError(res, 403, CODES.ACCOUNT_BLOCKED, 'Account blocked !');
    }
    res.json({
      status: true,
      message: 'Success',
      data: { token: signClientToken(user), user: publicUser(user) },
    });
  } catch (err) {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
  }
});

// 对齐原版 user/fetchProfile?userId=
// L14：个人资料属于私有数据——必须登录，且始终以会话主体为准（忽略请求传入 userId）。
// 返回：{ status, message, data: user }
router.get('/fetchProfile', clientUserAuth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-password').lean();
    if (!user) return sendClientError(res, 200, CODES.USER_NOT_FOUND, 'User does not found.');
    res.json({ status: true, message: 'Success', data: publicUser(user) });
  } catch (err) {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
  }
});

router.patch('/profile/name', clientUserAuth, async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 60) return sendClientError(res, 400, CODES.NAME_INVALID, 'Invalid name');
  try {
    const user = await User.findOneAndUpdate(
      { _id: req.user.id, isBlocked: { $ne: true } }, { $set: { name } }, { returnDocument: 'after', runValidators: true }
    ).lean();
    if (!user) return sendClientError(res, 401, CODES.UNAUTHORIZED, 'Session expired');
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: true, data: publicUser(user) });
  } catch {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, 'Cannot save display name');
  }
});

// 对齐原版 user/deleteUserAccount?userId=
// L44：删除需显式 confirm=true（本人核验的第二道确认）；按数据清单物理删除个人数据、
// 财务流水去标识化留存，并登记可说明目的/依据/期限/访问范围的台账。幂等：重复请求返回原台账。
// L87/V87-J：账户已删除后旧令牌必然失效，同一入口允许凭 requestId + 注册邮箱持有证明
// 触发删后恢复；任何失败响应都携带 requestId，保证超时/异常时仍可查询回执。
router.delete('/deleteUserAccount', clientOptionalAuth, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    let outcome;
    if (req.user?.id) {
      outcome = await requestDeletion(req.user, { confirm: body.confirm });
    } else {
      // 无有效会话（含账户已删除）：仅限持有 requestId + 注册邮箱的删后恢复路径。
      if (body.confirm !== true) {
        // 未认证且未声明恢复意图：先拒绝身份，避免把确认错误暴露成业务分支。
        return sendClientError(res, 401, CODES.UNAUTHORIZED, 'Authentication required');
      }
      const requestId = String(body.requestId || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      if (!requestId || !email) {
        return sendClientError(res, 401, CODES.EMAIL_PROOF_REQUIRED, 'Email proof required after account deletion');
      }
      outcome = await recoverDeletion(requestId, email);
      if (!outcome) {
        return sendClientError(res, 404, CODES.REQUEST_NOT_FOUND, 'Request not found');
      }
      if (outcome.code === CODES.REQUEST_NOT_FOUND) {
        return sendClientError(res, 404, outcome.code, outcome.message);
      }
      if (outcome.code === CODES.CONTACT_MISMATCH) {
        return sendClientError(res, 403, outcome.code, outcome.message);
      }
    }
    if (!outcome.ok) {
      return sendClientError(
        res,
        outcome.code === CODES.CONFIRM_REQUIRED ? 400 : 500,
        outcome.code,
        outcome.message,
        outcome.requestId ? { requestId: outcome.requestId } : {}
      );
    }
    // V87-N：HTTP 响应状态必须与数据库台账语义一致。busy/superseded 表示本次请求
    // 未取得执行权或已被接管，只能回执处理中（带 requestId 供轮询），不得声称 completed；
    // 只有 alreadyCompleted（台账已 completed）与普通完成才返回 completed。
    const ledgerStatus = outcome.superseded || outcome.busy ? 'processing' : 'completed';
    res.json({
      status: true,
      message: 'Account deleted',
      data: {
        requestId: outcome.requestId,
        alreadyCompleted: !!outcome.alreadyCompleted,
        busy: !!outcome.busy,
        superseded: !!outcome.superseded,
        status: ledgerStatus,
      },
    });
  } catch (err) {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
  }
});

// L44 / L87：数据导出（本人数据快照，字段白名单脱敏，密码/会话不导出）。
// 支持 collection/cursor/limit 受控续页；单页上限由服务端固定，响应同时返回总量与续页信息。
router.post('/requestDataExport', clientUserAuth, async (req, res) => {
try {
const options = req.body && typeof req.body === 'object' ? req.body : {};
const outcome = await requestExport(req.user, options);
if (!outcome.ok) {
return sendClientError(res, 400, outcome.code || CODES.INVALID_DETAILS, outcome.message || 'Invalid export request');
}
res.json({
status: true,
data: {
requestId: outcome.requestId,
snapshot: outcome.snapshot,
pageInfo: outcome.pageInfo,
truncated: outcome.truncated || [],
},
});
} catch (err) {
sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
}
});

// Receipt lookup after deletion. Keep email and request ID out of URLs,
// and only return the public progress, never ledger execution details.
router.post('/deletionStatus', clientAuth, async (req, res) => {
  const requestId = String(req.body?.requestId || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(requestId) || !EMAIL_PATTERN.test(email) || email.length > 200) {
    return sendClientError(res, 400, CODES.INVALID_DETAILS, 'Invalid details');
  }
  try {
    const receipt = await getRequestStatusById(requestId);
    if (receipt?.type !== 'deletion' || receipt.contactHash !== contactHashOf(email)) {
      return sendClientError(res, 404, CODES.REQUEST_NOT_FOUND, 'Request not found');
    }
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: true, data: { requestId, status: receipt.status } });
  } catch {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, 'Cannot check receipt');
  }
});

// L44：查询数据请求状态。
// 已登录用户按本人台账查询；账户删除后 User 不存在、令牌失效，改用
// requestId + 注册邮箱持有证明（sha256）核对，既支持删除后查状态又不泄露他人台账。
router.get('/dataRequestStatus', clientOptionalAuth, async (req, res) => {
  try {
    const wanted = String(req.query.requestId || '').trim();
    if (!wanted || wanted.length > 80 || !/^[A-Za-z0-9_-]+$/.test(wanted)) {
      return sendClientError(res, 400, CODES.INVALID_REQUEST_ID, 'Invalid requestId');
    }
    if (req.user?.id) {
      const st = await getRequestStatus(req.user.id, wanted);
      if (!st || st.requestId !== wanted) {
        return sendClientError(res, 404, CODES.REQUEST_NOT_FOUND, 'Request not found');
      }
      return res.json({ status: true, data: st });
    }
    const email = String(req.query.email || '').trim().toLowerCase();
    if (!email) {
      return sendClientError(res, 401, CODES.EMAIL_PROOF_REQUIRED, 'Email proof required after account deletion');
    }
    const st = await getRequestStatusById(wanted);
    if (!st) {
      return sendClientError(res, 404, CODES.REQUEST_NOT_FOUND, 'Request not found');
    }
    if (!st.contactHash || st.contactHash !== contactHashOf(email)) {
      return sendClientError(res, 403, CODES.CONTACT_MISMATCH, 'Contact mismatch');
    }
    const { contactHash, ...safe } = st;
    return res.json({ status: true, data: safe });
  } catch (err) {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
  }
});

// 对齐原版 user/validateAndApplyReferralCode?userId=&referralCode=
router.patch('/validateAndApplyReferralCode', clientUserAuth, async (req, res) => {
  try {
    const referralCode = String(req.query.referralCode || req.body?.referralCode || '').trim();
    if (!referralCode || referralCode.length > 64) {
      return sendClientError(res, 400, CODES.INVALID_REFERRAL_CODE, 'Invalid referral code');
    }
    const setting = (await Setting.findOne().lean()) ?? Setting.initialSwitches;
    // L18：邀请奖励可由后台关闭；金额只取服务端配置，请求无权决定
    if (setting.referralRewardSwitch === false) {
      return sendClientError(res, 400, CODES.REFERRAL_DISABLED, 'Referral is disabled');
    }
    const reward = Number(setting.referralRewardCoins ?? 40);
    if (!Number.isFinite(reward) || reward <= 0) {
      return sendClientError(res, 400, CODES.REFERRAL_NOT_CONFIGURED, 'Referral reward not configured');
    }

    const referrer = await User.findOne({ referralCode }).lean();
    if (!referrer) return sendClientError(res, 400, CODES.INVALID_REFERRAL_CODE, 'Invalid referral code');
    if (String(referrer._id) === String(req.user.id)) {
      return sendClientError(res, 400, CODES.OWN_REFERRAL_CODE, 'Cannot use own referral code');
    }

    // 凭证与次数以数据库为准：条件占位（referredBy 为空才写），并发只成功一次；
    // 双方入账与占位处于同一事务，避免半途失败导致单边入账。
    const outcome = await withLedgerTransaction(async (txn) => {
      const claim = txn
        ? await User.updateOne(
            { _id: req.user.id, referredBy: null },
            { $set: { referredBy: referrer._id } }
          ).session(txn)
        : await User.updateOne(
            { _id: req.user.id, referredBy: null },
            { $set: { referredBy: referrer._id } }
          );
      if (!claim.modifiedCount) {
        return { applied: false, reason: 'Referral code already applied' };
      }
      await Promise.all([
        ledger._internals.creditCoinsInTxn(
          {
            userId: req.user.id,
            amount: reward,
            type: CoinHistory.COIN_TYPE.REFERRAL,
            bizKey: `referral-apply:${req.user.id}`,
            memo: 'referral-invitee',
          },
          txn
        ),
        ledger._internals.creditCoinsInTxn(
          {
            userId: referrer._id,
            amount: reward,
            type: CoinHistory.COIN_TYPE.REFERRAL,
            bizKey: `referral-receive:${referrer._id}:${req.user.id}`,
            memo: 'referral-referrer',
          },
          txn
        ),
      ]);
      return { applied: true };
    });

    if (!outcome.applied) {
      return sendClientError(
        res,
        400,
        outcome.reason === 'Referral code already applied'
          ? CODES.REFERRAL_ALREADY_APPLIED
          : CODES.INVALID_DETAILS,
        outcome.reason
      );
    }

    const user = await User.findById(req.user.id).lean();
    res.json({ status: true, message: 'Referral applied', data: { coins: user.coins, reward } });
  } catch (err) {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
  }
});

// 对齐原版 user/handleAdWatchReward?userId=&coinEarnedFromAd=
const handleAdWatchReward = async (req, res) => {
  try {
    const setting = await Setting.findOne().lean();
    // L19：无可信广告证明时默认关闭看广告发奖，客户端自证的观看结果一律不接受
    const adGate = assertAdRewardAllowed(setting);
    if (!adGate.ok) return sendClientError(res, adGate.status, adGate.code, adGate.message);
    const maxAdPerDay = setting?.maxAdPerDay ?? 6;
    // L18：每日重置边界与签到一致，按店铺配置时区计算
    const timezone = setting?.dailyRewardTimezone || 'UTC';
    const today = dayKey(new Date(), timezone);

    const user = await User.findById(req.user.id);
    const sameDay = user.adWatchDate === today;
    if (!sameDay) {
      user.adWatchCount = 0;
      user.adWatchDate = today;
    }
    if (user.adWatchCount >= maxAdPerDay) {
      return sendClientError(res, 400, CODES.DAILY_AD_LIMIT_REACHED, 'Daily ad limit reached');
    }

    // L15：奖励金额只取服务端配置的 AdReward，忽略请求传入的 coinEarnedFromAd。
    const adLabel = req.query.adLabel || req.body?.adLabel;
    if (!adLabel || typeof adLabel !== 'string') {
      return sendClientError(res, 400, CODES.AD_DETAILS_INVALID, 'Oops! Invalid details!');
    }
    const AdReward = require('../../models/AdReward');
    const adReward = await AdReward.findOne({ adLabel });
    const earned = Number(adReward?.coinEarnedFromAd);
    if (!Number.isFinite(earned) || earned <= 0) {
      return sendClientError(res, 400, CODES.AD_DETAILS_INVALID, 'Oops! Invalid details!');
    }

    // L17/L18：入账经统一账本；幂等键含当日次数，重复上报不会重复发奖
    const credited = await creditCoins({
      userId: user._id,
      amount: earned,
      type: CoinHistory.COIN_TYPE.AD_VIEW,
      bizKey: `ad-reward:${user._id}:${today}:${user.adWatchCount}`,
      extraIncrements: { rewardCoin: earned },
      memo: 'ad-view',
    });
    if (!credited.duplicate) {
      // 跨日先重置再计 1（不能直接 $inc，否则沿用昨日次数）
      await User.updateOne(
        { _id: user._id },
        sameDay
          ? { $inc: { adWatchCount: 1 }, $set: { adWatchDate: today } }
          : { $set: { adWatchCount: 1, adWatchDate: today } }
      );
    }

    const fresh = await User.findById(user._id).lean();
    res.json({
      status: true,
      message: 'Reward granted',
      data: { coins: fresh.coins, adWatchCount: fresh.adWatchCount, earned },
    });
  } catch (err) {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
  }
};

router.post('/handleAdWatchReward', clientUserAuth, handleAdWatchReward);
router.patch('/handleAdWatchReward', clientUserAuth, handleAdWatchReward);

// ===== L42 邮箱验证与一次性找回（L80 加固：节流、撤销、可恢复账号状态） =====

// 请求验证邮件。无真实通道时如实返回 delivered=false，不向前台暗示已投递。
router.post('/resendVerificationEmail', clientUserAuth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).lean();
    if (!user) return sendClientError(res, 200, CODES.USER_NOT_FOUND, 'User does not found.');
    if (user.emailVerified !== false) {
      return res.json({ status: true, message: 'Email already verified', data: { delivered: false } });
    }
    // L92：验证邮件与找回共用同一桶上限；签发即自增凭证版本，旧链接立即失效
    const verdict = await rateLimitHit({ key: `client:verify:${user._id}` });
    if (!verdict.allowed) {
      return res.json({ status: true, message: '验证邮件已请求', data: { delivered: false, throttled: true } });
    }
    const { token } = await issueToken({ kind: 'user', targetId: user._id, purpose: 'verify', supersede: true });
    const link = `${frontendOrigin()}/verify-email?token=${encodeURIComponent(token)}`;
    const outcome = await sendEmail({
      to: user.email,
      subject: '验证你的邮箱',
      purpose: 'verify',
      link,
      audience: 'client',
    });
    res.json({ status: true, message: 'Verification email requested', data: outcome });
  } catch (err) {
    logger.error('verify_email.failed', '验证邮件请求失败', { error: String((err && err.message) || err) });
    sendClientError(res, 500, CODES.INTERNAL_ERROR, '验证邮件请求失败，请稍后再试');
  }
});

// L81：邮箱验证改为显式 POST 确认，GET 不再消费令牌（避免预览/预取提前消耗）。
// 消费验证令牌：一次性、用途固定，成功后写入 emailVerified。
router.get('/verifyEmail', clientAuth, async (req, res) => {
  // 非消费性提示：旧链接/邮件客户端预览不得消耗一次性令牌
  res.json({ status: false, message: '请在站点内显式确认完成验证' });
});

router.post('/verifyEmail', clientAuth, async (req, res) => {
  try {
    const token = String(req.body?.token ?? '');
    if (!token) return sendClientError(res, 400, CODES.INVALID_TOKEN, '验证链接无效或已过期');
    const hint = await peekToken({ token, kind: 'user', purpose: 'verify' });
    if (!hint.ok) {
      return sendClientError(res, 400, CODES.INVALID_TOKEN, '验证链接无效或已过期');
    }
    const user = await User.findById(hint.doc.targetId).lean();
    if (!user) return sendClientError(res, 404, CODES.USER_NOT_FOUND, 'User does not found.');
    // L92：与重置保持一致的失败策略——封禁不消费令牌，解除后同一链接仍可使用
    if (user.isBlocked) {
      return sendClientError(res, 403, CODES.ACCOUNT_BLOCKED, 'Account blocked');
    }
    const result = await consumeToken({
      token,
      kind: 'user',
      purpose: 'verify',
      expected: { email: user.email, credentialVersion: user.credentialVersion },
    });
    if (!result.ok) {
      return sendClientError(res, 400, CODES.INVALID_TOKEN, '验证链接无效或已过期');
    }
    // L106：写入必须同时满足提交时邮箱、有效凭证版本与未封禁状态。
    const expectedVersion = Number(user.credentialVersion);
    const restore = () =>
      restoreToken({ token, consumedAt: result.doc.consumedAt, credentialVersion: expectedVersion });
    const outcome = await commitUserVerification({
      userId: user._id,
      email: user.email,
      credentialVersion: expectedVersion,
      snapshot: { email: user.email, credentialVersion: expectedVersion, emailVerified: Boolean(user.emailVerified) },
    });
    if (outcome.outcome === 'applied') {
      return res.json({ status: true, message: 'Email verified successfully', data: { emailVerified: true } });
    }
    if (outcome.outcome === 'definite-not-written') {
      // 确定未写入（含并发封禁）：精确恢复本次消费，解除后同一链接仍可继续使用。
      if (outcome.reason !== 'missing') await restore();
      logger.error('verify_email.commit_definite_miss', '验证状态确定未写入', {
        stage: outcome.reason,
        error: outcome.error ? String(outcome.error.message || outcome.error) : undefined,
      });
      if (outcome.reason === 'missing') {
        return sendClientError(res, 404, CODES.USER_NOT_FOUND, 'User does not found.');
      }
      if (outcome.doc && outcome.doc.isBlocked) {
        return sendClientError(res, 403, CODES.ACCOUNT_BLOCKED, 'Account blocked');
      }
      return sendClientError(res, 400, CODES.INVALID_TOKEN, '验证链接无效或已过期');
    }
    logger.error('verify_email.commit_unconfirmed', '验证状态写入结果待确认', {
      stage: outcome.reason,
      error: outcome.error ? String(outcome.error.message || outcome.error) : undefined,
    });
    return sendClientError(res, 503, CODES.INTERNAL_ERROR, PUBLIC_COMMIT_ERROR);
  } catch (err) {
    logger.error('verify_email.failed', '验证邮箱请求失败', { error: String((err && err.message) || err) });
    sendClientError(res, 500, CODES.INTERNAL_ERROR, PUBLIC_COMMIT_ERROR);
  }
});

// 找回密码请求：无论邮箱是否存在都返回同一中性回应（防枚举），并按来源节流。
router.post('/forgotPassword', clientAuth, async (req, res) => {
  try {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    if (EMAIL_PATTERN.test(email)) {
      // L93：节流键按 HMAC 最小化，不落原始邮箱
      const verdict = await rateLimitHit({ key: `client:forgot:${hashIdentifier(email)}` });
      const user = await User.findOne({ email }).lean();
      if (verdict.allowed && user && !user.isBlocked && !user.operatorId) {
        // L93-C：凭证签发、outbox 写入或投递故障不得改变公开合同；
        // 只记录受控诊断字段（阶段 + 错误码），不回显邮箱、令牌或供应商原始错误。
        try {
          // L92：签发即自增凭证版本并撤销更旧的未使用凭证，旧链接立即失效
          const { token } = await issueToken({
            kind: 'user',
            targetId: user._id,
            purpose: 'reset',
            supersede: true,
          });
          const link = `${frontendOrigin()}/reset-password?token=${encodeURIComponent(token)}`;
          await sendEmail({
            to: user.email,
            subject: '重置你的密码',
            purpose: 'reset',
            link,
            audience: 'client',
          });
        } catch (err) {
          logger.error('forgot_password.delivery_failed', '找回邮件准备或投递失败', {
            stage: err && err.stage ? String(err.stage) : 'deliver',
            reason: String((err && err.code) || (err && err.name) || 'unknown'),
          });
        }
      }
    }
    // L93：未知邮箱/超限/封禁/非法输入统一同一公开合同，不含投递与节流差异
    res.json(neutralForgotResponse());
  } catch (err) {
    logger.error('forgot_password.failed', '找回请求失败', { error: String((err && err.message) || err) });
    res.status(500).json({ status: false, message: '重置指引请求失败，请稍后再试' });
  }
});

// 消费重置令牌并更新密码；重置后会话版本自增，旧会话立即失效。
router.post('/resetPassword', clientAuth, async (req, res) => {
  try {
    const token = String(req.body?.token ?? '');
    const newPassword = String(req.body?.newPassword ?? '');
    const passwordCheck = validateNewClientPassword(newPassword);
    if (!passwordCheck.ok) {
      return sendClientError(res, 400, CODES.INVALID_DETAILS, 'Please provide a valid password');
    }
    const hint = await peekToken({ token, kind: 'user', purpose: 'reset' });
    if (!hint.ok) {
      return sendClientError(res, 400, CODES.INVALID_TOKEN, '重置链接无效或已过期');
    }
    const user = await User.findById(hint.doc.targetId).lean();
    if (!user || user.operatorId) return sendClientError(res, 400, CODES.INVALID_TOKEN, '重置链接无效或已过期');
    if (user.isBlocked) {
      // L92：与验证一致——先校验账号条件，封禁不消费令牌
      return sendClientError(res, 403, CODES.ACCOUNT_BLOCKED, 'Account blocked');
    }
    const result = await consumeToken({
      token,
      kind: 'user',
      purpose: 'reset',
      expected: { email: user.email, credentialVersion: user.credentialVersion },
    });
    if (!result.ok) {
      return sendClientError(res, 400, CODES.INVALID_TOKEN, '重置链接无效或已过期');
    }
    const expectedVersion = Number(user.credentialVersion);
    const restore = () =>
      restoreToken({ token, consumedAt: result.doc.consumedAt, credentialVersion: expectedVersion });
    const outcome = await commitUserPasswordReset({
      userId: user._id,
      email: user.email,
      credentialVersion: expectedVersion,
      newPassword,
    });
    if (outcome.outcome === 'applied') {
      return res.json({ status: true, message: 'Password reset successfully' });
    }
    if (outcome.outcome === 'definite-not-written') {
      if (outcome.reason !== 'missing') await restore();
      logger.error('reset_password.commit_definite_miss', '重置密码确定未写入', {
        stage: outcome.reason,
        error: outcome.error ? String(outcome.error.message || outcome.error) : undefined,
      });
      if (outcome.reason === 'missing') {
        return sendClientError(res, 404, CODES.USER_NOT_FOUND, 'User does not found.');
      }
      return sendClientError(res, 403, CODES.ACCOUNT_BLOCKED, 'Account blocked');
    }
    if (outcome.outcome === 'stale-binding') {
      return sendClientError(res, 400, CODES.INVALID_TOKEN, '重置链接无效或已过期');
    }
    logger.error('reset_password.commit_unconfirmed', '重置密码写入结果待确认', {
      stage: outcome.reason,
      error: outcome.error ? String(outcome.error.message || outcome.error) : undefined,
    });
    return sendClientError(res, 503, CODES.INTERNAL_ERROR, PUBLIC_COMMIT_ERROR);
  } catch (err) {
    logger.error('reset_password.failed', '重置密码请求失败', { error: String((err && err.message) || err) });
    sendClientError(res, 500, CODES.INTERNAL_ERROR, PUBLIC_COMMIT_ERROR);
  }
});

module.exports = router;
