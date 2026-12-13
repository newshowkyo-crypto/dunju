'use strict';

/**
 * P1 后台凭证中心接口（产品化收口阶段二）。
 *
 * GET 只返回掩码、状态、测试结论与目录；密文不离开服务层。
 * 写操作全部要求管理员会话，并写入 CredentialHistory 审计轨迹。
 */

const express = require('express');
const { adminAuth } = require('../middlewares/auth');
const center = require('../services/credential-center');
const { GROUPS } = require('../lib/credential-catalog');

const router = express.Router();
router.use(adminAuth);

function parse(body) {
  const provider = String(body?.provider || '').trim();
  const key = String(body?.key || '').trim();
  if (!provider || !key) {
    throw new center.CredentialCenterError('provider 与 key 必填', { code: 'CREDENTIAL_TARGET_REQUIRED' });
  }
  return { provider, key };
}

async function handle(fn, req, res) {
  try {
    res.json({ status: true, data: await fn(req) });
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({
      status: false,
      message: err.message || 'Credential center error',
      code: err.code || 'CREDENTIAL_ERROR',
    });
  }
}

// 目录（无存储值）：分组表单渲染依据；查看即留痕。
router.get('/meta', (req, res) =>
  handle(async () => {
    const data = { groups: GROUPS };
    await center.recordMetaView(center.actorOf(req));
    return data;
  }, req, res)
);

// 当前状态（仅掩码/元数据）；查看即留痕。
router.get('/', (req, res) =>
  handle(async () => {
    const data = await center.listGrouped();
    await center.recordMetaView(center.actorOf(req));
    return data;
  }, req, res)
);

// 保存草稿：空值不覆盖；显式 clear=true 才清除
router.put('/save', (req, res) =>
  handle(async () => {
    const { provider, key } = parse(req.body);
    return center.save(
      { provider, key, value: req.body?.value, clear: req.body?.clear === true },
      center.actorOf(req)
    );
  }, req, res)
);

router.post('/test', (req, res) =>
  handle(async () => {
    const { provider, key } = parse(req.body);
    return center.test({ provider, key }, center.actorOf(req));
  }, req, res)
);

router.post('/enable', (req, res) =>
  handle(async () => {
    const { provider, key } = parse(req.body);
    return center.enable({ provider, key }, center.actorOf(req));
  }, req, res)
);

router.post('/disable', (req, res) =>
  handle(async () => {
    const { provider, key } = parse(req.body);
    return center.disable({ provider, key }, center.actorOf(req));
  }, req, res)
);

router.post('/rotate', (req, res) =>
  handle(async () => {
    const { provider, key } = parse(req.body);
    return center.rotate({ provider, key, value: req.body?.value }, center.actorOf(req));
  }, req, res)
);

router.post('/rollback', (req, res) =>
  handle(async () => {
    const { provider, key } = parse(req.body);
    const version = Number(req.body?.version);
    if (!Number.isInteger(version) || version <= 0) {
      throw new center.CredentialCenterError('回滚目标版本必须为正整数', { code: 'CREDENTIAL_VERSION_INVALID' });
    }
    return center.rollback({ provider, key, version }, center.actorOf(req));
  }, req, res)
);

router.get('/history', (req, res) =>
  handle(async () => {
    const { provider, key } = parse(req.query);
    return center.history({ provider, key });
  }, req, res)
);

// 管理员审计流水：只含动作/操作人/时间，不含任何凭证值。
router.get('/audit', (req, res) =>
  handle(async () => center.auditList(req.query?.limit), req, res)
);

module.exports = router;
