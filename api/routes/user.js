const express = require('express');
const User = require('../models/User');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

// 对齐原版用户合约的展示字段（username/gender/lastLogin 等原版字段在复刻版内联映射）
function toAdminUser(u) {
  return {
    _id: u._id,
    name: u.name,
    username: u.username || u.name,
    gender: u.gender || '',
    profilePic: u.profilePic || u.profileImage || u.image || '',
    uniqueId: u.uniqueId || '',
    coin: u.coin,
    isVip: u.isVip,
    isBlock: u.isBlocked,
    date: u.date || u.createdAt,
    lastLogin: u.lastLogin || '',
    loginType: u.loginType,
  };
}

// 用户列表（原版合约：start/limit/startDate/endDate/search）
router.get('/getUsersByAdmin', async (req, res) => {
  try {
    const { start = 1, limit = 20, startDate = 'All', endDate = 'All', search = '' } = req.query;
    const page = Math.max(1, Number(start) || 1);
    const size = Math.max(1, Number(limit) || 20);
    const filter = {};
    if (search && search !== 'All') {
      filter.$or = [
        { name: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
        { uniqueId: { $regex: search, $options: 'i' } },
      ];
    }
    if (startDate && startDate !== 'All') filter.createdAt = { $gte: new Date(startDate) };
    if (endDate && endDate !== 'All') {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      filter.createdAt = { ...(filter.createdAt || {}), $lte: end };
    }
    const totalUsers = await User.countDocuments(filter);
    const rows = await User.find(filter).select('-password').sort({ createdAt: -1 }).skip((page - 1) * size).limit(size);
    res.json({ status: true, message: 'Retrive Users Successfully.', data: { user: rows.map(toAdminUser), totalUsers } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 用户资料（原版合约：?userId=）
router.get('/retriveUserProfile', async (req, res) => {
  try {
    const u = await User.findById(req.query.userId).select('-password');
    if (!u) return res.json({ status: false, message: 'User not found' });
    const doc = u.toObject();
    doc.profilePic = doc.profilePic || doc.profileImage || doc.image || '';
    doc.coin = doc.coin ?? doc.coins ?? 0;
    doc.isVip = doc.isVip || !!doc.planExpiry;
    doc.loginTypeText = ['', 'MOBILE_NUMBER', 'GOOGLE', 'QUICK', 'APPLE'][doc.loginType] || 'MOBILE_NUMBER';
    res.json({ status: true, message: 'Retrive User Profile Successfully.', data: { userInfo: doc } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 修改用户信息（原版合约：body {name, userId}）
router.put('/modifyUserInfo', async (req, res) => {
  try {
    const { name, userId } = req.body;
    if (!name || !userId) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    const user = await User.findByIdAndUpdate(userId, { name }, { new: true }).select('-password');
    if (!user) return res.json({ status: false, message: 'User not found' });
    res.json({ status: true, message: 'User updated successfully.', data: toAdminUser(user) });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 封禁/解封（兼容路径参数与 ?userId=）
router.put('/isBlock/:id', async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.json({ status: false, message: 'User not found' });
    user.isBlocked = !user.isBlocked;
    await user.save();
    res.json({ status: true, message: 'User block status updated.', data: toAdminUser(user) });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

router.put('/isBlock', async (req, res) => {
  try {
    const user = await User.findById(req.query.userId);
    if (!user) return res.json({ status: false, message: 'User not found' });
    user.isBlocked = !user.isBlocked;
    await user.save();
    res.json({ status: true, message: 'User block status updated.', data: toAdminUser(user) });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 删除用户
router.delete('/delete/:id', async (req, res) => {
  try {
    await User.findByIdAndDelete(req.params.id);
    res.json({ status: true, message: 'User deleted' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
