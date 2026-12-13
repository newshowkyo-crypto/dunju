# 妙手产品化收口 Loop 启动提示词

你现在负责把 `E:\童话短剧系统` 做到“代码和部署成品完成，只等待负责人填写真实凭证即可运营”的状态。

本次启动必须连续执行整个产品化收口 Loop。不要每完成一个阶段就停下，不要把同一阶段拆成新的临时任务等待用户。允许在内部按阶段推进，但只在最终达到终止条件后汇报一次。

## 总原则

- 先读取现有 Loop 台账、源码、部署文件、后台页面、前端页面和所有证据。
- 继承现有改动，不回滚其他人的工作，不提交、不推送、不部署。
- 真实凭证只允许来自负责人填写的本地输入文件、后台受控表单或授权测试环境。
- 不用假凭证、假投递、假对象存储、假支付、假广告、假 Docker runner 伪造通过。
- 可以用合成数据、隔离 MongoDB、回环地址和真实本机 Docker VM 做工程验收。
- 发现缺陷就在当前阶段修复并重新验收，不新建临时编号后停止。
- 不把“缺少凭证”当作代码失败。代码、表单、加密存储、校验、连接测试和部署入口必须先完成。

## 第一阶段：发现并验证 Docker VM

1. 查找 `VBoxManage.exe`、`VirtualBox.xml`、`docker-ubuntu.vbox` 和所有 VirtualBox 安装目录。
2. 识别已注册的 `docker-ubuntu` 虚拟机，不把 Windows PATH 没有 `docker` 当成 Docker 不存在。
3. 通过 VirtualBox CLI、GUI 可用路径或 SSH 检查虚拟机状态、网卡地址、Docker Engine、Compose v2 和 Docker socket。
4. 生成 `docs/plans/2026-12-09-short-drama-loop/evidence/PRODUCT-docker-vm.md`，记录发现路径、VM 状态、连接方式、Docker 版本、Compose 版本和退出码。
5. 若 VM 可用，使用该 VM 执行真实 `docker compose config/build/up/health/transaction/restart/down`。若 VM 未运行，记录明确的启动动作，不把静态契约当成真实 Docker 验收。

## 第二阶段：后台凭证中心

实现后台可视化的“部署与供应商凭证中心”，让负责人只需填表、点击测试和保存。凭证中心必须包含以下类别：

- 基础部署：站点域名、API 地址、后台地址、CORS、代理、市场地区、默认语言、索引白名单。
- 邮件：SMTP 或 Resend、发件人、回复地址、链接来源、测试投递。
- 支付：Stripe、Webhook、其他已批准支付渠道、测试或正式模式。
- 对象存储和媒体：S3、R2、DigitalOcean Spaces、bucket、region、endpoint、CDN、FFmpeg/FFprobe、worker。
- 广告和归因：广告平台标识、回传地址、UTM、归因窗口、同意策略。
- 社交登录：Google、Apple 或其他负责人批准的供应商。
- 通知和客服：邮件、Telegram、WhatsApp、站内消息和客服地址。
- 监控：健康检查、告警 Webhook、日志级别、备份目标。
- VPS 部署：镜像仓库、VPS 地址、SSH 方式、Compose 项目名、反向代理和 TLS 配置。

凭证中心必须满足以下安全契约：

- JWT、MongoDB、管理员密钥、客户端密钥、部署主密钥不能通过普通业务 Setting 明文保存。
- 供应商密钥使用部署主密钥派生的 AES-256-GCM 加密保存，数据库只保存密文、版本、用途、更新时间和尾部掩码。
- GET 接口永远不返回明文凭证。表单只显示已配置、尾部掩码和版本。
- 写入支持保留旧值、替换、撤销、轮换和回滚。空值不能意外清空已生效凭证。
- 每次查看元数据、保存、测试连接、启用、停用、轮换都写管理员审计记录。
- 连接测试按供应商实现真实探针。测试失败不启用，测试成功才允许启用。
- 启用前检查必填字段、域名、协议、密钥前缀、地区和模式。失败关闭时前台显示明确的配置状态。
- 后台页面提供分组表单、保存草稿、测试连接、启用、停用、轮换、导入部署配置、导出脱敏配置和变更历史。
- 不在浏览器日志、API 日志、截图、错误消息、SSR HTML 或分析事件中出现凭证。

需要新增或修改的典型入口包括：

- `admin/pages/credentials.js`
- `admin/pages/deployment.js`
- `api/models/ProviderCredential.js`
- `api/routes/admin/credentials.js` 或等价的受保护后台路由
- `api/services/credential-vault.js`
- `api/services/provider-health.js`
- `api/lib/credential-policy.js`
- 对应 API、后台页面、审计和安全回归测试

如果项目架构选择不同文件名，必须在证据中给出实际文件清单和前后台映射表。

## 第三阶段：前后台功能映射和页面 QC

建立自动生成的前后台映射检查，不接受只看文件名的静态通过。至少覆盖：

- API 路由、HTTP 方法、权限角色、输入字段、错误码和后台入口。
- 后台菜单、后台页面、页面调用的 API、表单字段、保存后回读和失败提示。
- 前端公开页面、语言路由、SSR 页面、播放页、支付页、账户页、邮件凭证页、政策页和错误页。
- 语言包键、变量占位、RTL、货币、地区和日期格式。
- 管理员、普通用户、游客、封禁用户、未验证用户和无权限用户的可见性。
- 公开目录、详情、剧集、字幕、播放凭证、退款、举报、客服、归因和隐私请求。

新增 `tests/qc/` 或等价目录，至少产出：

- 路由到后台页面映射 JSON
- 页面到 API 映射 JSON
- 未映射路由、死菜单、死按钮、缺少加载态、缺少错误态、缺少空态清单
- 桌面、平板、手机三个视口截图和失败截图
- 每个已登记语言的关键页面 HTTP/SSR/浏览器结果
- 无障碍基础检查、键盘焦点、表单标签、对比度和可读性检查

每一个发现的问题都在本轮修复。确实依赖内容、版权或负责人决定的项目，登记为外部输入并写清解锁动作。

## 第四阶段：VPS 搬迁成品

交付一条可复制的 VPS 安装与迁移路径：

1. VPS 预检：系统、Docker、Compose、磁盘、内存、端口、时区、NTP、DNS、IPv4/IPv6。
2. 生成部署目录、脱敏 `.env.template`、凭证中心初始化说明和最小权限文件权限。
3. 执行镜像构建、Compose 配置检查、Mongo 副本集初始化、数据库迁移、索引同步、媒体卷初始化。
4. 配置反向代理、HTTPS、H5、后台、API、Webhook、邮件回调、健康检查和告警。
5. 执行备份、恢复、回滚、重启、worker 恢复、媒体播放、支付 Webhook、邮件链接和后台登录验收。
6. 生成 `docs/runbooks/vps-migration.md`、`docs/runbooks/credential-center.md`、`docs/runbooks/go-live.md`。
7. 真实 VPS 凭证未提供时，完成脚本、配置模板、预检和本机 Docker VM 验收，不伪造公网部署完成。

## 第五阶段：完整验收

按以下顺序执行并保存退出码和脱敏日志：

```powershell
node docs/plans/2026-12-09-short-drama-loop/validate.cjs --status
node docs/plans/2026-12-09-short-drama-loop/validate.cjs --next
node --test --test-concurrency=1 "api/test/*.test.js"
node --test --test-concurrency=1 "frontend/test/*.test.cjs"
node --test "tests/config/*.test.cjs"
node api/scripts/selfboot-tests.cjs
node tests/qc/run-full-qc.cjs
node tests/deploy/compose-smoke.cjs
```

然后执行前后台真实浏览器矩阵：

- 游客浏览、语言切换、地区切换、搜索、详情、剧集播放和切档。
- 注册、登录、验证、找回、重置、退出和账号切换。
- 付费墙、地区价格、货币显示、支付测试模式、退款和权益撤销。
- 同意、撤回、归因补发、慢网、错误回退和跨标签页同步。
- 举报、客服、数据导出、删除、恢复、后台分派和结案。
- 后台所有菜单、列表、筛选、分页、新增、编辑、删除、启停、保存回读和错误状态。
- 邮件、对象存储、转码、CDN、支付、广告、社交登录和监控的凭证中心表单。

## 终止条件

只有同时满足以下条件才输出最终报告：

- 本地工程任务没有可直接领取项。
- Docker VM 或真实 runner 已完成可执行的构建、启动、健康、事务、重启和清理验证。
- 前台、后台、API、数据库、媒体、支付、邮件和部署配置都有映射和 QC 证据。
- 真实凭证全部有后台填写、测试、启用、撤销和轮换入口。
- 剩余事项只允许是负责人填写真实值、批准市场与功能、版权材料、VPS 地址或外部供应商开通。
- 不得把真实凭证缺失写成代码未完成，也不得把代码完成写成正式运营已经开始。
- 终态标记为 `READY_FOR_CREDENTIALS`，并生成一份按字段列出的“负责人只需填写清单”。
- 最终报告一次性列出完成项、外部输入、证据路径、测试退出码、页面 QC 结果和部署操作。

最终报告必须明确说明本轮是否提交、推送或部署。默认均为否。
