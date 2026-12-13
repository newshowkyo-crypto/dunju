/**
 * 素材完整性检查 - 校验数据库中所有素材 URL 是否可访问
 * 运行: node scripts/check-assets.js
 */
const http = require('http');
const mongoose = require('mongoose');
require('../config/env').loadEnv();

const checkUrl = (url) =>
  new Promise((resolve) => {
    if (!url) return resolve({ url, ok: true, note: 'empty' });
    const req = http.get(url, (res) => {
      res.resume();
      resolve({ url, ok: res.statusCode === 200, status: res.statusCode });
    });
    req.on('error', (e) => resolve({ url, ok: false, error: e.message }));
    req.setTimeout(10000, () => {
      req.destroy();
      resolve({ url, ok: false, error: 'timeout' });
    });
  });

const run = async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const db = mongoose.connection.db;

  const urls = new Set();

  const movies = await db.collection('movieseries').find({}).toArray();
  movies.forEach((m) => {
    if (m.banner) urls.add(m.banner);
    if (m.thumbnail) urls.add(m.thumbnail);
  });

  const videos = await db.collection('shortvideos').find({}).toArray();
  videos.forEach((v) => {
    if (v.videoImage) urls.add(v.videoImage);
    if (v.videoUrl) urls.add(v.videoUrl);
    if (v.subtitleUrls) Object.values(v.subtitleUrls).forEach((u) => urls.add(u));
  });

  console.log(`[CheckAssets] 共 ${urls.size} 个唯一 URL`);

  const base = process.env.UPLOAD_BASE || 'http://127.0.0.1:81';
  let fail = 0;
  for (const u of urls) {
    const full = u.startsWith('http') ? u : base + u;
    const r = await checkUrl(full);
    if (!r.ok) {
      fail++;
      console.log(`  FAIL [${r.status || r.error}] ${full}`);
    }
  }

  console.log(`[CheckAssets] 完成: ${urls.size - fail} OK, ${fail} FAIL`);
  process.exit(fail > 0 ? 1 : 0);
};

run();
