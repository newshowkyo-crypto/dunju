# PRODUCT-GAP-G1 active 凭证运行时投影（证据）

日期：2026-12-13（Asia/Shanghai）
状态：核心链路完成；真实供应商值待负责人输入（blocked 见 G8/CLOSEOUT）。

## 实现

`api/lib/runtime-credentials.js`：启动 `load()` 与后台保存/启用/轮换/回滚/停用后的增量同步，把 `status=active` 的最新版本经 `CREDENTIAL_MASTER_KEY` 解密后投影到 `process.env`：

- `runtimeValue(group, key, envKey)` 供各模块读取，优先 active 投影、否则回退部署环境注入；
- `clearRuntimeCredentials()` 在撤销/停用/轮换时立即删除旧键，失败关闭；
- 每次变更写 `credential_audit`；解密失败计数并跳过该字段；
- 只读 `CREDENTIAL_MASTER_KEY`，不读取或回显明文。

目录/映射口径见 `PRODUCT-GAP-G0.md`（10 组 / 60 字段 / 61 个环境键；60 个 provider key 全部有映射）。

## 要求①逐项接线矩阵

| 能力 | 运行时键 | 实际读取模块 | 缺值行为 |
| --- | --- | --- | --- |
| 支付 | STRIPE_SECRET_KEY | `config/payment-gateway.js`、`lib/checkout-policy.js`、`services/payments/fulfill.js`、`routes/paymentWebhook.js` | 网关判定 unavailable，下单失败关闭（不假成功） |
| 退款 | STRIPE_SECRET_KEY | `refund-gateway.js` 与 Stripe 适配器 | 未配置即 unavailable，拒绝发起 |
| Webhook | STRIPE_WEBHOOK_SECRET | `routes/paymentWebhook.js` | 缺失/不匹配 400/401，不处理 |
| 邮件 | SMTP_HOST/PORT/USER/PASSWORD、MAIL_FROM、RESEND_API_KEY | `lib/mailer.js`、`scripts/mail-recover.js` | 无传输时 outbox 保持 pending，可恢复重试 |
| 对象存储/CDN | OBJECT_STORAGE_*、CDN_BASE_URL、OBJECT_STORAGE_S3_APPROVED/SPACES_APPROVED | `services/object-storage.js`、`workers/transcode.js` | 未批准/未配置即 `configured:false`，转码不静默降级本地假成功 |
| FFmpeg | FFMPEG_BIN、FFPROBE_BIN | `services/local-transcode.js`、`workers/transcode.js`、`scripts/transcode-worker.js` | 二进制不可执行/不存在即 BLOCKED，任务失败留痕 |
| OPS | OPS_TOKEN、MONITORING_TOKEN、HEALTH_CHECK_URL | `app.js` 就绪门禁、`routes/ops.js`、`scripts/ops-probe.js` | 未配置 503，不做匿名降级 |
| 告警 | ALERT_WEBHOOK_URL | `deploy/vps/vps.cjs alert-smoke`（需 `ALERT_ALLOW_SEND=1`） | 不允许发送时仅本地输出 |
| 站点 | FRONTEND_URL、ADMIN_URL、API_PUBLIC_URL | `config/env.js`、`lib/site-urls.js`、`routes/admin.js` | 公开部署校验失败即拒绝启动（HTTPS/非私网） |
| CORS/代理 | CORS_ALLOW_ORIGINS、TRUSTED_PROXY_HOSTS | `config/net.js` | 空值按安全默认（无来源/不信任） |
| 地区 | DEFAULT_REGION | `services/market-region.js`（优先投影，回退 DEFAULT_MARKET_REGION） | 非法/缺失回落 zh-CN/已批准市场 |
| 语言 | DEFAULT_LANGUAGE | `lib/localized.js`（非法值回落 zh-CN） | 同上 |

补充接线：`STRIPE_PUBLISHABLE_KEY` 作为 `lib/public-settings.js` 的公开设置兜底；`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` 为前端构建期内联变量，不参与请求期凭证链。

## 证据命令与退出码

| 命令（cwd=api/） | 结果 | 退出码 | 日志 |
| --- | --- | --- | --- |
| `node --test test/runtime-credentials.test.js test/credential-center.test.js test/feature-flags.test.js test/public-settings.test.js test/market-region.test.js test/localized-content.test.js test/email-origin-config.test.js test/provider-probes.test.js` | 50 pass / 0 fail / 0 skipped | 0 | `PRODUCT-GAP-G1-targeted.log` |
| `node --test tests/config/*.test.cjs`（仓库根） | 120 pass / 0 fail | 0 | `PRODUCT-GAP-G8-config-test.log` |

`runtime-credentials.test.js` 覆盖：draft 不投影；测试通过并启用后投影立即覆盖环境注入值；覆盖保存降级 draft 后同请求内撤销；停用与轮换同样立即撤销。`credential-center.test.js` 另含注册一致性、enabled→active 防误用、空 `CREDENTIAL_MASTER_KEY` 拒绝服务、保存/启用审计与历史、旧密钥加密恢复等。

## 边界

- 真实 Resend/Stripe/S3 值仍缺：本地仅合成端点/协议级验证，未向真实供应商投递；相关阶段已在 G2/G4/G8 登记 blocked。
- 可选能力（additionalProviders/rewardedAds/socialLogin/dubbing/nativeApps/additionalMarkets）默认关闭，后台显示「未启用/待批准」，feature flag 严格布尔门控；批准前即使填入供应商键也不会激活能力。
- 未提交、未推送、未部署。
