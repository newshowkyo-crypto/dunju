# 账号凭证提交与恢复手册（L106）

适用范围：客户端邮箱验证/找回、后台找回/改密/改邮箱。目标是让「邮件凭证」与「账号最终状态」按同一次提交口径收敛，避免并发变更产生错误账号状态或复活失效链接。

## 1. 绑定口径

- `EmailToken` 记录 `email + credentialVersion`；`consumeToken/peekToken` 强制与账号当前邮箱和版本一致，版本落后一律 `superseded`。
- 账号字段缺失时按业务口径等价于 `credentialVersion = 0`（历史账号兼容）；提交过滤对 0 同时接受缺失/`null`，避免旧数据被误判冲突。
- 每次签发（`supersede: true`）、改邮箱、改密都会自增 `credentialVersion`；改密同时自增 `sessionVersion`。

## 2. 跨用途规则（verify / reset）

- 两种用途共用同一个 `credentialVersion`。**任一用途的新签发全局撤销该主体、该账号类型下所有版本更旧的未使用凭证**，不区分用途，并在 `revokedAt` 留审计痕迹。
- 因此「验证邮件与找回邮件连续发送」时，只有最后一次签发的链接可用；旧链接点击返回统一无效提示，不会产生账号状态写入。

## 3. 最终写入提交条件

所有最终账号写入必须是单次原子更新，过滤条件包含：

| 场景 | 条件 | 更新 |
| --- | --- | --- |
| 客户端验证 | `_id + email + credentialVersion + isBlocked≠true` | `emailVerified=true` |
| 客户端重置 | 同上 | `password(预哈希) + sessionVersion+1 + credentialVersion+1` |
| 后台重置 | `_id + email + credentialVersion + isActive≠false` | 同上 |
| 后台改密 | 同上（另需当前口令校验） | 同上；成功后全局撤销更旧凭证 |
| 后台改邮箱 | `_id + email + credentialVersion` | `email + name/image + credentialVersion+1`；随后全局撤销 |

后台改密不再走「先 save 再分别撤销会话/推进版本」的多步写法；口令哈希、会话版本与凭证版本在同一次 `findOneAndUpdate` 内完成。

## 4. 失败恢复策略

写入抛错或过滤未命中时，按最新账号状态分类：

- **确定未写入（definite-not-written）**：邮箱与凭证版本均未变化、无提交标记变化。精确恢复本次消费——`restoreToken` 必须同时携带令牌明文、同次 `consumedAt`（精确时间）与签发时 `credentialVersion`；缺任一标识直接拒绝，不用通配条件批量复活。封禁/停用解除后同一链接可继续使用。
- **结果待确认（unknown）**：邮箱或凭证版本已变化，或提交标记（如 `emailVerified`）已变化。**禁止恢复凭证**，只记受控日志并返回稳定文案 `账号状态未能确认，请稍后再试`（HTTP 503）。用户可用新/旧口令各登录一次确认结果后重试。
- **绑定过时（stale-binding）**：提交时快照的邮箱或版本与当前不符，返回统一无效链接（HTTP 400），不得改写账号。

## 5. 日志与返回值

- 服务端只记录受控阶段（`stage`/`reason`）与错误消息；对外响应使用稳定文案，不回显 Mongo/网络原始错误、令牌或口令。
- 成功响应沿用既有脱敏口径（如后台资料 `password: ''`）。

## 6. 复跑命令

```bash
node --test api/test/email-credential-commit.test.js
node --test --test-concurrency=1 "api/test/*.test.js"
node --test "tests/config/*.test.cjs"
```
