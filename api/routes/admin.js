const express = require('express');
const jwt = require('jsonwebtoken');
const Admin = require('../models/Admin');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();

const INVALID = { status: false, message: 'Oops ! Invalid details!' };

// 原版后台登录：Authorization 裸 token + key 头；JWT 载荷为 {_id,name,email,image}
function signAdmin(admin) {
  return jwt.sign(
    // role:'admin' 用于与前台用户 token 区分，防止用户 token 越权访问后台
    { _id: admin._id, name: admin.name, email: admin.email, image: admin.image, role: 'admin' },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRE || '24h' }
  );
}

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
    res.json({ status: true, message: 'Admin login Successfully.', token: signAdmin(admin) });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 获取个人资料
router.get('/getProfile', adminAuth, async (req, res) => {
  try {
    const admin = await Admin.findById(req.admin.id);
    if (!admin) return res.json({ status: false, message: 'admin does not found with that email.' });
    res.json({ status: true, message: 'Retrive Admin Profile!', data: toPayload(admin) });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 更新个人资料（资料页）+ 修改密码页也走这里
router.put('/updateProfile', adminAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const adminId = body.adminId || req.admin.id;
    const admin = await Admin.findById(adminId);
    if (!admin) return res.json({ status: false, message: 'admin does not found with that email.' });

    if (body.data && (body.data.newPassword || body.data.confirmPassword)) {
      if (!body.data.newPassword || !body.data.confirmPassword) {
        return res.json({ status: false, message: 'Passwords do not match!' });
      }
      if (body.data.newPassword !== body.data.confirmPassword) {
        return res.json({ status: false, message: 'Passwords do not match!' });
      }
      admin.password = body.data.newPassword;
    }
    if (typeof body.name === 'string') admin.name = body.name;
    if (typeof body.email === 'string') admin.email = body.email;
    if (typeof body.image === 'string') admin.image = body.image;
    await admin.save();
    res.json({ status: true, message: 'Admin profile has been updated.', data: toPayload(admin) });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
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
    const admin = await Admin.findById(req.admin.id);
    const isMatch = await admin.comparePassword(oldPass);
    if (!isMatch) {
      return res.json({ status: false, message: "Oops ! Password doesn't matched!" });
    }
    admin.password = newPass;
    await admin.save();
    res.json({ status: true, message: 'Password has been changed by the admin.', data: toPayload(admin) });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 忘记密码（原版走邮件服务；复刻版仅校验邮箱存在性）
router.post('/forgotPassword', async (req, res) => {
  try {
    const email = req.query.email || req.body?.email;
    if (!email) return res.json({ status: false, message: 'admin does not found with that email.' });
    const admin = await Admin.findOne({ email });
    if (!admin) {
      return res.json({ status: false, message: 'admin does not found with that email.' });
    }
    // [推测] 原版调用 Resend 发送重置邮件，密钥留空时返回发送失败
    res.json({ status: false, message: 'Failed to send email', error: 'API key is invalid' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 创建管理员
// [QC 加固] 原版此处无鉴权，任何人都能创建管理员账号；复刻版只在「尚无任何管理员」
// 的初始化窗口内放行（后台注册页依赖该窗口完成首个管理员创建），一旦存在管理员即拒绝，
// 与 docs/07-QC清单.md 第四节「所有接口鉴权，无越权」对齐。
router.post('/create', async (req, res) => {
  try {
    const { name = '', email, password } = req.body || {};
    if (!email || !password) return res.json(INVALID);
    const count = await Admin.countDocuments();
    if (count > 0) {
      return res.status(403).json({ status: false, message: 'Admin already exists' });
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

module.exports = router;
