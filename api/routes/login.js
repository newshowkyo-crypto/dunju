const express = require('express');
const Admin = require('../models/Admin');

const router = express.Router();

// 原版合约：GET api/admin/login/fetchLoginOrNot → {data:{login:bool}}
// login=true 表示已存在管理员（显示登录），false 表示还没有（显示注册）
router.get('/fetchLoginOrNot', async (req, res) => {
  try {
    const count = await Admin.countDocuments();
    res.json({ status: true, message: 'Success', data: { login: count > 0 } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
