const express = require('express');
const User = require('../models/User');
const { isVipActive } = require('../services/playback-policy');
const { adminAuth } = require('../middlewares/auth');
const { validId, parsePage } = require('../lib/read-policy');

const router = express.Router();
router.use(adminAuth);

const MAX_LIST_LIMIT = 100;
const MAX_SEARCH_LENGTH = 100;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 对齐原版用户合约的展示字段（username/gender/lastLogin 等原版字段在复刻版内联映射）
function toAdminUser(u) {
  return {
    _id: u._id,
    name: u.name,
    username: u.username || u.name,
    gender: u.gender || '',
    profilePic: u.profilePic || u.profileImage || u.image || '',
    uniqueId: u.uniqueId || '',
    coin: u.coins ?? u.coin ?? 0,
    isVip: isVipActive(u),
    isBlock: u.isBlocked,
    date: u.date || u.createdAt,
    lastLogin: u.lastLogin || '',
    loginType: u.loginType,
  };
}

// L15：日期过滤参数校验（'All' 或合法 YYYY-MM-DD，且 end 不早于 start）
function buildDateFilter(startDate, endDate) {
  const fromAll = !startDate || startDate === 'All';
  const toAll = !endDate || endDate === 'All';
  if (fromAll && toAll) return { ok: true, filter: {} };
  if (fromAll !== toAll) return { ok: false, message: 'startDate/endDate 必须同时提供或同时为 All' };
  const pattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!pattern.test(startDate) || !pattern.test(endDate)) {
    return { ok: false, message: '日期格式须为 YYYY-MM-DD' };
  }
  const start = new Date(`${startDate}T00:00:00.000Z`);
  const end = new Date(`${endDate}T00:00:00.000Z`);
  if (
    Number.isNaN(start.getTime()) ||
    Number.isNaN(end.getTime()) ||
    start.toISOString().slice(0, 10) !== startDate ||
    end.toISOString().slice(0, 10) !== endDate
  ) {
    return { ok: false, message: '日期无效' };
  }
  if (end < start) return { ok: false, message: 'endDate 不得早于 startDate' };
  end.setUTCHours(23, 59, 59, 999);
  return { ok: true, filter: { createdAt: { $gte: start, $lte: end } } };
}

// 用户列表（原版合约：start/limit/startDate/endDate/search）
router.get('/getUsersByAdmin', async (req, res) => {
  try {
    const { search = '' } = req.query;
    const { start, limit } = parsePage(req.query, { defaultLimit: 20, maxLimit: MAX_LIST_LIMIT });
    const filter = {};
    if (search && search !== 'All') {
      if (String(search).length > MAX_SEARCH_LENGTH) {
        return res.status(400).json({ status: false, message: 'search 超长' });
      }
      const safe = escapeRegExp(search);
      filter.$or = [
        { name: { $regex: safe, $options: 'i' } },
        { email: { $regex: safe, $options: 'i' } },
        { uniqueId: { $regex: safe, $options: 'i' } },
        ...(validId(search) ? [{ _id: search }] : []),
      ];
    }
    const dateFilter = buildDateFilter(req.query.startDate, req.query.endDate);
    if (!dateFilter.ok) {
      return res.status(400).json({ status: false, message: dateFilter.message });
    }
    Object.assign(filter, dateFilter.filter);

    const totalUsers = await User.countDocuments(filter);
    const rows = await User.find(filter)
      .select('-password')
      .sort({ createdAt: -1, _id: -1 })
      .skip((start - 1) * limit)
      .limit(limit);
    res.json({ status: true, message: 'Retrive Users Successfully.', data: { user: rows.map(toAdminUser), totalUsers } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 用户资料（原版合约：?userId=）
router.get('/retriveUserProfile', async (req, res) => {
  try {
    if (!validId(req.query.userId)) {
      return res.status(400).json({ status: false, message: 'Invalid userId !' });
    }
    const u = await User.findById(req.query.userId).select('-password');
    if (!u) return res.json({ status: false, message: 'User not found' });
    const doc = u.toObject();
    doc.profilePic = doc.profilePic || doc.profileImage || doc.image || '';
    doc.coin = doc.coins ?? doc.coin ?? 0;
    doc.isVip = isVipActive(doc);
    doc.loginTypeText = doc.isAnonymouse ? 'QUICK' : ['', 'EMAIL', 'GOOGLE', 'QUICK', 'APPLE'][doc.loginType] || '';
    res.json({ status: true, message: 'Retrive User Profile Successfully.', data: { userInfo: doc } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 修改用户信息（原版合约：body {name, userId}）
// L15：仅允许修改 name（白名单），并校验 userId/name。
router.put('/modifyUserInfo', async (req, res) => {
  try {
    const { name, userId } = req.body || {};
    if (!validId(userId)) return res.status(400).json({ status: false, message: 'Invalid userId !' });
    if (typeof name !== 'string' || !name.trim() || name.length > 60) {
      return res.status(400).json({ status: false, message: 'name 必须为 1-60 字符' });
    }
    const user = await User.findByIdAndUpdate(userId, { name: name.trim() }, { new: true }).select('-password');
    if (!user) return res.json({ status: false, message: 'User not found' });
    res.json({ status: true, message: 'User updated successfully.', data: toAdminUser(user) });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 封禁/解封（兼容路径参数与 ?userId=；可选显式 isBlocked）
router.put('/isBlock/:id', async (req, res) => {
  try {
    await setBlockStatus(req.params.id, req.body?.isBlocked, res);
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

router.put('/isBlock', async (req, res) => {
  try {
    await setBlockStatus(req.query.userId, req.body?.isBlocked, res);
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

async function setBlockStatus(id, explicit, res) {
  if (!validId(id)) {
    res.status(400).json({ status: false, message: 'Invalid userId !' });
    return;
  }
  const user = await User.findById(id);
  if (!user) {
    res.json({ status: false, message: 'User not found' });
    return;
  }
  if (explicit === undefined) {
    user.isBlocked = !user.isBlocked;
  } else if (typeof explicit === 'boolean') {
    user.isBlocked = explicit;
  } else {
    res.status(400).json({ status: false, message: 'isBlocked 必须为布尔值' });
    return;
  }
  await user.save();
  res.json({ status: true, message: 'User block status updated.', data: toAdminUser(user) });
}

// 删除用户
router.delete('/delete/:id', async (req, res) => {
  try {
    if (!validId(req.params.id)) {
      return res.status(400).json({ status: false, message: 'Invalid userId !' });
    }
    await User.findByIdAndDelete(req.params.id);
    res.json({ status: true, message: 'User deleted' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
