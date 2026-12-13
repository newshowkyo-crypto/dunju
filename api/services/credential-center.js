'use strict';

/**
 * P1 后台凭证中心服务（产品化收口阶段二）。
 *
 * 安全边界：
 * - 永不保存/返回明文；数据库只有 AES-256-GCM 密文、版本、用途、更新时间与尾部掩码；
 * - GET/list 只输出掩码与元数据；密文字段在模型序列化时被剔除；
 * - 空值/缺省不改动已生效凭证；必须显式 clear=true 才清除；
 * - 测试未通过（非 ok）禁止启用；生产缺主密钥直接失败关闭。
 */

const net = require('node:net');
const mongoose = require('mongoose');
const Credential = require('../models/Credential');
const CredentialHistory = require('../models/CredentialHistory');
const CredentialAudit = require('../models/CredentialAudit');
const { FIELD_INDEX } = require('../lib/credential-catalog');
const vault = require('../lib/credential-vault');
const { assertEnablePolicy } = require('../lib/credential-policy');
const { logger } = require('../lib/logger');
const runtimeCredentials = require('../lib/runtime-credentials');
const probes = require('../lib/provider-probes');

class CredentialCenterError extends Error {
  constructor(message, { status = 400, code = 'CREDENTIAL_BAD_REQUEST' } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function masterKey() {
  return String(process.env.CREDENTIAL_MASTER_KEY || '').trim();
}

function fieldOf(provider, key) {
  const field = FIELD_INDEX.get(`${provider}.${key}`);
  if (!field) throw new CredentialCenterError(`未知凭证字段：${provider}.${key}`, { code: 'CREDENTIAL_FIELD_UNKNOWN' });
  return field;
}

function actorOf(req) {
  return {
    id: String(req?.admin?.id || req?.admin?._id || ''),
    name: String(req?.admin?.name || req?.admin?.username || ''),
  };
}

function aad(provider, key) {
  // AAD 绑定用途与字段，不绑定版本：回滚恢复历史密文时无需重新加密。
  return `${provider}:${key}`;
}

async function findRecord(provider, key) {
  return Credential.findOne({ provider, key }).select('+value').exec();
}

async function loadPlain(record) {
  if (!record || !record.value) return null;
  return vault.decrypt(record.value, aad(record.provider, record.key), masterKey());
}

async function loadPlainOf(provider, key) {
  return loadPlain(await findRecord(provider, key));
}

/**
 * G1：任何会改变 active 集合的操作（保存覆盖/清除/启用/停用/轮换/回滚）后，
 * 立即把投影重新读一遍。停用或轮换必须让旧环境值在同一请求内失效。
 */
async function refreshRuntimeProjection({ reason }) {
  try {
    const summary = await runtimeCredentials.reloadRuntimeCredentials();
    if (summary.errors.length) {
      logger.warn('runtime_credentials.reload_partial', '部分凭证未能投影', {
        reason,
        errors: summary.errors.length,
      });
    }
    return summary;
  } catch (err) {
    // 投影失败不掩盖主操作结果，但必须留痕并保持失败关闭语义（未投影即不生效）。
    logger.error('runtime_credentials.reload_failed', '凭证运行时投影重载失败', {
      reason,
      error: err.code || err.name || 'unknown',
    });
    return { activeCount: 0, projectedKeys: [], errors: [{ message: String(err.message || err) }] };
  }
}

async function recordHistory(entry) {
  await CredentialHistory.create({
    provider: entry.provider,
    key: entry.key,
    version: entry.version,
    action: entry.action,
    valueSnapshot: entry.valueSnapshot,
    tailMask: entry.tailMask || '',
    testResult: entry.testResult || '',
    message: entry.message || '',
    actorId: entry.actorId || '',
    actorName: entry.actorName || '',
  });
}

function publicState(record, field) {
  if (!record) {
    return {
      provider: field.group,
      key: field.key,
      label: field.label,
      secret: field.secret,
      present: false,
      status: 'draft',
      version: 0,
      tailMask: '',
      lastTestAt: null,
      lastTestResult: null,
      lastTestMessage: '',
    };
  }
  return {
    provider: record.provider,
    key: record.key,
    label: record.label,
    secret: record.secret,
    present: true,
    status: record.status,
    version: record.version,
    tailMask: record.tailMask,
    lastTestAt: record.lastTestAt,
    lastTestResult: record.lastTestResult,
    lastTestMessage: record.lastTestMessage,
  };
}

async function listGrouped() {
  const records = await Credential.find({}).select('+value').lean();
  // lean 绕过 toJSON，这里主动剔除密文后按目录分组输出。
  const byKey = new Map(
    records.map((record) => [`${record.provider}.${record.key}`, { ...record, value: undefined }])
  );
  const { GROUPS } = require('../lib/credential-catalog');
  return GROUPS.map((group) => ({
    group: group.id,
    label: group.label,
    fields: group.fields.map((field) => {
      const record = byKey.get(`${group.id}.${field.key}`) || null;
      return publicState(record, field);
    }),
  }));
}

async function save({ provider, key, value, clear }, actor) {
  const field = fieldOf(provider, key);
  const hasValue = value !== undefined && value !== null && String(value) !== '';
  if (!hasValue && clear !== true) {
    throw new CredentialCenterError('空值不会覆盖已生效凭证；如需清除请显式传 clear=true', {
      status: 409,
      code: 'CREDENTIAL_EMPTY_VALUE_REJECTED',
    });
  }

  const existing = await findRecord(provider, key);

  if (clear === true) {
    if (!existing) throw new CredentialCenterError('凭证不存在，无需清除', { code: 'CREDENTIAL_NOT_FOUND' });
    await recordHistory({
      provider,
      key,
      version: existing.version,
      action: 'disable',
      valueSnapshot: existing.value,
      tailMask: existing.tailMask,
      message: '后台显式清除凭证',
      actorId: actor.id,
      actorName: actor.name,
    });
    await existing.deleteOne();
    await refreshRuntimeProjection({ reason: 'clear' });
    return { cleared: true, provider, key };
  }

  const nextVersion = existing ? existing.version + 1 : 1;
  const bundle = vault.encrypt(String(value), aad(provider, key), masterKey());
  const tailMask = vault.mask(String(value), field.secret);

  let record;
  if (existing) {
    await recordHistory({
      provider,
      key,
      version: existing.version,
      action: 'save',
      valueSnapshot: existing.value,
      tailMask: existing.tailMask,
      message: '保存新值（待复测）',
      actorId: actor.id,
      actorName: actor.name,
    });
    record = existing;
    record.value = bundle;
    record.tailMask = tailMask;
    record.version = nextVersion;
    record.updatedBy = actor;
    // 新值必须重新测试并显式启用；已生效凭证被覆盖后自动降级为 draft。
    record.status = 'draft';
    record.lastTestResult = null;
    record.lastTestAt = null;
    record.lastTestMessage = '';
  } else {
    record = new Credential({
      provider,
      key,
      label: field.label,
      secret: field.secret,
      value: bundle,
      tailMask,
      status: 'draft',
      version: nextVersion,
      updatedBy: actor,
    });
  }
  await record.save();
  await recordHistory({
    provider,
    key,
    version: record.version,
    action: 'save',
    valueSnapshot: bundle,
    tailMask,
    message: '保存凭证密文',
    actorId: actor.id,
    actorName: actor.name,
  });
  // 覆盖/新存可能把原 active 降级为 draft：必须立即撤销旧投影。
  await refreshRuntimeProjection({ reason: 'save' });
  return publicState(record.toObject ? record.toObject() : record, field);
}

function tcpProbe(host, port, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port: Number(port) });
    const done = (result, message) => {
      socket.destroy();
      resolve(result === 'ok'
        ? { result: 'ok', message: `TCP ${host}:${port} 可达` }
        : { result, message });
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done('ok'));
    socket.once('timeout', () => done('timeout', `TCP ${host}:${port} 超时`));
    socket.once('error', (err) => {
      const code = String(err.code || '').toUpperCase();
      if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') done('dns', `TCP DNS 解析失败：${host}`);
      else done('unreachable', `TCP ${host}:${port} 失败：${err.code || err.message}`);
    });
  });
}

/** 通用 URL 探针：按状态码返回语义结果，绝不把 4xx/5xx 当作成功。 */
async function httpProbe(url, timeoutMs = 8000) {
  const probe = await probes.semanticHttp({ url, method: 'GET', timeoutMs });
  return { result: probe.result, message: `${probe.detail}${probe.result === 'ok' ? '' : `（语义=${probe.result}）`}` };
}

async function test({ provider, key }, actor) {
  const field = fieldOf(provider, key);
  const record = await findRecord(provider, key);
  if (!record) throw new CredentialCenterError('凭证不存在，无法测试', { status: 404, code: 'CREDENTIAL_NOT_FOUND' });
  const value = await loadPlain(record);

  let outcome = { result: 'skipped', message: '该字段无可执行的连通性测试' };
  if (field.tester === 'format') {
    outcome = field.pattern.test(String(value))
      ? { result: 'ok', message: '格式校验通过' }
      : { result: 'invalid', message: '格式校验失败' };
  } else if (field.tester === 'tcp') {
    const host = field.hostKey ? await loadPlainOf(provider, field.hostKey) : value;
    const port = field.portKey ? await loadPlainOf(provider, field.portKey) : field.port;
    if (!host || !port) {
      outcome = { result: 'invalid', message: '缺少主机或端口，无法执行 TCP 测试' };
    } else {
      outcome = await tcpProbe(String(host), port);
    }
  } else if (field.tester === 'http') {
    const url = field.allowValueAsUrl ? String(value) : `${field.urlPrefix}${value}`;
    outcome = await httpProbe(url);
  } else if (field.tester === 'stripe') {
    outcome = await probes.probeStripeSecretKey(value);
  } else if (field.tester === 'resend') {
    outcome = await probes.probeResendApiKey(value);
  } else if (field.tester === 'telegram') {
    outcome = await probes.probeTelegramBotToken(value);
  } else if (field.tester === 's3') {
    outcome = await probes.probeS3Bucket({
      driver: await loadPlainOf('storage', 'storageDriver'),
      bucket: await loadPlainOf('storage', 's3Bucket'),
      region: await loadPlainOf('storage', 's3Region'),
      endpoint: await loadPlainOf('storage', 's3Endpoint'),
      accessKey: await loadPlainOf('storage', 's3AccessKey'),
      secretKey: value,
      accountId: await loadPlainOf('storage', 'r2AccountId'),
      spaceName: await loadPlainOf('storage', 'doSpaceName'),
    });
  }

  record.lastTestAt = new Date();
  record.lastTestResult = outcome.result;
  record.lastTestMessage = outcome.message;
  record.updatedBy = actor;
  await record.save();
  // 测试结论可能被本次结果改写为“可启用”，但 draft 不进入投影；无需刷新运行环境。
  await recordHistory({
    provider,
    key,
    version: record.version,
    action: 'test',
    valueSnapshot: record.value,
    tailMask: record.tailMask,
    testResult: outcome.result,
    message: outcome.message,
    actorId: actor.id,
    actorName: actor.name,
  });
  return { provider, key, version: record.version, result: outcome.result, message: outcome.message, at: record.lastTestAt };
}

async function enable({ provider, key }, actor) {
  const field = fieldOf(provider, key);
  const record = await findRecord(provider, key);
  if (!record) throw new CredentialCenterError('凭证不存在', { status: 404, code: 'CREDENTIAL_NOT_FOUND' });
  if (record.lastTestResult !== 'ok') {
    throw new CredentialCenterError('仅最近一次连接测试通过的凭证可启用', {
      status: 409,
      code: 'CREDENTIAL_TEST_REQUIRED',
    });
  }
  const plain = await loadPlain(record);
  const policy = assertEnablePolicy({ provider, key, value: plain, field });
  if (!policy.ok) {
    throw new CredentialCenterError(`启用前策略校验未通过：${policy.errors.join('；')}`, {
      status: 409,
      code: 'CREDENTIAL_POLICY_REJECTED',
    });
  }
  record.status = 'active';
  record.updatedBy = actor;
  await record.save();
  await recordHistory({
    provider,
    key,
    version: record.version,
    action: 'enable',
    valueSnapshot: record.value,
    tailMask: record.tailMask,
    message: '启用凭证',
    actorId: actor.id,
    actorName: actor.name,
  });
  await refreshRuntimeProjection({ reason: 'enable' });
  return publicState(record.toObject(), field);
}

async function disable({ provider, key }, actor) {
  const field = fieldOf(provider, key);
  const record = await findRecord(provider, key);
  if (!record) throw new CredentialCenterError('凭证不存在', { status: 404, code: 'CREDENTIAL_NOT_FOUND' });
  record.status = 'disabled';
  record.updatedBy = actor;
  await record.save();
  await recordHistory({
    provider,
    key,
    version: record.version,
    action: 'disable',
    valueSnapshot: record.value,
    tailMask: record.tailMask,
    message: '停用凭证',
    actorId: actor.id,
    actorName: actor.name,
  });
  await refreshRuntimeProjection({ reason: 'disable' });
  return publicState(record.toObject(), field);
}

async function rotate({ provider, key, value }, actor) {
  const field = fieldOf(provider, key);
  if (value === undefined || value === null || String(value) === '') {
    throw new CredentialCenterError('轮换必须提供新的非空值', { status: 409, code: 'CREDENTIAL_ROTATE_VALUE_REQUIRED' });
  }
  const record = await findRecord(provider, key);
  if (!record) throw new CredentialCenterError('凭证不存在，无法轮换', { status: 404, code: 'CREDENTIAL_NOT_FOUND' });

  const nextVersion = record.version + 1;
  const bundle = vault.encrypt(String(value), aad(provider, key), masterKey());
  await recordHistory({
    provider,
    key,
    version: record.version,
    action: 'rotate',
    valueSnapshot: record.value,
    tailMask: record.tailMask,
    message: '轮换为新值（待复测启用）',
    actorId: actor.id,
    actorName: actor.name,
  });
  record.value = bundle;
  record.tailMask = vault.mask(String(value), field.secret);
  record.version = nextVersion;
  record.status = 'draft';
  record.lastTestResult = null;
  record.lastTestAt = null;
  record.lastTestMessage = '';
  record.updatedBy = actor;
  await record.save();
  await refreshRuntimeProjection({ reason: 'rotate' });
  return publicState(record.toObject(), field);
}

async function rollback({ provider, key, version }, actor) {
  const field = fieldOf(provider, key);
  const record = await findRecord(provider, key);
  if (!record) throw new CredentialCenterError('凭证不存在', { status: 404, code: 'CREDENTIAL_NOT_FOUND' });
  const target = await CredentialHistory.findOne({ provider, key, version: Number(version) })
    .sort({ createdAt: -1 })
    .select('+valueSnapshot')
    .exec();
  if (!target || !target.valueSnapshot) {
    throw new CredentialCenterError('找不到可回滚的历史版本', { status: 404, code: 'CREDENTIAL_HISTORY_NOT_FOUND' });
  }
  const nextVersion = record.version + 1;
  const snapshot = target.valueSnapshot;
  // 先验证历史密文可读，再按目标值重算掩码，避免沿用轮换后的尾号。
  const restoredMask = vault.mask(await loadPlain({ provider, key, value: snapshot }), field.secret);
  await recordHistory({
    provider,
    key,
    version: record.version,
    action: 'rollback',
    valueSnapshot: record.value,
    tailMask: record.tailMask,
    message: `从 v${target.version} 回滚（待复测启用）`,
    actorId: actor.id,
    actorName: actor.name,
  });
  record.value = snapshot;
  record.tailMask = restoredMask;
  record.version = nextVersion;
  record.status = 'draft';
  record.lastTestResult = null;
  record.lastTestAt = null;
  record.lastTestMessage = '';
  record.updatedBy = actor;
  await record.save();
  await refreshRuntimeProjection({ reason: 'rollback' });
  return publicState(record.toObject(), field);
}

async function history({ provider, key }) {
  fieldOf(provider, key);
  const rows = await CredentialHistory.find({ provider, key }).sort({ version: -1, createdAt: -1 }).lean();
  return rows.map((row) => ({ ...row, valueSnapshot: undefined }));
}

// 查看元数据/状态同样留痕：不记录任何值，只记录动作、操作人与时间。
async function recordMetaView(actor) {
  await CredentialAudit.create({
    action: 'view',
    message: '查看凭证中心目录与状态',
    actorId: actor.id,
    actorName: actor.name,
  });
}

async function auditList(limit = 100) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 200);
  return CredentialAudit.find({}).sort({ createdAt: -1 }).limit(safeLimit).lean();
}

async function resolve(provider, key) {
  const record = await findRecord(provider, key);
  return loadPlain(record);
}

module.exports = {
  CredentialCenterError,
  actorOf,
  listGrouped,
  save,
  test,
  enable,
  disable,
  rotate,
  rollback,
  history,
  recordMetaView,
  auditList,
  resolve,
  masterKey,
};
