# PRODUCT-GAP-G0 基线扫描、凭证映射与断链清单（证据）

日期：2026-12-13（Asia/Shanghai）
状态：已完成（基线 RED 清单已分类处置，见 G1/G8）。

## 方法

- 临时静态扫描脚本（仅本地只读，用后删除）：加载 `api/lib/credential-catalog.js`，解析 `api/lib/runtime-credentials.js` 的 `RUNTIME_KEY_MAP`，对 `api/` 源码（排除测试与 runtime-credentials 自身）逐环境键统计消费者。
- 产物：`PRODUCT-GAP-G0-baseline-scan.log`（最终一轮：目录 10 组 / 60 字段；映射 60 个 provider key → 61 个环境键）。
- 退出码：`EXIT=0`（已追加在 `PRODUCT-GAP-G0-baseline-scan.log` 末尾）。

## 基线口径

- 目录十组：site(7) / smtp(6) / payment(7) / storage(11) / transcode(4) / ads(4) / social(4) / notify(4) / ops(6) / vps(7)；共 60 字段。
- tester 分布：format 8、http 5、none 41、stripe 1、resend 1、tcp 3、telegram 1（合计 60）。
- 映射表覆盖全部 60 个 provider key（扫描结果 `[unmapped-provider-keys] (none)`）。

## RED 清单（基线发现的无运行时消费者键）

首轮扫描（G1 接线前）发现 36 个已投影但无 `api/` 消费者的环境键，另发现 31 个被代码读取但未纳入凭证映射的环境键。按性质分类处置：

| 类别 | 键 | 处置 |
| --- | --- | --- |
| 站点核心 | API_PUBLIC_URL | **已接线**：`lib/site-urls.js` 新增 `api` 源解析与归一（G1） |
| 地区/语言 | DEFAULT_REGION、DEFAULT_LANGUAGE | **已接线**：`services/market-region.js` 默认地区优先读凭证投影；`lib/localized.js` 默认语言由投影解析（非法值回落 zh-CN） |
| 支付展示 | NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY、STRIPE_PUBLISHABLE_KEY | STRIPE_PUBLISHABLE_KEY **已接线**为公开设置兜底；NEXT_PUBLIC_* 为前端构建期内联，不经请求期凭证中心（文档说明） |
| 告警/运维 | HEALTH_CHECK_URL、ALERT_WEBHOOK_URL、MONITORING_TOKEN | **已接线**：ops-probe/alert-smoke 取投影默认值；`/api/ops` 接受 OPS_TOKEN 或 MONITORING_TOKEN |
| 可选能力（未批准） | RAZORPAY_*、FLUTTERWAVE_*、ADMOB_APP_ID、AD_UNIT_IDS_JSON、ATTRIBUTION_WEBHOOK_URL、UTM_DEFAULTS_JSON、GOOGLE_*、APPLE_*、FCM_SERVER_KEY、ONESIGNAL_KEY、TELEGRAM_BOT_TOKEN、WHATSAPP_PHONE_NUMBER | 保留字段与后台可视化开关，受 feature flag（additionalProviders/rewardedAds/socialLogin 等）严格布尔门控，默认关闭并显示「未启用/待批准」；批准前不产生假成功 |
| 转码远端 worker | TRANSCODE_WORKER_URL、TRANSCODE_SHARED_VOLUME | 仅在部署外部 worker profile 时有意义；当前 compose 本地 driver 消费 FFMPEG_BIN/FFPROBE_BIN，远端 URL/共享卷待负责人提供 worker 后接线（登记 owner-input） |
| 运维延伸 | LOG_DRAIN_URL、BACKUP_BUCKET | 备份桶/日志接收端依赖真实基础设施，登记 owner-input；未伪造 |
| 部署输入 | VPS_ADDRESS、VPS_SSH_HOST/PORT/USER、VPS_REGISTRY、VPS_COMPOSE_PROJECT、VPS_REVERSE_PROXY_HOST | 属发布/迁移输入，随 vps-ssh blocker 一起在真实 VPS 验收时消费；不在请求期凭证链内 |
| SEO 展示冗余 | seoTitle、seoDescription | **已从目录与映射移除**：无任何运行时/构建期消费者，前端 SEO 文案由 `frontend/lib/site-meta.js` 与 Setting 提供；如后续要求凭证中心接管需另立任务并补测试 |

未纳入映射的 31 个环境读取键为进程级/部署级配置（MONGO_URI、JWT_SECRET、ADMIN_KEY、CLIENT_KEY、PORT、NODE_ENV、CREDENTIAL_MASTER_KEY、UPLOAD_BASE、各类超时/限流参数等），不属于后台凭证中心语义，保持现状。

## RED → GREEN（本阶段实际回归）

| 检查 | RED | GREEN | 退出码 |
| --- | --- | --- | --- |
| `tests/config/*.test.cjs` | 119 pass / 1 fail（`smtp.resendApiKey 测试策略非法`，实现已支持 resend 探针但契约枚举未更新） | 120 pass / 0 fail（`PRODUCT-GAP-G8-config-test.log`） | 0 |
| G0/G1 定向（runtime-credentials、credential-center、feature-flags、public-settings、market-region、localized-content、email-origin-config、provider-probes） | — | 50 pass / 0 fail（`PRODUCT-GAP-G1-targeted.log`） | 0 |

> 说明：契约枚举扩展是为覆盖 `credential-center.testField` 已实现的 stripe/resend/telegram 供应商语义探针，属于新增断言而非删除断言；其余既有断言全部保留。

## 边界

- 扫描为静态证据，用于发现断链；运行时行为以 `runtime-credentials.test.js`（active 投影、轮换、撤销、解密失败失败关闭、隔离库库名 guard）与全量 API 回归为准。
- 真实供应商值仍缺（Resend/Stripe/S3 等），本轮只做协议级与本地端到端验证，未伪造真实投递。
- 未提交、未推送、未部署。
