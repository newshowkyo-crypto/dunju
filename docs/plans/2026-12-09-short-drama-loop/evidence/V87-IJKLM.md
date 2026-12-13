# V87-I～M 独立复验收口证据（L87 二轮）

日期：2026-12-12　环境：Windows / Node v24.18.0 / 本机 mongod（127.0.0.1）/ 带运行后缀的一次性隔离库；未连接生产、未提交/推送/部署。

## 结论

针对 `CHECKPOINT-2026-12-12-L87-RECHECK.md` 与 `evidence/V87-recheck.md` 指出的五处问题，已完成最小修复并全部回归通过；V87-A～V87-H 既有断言保留（扩展用例由 14 增至 19）。

| 复查点 | 处理 | 结果 |
| --- | --- | --- |
| V87-I 跨进程执行归属 | 台账新增 `result.execution={token,heartbeat,epoch}`；所有进度/计数/状态写必须匹配本进程租约 token 且台账未完成；processing 超过 `EXECUTION_LEASE_MS`（默认 5s，测试覆盖为 1.5s）未心跳才可被接管，failed 立即可重领；未获执行权只回执既有 requestId（`busy:true`），丢失执行权统一返回 `superseded` 且不写失败 | 两独立 Node 进程实测：B 接管完成、A 迟到后仅回执 superseded，台账 `completed`/计数=真实值/`epoch>=2` |
| V87-J HTTP 删后恢复 | DELETE 入口失败响应顶层携带 `requestId`；同一 `DELETE /deleteUserAccount` 入口在账户已删、旧令牌失效时，凭 `confirm + requestId + email` 持有证明触发 `recoverDeletion`，从首个未完成步骤续做至完成；错误证明 403/404 不泄露台账；旧会话保持失效 | 真实 HTTP 注入终态写失败：首次 500 有回执、账户已删、台账 failed；同入口恢复 200 收敛 completed；坏邮箱 403 |
| V87-K 前后台同邮箱投递 | `EmailOutbox.audience`（client/Admin）；mailer 透传受众，后台找回写 `admin`；导出/删除只针对 `toHash + purpose∈{verify,reset} + audience=client`；后台投递与无 audience 历史记录保留并登记 `emailoutbox:unattributed`（L107） | 前台导出只见本人 1 条；删除后 admin 与历史记录保留、admin 账号保留、deferred 含 unattributed |
| V87-L 日期页→空日期页 | 日期游标条件补充 `createdAt = null` 分支，稳定排序下缺/空日期块可被翻出 | 2 条同日期 + 缺时间戳 + 显式 null：页1/页2 顺序与全量一致、无重复、total=4、truncated 正确 |
| V87-M 索引迁移保留 | 脚本弃用 `Model.syncIndexes()`，改为定向 `createIndex`/`dropIndex` 仅操作 `drq_one_deletion_per_subject`；规格不符才重建 | 隔离库内预置独立运维索引：dry-run/apply/复跑后运维索引均在、认领索引唯一部分就绪、回填幂等 |

## 复跑命令与退出码

```bash
node --test api/test/extended-data-requests.test.js            # tests 19/pass 19/fail 0  EXIT=0  → evidence/V87-r-extended.log
node --test api/test/data-requests.test.js api/test/account-write-policy.test.js   # 19/19/fail 0  EXIT=0 → V87-r-data-requests.log
node --test api/test/*.test.js                                 # tests 449/pass 373/fail 0（其余 skip） EXIT=0 → V87-r-api-full.log
```

迁移脚本自动化：V87-M 用例内以子进程对当前隔离库执行 `--dry-run`、apply、复跑，均 EXIT=0；上一轮手工回填日志 `V87-r-claim-backfill.log` 仍有效。

## 修改范围

- `api/services/data-requests.js`：执行归属（token/heartbeat/lease/adopt）、busy/superseded 语义、`recoverDeletion`、outbox 受众过滤与 unattributed deferred、分页 `createdAt=null` 分支。
- `api/models/EmailOutbox.js`：新增 `audience` 枚举（默认 client）。
- `api/lib/mailer.js`：`sendEmail`/`persistOutbox` 透传 `audience`。
- `api/routes/admin.js`：后台找回投递标记 `audience:'admin'`。
- `api/routes/client/user.js`：DELETE 入口 optional auth + 删后恢复分支 + 失败回执 requestId。
- `api/scripts/sync-datarequest-claim.cjs`：定向索引维护（不再 syncIndexes 全量对齐）。
- `api/test/extended-data-requests.test.js`：新增 V87-I～M 用例与双进程 worker 探针（临时脚本在测试 after 清理）。
- `docs/runbooks/privacy-requests.md`：新增「执行归属、删后恢复与分页边界（V87-I~M）」小节并更新契约表。

## 测试复核（覆盖、脆弱性、并发边界）

- **覆盖**：V87-A～H 全部保留；新增 I/J/K/L/M 分别覆盖双进程晚写、HTTP 终态失败恢复、跨角色邮件归属、跨日期分页、迁移保留索引。
- **脆弱性**：V87-I 的 A 进程暂停依赖测试注入（拦截首个台账写），仅验证「执行权丢失后不得写」的代码路径；heartbeat 续租是每次 `ownedSet` 附带写，正常流程无额外 RTT，但大库单步耗时若超租约存在被接管风险（生产租约 5s，可按需调大）。V87-M 用例使用隔离库真实索引，无 mock。
- **并发边界**：唯一部分索引防重 + 租约 token 防并发写 + 进程内 `runExclusive` 三层；仍未做真实多实例 HTTP 压测（本仓库 Loop 的 Docker runner 前置见 L104/L105）。
- 已知安全失败语义：未获执行权返回 200 `busy/superseded` 回执（含 requestId），客户端须以状态查询收敛；这是幂等语义选择，已在 runbook 说明。
