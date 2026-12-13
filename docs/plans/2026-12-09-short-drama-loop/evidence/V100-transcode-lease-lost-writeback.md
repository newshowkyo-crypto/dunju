# V100 转码租约丢失写回拒绝与存量恢复

2026 年 12 月 12 日 · L100 收口证据

## 范围与口径

对应任务 [L100](../../tasks.json)「拒绝失去租约的转码写回并恢复存量任务」，验收 [L85 复查](../../CHECKPOINT-2026-12-11-L85-REVIEW.md)新增三项缺口：旧 worker 迟到成功/失败覆盖新持有者状态、无租约 `processing` 存量不可见不可回收、长任务无续租。本轮只验证租约状态机与原子写回；真实 FFmpeg 产物、对象存储与分档发布属 L49/L86/L102 外部输入，未伪造。

统一后的口径：

- 认领快照的 `leaseOwner` 是写回与续租的唯一令牌；完成、失败、续租的原子条件同时匹配 `_id + status + leaseOwner`，无持有人的历史数据仍兼容写回。
- `runOnce` 固定传递认领时令牌；写回未命中（租约失效、已换源）返回 `state: 'lost-lease'`，不再出现 `done.outputs`/`failed.status` 空指针，也不清 B 的租约。
- 长任务由 `runOnce` 内部按不超过 `LEASE_MS/4` 的周期续租，间隔定时器 `unref()`，不阻塞进程退出；`deps.autoRenew=false` 仅用于复现“续租未能运行的卡死/阻塞进程”。
- 回收扫描、ops 探针、告警采用同一过滤条件 `staleProcessingFilter`：有租约且已过期，或无租约且开始时间超过 `RECOVER_GRACE_MS`（默认 `2 × LEASE_MS`）。

## 修改范围

- `api/workers/transcode.js`
  - 新增 `staleProcessingFilter(now, graceCut)`、`renewLease(jobId, owner)`，导出 `renewLease`、`RECOVER_GRACE_MS`。
  - `recoverStaleJobs` 查询与逐条更新均走同一过滤条件，回收计数与探针自洽。
  - `completeJob`/`failJob` 条件按传入持有人匹配；`leaseHeldBy` 不再回退数据库现任持有人。
  - `runOnce` 记录 `owner`、启动续租、传递令牌，并对 `null` 写回返回 `lost-lease`；失败分支同样处理。
  - `transcodeStatus().staleProcessing` 改用同一过滤条件计数。
- `api/test/transcode-worker-lease.test.js`（新增 plannedFile）：6 用例覆盖迟到成功、迟到失败、长任务续租、无租约存量、并发回收互斥、换源中断。
- `api/test/transcode-jobs.test.js`：既有 L49 用例补传认领令牌（契约收紧的等价修正，断言未删减）。

## TDD 记录

RED：`node --test api/test/transcode-worker-lease.test.js` → 5/6 fail（仅并发回收通过），日志 [V100-red.log](V100-red.log)。失败项即 L85 复查缺口：迟到成功/失败写入、长任务被过期回收、无租约存量探针为 0、换源后旧写回未被拒。

GREEN：`node --test --test-reporter=spec api/test/transcode-worker-lease.test.js` → **6/6 pass / 0 fail / 0 skip**，日志 [V100-green-targeted.log](V100-green-targeted.log)。

回归：`node --test --test-concurrency=1 api/test/transcode-recovery.test.js api/test/transcode-jobs.test.js` → **17/17 pass / 0 fail / 0 skip**，日志 [V100-regression.log](V100-regression.log)。

API 全量：`node --test --test-concurrency=1 "api/test/*.test.js"` → **477 tests：401 pass / 0 fail / 76 skip，EXIT=0**，日志 [V100-api-full.log](V100-api-full.log)。跳过项仍为需要隔离库/自举环境的历史路径，打印诊断不计失败。

## 用例要点

1. A 慢处理且续租未运行，租约过期后由 B 重领；A 的成功写回返回 `lost-lease`，任务保持 `processing`、B 的租约与零产物不变。
2. A 的迟到失败同样被拒，B 的在途状态与租约不被打回 `pending`。
3. 3×LEASE_MS 长任务在续租下完成，期间反复回收计数恒为 0。
4. 一小时前的无租约 `processing`：探针 `staleProcessing=1`，回收后转 `pending` 且探针归零。
5. 两 worker 并发回收同一任务，合计回收 1，无重复。
6. 处理中换源重排为 v2：旧持有者写回被拒并返回 `lost-lease`，新来源可被重新认领并完成。

## 复跑命令

```powershell
node --test api/test/transcode-worker-lease.test.js
node --test --test-concurrency=1 api/test/transcode-recovery.test.js api/test/transcode-jobs.test.js
node --test --test-concurrency=1 "api/test/*.test.js"
```

## 诚实边界

- 真实对象存储、FFmpeg 与 CDN 未接入，属 L49 外部输入；本轮只验证租约与台账原子性，未生成真实媒体产物。
- 续租默认开启，但进程被整体杀死（非“续租未运行”场景）时租约仍会过期并被回收，这是预期故障语义；`autoRenew=false` 仅作测试注入复现卡死进程。
- 与 L102 的真实分档发布、磁盘产物一致性联调待后续任务；L49/L86 的真实接线合并时需重跑隔离矩阵。
