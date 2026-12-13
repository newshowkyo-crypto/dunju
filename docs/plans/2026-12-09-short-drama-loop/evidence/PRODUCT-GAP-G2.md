# G2 真实邮件传输与 outbox 状态机（证据）

执行日期：2026-12-13（Asia/Shanghai）
结论：**工程链路已闭环并通过本地协议级端到端测试；真实 Resend 账户 / 外部 SMTP 中继仍缺凭证，登记 blocked。**

## 已实现

- `api/lib/mail-transports.js`
  - Resend HTTPS 适配器：`POST {RESEND_BASE_URL:-https://api.resend.com}/emails`，携带 `Authorization: Bearer` 与 `Idempotency-Key`；返回供应商消息 ID。
  - SMTP 协议适配器（无第三方依赖）：EHLO → STARTTLS（如公告）→ AUTH PLAIN/LOGIN → MAIL FROM → RCPT TO → DATA → QUIT；465 隐式 TLS；DATA 单行 `.` 正确转义为 `..`。
  - 失败分类：认证/权限/参数类永久失败；网络、超时、429、5xx 可重试。
- `api/models/EmailOutbox.js`：新增 `pending/retrying/delivered/failed/permanent` 状态机、`attempts/maxAttempts/nextAttemptAt/lastError/providerMessageId/deliveredAt`、`idempotencyKey`（sparse unique）、加密收件人信封 `toEnvelope`。
- `api/lib/mailer.js`：`sendEmail` 经幂等键 `sha256(purpose|toHash|link)` 去重；非隔离环境正文链接脱敏、`to=''`，恢复重试用 AES-GCM 信封；`deliverOutboxRecord` 实现 retrying→delivered/failed/permanent；`recoverPendingEmails` 按到期时间认领重试；信封解密失败落账 `recipient-unavailable`，不冒泡拖垮 worker。
- `api/scripts/mail-recover.js`（+ `npm run mail:recover[:once]`）：JSON Lines 输出，支持 `--once/--interval-ms/--limit`。

## 证据命令与退出码

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `node --test test/mail-transports.test.js` | 0 | 5/5 pass（日志 `PRODUCT-GAP-G2-mail-transports.log`） |
| `L80_API_PORT=18189 node --test test/email-recovery-policy.test.js` | 0 | 7/7 pass（日志 `PRODUCT-GAP-G2-email-recovery.log`） |
| `L93_API_PORT=18194 node --test test/mail-isolation.test.js` | 0 | 8/8 pass（日志 `PRODUCT-GAP-G2-mail-isolation.log`） |
| `MONGO_URI=mongodb://127.0.0.1:27017/lumedrama_dev_g2script ... node scripts/mail-recover.js --once` | 0 | `scanned:0,delivered:0,failed:0`，脚本可独立运行 |

`mail-transports.test.js` 覆盖（真实协议，非 mock）：

1. 本地合成 SMTP 完整 DATA 投递：断言服务端收到 From/To/Subject、正文含 `token=[REDACTED]`、记录 `delivered`、非隔离 `to=''`、带 v1 加密信封、记录中不含原始邮箱/令牌。
2. 本地 HTTP Resend 端点：断言方法/路径、Bearer 头、`Idempotency-Key` 与 outbox 键一致、请求体收件人/发件人、回传 `resend-msg-1`。
3. 同键重复请求：第二次 `duplicate=true`，供应商只收到 1 次请求，outbox 只有 1 条。
4. 合成服务器先中断连接（可重试）→ `retrying` + 未来 `nextAttemptAt` + 脱敏 `lastError`；随后恢复服务器并调用 `recoverPendingEmails` → 第 2 次尝试 `delivered`，服务端确实收到正文。
5. SMTP 认证被拒 → `permanent`、无 `nextAttemptAt`、`lastError` 不含邮箱。

## Blocked（需负责人输入）

- **真实 Resend 账户/API Key 与已验证发件域**：本地仅用合成 HTTP 端点验证协议，未向真实 `api.resend.com` 投递。
- **真实外部 SMTP 中继账户**：本地仅用合成 SMTP 服务器验证协议，未向真实中继投递。
- 解锁动作：在后台凭证中心填写 `smtp.resendApiKey`（`re_...`）或 `smtp.smtpHost/smtpPort/smtpUser/smtpPassword/smtpFrom` → 测试 → 启用；运行 `npm run mail:recover` 观察 `email_outbox.delivered`。真实凭据到位前该阶段不得表述为“真实投递已验收”。

## 边界

- 全部测试使用 127.0.0.1、隔离 Mongo 库与合成账号；未使用公网资源。
- 未提交、未推送、未部署。
