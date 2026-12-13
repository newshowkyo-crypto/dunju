/**
 * 数据导入脚本（演示重建）- 将素材采集目录中的数据导入 MongoDB。
 * 仅允许在显式许可的独立演示库上执行：生产目标恒拒绝。
 * 运行: SEED_ALLOW_REBUILD=true npm run seed
 */
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
require('../config/env').loadEnv();
const { guardSeed } = require('./db-guard');
// L41：CMS 富文本落库前统一净化（与读取端同口径）
const { sanitizeCmsHtml } = require('../services/cms-sanitizer');

// 清空+重建属于破坏性操作，先按数据库分类与显式开关做门禁。
// SEED_TARGET_CLASSIFICATION：本次目标库的分类结果（production/preproduction/demo/development/unknown）。
// DEMO_DATABASE_PATTERN：仅名称命中演示模式（demo/smoke/test/sample/…）才允许重建。
const seedDecision = guardSeed({ nodeEnv: process.env.NODE_ENV, mongoUri: process.env.MONGO_URI });
if (!seedDecision.allowed) {
  console.error(`[Seed] 已拒绝：目标=${process.env.MONGO_URI}，分类=${seedDecision.classification}`);
  for (const reason of seedDecision.reasons) console.error(`[Seed] 原因: ${reason}`);
  console.error('[Seed] 如需在独立演示库重建，请设置 SEED_ALLOW_REBUILD=true；生产目标任何情况下都不放行。');
  process.exit(1);
}
console.log(`[Seed] 守卫放行：${seedDecision.reasons.join('；')}`);

const ASSET_DIR = path.join(__dirname, '..', '..', '素材采集');
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads', 'LumeDrama', 'admin');

// 读取 JSON 文件
const readJSON = (file) => {
  const full = path.join(ASSET_DIR, file);
  if (!fs.existsSync(full)) {
    console.warn(`[Seed] 文件不存在: ${file}`);
    return null;
  }
  return JSON.parse(fs.readFileSync(full, 'utf8'));
};

// 复制素材文件到上传目录
const copyAssets = () => {
  const copyDir = (src, dest) => {
    if (!fs.existsSync(src)) return;
    if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
    for (const file of fs.readdirSync(src)) {
      const srcFile = path.join(src, file);
      const destFile = path.join(dest, file);
      if (fs.statSync(srcFile).isFile() && !fs.existsSync(destFile)) {
        fs.copyFileSync(srcFile, destFile);
      }
    }
  };

  copyDir(path.join(ASSET_DIR, '图片', 'banner'), path.join(UPLOAD_DIR, 'filmBanner'));
  copyDir(path.join(ASSET_DIR, '图片', 'poster'), path.join(UPLOAD_DIR, 'filmPoster'));
  copyDir(path.join(ASSET_DIR, '图片', 'episode'), path.join(UPLOAD_DIR, 'episodeImage'));
  copyDir(path.join(ASSET_DIR, '图片', 'ui'), path.join(UPLOAD_DIR, 'ui'));
  copyDir(path.join(ASSET_DIR, '图片', 'admin'), path.join(UPLOAD_DIR, 'admin'));
  copyDir(path.join(ASSET_DIR, '视频'), path.join(UPLOAD_DIR, 'episodeImage'));
  copyDir(path.join(ASSET_DIR, '字幕'), path.join(UPLOAD_DIR, 'episodeSrt'));
  console.log('[Seed] 素材文件复制完成');
};

// 将素材 URL 转换为本地路径
const toLocalUrl = (url) => {
  if (!url) return '';
  // 提取路径部分 /uploads/...
  const match = url.match(/\/uploads\/(.+)$/);
  if (match) return `/uploads/${match[1]}`;
  return url;
};

const seed = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI);
    console.log('[Seed] 数据库已连接');

    const db = mongoose.connection.db;

    // 清空集合
    const collections = [
      'admins', 'categories', 'movieseries', 'shortvideos', 'users',
      'coinplans', 'vipplans', 'adrewards', 'dailyrewards', 'reportreasons',
      'currencies', 'settings', 'watchhistories', 'uservideolists',
      'coinhistories', 'searchhistories', 'unlockhistories', 'paymenthistories',
      'notifications',
    ];
    for (const name of collections) {
      try { await db.collection(name).deleteMany({}); } catch (e) {}
    }
    console.log('[Seed] 旧数据已清空');

    // 1. 管理员
    const bcrypt = require('bcryptjs');
    const hashedPassword = await bcrypt.hash('123456', 10);
    await db.collection('admins').insertOne({
      name: 'Admin',
      email: 'admin',
      password: hashedPassword,
      image: '',
      purchaseCode: '',
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    console.log('[Seed] 管理员已创建 (admin / 123456)');

    // 2. 分类
    const categoryData = readJSON('category.json');
    if (categoryData?.data?.length) {
      const cats = categoryData.data.map((c) => ({
        ...c,
        _id: new mongoose.Types.ObjectId(c._id),
        createdAt: new Date(c.createdAt),
        updatedAt: new Date(c.updatedAt),
      }));
      await db.collection('categories').insertMany(cats);
      console.log(`[Seed] 分类 ${cats.length} 条`);
    }

    // 3. 剧集
    const movieData = readJSON('movieSeries.json');
    if (movieData?.data?.length) {
      // 原版后台 filmList 按 createdAt 升序返回（聂小倩 → 测试影片 → 玫瑰荆棘 → … → 澳圈财阀），
      // 采集数据未包含 createdAt，故按采集顺序（= 原版 _id 降序）以 +1s 递增写入。
      // 注意：C 端各列表接口已改为直接按 _id 排序（见 routes/client/movieSeries.js 顶部说明），
      // 这里的 createdAt 只服务于后台列表等仍按时间排序的场景。
      const MOVIE_CREATED_BASE = Date.UTC(2026, 8, 18, 0, 0, 0); // 2026-09-18T00:00:00.000Z
      // 首页 hero 轮播 = movieSeries/fetchMoviesSeries，只返回 isAutoAnimateBanner === true 的剧集。
      // 线上原版实测（2026-11-13 复核）：hero 共 3 张 —— 春和景明 / 直播开局一句话气哭校花 / 她有点不乖；
      // 三张配图均为各自 filmPoster，与采集快照逐一对应。但采集快照 movieSeries.json 中
      // 「直播开局一句话气哭校花」的 isAutoAnimateBanner 为 false（快照与线上不一致），
      // 若照快照播种 hero 只剩 2 张，与线上不符。以线上为准，这里对快照值做修正。
      const HERO_FLAG_FIX = { '直播开局一句话气哭校花': true };
      const movies = movieData.data.map((m, i) => {
        const { _id, ...rest } = m;
        return {
          ...rest,
          _id: new mongoose.Types.ObjectId(_id),
          banner: toLocalUrl(m.banner),
          thumbnail: toLocalUrl(m.thumbnail),
          categoryId: m.categoryId ? new mongoose.Types.ObjectId(m.categoryId) : null,
          releaseDate: new Date(m.releaseDate),
          isAutoAnimateBanner: HERO_FLAG_FIX[m.name] ?? !!m.isAutoAnimateBanner,
          createdAt: new Date(m.createdAt || MOVIE_CREATED_BASE + i * 1000),
          updatedAt: new Date(m.updatedAt || Date.now()),
        };
      });
      await db.collection('movieseries').insertMany(movies);
      console.log(`[Seed] 剧集 ${movies.length} 条`);
    }

    // 4. 视频
    const videoData = readJSON('shortVideo_all.json');
    if (videoData?.data?.length) {
      const videos = videoData.data.map((v) => {
        const { _id, ...rest } = v;
        const subtitleUrls = {};
        if (v.subtitleUrls) {
          for (const [lang, url] of Object.entries(v.subtitleUrls)) {
            subtitleUrls[lang] = toLocalUrl(url);
          }
        }
        return {
          ...rest,
          _id: new mongoose.Types.ObjectId(_id),
          movieSeries: {
            _id: new mongoose.Types.ObjectId(v.movieSeries._id),
            name: v.movieSeries.name || '',
          },
          videoImage: toLocalUrl(v.videoImage),
          videoUrl: toLocalUrl(v.videoUrl),
          subtitleUrls,
          releaseDate: new Date(v.releaseDate),
          createdAt: new Date(v.createdAt || Date.now()),
          updatedAt: new Date(v.updatedAt || Date.now()),
        };
      });
      await db.collection('shortvideos').insertMany(videos);
      console.log(`[Seed] 视频 ${videos.length} 条`);
    }

    // 5. 金币套餐
    const coinData = readJSON('coinPlan.json');
    if (coinData?.data?.length) {
      const plans = coinData.data.map((p) => ({
        ...p,
        _id: new mongoose.Types.ObjectId(p._id),
        createdAt: new Date(p.createdAt),
        updatedAt: new Date(p.updatedAt),
      }));
      await db.collection('coinplans').insertMany(plans);
      console.log(`[Seed] 金币套餐 ${plans.length} 条`);
    }

    // 6. VIP 套餐
    const vipData = readJSON('vipPlan.json');
    if (vipData?.data?.length) {
      const plans = vipData.data.map((p) => ({
        ...p,
        _id: new mongoose.Types.ObjectId(p._id),
        createdAt: new Date(p.createdAt),
        updatedAt: new Date(p.updatedAt),
      }));
      await db.collection('vipplans').insertMany(plans);
      console.log(`[Seed] VIP 套餐 ${plans.length} 条`);
    }

    // 7. 广告奖励
    const adData = readJSON('adReward.json');
    if (adData?.data?.length) {
      const rewards = adData.data.map((r) => ({
        ...r,
        _id: new mongoose.Types.ObjectId(r._id),
        createdAt: new Date(r.createdAt),
        updatedAt: new Date(r.updatedAt),
      }));
      await db.collection('adrewards').insertMany(rewards);
      console.log(`[Seed] 广告奖励 ${rewards.length} 条`);
    }

    // 8. 每日奖励
    const dailyData = readJSON('dailyReward.json');
    if (dailyData?.data?.length) {
      const rewards = dailyData.data.map((r) => ({
        ...r,
        _id: new mongoose.Types.ObjectId(r._id),
        createdAt: new Date(r.createdAt),
        updatedAt: new Date(r.updatedAt),
      }));
      await db.collection('dailyrewards').insertMany(rewards);
      console.log(`[Seed] 每日奖励 ${rewards.length} 条`);
    }

    // 9. 举报原因
    const reportData = readJSON('reportReason.json');
    if (reportData?.data?.length) {
      const reasons = reportData.data.map((r) => ({
        ...r,
        _id: new mongoose.Types.ObjectId(r._id),
        createdAt: new Date(r.createdAt),
        updatedAt: new Date(r.updatedAt),
      }));
      await db.collection('reportreasons').insertMany(reasons);
      console.log(`[Seed] 举报原因 ${reasons.length} 条`);
    }

    // 10. 货币
    const currencyData = readJSON('currency.json');
    if (currencyData?.data?.length) {
      const currencies = currencyData.data.map((c) => ({
        ...c,
        _id: new mongoose.Types.ObjectId(c._id),
        createdAt: new Date(c.createdAt),
        updatedAt: new Date(c.updatedAt),
      }));
      await db.collection('currencies').insertMany(currencies);
      console.log(`[Seed] 货币 ${currencies.length} 条`);
    }

    // 11. 设置（敏感密钥留空）
    const settingData = readJSON('setting.json');
    if (settingData?.data) {
      const { _id, ...rest } = settingData.data;
      // 清空敏感字段
      // 注意：stripePublishableKey 是 Stripe 的「可公开密钥」（pk_test_ 前缀，按设计随前端公开），
      // 原版后台已配置且 /shopping 依赖它决定是否渲染 Stripe 卡号区，故按素材原样保留；
      // stripeSecretKey 属机密，一律留空 —— 复刻版后端无密钥即走沙箱发放，不接入真实扣款。
      rest.stripeSecretKey = '';
      rest.razorPayId = '';
      rest.razorSecretKey = '';
      rest.flutterWaveId = '';
      rest.privateKey = {};
      rest.resendApiKey = '';
      rest.awsAccessKey = '';
      rest.awsSecretKey = '';
      rest.doAccessKey = '';
      rest.doSecretKey = '';
      rest.baiduApiKey = '';
      rest.baiduSecretKey = '';
      rest.baiduTranslateAppId = '';
      rest.baiduTranslateSecret = '';
      rest.aliyunTranslateAccessKeyId = '';
      rest.aliyunTranslateAccessKeySecret = '';
      rest.privacyPolicyLink = '';
      rest.termsOfUsePolicyLink = '';
      // 页脚联系胶囊与两行文案：线上原版设置实测值（2026-11-14）。
      // 链接沿用原版占位符（原版后台即为此值），标题/副标题为中文原文。
      rest.tgChannelUrl = 'https://t.me/XXXXXX';
      rest.tgChannelTitle = 'Telegram 官方频道';
      rest.tgChannelSubtitle = '加入频道，抢先看剧';
      rest.tgSupportUrl = 'https://t.me/XXXXXX';
      rest.tgSupportTitle = 'Telegram 客服';
      rest.tgSupportSubtitle = '付款、账号或播放问题';
      rest.waSupportUrl = 'https://wa.me/XXXXXX';
      rest.waSupportTitle = 'WhatsApp 客服';
      rest.waSupportSubtitle = '付款、账号或播放问题';
      rest.footerDisclaimer = 'Lume 仅供 18 岁以上成人观看。';
      rest.footerCopyright = '© 2026 Lume · v1.0.0';
      await db.collection('settings').insertOne({
        ...rest,
        createdAt: new Date(rest.createdAt || Date.now()),
        updatedAt: new Date(),
      });
      console.log('[Seed] 设置已导入（敏感密钥已清空）');
    }

    // 12. 内容页（CMS）——按线上原版 contentpage/retrieveContentPages 的实测数据原样录入
    // （2026-11-14 复核）：原版共 5 页，名称为单个英文单词、sort 均为 0，
    // 接口按 createdAt 倒序返回（Disclaimer → Playback → Benefits → Contact → Team），
    // 移动端页脚再按该顺序渲染链接并用 /cms?s=<name> 跳转。
    const contentPageCount = await db.collection('contentpages').countDocuments();
    if (contentPageCount === 0) {
      const contentPages = [
        {
          name: 'Disclaimer',
          title: '内容与年龄声明',
          icon: '',
          description:
            '1. 内容说明\n本平台提供各类短剧内容，包括剧情演绎、虚构故事等，部分情节含暴力、悬疑、情感冲突等元素，仅作娱乐观赏之用，不代表平台立场。\n\n2. 年龄限制\n本平台内容适合18周岁及以上用户观看。未满18周岁的未成年人请在监护人陪同下使用，或选择适合其年龄的内容。\n\n3. 未成年人保护\n\n平台设有青少年模式，家长可在「设置—青少年模式」中开启，限制观看内容与使用时长。\n\n未成年人充值消费需经监护人同意。\n\n如发现未成年人未经许可使用，请联系客服协助处理。\n\n4. 内容审核\n平台对所有上线内容进行审核，严禁违法违规、低俗色情、暴力血腥等不良内容。用户如发现违规内容，可通过「举报」入口反馈。\n\n5. 免责声明\n短剧情节均为虚构，如有雷同纯属巧合。用户因模仿剧中行为造成的后果，平台不承担责任。请理性观看，切勿模仿。\n\n6. 版权声明\n平台所有内容受版权保护，未经授权禁止转载、录制、传播。侵权必究。',
          sortOrder: 0,
          isActive: true,
          createdAt: new Date('2026-11-13T17:24:08.053Z'),
          updatedAt: new Date('2026-11-13T17:24:08.053Z'),
        },
        {
          name: 'Playback',
          title: '播放问题',
          icon: '',
          description:
            '遇到视频无法播放？先看以下常见解决方案。\n\n1. 视频卡顿 / 缓冲慢\n\n检查网络是否稳定，建议切换Wi-Fi或4G/5G\n\n降低清晰度（如从1080P切到720P）\n\n关闭后台占用带宽的应用\n\n清除缓存或重启\n\n2. 视频无法播放 / 黑屏\n\n刷新页面或重新进入剧集\n\n更换浏览器（推荐Chrome/Edge最新版）\n\n确认所在地区是否支持该内容\n\n3. 没有声音\n\n检查设备音量及静音开关\n\n确认视频播放器音量未调至最低\n\n尝试切换其他剧集测试',
          sortOrder: 0,
          isActive: true,
          createdAt: new Date('2026-11-13T17:19:41.615Z'),
          updatedAt: new Date('2026-11-13T17:19:41.615Z'),
        },
        {
          name: 'Benefits',
          title: '会员权益说明',
          icon: '',
          description:
            '员权益\n\n开通会员，畅享以下专属权益：\n\n1. 全站畅看\n会员期内可观看全站所有短剧，无需单独付费解锁。\n\n2. 抢先看 / 提前解锁\n新剧上线优先观看，部分剧集可提前解锁最新集数。\n\n3. 高清画质\n支持1080P高清播放，画面更清晰流畅。\n\n4. 免广告\n观看全程无贴片广告，追剧不打断。\n\n5. 专属客服\n会员享有优先客服通道，问题快速响应。',
          sortOrder: 0,
          isActive: true,
          createdAt: new Date('2026-11-13T17:17:04.076Z'),
          updatedAt: new Date('2026-11-13T17:17:04.076Z'),
        },
        {
          name: 'Contact',
          title: '联系我们',
          icon: '',
          // L41：联系方式不再写死演示邮箱/电话；统一占位符由读取端用 Setting.contactEmail
          // 注入，缺正式配置时整块移除（fail-closed）。
          description:
            '想合作出品、投稿剧本、商务投放，或遇到播放问题？我们通常在3个工作日内回复。\n\n{{contactLines}}',
          sortOrder: 0,
          isActive: true,
          createdAt: new Date('2026-11-13T17:13:21.571Z'),
          updatedAt: new Date('2026-11-13T17:13:21.571Z'),
        },
        {
          name: 'Team',
          title: '团队介绍',
          icon: '',
          description:
            '我们是一支懂内容、懂流量、懂技术的短剧团队，从选题策划、拍摄制作到上线分发全链路自营。核心成员均来自影视与互联网平台，平均从业8年以上。\n\n张伟 — 创始人 & CEO。10年影视内容与平台运营经验，曾主导多部爆款短剧从0到1。\n\n李娜 — 内容总编。专注短剧选题与剧本打磨，操盘过50+部上线作品，擅长甜宠、逆袭、悬疑赛道。\n\n王强 — 技术负责人。负责播放平台与推荐系统开发，擅长高并发播放与个性化分发。\n\n赵敏 — 制片负责人。统筹拍摄、演员与后期，平均单部制作周期控制在15天内。',
          sortOrder: 0,
          isActive: true,
          createdAt: new Date('2026-11-13T17:10:49.169Z'),
          updatedAt: new Date('2026-11-13T17:10:49.169Z'),
        },
      ];
      const safeContentPages = contentPages.map((p) => ({
        ...p,
        description: sanitizeCmsHtml(p.description),
      }));
      await db.collection('contentpages').insertMany(safeContentPages);
      console.log(`[Seed] 内容页 ${contentPages.length} 条`);
    }

    // 13. 站内通知（对齐原版 /api/client/notification/getInboxMessages 的两条数据）
    {
      const notifications = [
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
      await db.collection('notifications').insertMany(notifications);
      console.log(`[Seed] 站内通知 ${notifications.length} 条`);
    }

    // 14. 复制素材文件
    copyAssets();

    console.log('\n[Seed] ===== 导入完成 =====');
    console.log('管理员: admin / 123456');
    process.exit(0);
  } catch (err) {
    console.error('[Seed] 失败:', err);
    process.exit(1);
  }
};

seed();
