/**
 * 素材映射脚本 - 根据 asset_urls.csv 将采集的素材按原始 URL  basename 复制到上传目录
 * 运行: node scripts/map-assets.js
 */
const fs = require('fs');
const path = require('path');

const ASSET_DIR = path.join(__dirname, '..', '..', '素材采集');
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads', 'LumeDrama', 'admin');
const CSV_FILE = path.join(ASSET_DIR, 'asset_urls.csv');

// 解析 CSV（简单实现，支持引号）
const parseCSV = (text) => {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const rows = [];
  for (const line of lines) {
    const cells = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) {
        cells.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur);
    rows.push(cells.map((c) => c.replace(/^"|"$/g, '').trim()));
  }
  return rows;
};

// 在目录中查找匹配 name 的文件
const findFile = (dir, name) => {
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir);
  // 精确匹配 name.ext
  let found = files.find((f) => f === name || f.startsWith(name + '.'));
  if (found) return path.join(dir, found);
  // 模糊匹配（去除扩展名后包含）
  found = files.find((f) => f.includes(name));
  return found ? path.join(dir, found) : null;
};

const mapAssets = () => {
  const rows = parseCSV(fs.readFileSync(CSV_FILE, 'utf8'));
  const header = rows[0];
  const data = rows.slice(1);

  let copied = 0;
  let missing = 0;
  const missingList = [];

  for (const row of data) {
    const [type, name, url] = row;
    if (!url) continue;

    const urlObj = new URL(url);
    const basename = path.basename(urlObj.pathname);
    const urlPath = decodeURIComponent(urlObj.pathname); // /uploads/LumeDrama/admin/xxx/yyy.ext

    // 确定源文件目录
    let srcDir;
    if (type === 'banner') srcDir = path.join(ASSET_DIR, '图片', 'banner');
    else if (type === 'poster') srcDir = path.join(ASSET_DIR, '图片', 'poster');
    else if (type === 'epImage') srcDir = path.join(ASSET_DIR, '图片', 'episode');
    else if (type === 'video') srcDir = path.join(ASSET_DIR, '视频');
    else if (type.startsWith('subtitle')) srcDir = path.join(ASSET_DIR, '字幕');
    else if (type === 'ui') srcDir = path.join(ASSET_DIR, '图片', 'ui');
    else if (type === 'admin') srcDir = path.join(ASSET_DIR, '图片', 'admin');
    else srcDir = path.join(ASSET_DIR, '图片', 'ui');

    const src = findFile(srcDir, name);
    if (!src) {
      missing++;
      missingList.push(`${type}: ${name}`);
      continue;
    }

    // 目标路径：按 URL 的目录结构还原
    let targetDir;
    let dest;
    if (urlPath.startsWith('/uploads/subtitle/')) {
      const parts = urlPath.split('/');
      targetDir = path.join(__dirname, '..', 'uploads', 'subtitle', parts[3]);
      dest = path.join(targetDir, parts[4]);
    } else {
      const relPath = urlPath.replace('/uploads/LumeDrama/admin/', '');
      dest = path.join(__dirname, '..', 'uploads', 'LumeDrama', 'admin', relPath);
      targetDir = path.dirname(dest);
    }

    if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
    if (!fs.existsSync(dest)) {
      fs.copyFileSync(src, dest);
      copied++;
    }
  }

  console.log(`[MapAssets] 复制 ${copied} 个文件，缺失 ${missing} 个`);
  if (missingList.length) {
    console.log('[MapAssets] 缺失清单:');
    missingList.forEach((m) => console.log('  - ' + m));
  }
};

mapAssets();
