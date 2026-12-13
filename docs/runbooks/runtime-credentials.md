# 运行时凭证中心手册

适用范围：后台「凭证中心」→ 运行期真实读取的全链路。目标：任何外部能力的生效值只能来自 `status=active` 的加密凭证，draft/disabled/测试中一律不生效。

## 1. 状态链与读取口径

```
save draft → test（格式/TCP/HTTP/供应商语义探针）→ enable → load/reload
→ refreshRuntimeProjection → process.env 投影 → 业务模块读取 → audit
```

- 只读取每个 `provider.key` 最新版本且 `status='active'` 的记录；draft/disabled/历史版本不进入投影。
- 明文只在进程内解密使用，不落库、不写日志、不回传后台；列表接口只返回掩码与元数据。
- 解密失败、版本冲突、配置缺失时该字段失败关闭（跳过并计数），不静默回退到旧值或占位值。
- 停用/轮换会立即删除对应环境键，避免旧密钥残留被运行时读取。

## 2. 运行时映射（节选，完整见 `api/lib/runtime-credentials.js`）

| 凭证 | 运行时键 | 真实消费者 |
| --- | --- | --- |
| `payment.stripeSecretKey` / `stripeWebhookSecret` | `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | 支付下单、履约、退款、Webhook 验签 |
| `smtp.smtpHost/Port/User/Password/From` | `SMTP_*` / `MAIL_FROM` | SMTP 适配器与发件地址 |
| `smtp.resendApiKey` | `RESEND_API_KEY` | Resend HTTPS 适配器 |
| `storage.*` + `s3Approved`/`spacesApproved` | `OBJECT_STORAGE_*` / `CDN_BASE_URL` | 对象存储适配器批准门与 CDN 基址 |
| `transcode.ffmpegPath/ffprobePath/transcodeWorkerUrl` | `FFMPEG_BIN` / `FFPROBE_BIN` / `TRANSCODE_WORKER_URL` | api 内置转码与 worker |
| `site.siteDomain/apiUrl/adminUrl/corsOrigins/proxyTrustedHosts` | `FRONTEND_URL`/`API_PUBLIC_URL`/`ADMIN_URL`/`CORS_ALLOW_ORIGINS`/`TRUSTED_PROXY_HOSTS` | 站点源、邮件链接、CORS、代理信任 |
| `ops.healthCheckUrl/alertWebhook` | `HEALTH_CHECK_URL` / `ALERT_WEBHOOK_URL` | 运维探针与告警 |

变更凭证后必须触发 reload/rotation 或重启相关进程，运行时才会读到新值；验证方式见各能力手册与 `api/test/runtime-credentials.test.js`。

## 3. 轮换、历史与回滚

- 轮换：`rotate({provider,key,value})` 要求新值非空，记录 `valueSnapshot` 历史，投影刷新为“待复测启用”的新值。
- 回滚：`rollback({provider,key,version})` 仅允许恢复到存在快照的历史版本，并再次刷新投影。
- 审计：`auditList` 记录操作人、时间、动作与结果，不含明文。

## 4. 生产强制项

- `CREDENTIAL_MASTER_KEY` 缺失或长度不足时 API 启动失败关闭。
- 启用前策略校验密钥前缀与占位值（如 Stripe `sk_test_`/`rk_test_`、Telegram token 形态），防止把占位文本启用成“生效凭证”。
- 后台所有凭证路由要求管理员会话；无明文回传路径。

## 5. 可选能力开关

`subscriptions / additionalProviders / dubbing / socialLogin / rewardedAds / nativeApps / additionalMarkets` 由 `feature-flags` 严格布尔门控，默认全 false，后台显示“未启用 / 待批准”。未获负责人批准前，即使存在历史配置也不得开启。

## 6. 维护命令

```bash
node --test test/runtime-credentials.test.js test/credential-center.test.js
node --test tests/config/credential-contract.test.cjs   # 仓库根目录
```

回归要点：active 投影、停用即失效、轮换/回滚、掩码与脱敏、生产缺主密钥失败关闭、十类目录覆盖。
