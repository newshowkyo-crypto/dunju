const express = require('express');
const Notification = require('../../models/Notification');
const { clientAuth } = require('../../middlewares/auth');

const router = express.Router();

// 对齐原版 notification/getInboxUnreadCount
// 线上实测（2026-11-14）：不带 lastReadAt 时返回全部未读（当前 2）；
// 带 lastReadAt 时按 createdAt > lastReadAt 严格比较（等于不算未读）。
// 返回：{ status, message, unreadCount }
router.get('/getInboxUnreadCount', clientAuth, async (req, res) => {
  try {
    const { lastReadAt } = req.query;
    const filter = {};
    if (lastReadAt) {
      const since = new Date(lastReadAt);
      if (!Number.isNaN(since.getTime())) filter.createdAt = { $gt: since };
    }
    const unreadCount = await Notification.countDocuments(filter);
    res.json({ status: true, message: 'Success', unreadCount });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 notification/getInboxMessages
// 线上实测（2026-11-14，1.14.170.227:81）：
//   GET /api/client/notification/getInboxMessages[?lastReadAt=]
//   → { status:true, message:'Success', total, unreadCount, data:[...] }
//   data 字段顺序 {_id,title,description,image,createdAt,isUnread}，按 createdAt 倒序；
//   isUnread/unreadCount 均为「createdAt 严格大于 lastReadAt」的实时计算值，
//   无 lastReadAt 时全部计为未读；服务端无 markInboxRead/markAllRead（404）。
router.get('/getInboxMessages', clientAuth, async (req, res) => {
  try {
    const { lastReadAt } = req.query;
    let since = null;
    if (lastReadAt) {
      const parsed = new Date(lastReadAt);
      if (!Number.isNaN(parsed.getTime())) since = parsed;
    }
    const list = await Notification.find({}).sort({ createdAt: -1 }).lean();
    const data = list.map((n) => ({
      _id: n._id,
      title: n.title || '',
      description: n.description || n.message || '',
      image: n.image || '',
      createdAt: n.createdAt,
      isUnread: since ? new Date(n.createdAt).getTime() > since.getTime() : true,
    }));
    const unreadCount = data.filter((d) => d.isUnread).length;
    res.json({ status: true, message: 'Success', total: data.length, unreadCount, data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
