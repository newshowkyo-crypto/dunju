'use strict';

/**
 * L74 自举套件矩阵契约。
 *
 * 目的：防止「新增 *_SELF_BOOT 守卫套件但忘记接入统一自举运行器」的漂移，
 * 并保证各套件占用的端口在矩阵内互不冲突（可安全串行/并行执行）。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const { SUITES, parseStats, runSuite, suitePassed } = require('../scripts/selfboot-tests.cjs');

function discoverGatedEnvs() {
  const dir = __dirname;
  const envs = new Set();
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.test.js') || file === path.basename(__filename)) continue;
    const src = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const match of src.matchAll(/process\.env\.([A-Z][A-Z0-9_]*_SELF_BOOT)/g)) {
      envs.add(match[1]);
    }
  }
  return [...envs].sort();
}

test('L74 矩阵完整性：所有 *_SELF_BOOT 套件均已登记且无多余条目', () => {
  const discovered = discoverGatedEnvs();
  const registered = SUITES.map((entry) => entry.env).sort();
  assert.deepEqual(registered, discovered, '自举套件矩阵与代码中的 SELF_BOOT 开关不一致');
  assert.equal(new Set(registered).size, registered.length, '矩阵中 env 不得重复');
});

test('L74 矩阵条目：文件存在、env 被文件引用、端口为数字', () => {
  for (const entry of SUITES) {
    const file = path.join(__dirname, entry.file);
    assert.ok(fs.existsSync(file), `矩阵文件不存在：${entry.file}`);
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(src.includes(entry.env), `${entry.file} 未引用 ${entry.env}`);
    for (const port of entry.ports) {
      assert.equal(typeof port, 'number', `${entry.file} 端口必须为数字`);
    }
    assert.ok(entry.ports.length > 0, `${entry.file} 必须声明占用端口`);
  }
});

test('L74 端口唯一性：矩阵内不得有两个套件占用同一端口', () => {
  const seen = new Map();
  for (const entry of SUITES) {
    for (const port of entry.ports) {
      assert.equal(seen.has(port), false, `端口 ${port} 同时被 ${seen.get(port)} 与 ${entry.file} 占用`);
      seen.set(port, entry.file);
    }
  }
});

test('L74 矩阵套件只访问自举的回环 API，不继承外部测试地址', () => {
  for (const { file } of SUITES) {
    const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
    assert.ok(source.includes("require('./helpers/selfboot-api')"), `${file} 未接入监听归属检查`);
    assert.ok(!source.includes('API_TEST_BASE'), `${file} 不得覆盖回环服务地址`);
  }
});

test('L74 每次自举的运行标识在测试库守卫截断后仍然独立', () => {
  const tokens = new Set();
  for (const entry of SUITES) {
    for (let i = 0; i < 2; i++) {
      runSuite(entry, (_command, args, { env }) => {
        assert.equal(env[entry.env], '1');
        assert.ok(args.includes('--test-reporter=spec'));
        assert.equal(env.FORCE_COLOR, '0');
        const token = env.TEST_RUN_ID.slice(0, 20);
        assert.match(token, /^[a-z0-9_-]+$/i);
        tokens.add(token);
        return { status: 0, signal: null };
      });
    }
  }
  assert.equal(tokens.size, SUITES.length * 2);
});

test('L74 自举仅在完整执行、全部通过且无跳过时成功', () => {
  const stats = parseStats('ℹ tests 2\r\nℹ pass 2\r\nℹ fail 0\r\nℹ skipped 0\r\n');
  const result = { code: 0, signal: null, stats };
  assert.equal(suitePassed(result), true);
  for (const invalid of [
    parseStats(''),
    parseStats('ℹ tests 2\nℹ pass 2\nℹ fail 0\n'),
    { ...stats, tests: 0, pass: 0 },
    { ...stats, pass: 1, skipped: 1 },
    { ...stats, pass: 1 },
    { ...stats, fail: 1 },
  ]) {
    assert.equal(suitePassed({ ...result, stats: invalid }), false);
  }
  assert.equal(suitePassed({ ...result, code: 1 }), false);
  assert.equal(suitePassed({ ...result, code: null, signal: 'SIGTERM' }), false);
});

test('L74 自举测试不继承邮件通道，隔离收件箱本身不会关闭真实投递', () => {
  const { TEST_MAIL_ENV } = require('./helpers/selfboot-api');
  const { resolveMailChannel } = require('../lib/mailer');
  for (const inherited of [
    { RESEND_API_KEY: 're_test_only_123' },
    { SMTP_URL: 'smtp://local:fixture@127.0.0.1:2525' },
    { SMTP_HOST: '127.0.0.1', SMTP_PORT: '2525', SMTP_USER: 'local', SMTP_PASSWORD: 'fixture' },
  ]) {
    const env = { NODE_ENV: 'test', MAIL_FROM: 'qa@example.test', ...inherited };
    assert.equal(resolveMailChannel(env).configured, true);
    const isolated = { ...env, ...TEST_MAIL_ENV };
    assert.equal(resolveMailChannel(isolated).configured, false);
    for (const key of Object.keys(inherited)) assert.equal(isolated[key], '');
  }
});

test('L74 等待本次子进程确认回环监听，启动失败和端口不符都不能放行', async () => {
  const { waitForListener } = require('./helpers/selfboot-api');
  const child = new EventEmitter();
  const ready = () => waitForListener(child, 18119);
  const failed = ready();
  child.emit('exit', 1);
  await assert.rejects(failed, /18119/);
  for (const address of [
    { address: '127.0.0.1', port: 18120 },
    { address: '0.0.0.0', port: 18119 },
  ]) {
    const wrong = ready();
    child.emit('message', address);
    await assert.rejects(wrong, /18119/);
  }
  const ok = ready();
  child.emit('message', { address: '127.0.0.1', port: 18119 });
  await ok;
  assert.deepEqual(child.eventNames(), []);
});

test('L74 自举 API 在启动前拒绝非本次管理的库、非法端口和真实支付适配器', async () => {
  const { startTestApi } = require('./helpers/selfboot-api');
  const { resolveTestMongoUri } = require('./helpers/test-db');
  const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l74');
  await assert.rejects(startTestApi({ PORT: 18119, MONGO_URI: 'mongodb://127.0.0.1/lumedrama' }), /隔离库/);
  await assert.rejects(startTestApi({ PORT: 0, MONGO_URI }), /端口/);
  await assert.rejects(startTestApi({ PORT: 18119, MONGO_URI, PAYMENT_ADAPTER: 'stripe' }), /适配器/);
});

test('L74 自举 API 退出后再清库，异常退出也清理且必须报错', async () => {
  const { stopTestApiAndDropDb } = require('./helpers/selfboot-api');
  const { testDbName } = require('./helpers/test-db');
  for (const [code, signal] of [[0, null], [1, null], [null, 'SIGKILL']]) {
    const actions = [];
    const child = Object.assign(new EventEmitter(), {
      pid: 1, connected: true, exitCode: null, signalCode: null,
      disconnect() {
        setImmediate(() => {
          actions.push('exit');
          this.exitCode = code;
          this.signalCode = signal;
          this.emit('exit', code, signal);
        });
      },
    });
    const conn = {
      db: { databaseName: testDbName('lumedrama_test_l74'), dropDatabase: async () => actions.push('drop') },
      close: async () => actions.push('close'),
    };
    const cleanup = stopTestApiAndDropDb(child, conn);
    if (code === 0) await cleanup;
    else await assert.rejects(cleanup, /异常退出/);
    assert.deepEqual(actions, ['exit', 'drop', 'close']);
  }
});
