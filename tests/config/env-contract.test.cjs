'use strict';

/**
 * L02 跨应用环境与公开变量契约（V02）。
 *
 * 运行：node --test tests/config/
 * 覆盖：NEXT_PUBLIC_ 白名单、模板仅含占位值、构建产物不泄露 API 私密值、生产公开地址规则。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  ALLOWED_PUBLIC_VARS,
  validatePublicEnv,
} = require('../../scripts/public-env.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SOURCE_DIRS = [
  ['frontend', ['lib', 'pages', 'components']],
  ['admin', ['lib', 'pages', 'components']],
];

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.next') continue;
      out.push(...walk(full));
    } else if (/\.(js|jsx|cjs|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function readEnvFile(file) {
  const result = {};
  if (!fs.existsSync(file)) return result;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    result[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return result;
}

function looksLikeRealSecret(value) {
  const v = String(value || '').trim();
  if (v.length < 20) return false;
  if (/replace|example|changeme|change-me|your|placeholder|<.*>|127\.0\.0\.1|localhost|mongodb:|ca-pub-0000/i.test(v)) {
    return false;
  }
  return true;
}

test('源码只引用已确认的公开变量', () => {
  const found = new Set();
  for (const [app, dirs] of SOURCE_DIRS) {
    for (const dir of dirs) {
      const abs = path.join(ROOT, app, dir);
      if (!fs.existsSync(abs)) continue;
      for (const file of walk(abs)) {
        const text = fs.readFileSync(file, 'utf8');
        for (const match of text.matchAll(/\bNEXT_PUBLIC_[A-Z0-9_]+\b/g)) {
          found.add(match[0]);
        }
      }
    }
  }
  const unexpected = [...found].filter((name) => !ALLOWED_PUBLIC_VARS.includes(name)).sort();
  assert.deepEqual(unexpected, [], `出现未确认的公开变量：${unexpected.join('、')}`);
  assert.ok(found.size > 0, '应至少扫描到一个公开变量引用');
});

test('环境模板只含占位值且与本地实配不重复', () => {
  const templates = ['api/.env.example', 'admin/.env.example', 'frontend/.env.example'];
  const locals = {
    ...readEnvFile(path.join(ROOT, 'api', '.env')),
    ...readEnvFile(path.join(ROOT, 'admin', '.env')),
    ...readEnvFile(path.join(ROOT, 'frontend', '.env.local')),
    ...readEnvFile(path.join(ROOT, 'frontend', '.env')),
  };

  for (const rel of templates) {
    const file = path.join(ROOT, rel);
    assert.ok(fs.existsSync(file), `缺少模板 ${rel}`);
    const parsed = readEnvFile(file);
    assert.ok(Object.keys(parsed).length >= 2, `${rel} 内容过少`);
    for (const [key, value] of Object.entries(parsed)) {
      assert.ok(value.length > 0, `${rel} 中 ${key} 为空`);
      assert.equal(
        looksLikeRealSecret(value),
        false,
        `${rel} 中 ${key} 疑似真实密钥，必须使用占位值`
      );
      const sensitiveKeys = [
        'JWT_SECRET',
        'ADMIN_KEY',
        'CLIENT_KEY',
        'NEXT_PUBLIC_CLIENT_KEY',
        'NEXT_PUBLIC_ADMIN_KEY',
      ];
      if (key === 'MONGO_URI') {
        // 连接串可能内嵌账号密码，模板必须使用无凭据占位地址。
        assert.equal(value.includes('@'), false, `${rel} 中 MONGO_URI 不得包含凭据`);
      }
      if (sensitiveKeys.includes(key) && Object.hasOwn(locals, key)) {
        assert.notEqual(
          value,
          locals[key],
          `${rel} 中 ${key} 与本地实配相同，模板不得复用真实值`
        );
      }
    }
  }
});

test('公开变量校验拒绝未确认变量与生产本机地址', () => {
  const unknown = validatePublicEnv({
    NEXT_PUBLIC_API_BASE: 'https://api.example.com',
    NEXT_PUBLIC_DATABASE_PASSWORD: 'secret',
  });
  assert.equal(unknown.ok, false);
  assert.ok(unknown.errors.some((item) => item.includes('NEXT_PUBLIC_DATABASE_PASSWORD')));

  const prodLocal = validatePublicEnv({
    NODE_ENV: 'production',
    NEXT_PUBLIC_API_BASE: 'http://127.0.0.1:81',
  });
  assert.equal(prodLocal.ok, false);
  assert.ok(prodLocal.errors.some((item) => item.includes('HTTPS')));
  assert.ok(prodLocal.errors.some((item) => item.includes('本机')));

  const placeholder = validatePublicEnv({ NEXT_PUBLIC_CLIENT_KEY: 'changeme' });
  assert.equal(placeholder.ok, false);
  assert.ok(placeholder.errors.some((item) => item.includes('占位')));

  assert.equal(
    validatePublicEnv({ NODE_ENV: 'production', NEXT_PUBLIC_API_BASE: 'https://api.example.com' }).ok,
    true
  );
});

test('生产构建产物不包含 API 私密值', () => {
  const privateEnv = readEnvFile(path.join(ROOT, 'api', '.env'));
  const secrets = ['JWT_SECRET', 'MONGO_URI']
    .map((key) => privateEnv[key])
    .filter((value) => value && value.length >= 8);
  if (secrets.length === 0) {
    return; // 本机无实配时跳过，不影响模板与源码断言。
  }

  const targets = [
    path.join(ROOT, 'frontend', '.next', 'static'),
    path.join(ROOT, 'admin', '.next', 'static'),
  ];
  let scanned = 0;
  for (const target of targets) {
    if (!fs.existsSync(target)) continue;
    for (const file of walk(target)) {
      const content = fs.readFileSync(file, 'utf8');
      scanned += 1;
      for (const secret of secrets) {
        assert.equal(
          content.includes(secret),
          false,
          `${path.relative(ROOT, file)} 含 API 私密值（${secret.length} 位），须从构建包剔除`
        );
      }
    }
  }
  assert.ok(scanned > 0, '未扫描到任何构建产物，请先执行两个 production build');
});
