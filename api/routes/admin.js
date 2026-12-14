const express = require('express');
const mongoose = require('mongoose');
const Admin = require('../models/Admin');
const User = require('../models/User');
const Report = require('../models/Report');
const { adminAuth } = require('../middlewares/auth');
const { validateAdminPassword } = require('../lib/password-policy');
const { signAdminToken } = require('../lib/session');
// L42：找回邮件通道与一次性令牌（真实通道未配置时如实 delivered=false）
const { sendEmail } = require('../lib/mailer');
// L94：后台找回链接使用显式配置的 ADMIN_URL，缺失/跨域失败关闭。
const { mailOrigin } = require('../lib/site-urls');
const { issueToken, consumeToken, revokeTokens, restoreToken, peekToken } = require('../services/email-tokens');
// L106：改密/重置与邮箱变更统一按提交时快照原子提交，失败区分可恢复与待确认。
const {
  commitAdminPasswordChange,
  commitAdminPasswordReset,
  credentialVersionFilter,
} = require('../services/account-credentials');
const { PUBLIC_COMMIT_ERROR } = require('../lib/credential-commit');
// L80：找回节流，防止单目标邮件轰炸
const { rateLimitHit } = require('../lib/throttle');
// L92：统一 bcrypt 72 字节上限与凭证版本口径
const { byteLength, MAX_BYTES } = require('../lib/password-policy');
// L93：公开找回合同统一、节流键哈希化，错误只记日志不回显
const { neutralForgotResponse } = require('../lib/public-responses');
const { hashIdentifier } = require('../lib/privacy');
const { logger } = require('../lib/logger');

const router = express.Router();

const INVALID = { status: false, message: 'Oops ! Invalid details!' };

// 安全处理：原版会回传明文密码，复刻版只回传空串，避免泄露 bcrypt 摘要
function toPayload(admin) {
  return {
    _id: admin._id,
    name: admin.name,
    email: admin.email,
    image: admin.image,
    purchaseCode: admin.purchaseCode || '',
    password: '',
    createdAt: admin.createdAt,
    updatedAt: admin.updatedAt,
  };
}

// 登录
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) return res.json(INVALID);
    const admin = await Admin.findOne({ email });
    if (!admin) {
      return res.json({ status: false, message: 'Oops ! Admin does not found with that email.' });
    }
    const isMatch = await admin.comparePassword(password);
    if (!isMatch) {
      return res.json({ status: false, message: "Oops ! Password doesn't matched!" });
    }
    // L13：已停用的后台账号不得登录换新会话
    if (admin.isActive === false) {
      return res.status(403).json({ status: false, message: 'Account disabled !' });
    }
    res.json({ status: true, message: 'Admin login Successfully.', token: signAdminToken(admin) });
  } catch (err) {
    logger.error('admin_login.failed', '后台登录失败', { error: String((err && err.message) || err) });
    res.status(500).json({ status: false, message: PUBLIC_COMMIT_ERROR });
  }
});

// 获取个人资料
router.get('/getProfile', adminAuth, async (req, res) => {
  try {
    const admin = await Admin.findById(req.admin.id);
    if (!admin) return res.json({ status: false, message: 'admin does not found with that email.' });
    res.json({ status: true, message: 'Retrive Admin Profile!', data: toPayload(admin) });
  } catch (err) {
    logger.error('admin_profile.failed', '后台资料读取失败', { error: String((err && err.message) || err) });
    res.status(500).json({ status: false, message: PUBLIC_COMMIT_ERROR });
  }
});

// 更新个人资料（资料页）。L92：只按会话主体更新，忽略请求里的 adminId；
// 普通改密必须走 updatePassword（验当前口令），本入口不再接受仅新口令。
router.put('/updateProfile', adminAuth, async (req, res) => {
  try {
    const body = req.body || {};
    let admin = await Admin.findById(req.admin.id);
    if (!admin) return res.json({ status: false, message: 'admin does not found with that email.' });

    if (body.data && (body.data.newPassword || body.data.confirmPassword)) {
      return res.json({ status: false, message: '请使用修改密码入口并验证当前口令' });
    }

    if (typeof body.name === 'string') admin.name = body.name;
    if (typeof body.image === 'string') admin.image = body.image;
    let emailChanged = false;
    let nextEmail = admin.email;
    if (typeof body.email === 'string') {
      nextEmail = String(body.email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail) || nextEmail.length > 200) {
        return res.json(INVALID);
      }
      if (nextEmail !== admin.email) {
        const duplicated = await Admin.exists({ email: nextEmail, _id: { $ne: admin._id } });
        if (duplicated) return res.json({ status: false, message: '邮箱已被使用' });
        emailChanged = true;
      }
    }
    if (emailChanged) {
      // L106：邮箱变更与凭证版本推进一次原子完成，条件含提交时邮箱与版本；
      // 随后全局撤销更旧的未使用凭证（跨用途），避免「邮箱已改但旧链接仍留存活窗口」。
      const expectedVersion = Number(admin.credentialVersion ?? 0);
      const changeEmail = (session) => Admin.findOneAndUpdate(
        { _id: admin._id, email: admin.email, ...credentialVersionFilter(expectedVersion) },
        {
          $set: { name: admin.name, image: admin.image, email: nextEmail },
          $inc: { credentialVersion: 1 },
        },
        { returnDocument: 'after', session }
      );
      const linked = await User.exists({ operatorId: admin._id });
      const updated = linked ? await mongoose.connection.transaction(async (session) => {
        const account = await changeEmail(session);
        if (!account) return null;
        const viewer = await User.updateOne(
          { _id: linked._id, operatorId: admin._id, email: admin.email },
          { $set: { email: nextEmail, emailVerified: false }, $inc: { sessionVersion: 1, credentialVersion: 1 } },
          { session }
        );
        if (!viewer.matchedCount) throw new Error('Linked viewer changed');
        return account;
      }) : await changeEmail();
      if (!updated) {
        logger.error('admin_update_profile.conflict', '后台资料提交时账号状态已变化', {
          stage: 'profile-email-conflict',
        });
        return res.json({ status: false, message: '账号状态已变化，请刷新后重试' });
      }
      await revokeTokens({
        targetId: admin._id,
        kind: 'admin',
        belowCredentialVersion: Number(updated.credentialVersion),
      });
      admin = updated;
    } else {
      await admin.save();
    }
    res.json({ status: true, message: 'Admin profile has been updated.', data: toPayload(admin) });
  } catch (err) {
    if (err.code === 11000) return res.json({ status: false, message: '邮箱已被使用' });
    logger.error('admin_update_profile.failed', '后台资料更新失败', {
      error: String((err && err.message) || err),
    });
    res.status(500).json({ status: false, message: PUBLIC_COMMIT_ERROR });
  }
});

// 修改密码（个人资料页）
router.put('/updatePassword', adminAuth, async (req, res) => {
  try {
    const { oldPass, newPass, confirmPass } = req.body || {};
    if (!oldPass || !newPass || !confirmPass) return res.json(INVALID);
    if (newPass !== confirmPass) {
      return res.json({ status: false, message: 'Passwords do not match!' });
    }
    if (byteLength(newPass) > MAX_BYTES) {
      return res.json({ status: false, message: `新口令不得超过 ${MAX_BYTES} 字节` });
    }
    const admin = await Admin.findById(req.admin.id);
    if (!admin) return res.json({ status: false, message: 'admin does not found with that email.' });
    const isMatch = await admin.comparePassword(oldPass);
    if (!isMatch) {
      return res.json({ status: false, message: "Oops ! Password doesn't matched!" });
    }
    // L106：口令哈希、sessionVersion+1、credentialVersion+1 单次原子提交；
    // 过滤条件含提交时邮箱与凭证版本，并发推进或停用都不会被覆盖。
    const expectedVersion = Number(admin.credentialVersion ?? 0);
    const outcome = await commitAdminPasswordChange({
      adminId: admin._id,
      email: admin.email,
      credentialVersion: expectedVersion,
      newPassword: newPass,
    });
    if (outcome.outcome === 'applied') {
      try {
        await revokeTokens({
          targetId: admin._id,
          kind: 'admin',
          belowCredentialVersion: Number(outcome.doc.credentialVersion),
        });
      } catch (revokeErr) {
        // 版本判定已使旧凭证失效；审计清理失败单独记录，不影响已完成的改密。
        logger.error('admin_update_password.revoke_failed', '改密后凭证审计清理失败', {
          error: String((revokeErr && revokeErr.message) || revokeErr),
        });
      }
      return res.json({
        status: true,
        message: 'Password has been changed by the admin.',
        data: toPayload(outcome.doc),
      });
    }
    logger.error('admin_update_password.commit_failed', '后台改密提交未确认', {
      stage: outcome.reason,
      error: outcome.error ? String(outcome.error.message || outcome.error) : undefined,
    });
    if (outcome.outcome === 'stale-binding') {
      return res.json({ status: false, message: '账号状态已变化，请重新登录后重试' });
    }
    if (outcome.outcome === 'definite-not-written' && outcome.doc && outcome.doc.isActive === false) {
      return res.status(403).json({ status: false, message: 'Account disabled !' });
    }
    return res.status(503).json({ status: false, message: PUBLIC_COMMIT_ERROR });
  } catch (err) {
    logger.error('admin_update_password.failed', '后台改密请求失败', {
      error: String((err && err.message) || err),
    });
    res.status(500).json({ status: false, message: PUBLIC_COMMIT_ERROR });
  }
});

// 忘记密码：中性回应，不泄露后台邮箱是否存在。已知账号签发带用途/有效期的 reset 令牌。
// L80：只从请求体读取邮箱（URL query 一律忽略），并对同一邮箱节流。
router.post('/forgotPassword', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (email) {
      // L93：节流桶使用 HMAC 哈希，不在 RateLimitEntry 留下明文邮箱
      const verdict = await rateLimitHit({ key: `admin:forgot:${hashIdentifier(email)}` });
      if (verdict.allowed) {
        const admin = await Admin.findOne({ email }).lean();
        if (admin && admin.isActive !== false) {
          // L93-C：投递/落库故障只记受控阶段与错误码，不改变公开合同。
          try {
            // L92：签发即自增凭证版本并撤销更旧的未使用凭证
            const { token } = await issueToken({
              kind: 'admin',
              targetId: admin._id,
              purpose: 'reset',
              supersede: true,
            });
            const origin = mailOrigin('admin');
            const link = `${origin}/reset-password?token=${encodeURIComponent(token)}`;
            await sendEmail({
              to: admin.email,
              subject: '重置你的后台密码',
              purpose: 'reset',
              link,
              audience: 'admin',
            });
          } catch (err) {
            logger.error('admin_forgot_password.delivery_failed', '后台找回邮件准备或投递失败', {
              stage: err && err.stage ? String(err.stage) : 'deliver',
              reason: String((err && err.code) || (err && err.name) || 'unknown'),
            });
          }
        }
      }
    }
    // L93：与客户端同一中性合同，不再返回 delivered/throttled 元数据
    res.json(neutralForgotResponse());
  } catch (err) {
    logger.error('admin_forgot_password.failed', '后台找回请求失败', {
      error: String((err && err.message) || err),
    });
    res.status(500).json({ status: false, message: '请求处理失败，请稍后再试' });
  }
});

// L81：管理员凭一次性邮件凭证重置密码；重置后撤销旧会话（sessionVersion+1）。
// 与客户端一致：先哈希再原子更新，命中停用状态时把令牌放回可用态。
router.post('/resetPassword', async (req, res) => {
  try {
    const token = String(req.body?.token ?? '');
    const newPassword = String(req.body?.newPassword ?? '');
    if (!token || newPassword.length < 8 || newPassword.length > 128) {
      return res.json({ status: false, message: 'Invalid reset link or password' });
    }
    if (byteLength(newPassword) > MAX_BYTES) {
      return res.json({ status: false, message: `新口令不得超过 ${MAX_BYTES} 字节` });
    }
    const hint = await peekToken({ token, kind: 'admin', purpose: 'reset' });
    if (!hint.ok) {
      return res.status(400).json({ status: false, message: 'Invalid or expired reset link' });
    }
    const admin = await Admin.findById(hint.doc.targetId).lean();
    if (!admin) {
      return res.status(400).json({ status: false, message: 'Invalid or expired reset link' });
    }
    // L92：与客户端一致——停用账号先拒绝且不消费令牌
    if (admin.isActive === false) {
      return res.status(403).json({ status: false, message: 'Account disabled !' });
    }
    const result = await consumeToken({
      token,
      kind: 'admin',
      purpose: 'reset',
      expected: { email: admin.email, credentialVersion: admin.credentialVersion },
    });
    if (!result.ok) {
      return res.status(400).json({ status: false, message: 'Invalid or expired reset link' });
    }
    const expectedVersion = Number(admin.credentialVersion);
    const restore = () =>
      restoreToken({ token, consumedAt: result.doc.consumedAt, credentialVersion: expectedVersion });
    const outcome = await commitAdminPasswordReset({
      adminId: admin._id,
      email: admin.email,
      credentialVersion: expectedVersion,
      newPassword,
    });
    if (outcome.outcome === 'applied') {
      return res.json({ status: true, message: 'Password reset successfully' });
    }
    if (outcome.outcome === 'definite-not-written') {
      // 确定未写入（含并发停用）：精确还原本次消费，恢复后同一链接仍可使用。
      if (outcome.reason !== 'missing') await restore();
      logger.error('admin_reset_password.commit_definite_miss', '后台重置确定未写入', {
        stage: outcome.reason,
        error: outcome.error ? String(outcome.error.message || outcome.error) : undefined,
      });
      if (outcome.reason === 'missing') {
        return res.status(400).json({ status: false, message: 'Invalid or expired reset link' });
      }
      return res.status(403).json({ status: false, message: 'Account disabled !' });
    }
    logger.error('admin_reset_password.commit_unconfirmed', '后台重置写入结果待确认', {
      stage: outcome.reason,
      error: outcome.error ? String(outcome.error.message || outcome.error) : undefined,
    });
    if (outcome.outcome === 'stale-binding') {
      return res.status(400).json({ status: false, message: 'Invalid or expired reset link' });
    }
    return res.status(503).json({ status: false, message: PUBLIC_COMMIT_ERROR });
  } catch (err) {
    logger.error('admin_reset_password.failed', '后台重置请求失败', {
      error: String((err && err.message) || err),
    });
    res.status(500).json({ status: false, message: PUBLIC_COMMIT_ERROR });
  }
});

// 创建管理员
// [QC 加固] 原版此处无鉴权，任何人都能创建管理员账号。
// L12：生产/预发布彻底关闭空库 HTTP 注册窗口（只能用 scripts/bootstrap-admin.js
// 持带外令牌在部署环境内引导）；开发/测试保留空库窗口供演示，但强制唯一账号与安全口令。
router.post('/create', async (req, res) => {
  try {
    const { name = '', email, password } = req.body || {};
    if (!email || !password) return res.json(INVALID);
    const count = await Admin.countDocuments();
    if (count > 0) {
      return res.status(403).json({ status: false, message: 'Admin already exists' });
    }
    if (process.env.NODE_ENV === 'production') {
      return res.status(403).json({
        status: false,
        message: '生产环境请通过受控引导脚本（scripts/bootstrap-admin.js）创建首个管理员',
      });
    }
    const passwordCheck = validateAdminPassword(password);
    if (!passwordCheck.ok) {
      return res.status(400).json({ status: false, message: passwordCheck.errors.join('；') });
    }
    const admin = await Admin.create({ name, email, password });
    res.json({
      status: true,
      message: 'Admin Created Successfully!',
      admin: toPayload(admin),
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// ===== L42 举报处理：列表 / 分派 / 结案（均可审计）=====

function validReportId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

router.get('/reports', adminAuth, async (req, res) => {
  try {
    const start = Math.max(1, Math.min(1_000_000, parseInt(req.query.start, 10) || 1));
    const limit = Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 200));
    const status = ['open', 'assigned', 'closed'].includes(req.query.status) ? req.query.status : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
    const match = {};
    if (q) {
      const literal = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      match.$or = [{ reason: literal }, { assignee: literal }, { videoId: q }];
      if (validReportId(q)) {
        const id = new mongoose.Types.ObjectId(q);
        match.$or.push({ _id: id }, { userId: id });
      }
    }
    const filter = status ? { ...match, status } : match;
    const [data, groups] = await Promise.all([
      Report.find(filter).sort({ createdAt: -1, _id: -1 }).skip((start - 1) * limit).limit(limit).lean(),
      Report.aggregate([{ $match: match }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
    ]);
    const counts = { open: 0, assigned: 0, closed: 0 };
    for (const group of groups) counts[group._id] = group.count;
    const total = status ? counts[status] : groups.reduce((sum, group) => sum + group.count, 0);
    res.json({ status: true, message: 'Success', data, total, counts, start, limit });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 状态条件和时间线在同一次写入中提交，过期页面不能重新分派或重复结案。
function updateReport(action) {
  return async (req, res) => {
    try {
      const { id } = req.params;
      if (!validReportId(id)) return res.json(INVALID);
      const report = await Report.findById(id).select('status assignee').lean();
      if (!report) return res.json({ status: false, message: 'Report not found' });
      if (report.status === 'closed') return res.json({ status: false, message: 'Report already closed' });
      if ((action === 'assign' && report.status !== 'open') ||
          (req.body?.expectedStatus && req.body.expectedStatus !== report.status)) {
        return res.json({ status: false, message: 'Report changed' });
      }
      const status = action === 'assign' ? 'assigned' : 'closed';
      const assignee = report.assignee || req.admin.name || req.admin.email || String(req.admin.id);
      const updated = await Report.findOneAndUpdate(
        { _id: id, status: report.status },
        {
          $set: { status, assignee },
          $push: { timeline: {
            at: new Date(), by: String(req.admin.id), action, note: String(req.body?.note ?? '').slice(0, 500),
          } },
        },
        { new: true }
      ).select('status').lean();
      if (!updated) return res.json({ status: false, message: 'Report changed' });
      res.json({ status: true, message: 'Report ' + status, data: updated });
    } catch (err) {
      res.status(500).json({ status: false, message: err.message });
    }
  };
}

router.post('/reports/:id/assign', adminAuth, updateReport('assign'));
router.post('/reports/:id/close', adminAuth, updateReport('close'));

module.exports = router;
