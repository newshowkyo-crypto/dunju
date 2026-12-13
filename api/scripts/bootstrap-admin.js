'use strict';

/**
 * 受控引导首个管理员（L12）。
 *
 * 与空库 HTTP 注册窗口的分工：
 *  - 生产/预发布：HTTP /api/admin/admin/create 一律拒绝；只能用本脚本在部署环境内、
 *    持带外 ADMIN_BOOTSTRAP_TOKEN 创建首个管理员。重复执行安全退出（不覆盖既有账号）。
 *  - 开发/测试：允许无令牌创建，方便本地起库，但同样执行口令策略。
 *
 * 运行（部署环境变量直读，不经过 .env）：
 *   NODE_ENV=production \
 *   MONGO_URI=mongodb://127.0.0.1:27017/lumedrama \
 *   ADMIN_BOOTSTRAP_TOKEN=<带外令牌> \
 *   ADMIN_INITIAL_EMAIL=ops@example.com \
 *   ADMIN_INITIAL_PASSWORD=<强口令> \
 *   node scripts/bootstrap-admin.js
 */

const mongoose = require('mongoose');
const Admin = require('../models/Admin');
const { validateAdminPassword } = require('../lib/password-policy');

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = value;
      i += 1;
    }
  }
  return args;
}

function resolveCredentials(args, env) {
  return {
    email: String(args.email || env.ADMIN_INITIAL_EMAIL || '').trim(),
    password: args.password || env.ADMIN_INITIAL_PASSWORD || '',
    token: args.token || env.ADMIN_BOOTSTRAP_TOKEN || '',
  };
}

async function main() {
  const args = parseArgs(process.argv);
  const env = process.env;
  const isProduction = env.NODE_ENV === 'production';
  const mongoUri = env.MONGO_URI;

  if (!mongoUri) {
    console.error('[BootstrapAdmin] 失败：MONGO_URI 未配置');
    process.exitCode = 1;
    return;
  }

  const credentials = resolveCredentials(args, env);

  await mongoose.connect(mongoUri);

  try {
    const existing = await Admin.countDocuments();
    if (existing > 0) {
      console.log(`[BootstrapAdmin] 已存在 ${existing} 个管理员，忽略本次引导（重复执行安全退出）`);
      return;
    }

    if (isProduction && !credentials.token) {
      console.error(
        '[BootstrapAdmin] 失败：生产环境必须提供带外 ADMIN_BOOTSTRAP_TOKEN（--token 或环境变量）'
      );
      process.exitCode = 1;
      return;
    }

    if (!credentials.email) {
      console.error('[BootstrapAdmin] 失败：缺少 ADMIN_INITIAL_EMAIL');
      process.exitCode = 1;
      return;
    }
    const passwordCheck = validateAdminPassword(credentials.password);
    if (!passwordCheck.ok) {
      console.error(`[BootstrapAdmin] 失败：${passwordCheck.errors.join('；')}`);
      process.exitCode = 1;
      return;
    }

    const admin = await Admin.create({
      name: args.name || env.ADMIN_INITIAL_NAME || 'Administrator',
      email: credentials.email,
      password: credentials.password,
    });
    console.log(
      `[BootstrapAdmin] 首个管理员已创建：id=${admin._id.toString()} email=${admin.email}（请立即登录并视需要修改口令）`
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(`[BootstrapAdmin] 失败：${err.message}`);
  process.exitCode = 1;
});
