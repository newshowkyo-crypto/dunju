# 邮件传输手册（Resend / SMTP）

适用范围：验证/找回/通知邮件的真实投递、outbox 状态机、幂等、脱敏与故障恢复。

## 1. 传输适配器

- **Resend**：`POST ${RESEND_BASE_URL:-https://api.resend.com}/emails`，`Authorization: Bearer <key>`，携带 `Idempotency-Key`（与 outbox 键一致），成功返回供应商消息 ID。
- **SMTP**：无第三方依赖实现 EHLO → STARTTLS（如公告）→ AUTH PLAIN/LOGIN → MAIL FROM → RCPT TO → DATA → QUIT；465 隐式 TLS；DATA 单行 `.` 转义为 `..`。
- 失败分类：认证/权限/参数类为永久失败；网络、超时、429、5xx 可重试。

## 2. outbox 状态机

`pending → retrying → delivered | failed | permanent`

- 字段：`attempts/maxAttempts/nextAttemptAt/lastError/providerMessageId/deliveredAt/idempotencyKey`（稀疏唯一）。
- 幂等键：`sha256(purpose|toHash|link)`；同键重复请求返回 `duplicate=true`，不重复投递。
- 非隔离部署（public/public-staging/production）正文链接脱敏、`to=''`，收件人经 AES-GCM `toEnvelope` 保存供恢复重试；测试收件箱明文仅在 `NODE_ENV=test` 且非公开部署时保留。
- `recoverPendingEmails` 按 `nextAttemptAt` 认领重试；信封解密失败落账 `recipient-unavailable`，不拖垮 worker。

## 3. 恢复与演练

```bash
npm run mail:recover:once          # 单次扫描重试
npm run mail:recover -- --interval-ms 30000 --limit 100
node scripts/mail-recover.js --once   # JSON Lines 输出 scanned/delivered/failed
```

## 4. 真实凭证（blocked → 负责人输入）

当前仅完成协议级端到端（本地合成 SMTP/HTTP 端点），**未向真实 Resend 或外部 SMTP 中继投递**。解锁动作：

1. 后台凭证中心填写 `smtp.resendApiKey`（`re_...`）或 SMTP 主机/端口/用户/密码/发件地址；
2. 运行测试探针并启用；
3. 用测试邮箱收到 H5 与后台邮件并点击链接验收；
4. 观察 `email_outbox.delivered` 与失败告警。

真实凭据到位前，不得表述为“真实投递已验收”。

## 5. 相关证据

- `docs/plans/2026-12-09-short-drama-loop/evidence/PRODUCT-GAP-G2.md`
- 回归命令：`node --test test/mail-transports.test.js`、`L80_API_PORT=<port> node --test test/email-recovery-policy.test.js`、`L93_API_PORT=<port> node --test test/mail-isolation.test.js`
