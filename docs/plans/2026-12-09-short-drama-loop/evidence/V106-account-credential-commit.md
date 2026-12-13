# V106 邮件凭证与账号变更按最终状态提交

日期：2026-12-12　任务：L106（依赖 L92）

## 交付内容

- `api/lib/credential-commit.js`：提交时快照、写入失败分类（确定未写入 / 结果待确认）、统一对外文案。
- `api/services/account-credentials.js`：单次原子提交助手，过滤固定包含 `_id + email + credentialVersion + 状态`；历史缺失版本按 0 兼容；返回 `applied / definite-not-written / stale-binding / unknown`。
- `api/services/email-tokens.js`：跨用途新签发全局撤销更旧未使用凭证（留 `revokedAt`）；`restoreToken` 强制完整消费标识（明文令牌 + 精确 `consumedAt` + `credentialVersion`），缺失或错位直接拒绝。
- `api/routes/client/user.js`：验证与重置改用原子提交；区分确定未写入（精确恢复）与待确认（不恢复、503 稳定文案）；异常路径只记受控日志。
- `api/routes/admin.js`：改密改为单次 `findOneAndUpdate`（预哈希口令 + `sessionVersion+1` + `credentialVersion+1`）；改邮箱与版本推进原子化并全局撤销旧凭证；停用/过时绑定分别返回稳定业务错误；异常响应脱敏。
- `api/test/email-credential-commit.test.js`：新增隔离回归 10 项。
- `docs/runbooks/account-credentials.md`：跨用途规则、提交条件、恢复策略与复跑命令的产品记录。

## 关键判定

| 场景 | 结果 |
| --- | --- |
| 最终写入条件 | 客户端验证/重置校验邮箱、`credentialVersion`、`isBlocked`；后台校验邮箱、版本、`isActive`。 |
| 并发账号变更 | 过时验证返回 400 且不写 `emailVerified`；版本推进后旧密码仍有效、旧链接不可用。 |
| 管理员改密 | `sessionVersion` 与 `credentialVersion` 各恰好 +1；旧会话立即失效；旧一次性凭证失效。 |
| 失败恢复 | 邮箱/版本未变且无提交标记变化 → 精确恢复；任一推进或标记变化 → 不恢复、503 稳定文案。 |
| 跨用途 | verify/reset 共用版本；新签发全局撤销更旧未使用凭证并留痕。 |
| 历史账号 | 缺 `credentialVersion` 等价 0，改密/改邮箱正常提交（回归覆盖）。 |

## 证据与退出码

| 命令 | 结果 | 日志 |
| --- | --- | --- |
| `node --test api/test/email-credential-commit.test.js`（RED） | MODULE_NOT_FOUND（预期失败） | `V106-red.log`，`V106_RED_EXIT=1` |
| 同上（GREEN） | 10 tests / 10 pass / 0 fail | `V106-green.log`，`V106_GREEN_EXIT=0` |
| 邮件/会话定向串行 6 套件 | 41 tests / 41 pass / 0 fail | `V106-targeted.log`，EXIT=0 |
| API 全量串行 `node --test --test-concurrency=1 "api/test/*.test.js"` | 499 tests / 417 pass / 0 fail / 82 skipped | `V106-api-regression.log`，`V106_API_REGRESSION_EXIT=0` |
| 前端 `node --test --test-concurrency=1 "frontend/test/*.test.cjs"` | 62 tests / 57 pass / 0 fail / 5 skipped | `V106-frontend-regression.log`，EXIT=0 |
| 仓库配置契约 `node --test "tests/config/*.test.cjs"` | 102 tests / 102 pass / 0 fail | `V106-config-suite.log`，`V106_CONFIG_EXIT=0` |

说明：82 个 skipped 为默认全量中需 `*_SELF_BOOT=1`/隔离库开关的关键支付与退款用例，按既有台账归属；本轮修改未触及这些路径。未使用正式 SMTP、正式库或供应商账号；全部为回环地址 + 一次性隔离 MongoDB 库 + 合成账号。

## 复跑要点

- 本机 Node v24.18.0；测试库经 `api/test/helpers/test-db.js` 追加运行后缀，运行前 drop、运行后 drop。
- `V106-targeted.log` 首次运行曾暴露两处真实缺口并已修复：缺失 `credentialVersion` 的历史账号过滤不匹配（session-policy 后台改密 503）、以及资料更新把常量重新赋值导致的 500；修复后同套件 41/41。
- 未验证边界：真实外部邮件通道投递与供应商回调不在本任务范围（由 L93-L95 等通道任务覆盖）。
