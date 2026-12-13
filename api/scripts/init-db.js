'use strict';

/**
 * 幂等生产初始化（L04）。
 *
 * 与 seed.js 的区别：init-db 不执行任何 deleteMany，只补建缺失的管理员、
 * 内容页、通知等演示基线数据；已存在的记录保持不变，用户余额/订单/流水不受影响。
 * 可重复执行。生产环境使用。
 *
 * CLI：node scripts/init-db.js [--status]
 */

const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { connectDB, disconnectDB } = require('../config/db');
// L41：CMS 富文本落库前统一净化（与读取端同口径）
const { sanitizeCmsHtml } = require('../services/cms-sanitizer');

// ---- 演示基线（与 seed.js 同源，但不做清空） ----

const CONTENT_PAGES = [
  {
    name: 'Disclaimer',
    title: '内容与年龄声明',
    sortOrder: 0,
    isActive: true,
    createdAt: new Date('2026-11-13T17:24:08.053Z'),
    updatedAt: new Date('2026-11-13T17:24:08.053Z'),
  },
  {
    name: 'Playback',
    title: '播放问题',
    sortOrder: 0,
    isActive: true,
    createdAt: new Date('2026-11-13T17:19:41.615Z'),
    updatedAt: new Date('2026-11-13T17:19:41.615Z'),
  },
  {
    name: 'Benefits',
    title: '会员权益说明',
    sortOrder: 0,
    isActive: true,
    createdAt: new Date('2026-11-13T17:17:04.076Z'),
    updatedAt: new Date('2026-11-13T17:17:04.076Z'),
  },
  {
    name: 'Contact',
    title: '联系我们',
    sortOrder: 0,
    isActive: true,
    createdAt: new Date('2026-11-13T17:13:21.571Z'),
    updatedAt: new Date('2026-11-13T17:13:21.571Z'),
  },
  {
    name: 'Team',
    title: '团队介绍',
    sortOrder: 0,
    isActive: true,
    createdAt: new Date('2026-11-13T17:10:49.169Z'),
    updatedAt: new Date('2026-11-13T17:10:49.169Z'),
  },
];

const NOTIFICATIONS = [
  {
    _id: new mongoose.Types.ObjectId('6af7480d853c8bab9b794aaa'),
    title: '新剧上线',
    description: '修仙类新剧上线，抢先一步观看！',
    image: '',
    type: 'system',
    isRead: false,
    isUnread: true,
    createdAt: new Date('2026-11-13T17:25:33.269Z'),
    updatedAt: new Date('2026-11-13T17:25:33.269Z'),
  },
  {
    _id: new mongoose.Types.ObjectId('6af73a95f1e1914433cf3872'),
    title: 'Lume短剧系统升级',
    description: '新多语种字幕',
    image: '',
    type: 'system',
    isRead: false,
    isUnread: true,
    createdAt: new Date('2026-11-13T16:28:05.407Z'),
    updatedAt: new Date('2026-11-13T16:28:05.407Z'),
  },
];

// 只读取内容字段，长描述由 seed.js 同源维护，此处以占位为空（幂等补建，可由后台编辑）。
const CONTENT_DESCRIPTIONS = {
  Disclaimer:
    '1. 内容说明\n本平台提供各类短剧内容，包括剧情演绎、虚构故事等，部分情节含暴力、悬疑、情感冲突等元素，仅作娱乐观赏之用，不代表平台立场。\n\n2. 年龄限制\n本平台内容适合18周岁及以上用户观看。未满18周岁的未成年人请在监护人陪同下使用，或选择适合其年龄的内容。',
  Playback:
    '遇到视频无法播放？先看以下常见解决方案。\n\n1. 视频卡顿 / 缓冲慢\n检查网络是否稳定，建议切换Wi-Fi或4G/5G；降低清晰度；关闭后台占用带宽的应用；清除缓存或重启。',
  Benefits:
    '开通会员，畅享以下专属权益：全站畅看、抢先看 / 提前解锁、高清画质、免广告、专属客服。',
  // L41：联系方式不再写死演示邮箱；统一占位符由读取端用 Setting.contactEmail 注入，
  // 缺正式配置时整块移除（fail-closed）。
  Contact: '想合作出品、投稿剧本、商务投放，或遇到播放问题？我们通常在3个工作日内回复。\n\n{{contactLines}}',
  Team:
    '我们是一支懂内容、懂流量、懂技术的短剧团队，从选题策划、拍摄制作到上线分发全链路自营。',
};

async function ensureAdmin(db, { email, password } = {}) {
  const adminEmail = String(email || process.env.ADMIN_EMAIL || '').trim();
  const adminPassword = String(password || process.env.SEED_ADMIN_PASSWORD || '').trim();
  const existing = await db.collection('admins').findOne({ email: adminEmail });
  if (existing) return { created: false, email: adminEmail };
  if (!adminEmail || !adminPassword) {
    throw new Error('初始化管理员需要 ADMIN_EMAIL 与非空密码（SEED_ADMIN_PASSWORD）');
  }
  const hashed = await bcrypt.hash(adminPassword, 10);
  const now = new Date();
  await db.collection('admins').insertOne({
    name: 'Admin',
    email: adminEmail,
    password: hashed,
    image: '',
    purchaseCode: '',
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  return { created: true, email: adminEmail };
}

async function ensureContentPages(db) {
  let inserted = 0;
  for (const page of CONTENT_PAGES) {
    const exists = await db.collection('contentpages').findOne({ name: page.name });
    if (exists) continue;
    await db.collection('contentpages').insertOne({
      ...page,
      icon: '',
      description: sanitizeCmsHtml(CONTENT_DESCRIPTIONS[page.name] || ''),
    });
    inserted += 1;
  }
  return { inserted };
}

async function ensureNotifications(db) {
  let inserted = 0;
  for (const notification of NOTIFICATIONS) {
    const exists = await db.collection('notifications').findOne({ _id: notification._id });
    if (exists) continue;
    await db.collection('notifications').insertOne(notification);
    inserted += 1;
  }
  return { inserted };
}

async function readInitState(db) {
  const [adminCount, contentPageCount, notificationCount, userCount, paymentCount] = await Promise.all([
    db.collection('admins').countDocuments(),
    db.collection('contentpages').countDocuments(),
    db.collection('notifications').countDocuments(),
    db.collection('users').countDocuments(),
    db.collection('paymenthistories').countDocuments(),
  ]);
  return { adminCount, contentPageCount, notificationCount, userCount, paymentCount };
}

async function initDatabase(db) {
  const admin = await ensureAdmin(db);
  const pages = await ensureContentPages(db);
  const notifications = await ensureNotifications(db);
  const state = await readInitState(db);
  return {
    adminCreated: admin.created,
    contentPagesInserted: pages.inserted,
    notificationsInserted: notifications.inserted,
    state,
  };
}

module.exports = {
  initDatabase,
  ensureAdmin,
  ensureContentPages,
  ensureNotifications,
  readInitState,
  CONTENT_PAGES,
  NOTIFICATIONS,
};

if (require.main === module) {
  const mode = process.argv[2];
  (async () => {
    await connectDB();
    const db = mongoose.connection.db;
    try {
      if (mode === '--status') {
        console.log(JSON.stringify(await readInitState(db), null, 2));
      } else {
        const result = await initDatabase(db);
        console.log(`[InitDb] ${JSON.stringify(result)}`);
      }
    } finally {
      await disconnectDB();
    }
  })().catch((error) => {
    console.error('[InitDb] 失败:', error.message);
    process.exitCode = 1;
    disconnectDB().finally(() => process.exit(1));
  });
}
