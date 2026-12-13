/**
 * 前端用户路由 —— 按原版合约组织为 `api/client/<模块>/<动作>`
 * 依据：原版 _app chunk 中的接口表（tO）逐条对齐。
 */
const express = require('express');

const router = express.Router();

router.use('/setting', require('./setting'));
router.use('/user', require('./user'));
router.use('/movieSeries', require('./movieSeries'));
router.use('/shortVideo', require('./shortVideo'));
router.use('/media', require('./media'));
router.use('/coinplan', require('./coinplan'));
router.use('/vipPlan', require('./vipPlan'));
router.use('/dailyCoinReward', require('./dailyCoinReward'));
router.use('/adRewardCoin', require('./adRewardCoin'));
router.use('/category', require('./category'));
router.use('/userVideoList', require('./userVideoList'));
router.use('/searchHistory', require('./searchHistory'));
router.use('/history', require('./history'));
router.use('/watchHistory', require('./watchHistory'));
router.use('/contentpage', require('./contentpage'));
router.use('/report', require('./report'));
router.use('/notification', require('./notification'));
// L46：归因事件上报（eventId 幂等，服务端转化类型不接受客户端上报）
router.use('/attribution', require('./attribution'));

module.exports = router;
