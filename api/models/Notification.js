const mongoose = require('mongoose');

// [推测] 原版 notification 模块的集合无法直接观测（后台无对应菜单），
// 字段按线上实测的 getInboxMessages 返回结构推断：
//   {_id, title, description, image, createdAt, isUnread}
// 线上实测（2026-11-14）：
//   - 不带 lastReadAt → 全部消息计为未读（unreadCount = total）
//   - 带 lastReadAt → 仅 createdAt 严格大于该时间的消息计为未读
//   - 返回按 createdAt 倒序；无 markInboxRead / markAllRead 路由（均 404）
const notificationSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    title: { type: String, default: '', trim: true },
    description: { type: String, default: '', trim: true },
    image: { type: String, default: '', trim: true },
    message: { type: String, default: '', trim: true },
    type: { type: String, default: 'system', trim: true },
    isRead: { type: Boolean, default: false },
    isUnread: { type: Boolean, default: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Notification', notificationSchema);
