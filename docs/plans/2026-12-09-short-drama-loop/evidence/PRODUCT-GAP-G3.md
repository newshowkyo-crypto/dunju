# PRODUCT-GAP-G3 供应商语义级探针（本轮证据）

日期：2026-12-13
范围：Stripe / Resend / Telegram / SMTP / S3(Spaces) / 通用 HTTP 通道。

## 实现要点

- `api/lib/provider-probes.js`
  - `HTTP_RESULT_BY_STATUS`：2xx→`ok`；3xx→`redirect`（不视为可用）；400/409/422→`invalid`；401→`unauthorized`；403→`forbidden`；404→`not_found`；429→`rate_limited`；5xx→`upstream_error`。
  - `classifyFetchError`：超时→`timeout`；`ENOTFOUND`/`EAI_AGAIN`→`dns`；证书错误→`tls`；`ECONNREFUSED`→`unreachable`。
  - `semanticHttp`：失败绝不返回 `ok`。
  - `probeStripeSecretKey` / `probeResendApiKey` / `probeTelegramBotToken`：格式非法时本地 `invalid`，不发起网络请求。
  - `probeSmtpCredentials`：EHLO + AUTH，认证成功 `ok`、凭据错误 `unauthorized`、缺参 `invalid`。
  - `probeS3Bucket`：真实 SigV4 PUT+DELETE 探测；403→`forbidden`；缺桶名→`invalid`。
- 接线：`api/services/credential-center.js` 在保存/测试凭证时调用对应 probe，测试结果写入 `lastTestResult`；只有成功才允许 active（G1 已验收）。

## 实际命令与退出码（本轮重跑）

| 命令 | 结果 | 退出码 |
| --- | --- | --- |
| `node --test test/provider-probes.test.js` | 7 pass / 0 fail | 0 |

日志：`evidence/PRODUCT-GAP-G3-provider-probes.log`

覆盖用例：状态码映射、2xx/401/403/404/500/302 语义、连接拒绝 unreachable、超时 timeout、DNS/TLS 分类、密钥前缀非法本地关闭、SMTP 认证成功/失败、SMTP 缺参、S3 写删成功/拒绝/缺参。

## 真实外部账户验证（blocked）

以下均需要负责人在后台凭证中心填入真实值后才能执行真实探针；本轮未伪造任何成功：

- Stripe live secret key（真实账户）
- Resend API key（真实账户域名已验证）
- Telegram bot token（真实机器人）
- SMTP 真实投递账户（含 SPF/DKIM/DMARC 与发信域名）
- S3/Spaces 真实桶（写删读权限）

解锁动作：后台凭证中心 → 新增对应 provider 凭证 → “测试” 按钮必须得到 `ok` 语义结果 → 启用。运行时投影见 G1 证据。
