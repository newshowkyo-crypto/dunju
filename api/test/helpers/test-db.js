'use strict';

/**
 * L75 测试库守卫：统一隔离测试的数据库识别、命名与清理。
 *
 * - resolveTestMongoUri：为库名追加「本次运行唯一后缀」（默认取 PID+时间，可用 TEST_RUN_ID 覆盖），
 *   父子进程共享同一变量即指向同一个一次性隔离库；显式 env 覆盖同样会被加上后缀，保证并行运行不互删。
 * - connectTestMongoose / createTestConnection：连接前校验目标合法，连接后核对实际连接的库名与目标一致。
 * - dropGuarded：仅允许清理「本次运行管理」的库——回环地址 + lumedrama* 前缀 + 去掉运行后缀后分类为
 *   demo/development；其余（生产 / 预发布 / 裸生产名 / 远程地址 / 缺后缀）一律拒绝且不得触发 dropDatabase。
 */

const mongoose = require('mongoose');
const { classifyDatabaseName, databaseNameFromUri } = require('../../scripts/db-guard');

// MongoDB 库名上限 63 字符：基础名最长 25（如 lumedrama_e2e_demo_l53_ops）+ 后缀，
// 因此对外部传入的 TEST_RUN_ID 截断到 20，保证拼接后始终不超限。
const RUN_TOKEN = String(process.env.TEST_RUN_ID || `p${process.pid}t${Date.now().toString(36)}`).slice(0, 20);
const MAX_DATABASE_NAME_LENGTH = 63;
const RUN_SUFFIX = `__${RUN_TOKEN}`;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const MANAGED_NAME_PATTERN = /^lumedrama[a-z0-9_.-]*$/i;

function runToken() {
  return RUN_TOKEN;
}

function hostOf(uri) {
  try {
    return new URL(uri).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function stripRunSuffix(name) {
  const value = String(name || '');
  return value.endsWith(RUN_SUFFIX) ? value.slice(0, -RUN_SUFFIX.length) : value;
}

function testDbName(base) {
  return `${stripRunSuffix(String(base || '').trim())}${RUN_SUFFIX}`;
}

function assertLegalTestTarget(uri) {
  const name = databaseNameFromUri(uri);
  if (!name) throw new Error(`测试库 URI 缺少库名：${uri}`);
  if (name.length > MAX_DATABASE_NAME_LENGTH) {
    throw new Error(`测试库名超过 ${MAX_DATABASE_NAME_LENGTH} 字符上限：${name}`);
  }
  if (!LOOPBACK_HOSTS.has(hostOf(uri))) {
    throw new Error(`测试库只允许回环地址（127.0.0.1/localhost）：${uri}`);
  }
  const base = stripRunSuffix(name);
  if (!MANAGED_NAME_PATTERN.test(base)) {
    throw new Error(`非托管测试库名（需 lumedrama* 前缀）：${name}`);
  }
  const classification = classifyDatabaseName(base);
  if (classification !== 'demo' && classification !== 'development') {
    throw new Error(`拒绝非法测试目标（分类=${classification}）：${name}`);
  }
  if (!name.endsWith(RUN_SUFFIX)) {
    throw new Error(`测试库必须携带本次运行后缀 ${RUN_SUFFIX}：${name}`);
  }
  return name;
}

function isLegalTestTarget(uri) {
  try {
    assertLegalTestTarget(uri);
    return true;
  } catch {
    return false;
  }
}

// 把 URI 的库名段替换掉，保留 scheme/主机/端口/查询参数（如 replicaSet）。
function withDatabaseName(uri, name) {
  const m = String(uri).match(/^([a-z][a-z0-9+.-]*:\/\/[^/]+\/)([^?#]*)([?#].*)?$/i);
  if (!m) throw new Error(`无法解析测试库 URI：${uri}`);
  return `${m[1]}${name}${m[3] || ''}`;
}

/**
 * 生成/规范化隔离测试库 URI。
 * @param {string} uri 基础 URI（或库名）；已是本运行管理名的直接放行
 * @param {string} [envVar] 显式环境变量覆盖（同样会追加运行后缀）
 * @param {string} [extraSegment] 派生库段（如 '_backup'/'_case1'），挂在基础名之后、运行后缀之前
 */
function resolveTestMongoUri(uri, envVar = null, extraSegment = '') {
  const raw = envVar && process.env[envVar] ? process.env[envVar] : uri;
  if (!raw) throw new Error('resolveTestMongoUri 缺少基础 URI');
  const name = `${stripRunSuffix(databaseNameFromUri(raw))}${extraSegment}${RUN_SUFFIX}`;
  const probe = withDatabaseName(raw, name);
  assertLegalTestTarget(probe);
  return probe;
}

async function assertConnectionIdentity(conn, uri) {
  const expected = databaseNameFromUri(uri);
  const actual = conn && conn.db ? conn.db.databaseName : '';
  if (actual !== expected) {
    throw new Error(`连接身份不符：目标 ${expected}，实际 ${actual || '(空)'}`);
  }
}

// t.skip() 只标记测试，调用方必须在返回 false 时立即退出。
function testDatabaseReady(t, conn, selfBoot) {
  if (!selfBoot) {
    t.skip('需要隔离库');
    return false;
  }
  if (conn?.readyState !== 1) throw new Error('自举测试的隔离库连接未就绪');
  return true;
}

async function connectTestMongoose(uri, options = {}) {
  assertLegalTestTarget(uri);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000, ...options });
  await assertConnectionIdentity(mongoose.connection, uri);
  return mongoose.connection;
}

async function createTestConnection(uri, options = {}) {
  assertLegalTestTarget(uri);
  const conn = await mongoose
    .createConnection(uri, { serverSelectionTimeoutMS: 10000, ...options })
    .asPromise();
  await assertConnectionIdentity(conn, uri);
  return conn;
}

/**
 * 守卫式删库：只接受本次运行管理的库；返回实际删除的库名。
 * target 可以是 mongoose 连接或 Db 实例。
 */
async function dropGuarded(target) {
  const db = target && target.db ? target.db : target;
  if (!db || typeof db.dropDatabase !== 'function') {
    throw new Error('dropGuarded 需要连接或 Db 实例');
  }
  assertLegalTestTarget(`mongodb://127.0.0.1:27017/${db.databaseName}`);
  await db.dropDatabase();
  return db.databaseName;
}

module.exports = {
  resolveTestMongoUri,
  testDbName,
  stripRunSuffix,
  isLegalTestTarget,
  testDatabaseReady,
  connectTestMongoose,
  createTestConnection,
  dropGuarded,
  runToken,
  RUN_SUFFIX,
};
