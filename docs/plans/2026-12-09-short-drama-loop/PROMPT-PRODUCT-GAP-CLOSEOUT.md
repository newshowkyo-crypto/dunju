# 妙手产品化缺口全量收口启动提示词

你现在负责把 `E:\童话短剧系统` 的全部产品化缺口连续修复到可运营交付状态。不要按旧任务逐个等待，不要每阶段停下来汇报。一次启动后读取并执行 [PRODUCT-GAP-CLOSEOUT-QUEUE.json](PRODUCT-GAP-CLOSEOUT-QUEUE.json) 的 G0–G8，直到满足终态条件。

先读取：

```powershell
cd E:\童话短剧系统
Get-Content docs/plans/2026-12-09-short-drama-loop/PRODUCT-GAP-CLOSEOUT-LOOP.md
Get-Content docs/plans/2026-12-09-short-drama-loop/PRODUCT-GAP-CLOSEOUT-QUEUE.json
Get-Content docs/plans/2026-12-09-short-drama-loop/evidence/PRODUCT-CLOSEOUT-REVIEW-2026-12-13.md
Get-Content docs/plans/2026-12-09-short-drama-loop/PRODUCT-INPUTS.md
```

执行规则：

1. 连续执行 G0–G8，不等待用户下一条消息。
2. 同阶段发现的缺陷必须在当前阶段修复并复跑。
3. 先 RED，再实现，再定向回归、相关回归、全量回归。
4. API 全量使用 `node --test --test-concurrency=1 "api/test/*.test.js"`。
5. 只使用隔离 MongoDB、合成账号、回环地址和授权测试环境。
6. 真实凭证不得进入源码、日志、截图、SSR、浏览器存储或聊天。
7. 不用静态断言、假的供应商响应、假的邮件、假的对象存储或假的公网部署冒充通过。
8. 外部凭证或 VPS 缺失时登记 `blocked`，继续执行其他阶段。
9. 不提交、不推送、不部署正式生产。
10. 每阶段更新队列、证据、runbook、QC 报告和负责人输入清单。
11. 不得因为 Windows PATH 没有 `docker` 命令就判定 Docker 缺失。先使用已知 VirtualBox VM：`D:\VirtualBox\VBoxManage.exe`、VM `docker-ubuntu`、Docker API `DOCKER_HOST=tcp://127.0.0.1:2375`、SSH 转发 `127.0.0.1:2222`。先用 VBoxManage、TCP/HTTP 探针和 VM 内命令取得原始证据。若本机没有 Docker CLI，使用 VM 内 Docker CLI 或 Docker Engine API 完成同等真实操作，不能用静态契约代替。
12. 已知 VM 正常运行时必须实际尝试 G6。SSH 用户或密钥未知时，从仓库部署文档、环境文件和现有本机凭证中查找，不得猜测密码。若仅 SSH 凭证缺失但 2375 可用，应使用 Engine API 完成 config/build/up/health/事务/restart/worker/media/down -v，并把 SSH 缺失单独记录为限制。
13. 不要把旧版 P0–P4 报告复制为本轮结果。必须生成 `PRODUCT-GAP-G0.md` 至 `PRODUCT-GAP-G8.md` 和 `PRODUCT-GAP-CLOSEOUT.md`，并在最终报告中逐项引用本轮证据和实际退出码。
14. 同时读取 `tasks.json`、`progress.json`、`ALL-TASKS.md` 和 `CONTINUE.md`，把原队列中所有 `todo`、`in_progress`、`blocked` 项纳入 G0 的总清单。能在代码和本地授权环境完成的工程项必须在本次连续执行完，不能因旧的 `validate.cjs --next` 顺序而停住。
15. 对 subscriptions、additionalProviders、dubbing、socialLogin、rewardedAds、nativeApps、additionalMarkets 等可选能力，不得擅自伪造负责人批准。完成其代码、后台开关、禁用态、测试和文档，默认安全关闭并在后台可视化显示“未启用/待批准”。基础 H5、后台、支付、邮件、媒体和部署不应因可选能力未启用而留下未完成工程项。
16. 将所有“只需负责人填入真实值”的字段集中到后台凭证中心或部署输入页，并提供逐项测试、启用、停用、轮换、回滚、运行时生效状态、最近业务动作和审计。最终报告只能把真实外部资源列为 blocked，不能把代码 TODO、未映射页面、未接线读取点或未验收页面留在待办中。

## G0 基线

扫描所有 `process.env`、Setting、Credential、支付、邮件、对象存储、转码、OPS、站点和部署读取点。生成运行时凭证映射表，明确每个字段的来源、启用条件、读取模块、测试和实际动作。把尚未接线的点列入 RED 清单。

## G1 运行时凭证投影

实现 active Credential 的安全 resolver 或配置投影层。支付、邮件、存储、CDN、FFmpeg、OPS、站点、CORS、地区和告警必须从 active 凭证读取。支持服务启动加载或热加载，轮换和停用不能继续使用旧值。为每个类别写集成测试：后台保存 → 测试 → 启用 → 运行时读取 → 实际业务动作 → 审计。

## G2 邮件真实传输

接入 Resend HTTPS API 或 SMTP。移除只返回 `transport-not-implemented` 的假完成路径。验证邮件、找回邮件、后台找回邮件必须真实产生 delivered/failed/retrying 状态，outbox 幂等、重试、脱敏、链接消费和撤回全部复测。没有授权凭证时完成 adapter 和失败关闭测试，并登记真实投递 blocked。

## G3 供应商语义探针

修复 HTTP 探针不能把任意 4xx/5xx 当成功的问题。按 Stripe、Resend、Telegram、广告回传、CDN、VPS、Webhook 的语义验证认证、权限、签名和可用性。启用必须要求供应商级成功结果。测试失败不能启用。

## G4 对象存储、CDN 和转码

实现批准驱动的对象存储 adapter，接线到上传、签名、下载、删除、转码发布、旧版本回退、M4V、入队恢复和 worker 重启。云凭证缺失时保持 fail-closed，不能把 `configured=false` 改成假成功。对真实授权桶跑上传、播放、删除和恢复。

## G5 全页面 QC

扩展 `tests/qc/run-full-qc.cjs`，逐页覆盖全部后台 27 页和前台 37 页。每页必须执行 HTTP/SSR、成功、空、加载、失败、权限、表单保存回读、移动视口和语言/地区相关状态。报告中分开 passed/skipped/blocked/failed，启发式缺关键词只能作为发现，不能作为通过。

## G6 Docker VM

检查 `D:\VirtualBox\VBoxManage.exe` 和 `docker-ubuntu`。必要时启动 VM，通过 SSH 或 VM 内 CLI 执行 Docker Engine、Compose、config、build、up、health、事务、重启、worker、媒体和 `down -v`。保留原始脱敏日志。

## G7 VPS

完成 VPS 预检、Compose、反代、TLS、备份、恢复、回滚、DNS 和供应商测试。没有 VPS/SSH/DNS/真实凭证时保留 blocked，不能把本地 Docker VM 证据升级成公网证据。

## G8 最终门禁

执行：

```powershell
node --test --test-concurrency=1 "api/test/*.test.js"
node --test --test-concurrency=1 "frontend/test/*.test.cjs"
node --test --test-concurrency=1 "tests/config/*.test.cjs"
node api/scripts/selfboot-tests.cjs
node tests/qc/run-full-qc.cjs
```

检查每个结果的实际执行数、skip、blocked、失败和退出码。只有代码、运行时映射、邮件、供应商探针、对象存储、页面 QC 和 Docker 证据都成立时，才把队列标记为 `READY_FOR_CREDENTIALS`。否则保持 blocked，并列出最小解锁动作。

最终只汇报一次，必须列出完成项、每个缺口的实际状态、测试退出码、真实外部阻塞、负责人填写清单和未提交/未推送/未部署状态。

## 连续执行终止条件

只有在以下条件同时满足时才停止本次 Loop：

- `tasks.json`/`progress.json` 中没有可由当前仓库和已授权本地环境完成的 `todo`、`in_progress` 或未解释 `blocked`；
- G0–G8 已分别生成证据，队列与证据状态一致；
- 代码、页面、后台映射、运行时凭证读取、错误态和部署脚本均已通过对应测试；
- 剩余项目只包含明确负责人输入、供应商开通、域名/DNS/TLS、VPS SSH、版权或市场审批，并有字段、入口、验证和解锁动作；
- `readyForCredentials=true` 且 `live=false`。不得因为“还有下一项”而停下，也不得把 `live` 写成 true。
