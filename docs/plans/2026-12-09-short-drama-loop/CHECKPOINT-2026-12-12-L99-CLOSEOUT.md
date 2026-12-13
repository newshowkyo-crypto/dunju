# CHECKPOINT 2026-12-12 L99 收口

- 任务：L99 修复同键并发退款预留与回归空跑（P0 · 工程，依赖 L70）。
- 状态：done。证据 [V99](evidence/V99-refund-concurrency-reservation.md)。

## 结果摘要

- `api/services/payments/reconcile.js`：`applyRefund` 创建退款台账遇唯一键竞争（11000/11001）时释放本次预留并返回既有记录；其他写入失败也释放预留。`settleRefundSuccess` 结算条件未命中（并发已结算）时返回既有 succeeded 记录并标 duplicate，不再崩溃或重复反权益/归因。
- `api/test/gateway-refunds.test.js`：七处 `return guard(t)` 保留默认跳过，自举模式（`MARKET_REFUND_SELF_BOOT=1`）下连接未就绪改为抛错；在途刷新补 `return`；余额断言改增量口径；随机 ObjectId 幽灵用户改真实合成账号。
- 新增 `api/test/refund-concurrency.test.js`：同键并发、同键失败、不同键上限、失败重试、在途刷新竞争、归因缺失补偿 6 用例。

## 验证

| 命令 | 结果 |
| --- | --- |
| `node --test api/test/refund-concurrency.test.js` | RED 4 用例 2 fail → GREEN 6/6，EXIT=0 |
| `node --test api/test/gateway-refunds.test.js` | 1 pass / 8 skip，EXIT=0 |
| `$env:MARKET_REFUND_SELF_BOOT=1; node --test --test-concurrency=1 api/test/gateway-refunds.test.js` | 9/9 / 0 skip，EXIT=0 |
| `cd api; node scripts/selfboot-tests.cjs --only refund` | 9/9 / 0 skip，汇总 1/1，EXIT=0 |
| `cd api; node scripts/selfboot-tests.cjs --only payment` | 30/30 / 0 skip，汇总 4/4，EXIT=0 |
| `node --test --test-concurrency=1 "api/test/*.test.js"` | 471 tests：395 pass / 0 fail / 76 skip，EXIT=0 |

## 边界

真实网关幂等语义未联调（sandbox/stub 按同键同结果模拟）；历史「双预留单台账」残留需按对账报告人工复核，本任务未做生产扫描。其余自举套件未重跑。未提交、推送、部署。

台账已同步：`progress.json` L99=done、`ALL-TASKS.md`（69/36/2）、`CONTINUE.md`。
