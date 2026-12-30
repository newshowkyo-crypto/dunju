# 童话短剧系统上线整改 Loop 套件

2026 年 12 月 30 日复核，107 项任务中 **81 项已完成、26 项受阻、0 项待办**。L60 的文档已整理，正式交接仍待 L54 和 L57 完成。`validate.cjs --next` 返回 `nextEngineering=null`。见 [全量任务清单](ALL-TASKS.md) 和 [26 项受阻事项](CONTINUE.md)。

历史记录保留在 [12 月 12 日独立复核](CHECKPOINT-2026-12-12-TERMINAL-INDEPENDENT.md)（79 项已完成、26 项待办、2 项受阻）和 [12 月 13 日收口报告](evidence/PRODUCT-GAP-CLOSEOUT.md)（82 项已完成、25 项受阻）中。

仓库没有专用的妙手 Loop 模板。套件使用 Markdown、JSON 和一个无第三方依赖的 Node.js 校验脚本，适合在同一个仓库中读取和续跑。

## 交给妙手

1. 在妙手中打开短剧系统仓库，发送 [终态独立复核](CHECKPOINT-2026-12-12-TERMINAL-INDEPENDENT.md) 和 [持续收口指令](PROMPT-CONTINUOUS-CLOSEOUT.md)。
2. 当前队列没有可直接领取的工程任务。负责人先处理 L54，按 [续跑计划](CONTINUE.md) 更新已解除阻塞的任务，再用 `validate.cjs --status` 核对依赖。
3. 负责人可并行填写 [首发输入模板](inputs.example.json)。国家、真实商户、版权、广告账号或自有 App 源码等待确认时，妙手继续不依赖该输入的任务。

从仓库根目录运行，Node.js 应在 PATH 中。

```powershell
node docs/plans/2026-12-09-short-drama-loop/validate.cjs
node docs/plans/2026-12-09-short-drama-loop/validate.cjs --next
node docs/plans/2026-12-09-short-drama-loop/validate.cjs --status
```

| 文件 | 用途 |
| --- | --- |
| [PROMPT-CONTINUOUS-CLOSEOUT.md](PROMPT-CONTINUOUS-CLOSEOUT.md) | 一次性持续执行到无可领取工程任务的终态指令 |
| [PROMPT.md](PROMPT.md) | 当前任务的详细执行指令 |
| [终态独立复核](CHECKPOINT-2026-12-12-TERMINAL-INDEPENDENT.md) | 终态复跑结果、剩余阻塞、负责人输入和上线边界 |
| [PROMPT-CONTINUOUS-CLOSEOUT.md](PROMPT-CONTINUOUS-CLOSEOUT.md) | 一次性持续执行到无可领取工程任务的指令 |
| [ALL-TASKS.md](ALL-TASKS.md) | 107 项完整状态、负责人、依赖、事项与证据编号 |
| [CONTINUE.md](CONTINUE.md) | 26 项受阻事项与验收顺序 |
| [PLAN.md](PLAN.md) | 技术实施顺序、测试、依赖、审计映射和交付关卡 |
| [tasks.json](tasks.json) | 任务来源。每项包含负责人、前置任务、源码落点、实施步骤和验收 |
| [progress.json](progress.json) | 每轮记录测试证据、阻塞、测试复盘及有授权时的提交哈希 |
| [inputs.example.json](inputs.example.json) | 本地业务资料与证据引用模板。复制为同目录的 `inputs.local.json`，有确认再填 |
| [validate.cjs](validate.cjs) | 验证结构、依赖与进度，显示下一项和等待事项。只读取文件 |

## 每轮进度写法

在 `progress.json` 对应任务下更新 `status`、`summary` 和与状态对应的字段。默认使用 `todo`，开工用 `in_progress`。完成后用 `done`，填写 `environment`、`evidence` 和 `testReview`。受阻用 `blocked`，填写 `reason` 和 `next`。输入到齐并复核前置任务后改回 `todo`。如果开关经负责人确认关闭，可用 `not_applicable`，填写 `reason` 和关闭证据 `evidence`。

```json
{
  "status": "done",
  "summary": "在隔离环境完成该任务的可复跑验收",
  "environment": "本地隔离环境",
  "evidence": ["命令与退出码，或仓库内脱敏证据文件的相对路径"],
  "testReview": "说明本轮新增、移层或保持的验证及理由",
  "commit": "有提交授权且已提交时填写"
}
```

使用 `--status` 查看待输入功能、受阻原因、未完成依赖和上线关卡。在共享的 `progress.json` 中填写 `targetGate` 和 `features`，让其他人检出后可以续跑。H5 目标依次为 `preproduction`、`publicH5`、`paidH5`、`overseasCampaign`，原生任务独立使用 `nativeApps`。功能的 `null`、`true`、`false` 分别表示待确认、启用、关闭。四项上线关卡登记 `done` 时还需填写负责人的 `approvalRef`。预发布或本地通过只记对应环境的结果。
