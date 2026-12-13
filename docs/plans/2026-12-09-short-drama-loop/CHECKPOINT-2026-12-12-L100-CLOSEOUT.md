# CHECKPOINT 2026-12-12 L100 收口

- 任务：L100 拒绝失去租约的转码写回并恢复存量任务（P0 · 工程，依赖 L85）。
- 状态：done。证据 [V100](evidence/V100-transcode-lease-lost-writeback.md)。

## 结果摘要

- `api/workers/transcode.js`：写回改为认领快照持有人原子语义，`completeJob`/`failJob` 条件匹配 `_id + status + leaseOwner`；`runOnce` 传递令牌并在未命中时返回 `state: 'lost-lease'`，不再发布旧产物、覆盖在途状态或清除新持有者租约。
- 新增 `renewLease` 与 `runOnce` 内部续租（间隔 ≤ `LEASE_MS/4`、定时器 `unref`）；新增 `staleProcessingFilter`，`recoverStaleJobs` 与 ops 探针统一按「有租约过期 / 无租约且超 `RECOVER_GRACE_MS=2×LEASE_MS`」口径计数回收。
- `leaseHeldBy` 不再回退数据库现任持有人；无持有人的历史数据仍可写回（兼容）。
- 新增 `api/test/transcode-worker-lease.test.js` 6 用例；`api/test/transcode-jobs.test.js` 既有 L49 状态机用例按收紧契约补传 owner，断言未删减。

## 验证

| 命令 | 结果 |
| --- | --- |
| `node --test api/test/transcode-worker-lease.test.js` | RED 5/6 fail → GREEN 6/6，EXIT=0 |
| `node --test --test-concurrency=1 api/test/transcode-recovery.test.js api/test/transcode-jobs.test.js` | 17/17，EXIT=0 |
| `node --test --test-concurrency=1 "api/test/*.test.js"` | 477 tests：401 pass / 0 fail / 76 skip，EXIT=0 |

## 边界

真实 FFmpeg/对象存储/CDN 属 L49/L86 外部输入，本轮只验证租约状态机与台账原子性，未生成真实媒体产物；磁盘与数据库一致性、分档发布联调留给 L102/L49。续租为进程内定时器语义，进程被整体杀死时租约仍按预期过期回收；`autoRenew=false` 仅作测试注入复现卡死进程。未提交、推送、部署。

台账已同步：`progress.json` L100=done、`ALL-TASKS.md`（70/35/2）、`CONTINUE.md`。
