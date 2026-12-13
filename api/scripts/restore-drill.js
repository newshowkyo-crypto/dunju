'use strict';

/**
 * L51 备份恢复与素材交接演练（可复跑）。
 *
 * 在隔离库上一次性完成：合成夹具（可选）→ EJSON 备份 → 清空目标库 → 恢复 →
 * 媒体包导入 → 数据指纹/余额/订单/剧集/素材核对 → RTO 与恢复窗口指标。
 *
 * 用法：
 *   node scripts/restore-drill.js --source <源库URI> --target <目标库URI> \
 *        --uploads <目标uploads目录> [--fixture] [--package <媒体包目录>] [--report <json>]
 *
 * 安全边界：
 * - 仅允许 demo / development 分类的隔离库（见 db-guard），生产、预发布、
 *   裸名生产库与「同源同库」一律拒绝；
 * - 会清空目标库，故只用于隔离演练；正式恢复请走 migrate.js restore（不 drop 已有数据时需人工确认）；
 * - 演练产生的媒体包默认取自仓库内真实小素材；缺失时才生成合成字节并在报告中标注 synthetic。
 *
 * 退出码：0 全部通过；1 演练或核对失败；2 参数/环境守卫失败。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const mongoose = require('mongoose');

const { EJSON } = require('bson');
const {
  backupToFile,
  restoreFromFile,
} = require('./migrate');
const {
  MEDIA_PACKAGE_FORMAT,
  importPackage,
  collectAssetUrls,
} = require('./import-assets');
const { classifyDatabaseName, databaseNameFromUri } = require('./db-guard');

const DRILL_FORMAT = 'lumedrama-restore-drill@1';
const BACKUP_FORMAT = 'lumedrama-db-backup@1';
const ALLOWED_CLASSES = new Set(['demo', 'development']);
const API_UPLOADS_ROOT = path.resolve(__dirname, '..', 'uploads');

// 1×1 PNG（真实图片字节），用于缺少真实图片样本时的兜底。
const FALLBACK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);
const FALLBACK_SRT = '1\n00:00:01,000 --> 00:00:03,000\nLumeDrama restore drill sample\n';
const FALLBACK_MP4 = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]),
  Buffer.from('restore-drill-fixture-video'),
]);

function parseArgs(argv = process.argv.slice(2)) {
  const value = (name) => {
    const i = argv.indexOf(name);
    return i !== -1 ? argv[i + 1] : null;
  };
  const flag = (name) => argv.includes(name);
  const positional = argv.filter((a, i) => !a.startsWith('--') && !(argv[i - 1] || '').startsWith('--'));
  for (const token of argv) {
    if (token.startsWith('--') && ![
      '--source', '--target', '--uploads', '--fixture', '--package', '--report', '--help',
    ].includes(token)) {
      throw new Error(`未知参数：${token}`);
    }
  }
  if (flag('--help') || positional.length) {
    if (!flag('--help')) throw new Error('不接受位置参数');
    return {
      help: true,
      sourceUri: value('--source'),
      targetUri: value('--target'),
      uploadsRoot: value('--uploads'),
      packageDir: value('--package'),
      reportPath: value('--report'),
      fixture: false,
    };
  }
  return {
    help: false,
    sourceUri: value('--source'),
    targetUri: value('--target'),
    uploadsRoot: value('--uploads'),
    packageDir: value('--package'),
    reportPath: value('--report'),
    fixture: flag('--fixture'),
  };
}

/** 目标守卫：分类必须为 demo/development，且源与目标不得是同库。 */
function classifyTargets({ sourceUri, targetUri }) {
  const reasons = [];
  if (!sourceUri || !targetUri) reasons.push('必须同时提供 --source 与 --target');
  if (sourceUri && targetUri) {
    const normalize = (uri) => uri.replace(/\/+$/, '').toLowerCase();
    if (normalize(sourceUri) === normalize(targetUri)) reasons.push('源库与目标库相同，拒绝原地「恢复」');
  }
  const classes = {};
  for (const [role, uri] of [['source', sourceUri], ['target', targetUri]]) {
    if (!uri) continue;
    let name;
    try {
      name = databaseNameFromUri(uri);
    } catch (error) {
      reasons.push(`${role} 库 URI 无法解析：${error.message}`);
      continue;
    }
    const classification = classifyDatabaseName(name);
    classes[role] = classification;
    if (!ALLOWED_CLASSES.has(classification)) {
      reasons.push(`${role} 库分类为 ${classification}，本演练只接受 demo/development 隔离库`);
    }
  }
  return { ok: reasons.length === 0, reasons, classifications: classes };
}

/** 稳定序列化：对象键排序，数组保持顺序（文档已按 _id 排序后再投影）。 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/**
 * 数据指纹：覆盖用户余额、流水、订单、剧集、字幕与素材引用。
 * 返回 { hash, counts }，供恢复前后逐字段比对。
 */
async function fingerprintDatabase(db) {
  const project = {
    users: (d) => ({ email: d.email, coins: d.coins, rewardCoin: d.rewardCoin, purchasedCoin: d.purchasedCoin }),
    coinhistories: (d) => ({ userId: String(d.userId), type: d.type, coin: d.coin, uniqueId: d.uniqueId || '' }),
    orders: (d) => ({
      user: String(d.user), productType: d.productType, status: d.status,
      amountMinor: d.amountMinor, chargedAmountMinor: d.chargedAmountMinor, currencyProven: !!d.currencyProven,
    }),
    movieseries: (d) => ({
      name: d.name, banner: d.banner || '', thumbnail: d.thumbnail || '', totalShortVideos: d.totalShortVideos || 0,
    }),
    shortvideos: (d) => ({
      episodeNumber: d.episodeNumber, videoImage: d.videoImage || '', videoUrl: d.videoUrl || '',
      subtitles: (d.subtitles || []).map((s) => ({
        language: s.language, url: s.url, status: s.status, sortOrder: s.sortOrder || 0,
      })).sort((a, b) => stableStringify(a).localeCompare(stableStringify(b))),
    }),
  };
  const counts = {};
  const parts = [];
  for (const [name, fn] of Object.entries(project)) {
    const docs = await db.collection(name).find({}).sort({ _id: 1 }).toArray();
    counts[name] = docs.length;
    parts.push(`${name}=${stableStringify(docs.map(fn))}`);
  }
  return { hash: sha256Hex(parts.join('|')), counts };
}

/** 合成夹具：确定性 ObjectId，余额/流水/订单自洽，含本地 /uploads 素材引用。 */
async function seedFixture(db) {
  const { ObjectId } = mongoose.Types;
  const userId = new ObjectId('665fa00000000000000000aa');
  const seriesId = new ObjectId('665fa00000000000000000bb');
  const videoIds = [new ObjectId('665fa00000000000000000c1'), new ObjectId('665fa00000000000000000c2')];

  const banner = '/uploads/LumeDrama/admin/drill/banner.png';
  const poster = '/uploads/LumeDrama/admin/drill/poster.jpg';
  const ep01 = '/uploads/LumeDrama/admin/drill/ep01.mp4';
  const sub01 = '/uploads/LumeDrama/admin/drill/ep01.srt';

  await db.collection('users').insertOne({
    _id: userId,
    name: '恢复演练用户',
    email: 'drill-user@v51.test',
    password: 'not-a-real-password',
    coins: 72,
    coin: 72,
    rewardCoin: 40,
    purchasedCoin: 100,
    sessionVersion: 0,
    isBlocked: false,
  });
  await db.collection('coinhistories').insertMany([
    { userId, type: 2, coin: 40, uniqueId: 'drill-reward-0001', date: '2026-12-10' },
    { userId, type: 1, coin: -68, uniqueId: 'drill-spend-0001', date: '2026-12-10' },
  ]);
  await db.collection('orders').insertMany([
    {
      user: userId, productType: 'coin', status: 'success',
      amountMinor: 6800, chargedAmountMinor: 6800, currencyCode: 'USD', currencyProven: true,
      uniqueId: 'drill-order-0001', date: '2026-12-10',
    },
    {
      user: userId, productType: 'vip', status: 'pending',
      amountMinor: 3000, chargedAmountMinor: 0, currencyCode: 'USD', currencyProven: true,
      uniqueId: 'drill-order-0002', date: '2026-12-10',
    },
  ]);
  await db.collection('movieseries').insertOne({
    _id: seriesId, name: '恢复演练剧单', banner, thumbnail: poster,
    type: 2, isActive: true, takedownStatus: 'published', totalShortVideos: 2,
  });
  await db.collection('shortvideos').insertMany([
    {
      _id: videoIds[0], movieSeries: { _id: seriesId, name: '恢复演练剧单' }, episodeNumber: 1,
      videoImage: poster, videoUrl: ep01, duration: 12, coin: 10, isLocked: false,
      subtitles: [{ language: 'zh-CN', url: sub01, label: '简体中文', status: 'done', sortOrder: 0 }],
    },
    {
      _id: videoIds[1], movieSeries: { _id: seriesId, name: '恢复演练剧单' }, episodeNumber: 2,
      videoImage: poster, videoUrl: ep01, duration: 15, coin: 10, isLocked: true,
      subtitles: [],
    },
  ]);

  return {
    userId, seriesId, videoIds,
    assetUrls: [...new Set([banner, poster, ep01, sub01])],
  };
}

/** 扫描仓库真实小素材，按扩展名挑选最小的可用样本。 */
function findRealSamples() {
  const buckets = new Map(); // ext -> [{file,size}]
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!['.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.m4v', '.webm', '.srt', '.vtt'].includes(ext)) continue;
        const size = fs.statSync(full).size;
        if (!buckets.has(ext)) buckets.set(ext, []);
        buckets.get(ext).push({ file: full, size });
      }
    }
  };
  walk(API_UPLOADS_ROOT, 0);
  // 下限用于跳过「占位/极限测试」产生的 1 字节伪媒体文件；上限控制演练体积。
  const pick = (exts, { minBytes = 0, maxBytes }) => {
    const candidates = exts
      .flatMap((e) => buckets.get(e) || [])
      .filter((c) => c.size >= minBytes && c.size <= maxBytes);
    candidates.sort((a, b) => a.size - b.size || a.file.localeCompare(b.file));
    return candidates[0] || null;
  };
  return {
    image: pick(['.png', '.jpg', '.jpeg', '.webp'], { minBytes: 100, maxBytes: 2 * 1024 * 1024 }),
    video: pick(['.mp4', '.mov', '.m4v', '.webm'], { minBytes: 1000, maxBytes: 2 * 1024 * 1024 }),
    subtitle: pick(['.srt', '.vtt'], { minBytes: 10, maxBytes: 256 * 1024 }),
  };
}

function fallbackBytes(url) {
  const ext = path.posix.extname(url).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) return { bytes: FALLBACK_PNG, synthetic: true };
  if (['.srt', '.vtt', '.ass', '.ssa'].includes(ext)) {
    const text = ext === '.vtt' ? FALLBACK_SRT.replace('1\n', 'WEBVTT\n\n1\n') : FALLBACK_SRT;
    return { bytes: Buffer.from(text, 'utf8'), synthetic: true };
  }
  if (['.mp4', '.mov', '.m4v', '.webm'].includes(ext)) return { bytes: FALLBACK_MP4, synthetic: true };
  return { bytes: Buffer.from(`restore-drill:${path.posix.basename(url)}`), synthetic: true };
}

/**
 * 生成交接媒体包：真实样本优先，缺失才用合成字节；manifest 即时计算 sha256/bytes。
 * 返回 { packageDir, entries, synthetic, realCopied }。
 */
async function buildMediaPackage({ dir, assetUrls, samples = findRealSamples() }) {
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  const entries = [];
  const synthetic = [];
  const realCopied = [];
  for (const url of [...new Set(assetUrls)]) {
    const ext = path.posix.extname(url).toLowerCase();
    const base = path.posix.basename(url);
    const source = path.join(dir, 'files', base);
    let payload;
    let syntheticEntry = false;
    if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext) && samples.image) {
      payload = fs.readFileSync(samples.image.file);
      realCopied.push({ target: url, from: samples.image.file });
    } else if (['.mp4', '.mov', '.m4v', '.webm'].includes(ext) && samples.video) {
      payload = fs.readFileSync(samples.video.file);
      realCopied.push({ target: url, from: samples.video.file });
    } else if (['.srt', '.vtt', '.ass', '.ssa'].includes(ext) && samples.subtitle) {
      payload = fs.readFileSync(samples.subtitle.file);
      realCopied.push({ target: url, from: samples.subtitle.file });
    } else {
      payload = fallbackBytes(url).bytes;
      syntheticEntry = true;
      synthetic.push({ target: url, reason: '仓库内无同类真实样本，使用合成字节' });
    }
    fs.writeFileSync(source, payload);
    const kindByExt = (e) => (
      ['.srt', '.vtt', '.ass', '.ssa'].includes(e) ? 'subtitle'
        : ['.mp4', '.mov', '.m4v', '.webm'].includes(e) ? 'video'
          : url.includes('Banner') || url.includes('banner') ? 'banner' : 'other'
    );
    entries.push({
      source: `files/${base}`,
      target: url,
      kind: kindByExt(ext),
      sha256: sha256Hex(payload),
      bytes: payload.length,
      synthetic: syntheticEntry,
    });
  }
  const manifest = {
    format: MEDIA_PACKAGE_FORMAT,
    name: 'restore-drill-package',
    generatedAt: new Date().toISOString(),
    entries,
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return { packageDir: dir, entries, synthetic, realCopied };
}

/** 本地 /uploads 引用核对：在 L05 collectAssetUrls 基础上补上 subtitles 数组内的字幕地址。 */
async function verifyLocalAssets(db, root) {
  const destRoot = path.resolve(root);
  const urls = new Set(await collectAssetUrls(db));
  const videos = await db.collection('shortvideos').find({}).toArray();
  for (const v of videos) {
    for (const track of v.subtitles || []) if (track && track.url) urls.add(track.url);
  }
  const missing = [];
  let external = 0;
  let checked = 0;
  for (const url of urls) {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      external += 1;
      continue;
    }
    if (!url.startsWith('/')) continue;
    checked += 1;
    const rel = url.replace(/^\/+/, '').split('?')[0];
    const file = path.join(destRoot, rel);
    const inside = path.relative(destRoot, file) !== '' && !path.relative(destRoot, file).startsWith('..');
    if (!inside || !fs.existsSync(file)) missing.push(url);
  }
  return { ok: missing.length === 0, missing, checked, external };
}

function readBackupMeta(file) {
  const parsed = EJSON.parse(fs.readFileSync(file, 'utf8'));
  if (parsed.format !== BACKUP_FORMAT) throw new Error(`备份格式不符：${parsed.format}`);
  return {
    file: path.basename(file),
    sizeBytes: fs.statSync(file).size,
    collections: parsed.collections.length,
    documentCount: parsed.documentCount,
    generatedAt: parsed.exportedAt || parsed.generatedAt,
  };
}

/**
 * 执行一次完整演练。
 * @returns {Promise<object>} 报告（ok=false 时 errors 非空）
 */
async function runDrill({
  sourceUri,
  targetUri,
  uploadsRoot,
  fixture = false,
  packageDir = null,
  reportPath = null,
  keepWorkdir = false,
} = {}) {
  const startedAt = new Date().toISOString();
  const errors = [];
  const report = {
    format: DRILL_FORMAT,
    ok: false,
    startedAt,
    finishedAt: null,
    sourceUri,
    targetUri,
    backup: null,
    source: null,
    checks: {},
    media: null,
    metrics: {},
    errors,
  };

  const guard = classifyTargets({ sourceUri, targetUri });
  if (!guard.ok) {
    report.guard = { ok: false, reasons: guard.reasons };
    report.errors.push(...guard.reasons);
    report.finishedAt = new Date().toISOString();
    return report;
  }

  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumedrama-v51-'));
  let sourceConn = null;
  let targetConn = null;
  try {
    if (!uploadsRoot) throw new Error('缺少 uploadsRoot');
    fs.mkdirSync(uploadsRoot, { recursive: true });

    sourceConn = await mongoose.createConnection(sourceUri, { serverSelectionTimeoutMS: 10000 }).asPromise();
    targetConn = await mongoose.createConnection(targetUri, { serverSelectionTimeoutMS: 10000 }).asPromise();

    if (fixture) {
      const existingUsers = await sourceConn.db.collection('users').countDocuments();
      if (existingUsers > 0) throw new Error('源库非空，--fixture 仅用于空库造夹具');
      report.fixture = await seedFixture(sourceConn.db);
    } else {
      const users = await sourceConn.db.collection('users').countDocuments();
      if (users === 0) throw new Error('源库为空且未提供 --fixture，拒绝无数据演练');
    }

    // 1) 备份（含类型保真 EJSON）
    const backup = await backupToFile(sourceConn.db, workdir);
    report.backup = readBackupMeta(backup.file);

    // 2) 源库指纹 + 业务口径基线
    const sourceFingerprint = await fingerprintDatabase(sourceConn.db);
    report.source = { counts: sourceFingerprint.counts, fingerprint: sourceFingerprint.hash };
    const ledger = await sourceConn.db.collection('coinhistories').find({}).toArray();
    const users = await sourceConn.db.collection('users').find({}).toArray();
    const netLedger = ledger.reduce((sum, d) => sum + Number(d.coin || 0), 0);
    const positiveLedger = ledger.filter((d) => Number(d.coin) > 0).reduce((sum, d) => sum + Number(d.coin), 0);
    const negativeLedger = Math.abs(ledger.filter((d) => Number(d.coin) < 0).reduce((sum, d) => sum + Number(d.coin), 0));
    const successChargedMinor = (await sourceConn.db.collection('orders').find({ status: 'success' }).toArray())
      .reduce((sum, d) => sum + Number(d.chargedAmountMinor || 0), 0);
    report.baseline = {
      netLedger,
      positiveLedger,
      negativeLedger,
      successChargedMinor,
      balances: users.map((u) => ({ email: u.email, coins: u.coins, rewardCoin: u.rewardCoin, purchasedCoin: u.purchasedCoin })),
    };

    // 3) 清空目标库并恢复（分别计时）
    const dropStarted = Date.now();
    await targetConn.db.dropDatabase();
    const restoreStartedAt = new Date();
    const restoreReport = await restoreFromFile(targetConn.db, backup.file, { drop: false });
    const restoreMs = Date.now() - restoreStartedAt.getTime();
    const recoveryWindowMs = Math.max(0, restoreStartedAt.getTime() - Date.parse(report.backup.generatedAt));

    // 4) 媒体包导入（真实样片优先）+ 引用核对
    const packageWorkdir = path.join(workdir, 'media-package');
    let mediaPlan;
    if (packageDir) {
      mediaPlan = { packageDir };
    } else {
      const urls = new Set(await collectAssetUrls(sourceConn.db));
      for (const v of await sourceConn.db.collection('shortvideos').find({}).toArray()) {
        for (const track of v.subtitles || []) if (track && track.url) urls.add(track.url);
      }
      mediaPlan = await buildMediaPackage({
        dir: packageWorkdir,
        assetUrls: [...urls].filter((u) => u.startsWith('/')),
      });
    }
    const mediaStarted = Date.now();
    const imported = await importPackage({ packageDir: mediaPlan.packageDir, root: uploadsRoot });
    const assetCheck = await verifyLocalAssets(targetConn.db, uploadsRoot);
    if (packageDir && !mediaPlan.entries) {
      mediaPlan.entries = JSON.parse(fs.readFileSync(path.join(packageDir, 'manifest.json'), 'utf8')).entries;
    }
    const mediaImportMs = Date.now() - mediaStarted;

    // 5) 复核：指纹一致 + 业务口径 + 剧集/字幕 + 素材
    const verifyStarted = Date.now();
    const targetFingerprint = await fingerprintDatabase(targetConn.db);
    const targetLedger = await targetConn.db.collection('coinhistories').find({}).toArray();
    const targetUsers = await targetConn.db.collection('users').find({}).toArray();
    const targetOrders = await targetConn.db.collection('orders').find({ status: 'success' }).toArray();
    const targetNetLedger = targetLedger.reduce((sum, d) => sum + Number(d.coin || 0), 0);
    const balanceClosed = targetUsers.every((u) =>
      Number(u.coins) === Number(u.purchasedCoin) + targetNetLedger &&
      Number(u.rewardCoin) === targetLedger.filter((d) => Number(d.coin) > 0 && String(d.userId) === String(u._id))
        .reduce((sum, d) => sum + Number(d.coin), 0));
    const orderSpendMatchesLedger = fixture
      ? Number(targetOrders.reduce((sum, d) => sum + Number(d.chargedAmountMinor || 0), 0)) === Number(report.baseline.successChargedMinor)
      : null;
    const subtitleTracks = (await targetConn.db.collection('shortvideos').find({}).toArray())
      .reduce((sum, d) => sum + (d.subtitles || []).length, 0);
    const verifyMs = Date.now() - verifyStarted;

    const checks = {
      fingerprintEqual: targetFingerprint.hash === sourceFingerprint.hash,
      documentsWritten: restoreReport.written === report.backup.documentCount,
      balanceClosed,
      orderSpendMatchesLedger,
      episodesRestored: targetFingerprint.counts.shortvideos === sourceFingerprint.counts.shortvideos &&
        targetFingerprint.counts.movieseries === sourceFingerprint.counts.movieseries &&
        subtitleTracks === (await sourceConn.db.collection('shortvideos').find({}).toArray())
          .reduce((sum, d) => sum + (d.subtitles || []).length, 0),
      sourceFingerprint,
      targetFingerprint: targetFingerprint.hash,
      counts: targetFingerprint.counts,
      subtitleTracks,
    };
    report.checks = checks;

    report.media = {
      ok: assetCheck.ok && imported.ok && mediaPlan.entries.length > 0,
      checked: assetCheck.checked,
      external: assetCheck.external,
      missing: assetCheck.missing,
      entries: mediaPlan.entries,
      realCopied: mediaPlan.realCopied || [],
      synthesized: mediaPlan.synthetic || [],
    };

    report.metrics = {
      dropAndRestoreMs: Date.now() - dropStarted,
      restoreMs,
      mediaImportMs,
      verifyMs,
      rtoMs: Date.now() - dropStarted,
      recoveryWindowMs,
      plannedWindowMs: Date.now() - Date.parse(startedAt),
      backupSizeBytes: report.backup.sizeBytes,
    };

    if (!checks.fingerprintEqual) errors.push('恢复后数据指纹与源库不一致');
    if (!checks.documentsWritten) errors.push('恢复写入文档数与备份 documentCount 不一致');
    if (!checks.balanceClosed) errors.push('恢复后余额与流水不自洽');
    if (checks.orderSpendMatchesLedger === false) errors.push('成功订单实扣与流水支出不一致');
    if (!checks.episodesRestored) errors.push('剧集或字幕轨道未完整恢复');
    if (!report.media.ok) errors.push(`素材核对未通过：missing=${assetCheck.missing.length}`);
  } catch (error) {
    errors.push(error.message);
  } finally {
    if (sourceConn) await sourceConn.close(true).catch(() => {});
    if (targetConn) await targetConn.close(true).catch(() => {});
    if (!keepWorkdir) fs.rmSync(workdir, { recursive: true, force: true });
  }

  report.ok = errors.length === 0;
  report.finishedAt = new Date().toISOString();
  if (reportPath) {
    fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true });
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  }
  return report;
}

// ---- CLI ----

if (require.main === module) {
  (async () => {
    let args;
    try {
      args = parseArgs();
    } catch (error) {
      console.error(`[RestoreDrill] ${error.message}`);
      process.exitCode = 2;
      return;
    }
    if (args.help) {
      console.log('用法: node scripts/restore-drill.js --source <uri> --target <uri> --uploads <dir> [--fixture] [--package <dir>] [--report <json>]');
      return;
    }
    if (!args.sourceUri || !args.targetUri || !args.uploadsRoot) {
      console.error('[RestoreDrill] 必须提供 --source、--target、--uploads');
      process.exitCode = 2;
      return;
    }
    const report = await runDrill({
      sourceUri: args.sourceUri,
      targetUri: args.targetUri,
      uploadsRoot: path.resolve(args.uploadsRoot),
      fixture: args.fixture,
      packageDir: args.packageDir ? path.resolve(args.packageDir) : null,
      reportPath: args.reportPath ? path.resolve(args.reportPath) : null,
    });
    console.log(JSON.stringify({
      ok: report.ok,
      metrics: report.metrics,
      checks: {
        fingerprintEqual: report.checks.fingerprintEqual,
        balanceClosed: report.checks.balanceClosed,
        orderSpendMatchesLedger: report.checks.orderSpendMatchesLedger,
        episodesRestored: report.checks.episodesRestored,
      },
      media: { ok: report.media?.ok, checked: report.media?.checked, missing: report.media?.missing?.length },
      errors: report.errors,
    }));
    // Windows：管道 stdout 下 process.exit 可能触发 libuv 断言，统一用 exitCode。
    process.exitCode = report.ok ? 0 : (report.guard && report.guard.ok === false ? 2 : 1);
  })();
}

module.exports = {
  DRILL_FORMAT,
  BACKUP_FORMAT,
  parseArgs,
  classifyTargets,
  stableStringify,
  fingerprintDatabase,
  seedFixture,
  buildMediaPackage,
  runDrill,
};
