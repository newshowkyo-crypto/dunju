# 妙手持续收口执行指令

你现在负责把当前童话短剧系统整改 Loop 连续跑到终态。不要每完成一个任务就停下来向用户汇报，也不要把同一功能的边界修补拆成新的临时任务后停止。一次启动后持续执行，直到满足本指令最后的终止条件。

## 先读取并确认当前状态

从仓库根目录开始，先读取以下文件和当前 Git 状态。

```powershell
node docs/plans/2026-12-09-short-drama-loop/validate.cjs --status
Get-Content docs/plans/2026-12-09-short-drama-loop/ALL-TASKS.md
Get-Content docs/plans/2026-12-09-short-drama-loop/CONTINUE.md
Get-Content docs/plans/2026-12-09-short-drama-loop/tasks.json
Get-Content docs/plans/2026-12-09-short-drama-loop/progress.json
```

沿用工作区已有源码和证据。不要回滚其他人的修改，不要提交、推送或部署。只使用回环地址、一次性隔离 MongoDB、合成账号和授权测试配置。

## 持续执行规则

1. 循环运行 `validate.cjs --next`。只要 `nextEngineering` 有值，就立即领取并执行该工程任务，完成后马上再次运行 `--next`，不要等待用户下一条消息。
2. 每次任务先读 `tasks.json` 的 references、steps 和 acceptance，再检查现有实现和测试。按 TDD 补回归、实现修复、运行定向测试、运行相关回归，再运行任务要求的全量测试。默认全量测试使用 `node --test --test-concurrency=1 "api/test/*.test.js"`，避免仓库内固定端口和共享隔离库造成编排冲突。任务专用的跨进程用例仍按任务命令单独运行。
3. 同一任务验收中发现的缺陷必须在当前任务内修复并复跑。不得因为发现了同一功能的第二个边界，就把任务重新拆成临时编号后停下。只有跨领域、依赖不同外部资源的独立工作，才登记为新的正式待办。
4. 任务只有全部 acceptance 通过才记 `done`。工程部分已经完成但缺真实外部资源时，把任务记 `blocked`，写清缺少的资源、负责人和解锁动作，然后继续处理其他不依赖它的工程任务。
5. 不要因为一个 blocked 任务停止整个循环。跳过该任务及其下游，继续领取其他 `nextEngineering`。负责人事项、未确认功能和目标关卡不由工程代码猜测，保留为 `readyForOwners` 或 `awaitingFeatureDecisions`。
6. 每完成一个任务立即更新 `progress.json`，补 summary、environment、evidence、testReview 和 blocked 时的 reason/next。同步 `ALL-TASKS.md`、`CONTINUE.md`、相关 checkpoint 和 runbook，然后继续下一任务。
7. 只在真实外部依赖确实不存在时暂停。不要用模拟凭据、假邮件投递、假对象存储、假 ffmpeg、假 Docker runner 或静态断言冒充真实验收。

## 当前优先缺陷

先收口当前队首 L87 的 V87-N。删除入口必须按台账真实状态返回 HTTP 状态。

- `busy` 和 `superseded` 返回 `status: processing`，携带 `requestId`，不能返回 `completed`。
- `alreadyCompleted` 只有数据库台账确实为 `completed` 时才返回 `status: completed`。
- 当前进程正常完成才返回 `status: completed`。
- 保留 V87-A 至 V87-M 的所有断言，增加真实 HTTP 响应回归。

## 连续执行的终态

循环直到以下命令显示没有可直接领取的工程任务。

```powershell
node docs/plans/2026-12-09-short-drama-loop/validate.cjs --next
node docs/plans/2026-12-09-short-drama-loop/validate.cjs --status
```

终态必须满足以下条件。

- `nextEngineering` 为 `null`。
- 所有可在本地或已有授权测试环境完成的工程任务均为 `done` 或有明确证据的 `not_applicable`。
- 剩余 `blocked` 只对应真实对象存储、ffmpeg、Docker runner、真实邮件、正式市场资源或其他确实缺失的外部输入，并逐项写明解锁动作。
- `readyForOwners`、`awaitingFeatureDecisions`、`targetGate` 和所有上线关卡状态均来自台账，不能猜测或伪造。
- `validate.cjs`、定向回归、相关全量测试、前端构建或可运行的部署契约全部有退出码和脱敏证据。
- `ALL-TASKS.md`、`CONTINUE.md`、`PLAN.md`、`README.md`、`PROMPT.md`、`tasks.json` 和 `progress.json` 的任务数量、ID、状态和依赖一致。

只有达到上述终态才向用户汇报。最终汇报一次性列出完成项、受阻项、负责人输入、测试退出码、上线仍缺的真实外部条件和全部证据路径，并说明未提交、未推送、未部署的状态。
