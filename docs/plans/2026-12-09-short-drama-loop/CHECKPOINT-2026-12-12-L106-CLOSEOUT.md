# 童话短剧系统 L106 收口检查点

2026 年 12 月 12 日

## 完成内容

- 最终账号写入统一为单次原子提交：`_id + email + credentialVersion + 状态`（客户端 `isBlocked`、后台 `isActive`）。历史账号缺失 `credentialVersion` 按 0 兼容。
- 后台改密改为一次 `findOneAndUpdate`：预哈希口令、`sessionVersion+1`、`credentialVersion+1`，随后全局撤销更旧凭证；不再走「save → 分别撤销会话/推进版本」的多步路径。
- 跨用途规则：verify/reset 共用 `credentialVersion`，任一用途新签发全局撤销该主体该类型下版本更旧的未使用凭证并留 `revokedAt`。
- 失败恢复两态：邮箱/版本未变且无提交标记变化 → 确定未写入，精确恢复；任一推进或标记变化 → 结果待确认，不恢复、503 稳定文案。
- `restoreToken` 强制完整消费标识（明文令牌 + 精确 `consumedAt` + `credentialVersion`），缺失/错位拒绝。
- 后台异常与客户端验证/重置异常均只记受控日志，响应不回显内部错误；产品记录见 `docs/runbooks/account-credentials.md`。

## 证据

- [V106 证据](evidence/V106-account-credential-commit.md)
- GREEN：`node --test api/test/email-credential-commit.test.js` 10/10，EXIT=0（`V106-green.log`）
- RED：`V106-red.log`（MODULE_NOT_FOUND，预期失败，EXIT=1）
- 定向回归：邮件/会话 6 套件 41/41 EXIT=0（`V106-targeted.log`）
- API 全量串行：499 tests / 417 pass / 0 fail / 82 skipped，EXIT=0（`V106-api-regression.log`）
- 前端：62 tests / 57 pass / 0 fail / 5 skipped，EXIT=0（`V106-frontend-regression.log`）
- config 契约：102/102 EXIT=0（`V106-config-suite.log`）

## 台账

- progress.json：L106 = done（含 summary/environment/evidence/testReview）
- tasks.json：L106 references 增补 `api/services/account-credentials.js`、`api/lib/credential-commit.js`、测试与 runbook
- ALL-TASKS.md / CONTINUE.md：L106 已完成并挂证据链接；头部计数更新为 77 项已完成、剩余 30 项（28 待办、2 受阻）
- runbook `docs/runbooks/account-credentials.md` 已同步

## 未验证边界

- 真实外部邮件通道投递与供应商回调不在本任务范围（L93～L95、L82 等任务承接）；本机无 Docker，L89 仍受阻。

未提交、未推送、未部署。
