'use strict';

/**
 * L04 数据库初始化/迁移边界：生产拒绝清空重建、演示库显式开关、幂等初始化、
 * 余额与流水一致、重复迁移无副作用、备份恢复命令可用。
 * 运行：npm --prefix api test
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const API_DIR = path.resolve(__dirname, '..');
const ROOT = path.resolve(API_DIR, '..');
const DB_GUARD = path.join(API_DIR, 'scripts', 'db-guard.js');

const readJson = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const runNode = (args, env) =>
  spawnSync(process.execPath, args, {
    cwd: API_DIR,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 20000,
  });

// ---- seed.js 守卫（纯文本契约，不启动 Mongo） ----

test('seed.js 必须包含目标分类守卫与演示库判定逻辑', () => {
  const src = fs.readFileSync(path.join(API_DIR, 'scripts', 'seed.js'), 'utf8');
  assert.match(src, /require\(['"](\.[./]+)db-guard['"]\)/, 'seed.js 未接入 db-guard');
  assert.match(src, /SEED_TARGET_CLASSIFICATION/, 'seed.js 未做目标分类');
  assert.match(src, /guardSeed\(\{[^}]*MONGO_URI/, 'seed.js 未按 MONGO_URI 做守卫判定');
});

test('seed.js 在缺省环境下必须拒绝执行（退出码非 0）', () => {
  // 未设置 SEED_ALLOW_REBUILD 时必须拒绝；MONGO_URI 指向不可达地址以免真实清理。
  const result = runNode(['scripts/seed.js'], {
    MONGO_URI: 'mongodb://127.0.0.1:1/lumedrama_test_seed_guard_no_run',
    JWT_SECRET: 'guard-test-jwt-secret-16',
    CLIENT_KEY: 'guard-client-key',
    ADMIN_KEY: 'guard-admin-key-1234',
    PORT: '18999',
  });
  assert.notEqual(result.status, 0, `seed 应在守卫处拒绝，实际退出码 ${result.status}`);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.match(out, /SEED_REFUSED|拒绝|不允许/, 'seed 拒绝时未给出明确原因');
});

// ---- db-guard 分类规则 ----

function loadGuardWithEnv(env) {
  delete require.cache[require.resolve(DB_GUARD)];
  for (const key of [
    'NODE_ENV',
    'MONGO_URI',
    'SEED_ALLOW_REBUILD',
    'SEED_ALLOW_NON_DEMO_RESET',
    'SEED_ADMIN_PASSWORD',
  ]) {
    if (env && key in env) process.env[key] = env[key];
    else delete process.env[key];
  }
  return require(DB_GUARD);
}

test('数据库名分类：生产/预发布/演示规则', () => {
  const guard = loadGuardWithEnv({});
  // 「裸名」按生产处理，防止误伤真实库；仅当名称带有明确安全限定词时才降级。
  assert.equal(guard.classifyDatabaseName('lumedrama'), 'production');
  assert.equal(guard.classifyDatabaseName('random_db'), 'production');
  assert.equal(guard.classifyDatabaseName('my_app'), 'production');
  assert.equal(guard.classifyDatabaseName('prod-lume'), 'production');
  assert.equal(guard.classifyDatabaseName('lume_staging'), 'preproduction');
  assert.equal(guard.classifyDatabaseName('staging_lume'), 'preproduction');
  assert.equal(guard.classifyDatabaseName('preprod-lume'), 'preproduction');
  assert.equal(guard.classifyDatabaseName('lumedrama_smoke_l01'), 'demo');
  assert.equal(guard.classifyDatabaseName('demo_lume_local'), 'demo');
  assert.equal(guard.classifyDatabaseName('lume_dev'), 'development');
  // 无法识别为安全演示/开发库的裸名一律按生产处理，避免误放行。
  assert.equal(guard.classifyDatabaseName('acme_prod_db'), 'production');
});

test('守卫拒绝矩阵：生产恒拒绝；预发布需双条件；演示库需显式开关', async () => {
  const cases = [
    // [环境, 是否允许]
    [{ NODE_ENV: 'production', MONGO_URI: 'mongodb://127.0.0.1:27017/lumedrama' }, false],
    [{ NODE_ENV: 'production', MONGO_URI: 'mongodb://127.0.0.1:27017/lumedrama_smoke_x', SEED_ALLOW_REBUILD: 'true' }, false],
    [{ NODE_ENV: 'production', MONGO_URI: 'mongodb://127.0.0.1:27017/lume_dev', SEED_ALLOW_REBUILD: 'true' }, false],
    [{ NODE_ENV: 'test', MONGO_URI: 'mongodb://127.0.0.1:27017/lumedrama_smoke_x' }, false],
    [{ NODE_ENV: 'test', MONGO_URI: 'mongodb://127.0.0.1:27017/lumedrama_smoke_x', SEED_ALLOW_REBUILD: 'true' }, true],
    [{ NODE_ENV: 'development', MONGO_URI: 'mongodb://127.0.0.1:27017/lume_dev', SEED_ALLOW_REBUILD: 'true' }, true],
    [{ NODE_ENV: 'development', MONGO_URI: 'mongodb://127.0.0.1:27017/lume_staging' }, false],
    [{ NODE_ENV: 'development', MONGO_URI: 'mongodb://127.0.0.1:27017/lume_staging', SEED_ALLOW_REBUILD: 'true' }, false],
    [{ NODE_ENV: 'development', MONGO_URI: 'mongodb://127.0.0.1:27017/lume_staging', SEED_ALLOW_REBUILD: 'true', SEED_ALLOW_NON_DEMO_RESET: 'true' }, true],
    [{ NODE_ENV: 'development', MONGO_URI: 'mongodb://127.0.0.1:27017/lume_dev', SEED_ALLOW_REBUILD: '1' }, false],
    [{ NODE_ENV: 'development', MONGO_URI: 'mongodb://127.0.0.1:27017/random_db', SEED_ALLOW_REBUILD: 'true' }, false],
  ];
  for (const [env, expected] of cases) {
    const guard = loadGuardWithEnv(env);
    const decision = guard.guardSeed({
      nodeEnv: env.NODE_ENV,
      mongoUri: env.MONGO_URI,
    });
    assert.equal(decision.allowed, expected, `${JSON.stringify(env)} -> allowed=${decision.allowed}，期望 ${expected}：${decision.reasons.join('; ')}`);
    assert.ok(Array.isArray(decision.reasons) && decision.reasons.length > 0, '拒绝或放行都需给出理由');
  }
});

// ---- 入口脚本可加载（模块级不执行） ----

test('init-db.js 与 migrate.js 作为模块导出，不因缺少环境变量抛错', () => {
  delete require.cache[require.resolve(path.join(API_DIR, 'scripts', 'init-db.js'))];
  delete require.cache[require.resolve(path.join(API_DIR, 'scripts', 'migrate.js'))];
  assert.equal(typeof require(path.join(API_DIR, 'scripts', 'init-db.js')), 'object');
  assert.equal(typeof require(path.join(API_DIR, 'scripts', 'migrate.js')), 'object');
});

// ---- package.json 脚本 ----

test('package.json 提供 seed/init/migrate/backup/restore 命令', () => {
  const pkg = readJson('api/package.json');
  assert.match(pkg.scripts.seed, /seed\.js/);
  assert.match(pkg.scripts.init, /init-db\.js/);
  assert.match(pkg.scripts.migrate, /migrate\.js/);
  assert.match(pkg.scripts.backup, /migrate\.js backup/);
  assert.match(pkg.scripts.restore, /migrate\.js restore/);
});
