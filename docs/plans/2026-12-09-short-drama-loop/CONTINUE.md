# 童话短剧系统续跑计划（G0–G8 收口后）

2026 年 12 月 30 日复核，**107 项中 81 项已完成、26 项受阻、0 项待办**。L60 已完成文档整理，正式交接仍受阻。

2026 年 12 月 13 日的[收口报告](evidence/PRODUCT-GAP-CLOSEOUT.md)记载 82 项已完成、25 项受阻、0 项待办。收口队列 `PRODUCT-GAP-CLOSEOUT-QUEUE.json` 状态为 **READY_FOR_CREDENTIALS**、`live=false`。

> 受阻项全部属于允许的最终外部类别（负责人决策 / 供应商凭证或账户 / VPS·SSH / 域名·证书 / 版权·市场批准），每项在 `progress.json` 带 `reason` 与 `next` 解锁动作；本文件按类别汇总并给出负责人需填写字段。

## 本轮收口摘要（G0–G8）

| 阶段 | 结果 | 证据 |
| --- | --- | --- |
| G0 基线扫描/映射/断链 | 10 组 60 字段、61 环境键；核心要求①逐项接线，移除无消费者的 SEO 冗余字段 | [G0](evidence/PRODUCT-GAP-G0.md) |
| G1 运行时投影 | active 凭证启用即覆盖环境注入，停用/轮换同请求撤销 | [G1](evidence/PRODUCT-GAP-G1.md) |
| G2 邮件 | Resend HTTPS + 自实现 SMTP、outbox 状态机、幂等/脱敏/恢复脚本 | [G2](evidence/PRODUCT-GAP-G2.md) |
| G3 探针 | 2xx/401/403/超时/DNS 等语义结果，失败绝不返回 ok | [G3](evidence/PRODUCT-GAP-G3.md) |
| G4 对象存储/CDN/转码 | SigV4 adapter、批准门、不可变发布/回退、mp4+m4v、worker 接线 | [G4](evidence/PRODUCT-GAP-G4.md) |
| G5 全站 QC | 后台 27 页 / 前台 37 页 / API 端点 245，浏览器三视口矩阵 ok=true | [G5](evidence/PRODUCT-GAP-G5.md) |
| G6 Docker VM | VirtualBox `docker-ubuntu` Engine 29.1.3 实跑 12 步 PASS，EXIT=0 | [G6](evidence/PRODUCT-GAP-G6.md) |
| G7 VPS | preflight/up/verify(含 transcode)/snapshot/restore/rollback/down 全 EXIT=0 | [G7](evidence/PRODUCT-GAP-G7.md) |
| G8 最终门禁 | config 120/120、API 552 tests 0 fail、selfboot 13/13、frontend 67、QC ok=true | [G8](evidence/PRODUCT-GAP-G8.md) |

## 剩余受阻事项（26 项）

### 一、负责人决策（owner-input）

| 任务 | 事项 | 负责人需填写/确认 |
| --- | --- | --- |
| L29 | 订阅自动续订/宽限期 | 批准 subscriptions；确认宽限期、失败重试与取消规则 |
| L31 | 商户税务与结算条件 | 渠道支持清单、税务/结算条件、账单退款规则、测试商户凭据 |
| L48 | 站内消息与通知运营 | 确定站内消息运营方案；外部推送渠道选型与设备验收 |
| L54 | 首发市场范围与资源 | 首发国家/语言、预算指标、目标关卡、适用功能书面确认 |
| L60 | 正式交接与遗留排期 | L54、L57 完成后，由获授权人员按 L77 刷新候选版本快照和证据索引，核对差异并与运营负责人确认排期 |
| L78 | 隐私留存与同意规则 | 各目标市场同意/拒绝/撤回/删除/财务留存政策依据 |
| L29/L54 等 | 可选能力总开关 | subscriptions / additionalProviders / dubbing / socialLogin / rewardedAds / nativeApps / additionalMarkets 的启用批准 |

### 二、供应商凭证/账户（supplier-credential-or-account）

| 任务 | 事项 | 负责人需填写字段（后台凭证中心） |
| --- | --- | --- |
| L49 | 对象存储/CDN 真实桶 | storage 组：storageDriver、s3Bucket/s3Region/s3Endpoint/s3AccessKey/s3SecretKey（或 r2AccountId、doSpaceName）、cdnBase、s3Approved/spacesApproved |
| L82 | 真实邮件通道 | smtp.resendApiKey，或 smtp.smtpHost/smtpPort/smtpUser/smtpPassword/smtpFrom |
| L32 | 额外支付渠道 | payment.razorpayKeyId/razorpaySecretKey、flutterwavePublicKey/flutterwaveSecretKey（须先批准 additionalProviders） |
| L43 | 真实社交登录 | social.googleClientId/googleClientSecret、appleClientId/applePrivateKey |
| L47/L90 | 广告奖励与转化回传 | ads.admobAppId/adUnitIds/attributionWebhook/utmDefaults + 测试预算与平台账号 |
| L58/L59/L63 | 付费发布/投流/商店计费 | 真实支付测试商户、投流预算、Apple/Google 沙盒账号与推送选型 |

### 三、VPS / SSH（vps-ssh）

| 任务 | 事项 | 负责人需填写字段 |
| --- | --- | --- |
| L52 | 海外移动网与峰值容量 | 目标地区 VPS 接入、压测预算与门槛 |
| L57/L76 | 公网 H5 与预发布域名 | vps 组：vpsAddress、vpsSshHost/vpsSshPort/vpsSshUser、vpsRegistry、vpsComposeProject、vpsReverseProxyHost；正式域名与 DNS/证书 |

### 四、版权 / 市场批准（copyright-or-market-approval）

| 任务 | 事项 | 负责人需提供 |
| --- | --- | --- |
| L39 | 配音/多音轨 | 批准 dubbing 并交付授权音轨与母语验收 |
| L55 | 授权片单与发行证明 | 片单许可证据、地区发行证明 |
| L56 | 母语内容条款/客服政策 | 政策文本、字幕抽检、客服信息 |
| L65 | 语言包母语审校 | 22 个语言逐个审校记录与公开状态 |
| L66 | 逐市场上线上线关卡 | 各市场权利/语言/币种/政策/商户测试/投流验证 |

### 五、原生应用（nativeApps，未批准）

| 任务 | 事项 | 负责人需提供 |
| --- | --- | --- |
| L61–L64 | Flutter 代码/商店权属、双端构建、沙盒计费、测试分发 | 自有代码与账号权属、签名/包标识、沙盒账号、测试设备 |

## 负责人字段总表（后台凭证中心）

| 组 | 字段 |
| --- | --- |
| site | siteDomain、apiUrl、adminUrl、corsOrigins、proxyTrustedHosts、defaultRegion、defaultLanguage |
| smtp | smtpHost、smtpPort、smtpUser、smtpPassword、smtpFrom、resendApiKey |
| payment | stripeSecretKey、stripePublishableKey、stripeWebhookSecret（+razorpay*/flutterwave* 待批准） |
| storage | storageDriver、s3Bucket、s3Region、s3Endpoint、s3AccessKey、s3SecretKey、r2AccountId、doSpaceName、cdnBase、s3Approved、spacesApproved |
| transcode | ffmpegPath、ffprobePath、transcodeWorkerUrl、transcodeSharedVolume |
| ads | admobAppId、adUnitIds、attributionWebhook、utmDefaults |
| social | googleClientId、googleClientSecret、appleClientId、applePrivateKey |
| notify | fcmServerKey、onesignalKey、telegramBotToken、whatsappPhoneNumber |
| ops | opsToken、healthCheckUrl、alertWebhook、logDrain、backupBucket、monitoringToken |
| vps | vpsAddress、vpsSshHost、vpsSshPort、vpsSshUser、vpsRegistry、vpsComposeProject、vpsReverseProxyHost |

操作口径：后台凭证中心新增 → “测试”必须得到语义 `ok` → 启用；真实值到位前对应阶段只登记 blocked，不冒充通过。运维手册见 `docs/runbooks/runtime-credentials.md`、`mail-transport.md`、`object-storage-cdn.md`、`full-page-qc.md`、`deploy-rollback.md`。

## 放行说明

- 12 月 13 日的工程验收结果见 G8。12 月 30 日复核时，26 项仍受阻，原队列暂无可直接领取的工程任务。
- 可选能力默认关闭并在后台显示「未启用/待批准」；批准前不因填入供应商键而激活。
- 本机 PATH 无 docker，G6 以 VirtualBox VM 内真实 Engine 29.1.3 验收；未以 PATH 判定缺失。GitHub Actions 远端 runner 未执行，CI 步骤已就位（范围说明）。
- 未提交、未推送、未部署；`live=false`。
