'use strict';

/**
 * 可校验媒体导入包（L05）。
 *
 * 包格式 lumedrama-media-package@1：
 *   <package>/
 *     manifest.json
 *     files/...             # 任意子目录，按 manifest.entries[].source 引用
 *
 * manifest.entries[] = {
 *   source: 'files/xxx.jpg',                      # 包内相对路径
 *   target: '/uploads/LumeDrama/admin/xxx.jpg',   # 站点引用地址（决定落地位置）
 *   kind: 'banner|poster|episodeImage|video|subtitle|ui|admin|other',
 *   sha256: '<64 位十六进制>',
 *   bytes: 123
 * }
 *
 * 规则：
 * - 先校验后导入：缺文件、大小不符、哈希不符、路径越界等错误在写入前全部暴露；
 * - target 只允许 /uploads/ 下的媒体扩展名，拒绝遍历、绝对 URL、协议相对地址与可执行扩展名；
 * - 用户数据/密钥文件混入包内一律拒绝（媒体包与用户数据分离）；
 * - 已存在且哈希一致的文件跳过（复跑幂等、无重复）；哈希冲突需 --force 才覆盖。
 *
 * CLI：node scripts/import-assets.js <包目录> [--root <uploads根>] [--dry-run]
 *      [--no-db-check] [--report <json>]
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MEDIA_PACKAGE_FORMAT = 'lumedrama-media-package@1';
const ALLOWED_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.ico', '.bmp', '.avif',
  '.mp4', '.mov', '.m4v', '.webm', '.m3u8', '.ts',
  '.srt', '.vtt', '.ass', '.ssa', '.mp3', '.m4a', '.aac',
]);
// 用户数据与密钥类文件名：媒体包只装媒体，混装即拒绝。
const FORBIDDEN_FILE_PATTERN =
  /(^|[/\\])(users?|payments?|orders?|coinhistories|watchhistories|unlockhistories|searchhistories|uservideolists)(\.|$|[-_])|(^|[/\\])\.env($|[-.])|\.(pem|key|p12|pfx)$/i;

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function hasTraversal(value) {
  return /(^|[/\\])\.\.([/\\]|$)/.test(value) || value.includes('\0');
}

/** 校验 target：只允许 /uploads/ 下的媒体文件路径。 */
function validateTarget(target) {
  if (typeof target !== 'string' || !target.trim()) return 'target 缺失或不是字符串';
  const value = target.trim();
  if (value.includes('\\')) return `target 不得包含反斜杠：${value}`;
  if (hasTraversal(value)) return `target 不得包含路径穿越：${value}`;
  if (!value.startsWith('/uploads/')) return `target 必须以 /uploads/ 开头：${value}`;
  const ext = path.posix.extname(value).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) return `target 扩展名不在媒体白名单内：${value}`;
  return null;
}

/** 校验 source：包内相对路径。 */
function validateSource(source) {
  if (typeof source !== 'string' || !source.trim()) return 'source 缺失或不是字符串';
  const value = source.trim();
  if (path.isAbsolute(value) || /^[A-Za-z]:/.test(value)) return `source 必须是包内相对路径：${value}`;
  if (hasTraversal(value)) return `source 不得包含路径穿越：${value}`;
  return null;
}

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/**
 * 全量校验包：结构、字段、路径安全、文件存在性、大小与 SHA-256。
 * 返回 { ok, errors, warnings, entries }；entries 附带绝对 source。
 */
async function validatePackage(packageDir) {
  const errors = [];
  const warnings = [];
  const root = path.resolve(packageDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return { ok: false, errors: [`包目录不存在或不是目录：${packageDir}`], warnings, entries: [] };
  }

  const manifestPath = path.join(root, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return { ok: false, errors: ['缺少 manifest.json'], warnings, entries: [] };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    return { ok: false, errors: [`manifest.json 解析失败：${error.message}`], warnings, entries: [] };
  }

  if (manifest.format !== MEDIA_PACKAGE_FORMAT) {
    errors.push(`清单 format 必须为 ${MEDIA_PACKAGE_FORMAT}：${manifest.format}`);
  }
  if (!Array.isArray(manifest.entries) || manifest.entries.length === 0) {
    errors.push('清单缺少非空 entries');
    return { ok: false, errors, warnings, entries: [] };
  }

  // 混装检查：包内任何用户数据/密钥文件都拒绝整包导入。
  for (const file of walkFiles(root)) {
    const base = path.basename(file);
    if (FORBIDDEN_FILE_PATTERN.test(base)) {
      errors.push(`包内发现用户数据/密钥文件，媒体包须与用户数据分离：${path.relative(root, file)}`);
    }
  }

  const entries = [];
  for (const [index, entry] of manifest.entries.entries()) {
    const label = `entries[${index}]`;
    if (!entry || typeof entry !== 'object') {
      errors.push(`${label} 不是对象`);
      continue;
    }
    const sourceError = validateSource(entry.source);
    if (sourceError) errors.push(`${label}.source ${sourceError}`);
    const targetError = validateTarget(entry.target);
    if (targetError) errors.push(`${label}.target ${targetError}`);
    if (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(entry.sha256)) {
      errors.push(`${label}.sha256 需为 64 位十六进制`);
    }
    if (!Number.isInteger(entry.bytes) || entry.bytes <= 0) {
      errors.push(`${label}.bytes 需为正整数`);
    }
    if (sourceError || targetError) continue;

    const sourceAbs = path.resolve(root, entry.source.trim());
    if (!isInside(root, sourceAbs)) {
      errors.push(`${label}.source 越出包目录：${entry.source}`);
      continue;
    }
    if (!fs.existsSync(sourceAbs) || !fs.statSync(sourceAbs).isFile()) {
      errors.push(`${label}.source 文件缺失：${entry.source}`);
      continue;
    }
    const stat = fs.statSync(sourceAbs);
    if (stat.size !== entry.bytes) {
      errors.push(`${label} 大小不符：声明 ${entry.bytes}，实际 ${stat.size}`);
      continue;
    }
    const digest = await sha256File(sourceAbs);
    if (digest.toLowerCase() !== String(entry.sha256).toLowerCase()) {
      errors.push(`${label} SHA-256 不符：声明 ${entry.sha256}，实际 ${digest}`);
      continue;
    }
    entries.push({ ...entry, sourceAbs, target: entry.target.trim() });
  }

  return { ok: errors.length === 0, errors, warnings, entries };
}

/**
 * 导入包到 uploads 根目录。默认 root = <repo>/api/uploads。
 * 先 validatePackage，任一错误直接返回且不写任何文件。
 */
async function importPackage({ packageDir, root, dryRun = false, force = false } = {}) {
  const destRoot = path.resolve(root || path.join(__dirname, '..', 'uploads'));
  const report = await validatePackage(packageDir);
  if (!report.ok) {
    return { ok: false, errors: report.errors, copied: 0, skipped: 0, dryRun };
  }

  if (dryRun) {
    return { ok: true, errors: [], copied: 0, skipped: 0, dryRun: true, wouldCopy: report.entries.length };
  }

  fs.mkdirSync(destRoot, { recursive: true });
  let copied = 0;
  let skipped = 0;
  for (const entry of report.entries) {
    const relTarget = entry.target.replace(/^\/+/, '');
    const dest = path.join(destRoot, relTarget);
    if (!isInside(destRoot, dest)) {
      return { ok: false, errors: [`target 越出 uploads 根目录：${entry.target}`], copied, skipped, dryRun };
    }
    if (fs.existsSync(dest)) {
      const existing = await sha256File(dest);
      if (existing.toLowerCase() === String(entry.sha256).toLowerCase()) {
        skipped += 1;
        continue;
      }
      if (!force) {
        return {
          ok: false,
          errors: [`目标已存在且哈希不一致（如需覆盖请加 --force）：${entry.target}`],
          copied,
          skipped,
          dryRun,
        };
      }
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(entry.sourceAbs, dest);
    copied += 1;
  }
  return { ok: true, errors: [], copied, skipped, dryRun };
}

/** 收集数据库中的素材引用（与 check-assets.js 同口径，但离线校验文件存在性）。 */
async function collectAssetUrls(db) {
  const urls = new Set();
  const movies = await db.collection('movieseries').find({}).toArray();
  for (const m of movies) {
    if (m.banner) urls.add(m.banner);
    if (m.thumbnail) urls.add(m.thumbnail);
  }
  const videos = await db.collection('shortvideos').find({}).toArray();
  for (const v of videos) {
    if (v.videoImage) urls.add(v.videoImage);
    if (v.videoUrl) urls.add(v.videoUrl);
    if (v.subtitleUrls) Object.values(v.subtitleUrls).forEach((u) => u && urls.add(u));
  }
  return [...urls];
}

/** 校验本地 /uploads 引用均有对应文件；外部 http(s) 仅计数（可用性由 check-assets 运行时核验）。 */
async function verifyAssetUrls(db, { root } = {}) {
  const destRoot = path.resolve(root || path.join(__dirname, '..', 'uploads'));
  const urls = await collectAssetUrls(db);
  const missing = [];
  let external = 0;
  for (const url of urls) {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      external += 1;
      continue;
    }
    if (!url.startsWith('/')) continue;
    const file = path.join(destRoot, url.replace(/^\/+/, '').split('?')[0]);
    if (!isInside(destRoot, file) || !fs.existsSync(file)) missing.push(url);
  }
  return { ok: missing.length === 0, missing, checked: urls.length, external };
}

module.exports = {
  MEDIA_PACKAGE_FORMAT,
  ALLOWED_EXTENSIONS,
  FORBIDDEN_FILE_PATTERN,
  validatePackage,
  importPackage,
  collectAssetUrls,
  verifyAssetUrls,
  sha256File,
};

// ---- CLI ----

if (require.main === module) {
  const args = process.argv.slice(2);
  const pkgDir = args[0];
  const flag = (name) => args.includes(name);
  const value = (name) => {
    const i = args.indexOf(name);
    return i !== -1 ? args[i + 1] : null;
  };

  if (!pkgDir || flag('--help')) {
    console.log('用法: node scripts/import-assets.js <包目录> [--root <uploads根>] [--dry-run] [--no-db-check] [--report <json>]');
    process.exitCode = pkgDir ? 0 : 1;
  } else {
    const { connectDB, disconnectDB } = require('../config/db');
    (async () => {
      const result = await importPackage({
        packageDir: pkgDir,
        root: value('--root') || undefined,
        dryRun: flag('--dry-run'),
        force: flag('--force'),
      });
      console.log(`[ImportAssets] ${JSON.stringify(result)}`);
      if (!result.ok) {
        for (const error of result.errors) console.error(`  - ${error}`);
      }

      let dbOk = true;
      if (flag('--no-db-check')) {
        console.log('[ImportAssets] 已按要求跳过数据库引用校验');
      } else if (process.env.MONGO_URI) {
        await connectDB();
        try {
          const verify = await verifyAssetUrls(require('mongoose').connection.db, {
            root: value('--root') || undefined,
          });
          console.log(
            `[CheckAssets] 本地引用 ${verify.checked - verify.external}/${verify.checked} 可访问，外部 ${verify.external}，缺失 ${verify.missing.length}`
          );
          for (const url of verify.missing) console.error(`  MISSING ${url}`);
          dbOk = verify.ok;
        } finally {
          await disconnectDB();
        }
      } else {
        console.log('[ImportAssets] 未配置 MONGO_URI，跳过数据库引用校验（可用 --no-db-check 显式关闭）');
      }

      const reportFile = value('--report');
      if (reportFile) {
        fs.writeFileSync(reportFile, JSON.stringify({ import: result, dbCheck: dbOk }, null, 2));
      }
      if (!result.ok || !dbOk) process.exitCode = 1;
    })().catch((error) => {
      console.error('[ImportAssets] 失败:', error.message);
      disconnectDB().finally(() => process.exit(1));
    });
  }
}
