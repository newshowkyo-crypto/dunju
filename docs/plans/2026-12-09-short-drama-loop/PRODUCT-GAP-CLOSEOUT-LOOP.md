# 产品化缺口全量收口 Loop 套件

本套件建立在现有 107 项工程 Loop 和 P0–P4 产品化收口之上，专门补齐“后台填写凭证后运行时真正生效”以及上线前仍未闭合的所有缺口。

目标状态为 `READY_FOR_CREDENTIALS`。达到该状态代表代码、后台、部署、映射和验收入口齐全，只等待负责人填写真实值和外部供应商开通。未达到全部验收前不得写 `READY_FOR_CREDENTIALS`，不得标记 `LIVE`。

## 一次启动

把 [PROMPT-PRODUCT-GAP-CLOSEOUT.md](PROMPT-PRODUCT-GAP-CLOSEOUT.md) 全文交给妙手。它必须读取 [PRODUCT-GAP-CLOSEOUT-QUEUE.json](PRODUCT-GAP-CLOSEOUT-QUEUE.json)，连续执行 G0–G8，不在阶段之间等待用户。

本机 Docker 运行条件已经确认。VirtualBox 安装在 `D:\VirtualBox`，VM 为 `docker-ubuntu`，当前可通过 `DOCKER_HOST=tcp://127.0.0.1:2375` 访问 Docker Engine，SSH 转发为 `127.0.0.1:2222`。Windows 本机找不到 `docker` 命令不能作为 G6 的阻塞理由，必须改用 VM 内 CLI 或 Docker Engine API。只有 Docker API、VM 内构建、启动、事务、重启、媒体、清理的原始日志都失败时，G6 才能标记 blocked。

## 缺口阶段

| 阶段 | 必须闭合的缺口 | 主要结果 |
| --- | --- | --- |
| G0 | 现状冻结与基线 | 缺口清单、源码读取点、运行时映射表、RED 证据 |
| G1 | active 凭证运行时投影 | 支付、邮件、存储、转码、OPS、站点配置真正读取后台启用值 |
| G2 | 邮件真实传输 | Resend/SMTP 真实适配、投递状态、重试、脱敏和找回闭环 |
| G3 | 供应商语义探针 | 不把任意 HTTP 4xx/5xx 当成功，按供应商权限判断是否可启用 |
| G4 | 对象存储、CDN 和转码 | S3/R2/Spaces adapter、上传、签名、转码、发布、回收和恢复 |
| G5 | 全前后台行为 QC | 27 个后台页、37 个前台页逐页成功/加载/空/错/权限/移动验收 |
| G6 | Docker VM 与部署证据 | VirtualBox `docker-ubuntu` 内真实 Engine、Compose、构建、启动、事务、重启、清理 |
| G7 | VPS 迁移和外部验收 | VPS 预检、DNS/TLS、备份恢复、供应商授权测试和回滚 |
| G8 | 最终上线门禁 | 全量矩阵、负责人输入清单、阻塞真实外部资源、终态判定 |

## 运行时凭证闭环要求

后台凭证保存后必须经过以下状态链：

`save draft → test provider semantics → enable → runtime projection → restart/hot reload → real business action → audit`

运行时投影必须：

- 只读取 `status=active` 的最新版本。
- 使用 `CREDENTIAL_MASTER_KEY` 解密，禁止把明文重新写入数据库。
- 不把明文写入日志、响应、SSR HTML、浏览器存储或分析事件。
- 支持服务启动加载和明确的热加载策略。
- 停用或轮换后立即阻止旧值继续生效。
- 解密失败、版本冲突、配置缺失时失败关闭。
- 对每个实际读取点提供集成测试。

至少覆盖：

- Stripe secret、Webhook secret、退款网关和支付模式。
- SMTP/Resend、发件地址和邮件站点源。
- S3/R2/Spaces、bucket、region、endpoint、CDN。
- FFmpeg/FFprobe、转码 worker、共享卷和 worker 令牌。
- OPS_TOKEN、告警 Webhook、日志收集和备份目标。
- FRONTEND_URL、ADMIN_URL、CORS、代理、市场和 SEO 配置。

## 连接测试要求

连接测试必须按供应商语义返回 `ok`、`unauthorized`、`forbidden`、`invalid`、`unreachable`、`timeout`、`unsupported` 等稳定结果。

- 401、403、404、429、500 不能统一算作成功。
- Stripe 必须验证 key 前缀、模式、API 认证和必要权限。
- Resend/SMTP 必须验证认证、发件人域和测试投递结果。
- Telegram/广告/归因 Webhook 必须验证鉴权和响应语义。
- S3/R2/Spaces 必须验证 bucket 访问、写入、读取和删除权限。
- CDN 必须验证签名 URL、缓存头和私有媒体访问边界。
- VPS/SSH/镜像仓库必须验证连接、权限和目标项目。
- 只有供应商级测试真正成功，后台才允许启用。

## 邮件要求

实现 Resend HTTPS API 或 SMTP 真实适配器，统一使用后台 active 凭证。必须支持：

- 验证邮件、找回邮件、后台找回邮件。
- delivered、failed、retrying、permanent failure 状态。
- outbox 幂等、重试上限、退避和故障恢复。
- 真实投递前后日志脱敏。
- 站点源和受众校验。
- 邮件链接点击、消费、过期、撤销和重复使用。

## 对象存储和媒体要求

实现至少一个批准驱动的真实 adapter，统一接口覆盖：

- 上传、分片或大文件处理、HEAD、下载、删除。
- 私有对象签名 URL 和 CDN 私有缓存策略。
- 源版本、转码租约、失败重试和旧版本回退。
- M4V、重复入队、入队失败恢复和 worker 重启。
- 501 条以上任务的凭证查找性能。
- 云端产物真实播放和权限撤回。

未提供云凭证时保留 fail-closed，完成 adapter、配置、测试和部署入口，不伪造云端通过。

## 全页面 QC 要求

`tests/qc/run-full-qc.cjs` 必须扩展为逐页行为矩阵，不能只依赖源码关键词。每个后台页和前台页至少覆盖：

- 初始加载和 SSR/HTTP 状态。
- 成功数据、空数据、加载中、网络失败、权限拒绝。
- 表单校验、提交、保存回读、重复提交和错误提示。
- 列表筛选、分页、新增、编辑、删除、启停和确认弹窗。
- 游客、普通用户、未验证用户、封禁用户、管理员和无权限用户。
- 桌面、平板、手机视口。
- 关键语言、货币、地区和 RTL 页面。
- 播放、切档、字幕、付费墙、退款、邮件凭证和凭证中心。
- 图片替代文本、按钮名称、输入标签、焦点顺序和横向溢出。

报告必须分别列出已执行、跳过、失败和外部阻塞，不能把启发式发现清单当作行为通过。

## Docker VM 和 VPS 要求

必须优先检查：

- `D:\VirtualBox\VBoxManage.exe`
- `D:\VirtualBox\VMs\docker-ubuntu\docker-ubuntu.vbox`
- NAT `127.0.0.1:2375`
- SSH `127.0.0.1:2222`

在 VM 内取得 Docker Engine 和 Compose 原始版本。完成真实：

`config → build → up → health → Mongo transaction → restart → worker → media → down -v`

VPS 阶段必须有真实地址和授权 SSH 才能宣称完成公网验收。没有时只完成预检、脚本和本地 VM 验收，并登记 blocked。

## 终态条件

只有以下条件全部满足才可结束：

- G0–G8 全部 `completed`，或者明确记录 `blocked` 和解锁动作。
- 后台 active 凭证会被真实运行时模块读取并用于业务动作。
- 邮件真实传输链路已在授权环境完成，或明确列为外部 blocked。
- 供应商探针不会把错误状态当成功。
- 对象存储 adapter、CDN、转码和恢复链路已真实验收，或明确列为外部 blocked。
- 全部后台页和前台页的行为 QC 有逐页结果。
- Docker VM 或真实 runner 有原始构建、启动、事务、重启和清理证据。
- API、前端、配置、selfboot、QC、构建和部署检查有退出码。
- 剩余只允许是负责人填写真实值、供应商开通、VPS/DNS/TLS、版权和业务决策。
- 状态为 `READY_FOR_CREDENTIALS`，`live=false`。

原有 107 项队列也必须在本套件内完成收口。可由工程完成的任务直接实施并验收。需要业务批准
的可选能力完成代码、后台开关、禁用态和文档，默认保持关闭并记录待批准，不得以未决定的
功能开关掩盖工程 TODO。最终剩余列表只能是负责人填写的真实凭证、VPS/DNS/TLS、供应商
开通、版权或市场审批，并且每一项都必须有后台或部署入口、测试按钮和明确解锁条件。

最终生成：

- `evidence/PRODUCT-GAP-G0.md` 至 `evidence/PRODUCT-GAP-G8.md`
- `evidence/PRODUCT-GAP-CLOSEOUT.md`
- `docs/runbooks/runtime-credentials.md`
- `docs/runbooks/mail-transport.md`
- `docs/runbooks/object-storage-cdn.md`
- `docs/runbooks/full-page-qc.md`
- `docs/runbooks/vps-migration.md`
- `PRODUCT-GAP-CLOSEOUT-QUEUE.json` 状态和退出码

默认不提交、不推送、不部署。
