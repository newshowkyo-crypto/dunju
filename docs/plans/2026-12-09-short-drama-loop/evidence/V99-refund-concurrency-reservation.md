# V99 同键并发退款预留修复与自举空跑收口

日期：2026-12-12。环境：Windows 10、Node v24.18.0、仓库 `E:\童话短剧系统`；回环 MongoDB 隔离库（`lumedrama_test_l99_refund_concurrency__<runtoken>`、`lumedrama_test_l70_refund__<token>`、`lumedrama_test_l27_reconcile__<token>` 等，测试后清理）；合成账号与订单/退款；sandbox/stub 受控适配器；未触达真实网关/渠道；未提交、推送、部署。

## TDD 过程

- RED：新增 `api/test/refund-concurrency.test.js`，先 4 用例 2 fail（`V99-red.log`）：同键并发两个请求都通过预留在库中叠加（`refundReservedMinor` 翻倍），第二个 `RefundRecord.create` 撞 `idempotencyKey` 唯一索引抛 E11000 且预留未释放；扩展至 6 用例后再现「并发刷新同一在途退款时第二条结算读到 null 崩溃」（`/tmp` 运行记录）。GREEN 6/6（`V99-green-targeted.log`）。
- 回归：gateway-refunds 默认模式 1 pass/8 skip（守卫行为不变），自举模式 9/9 pass/0 skip；selfboot 矩阵 refund 1/1、payment 4/4 全过且 skipped=0；API 全量 471 项 0 失败。

## 变更

- `api/services/payments/reconcile.js`
  - `applyRefund`：`RefundRecord.create` 增加竞争处理——唯一键冲突（11000/11001）时释放本次预留并返回既有台账（failed 走原键重试，其余 duplicate）；其他写入失败同样释放预留再抛出，杜绝「只写一笔却占用双倍预留」。
  - `settleRefundSuccess`：结算条件更新未命中（并发已被结算）时返回既有 succeeded 记录并标记 `duplicate:true`，不再空指针、不重复反权益/写归因；非在途状态显式报错。
- `api/test/gateway-refunds.test.js`
  - 七处 `return guard(t)` 保留默认模式跳过；自举模式（`MARKET_REFUND_SELF_BOOT=1`）下连接未就绪直接抛错，确保「启用隔离自举时用例确实进入断言」；在途刷新一处补 `return`。
  - USD 部分退款、在途刷新的金币断言改为「注册起始余额 + seedCredit − 比例扣回」增量口径，不再硬编码 110/56/69。
  - JPY/VND、并发上限、失败重试、处理中、在途刷新改用 `register()` 真实合成账号，去除随机 ObjectId 幽灵用户。
- 新增 `api/test/refund-concurrency.test.js`（plannedFile）。

## 复跑命令与退出码

```powershell
node --test api/test/refund-concurrency.test.js                     # RED 4 用例 2 fail → GREEN 6/6，EXIT=0
node --test api/test/gateway-refunds.test.js                        # 1 pass / 8 skip，EXIT=0
$env:MARKET_REFUND_SELF_BOOT='1'; node --test --test-concurrency=1 api/test/gateway-refunds.test.js   # 9/9 / 0 skip
cd api; node scripts/selfboot-tests.cjs --only refund              # 9/9 / 0 skip，汇总 1/1
cd api; node scripts/selfboot-tests.cjs --only payment             # 30/30 / 0 skip，汇总 4/4
node --test --test-concurrency=1 "api/test/*.test.js"               # 471 tests：395 pass / 0 fail / 76 skip，EXIT=0
```

证据日志：[V99-red.log](V99-red.log)、[V99-green-targeted.log](V99-green-targeted.log)、[V99-gateway-refunds-selfboot.log](V99-gateway-refunds-selfboot.log)、[V99-selfboot-refund.log](V99-selfboot-refund.log)、[V99-selfboot-payment.log](V99-selfboot-payment.log)、[V99-api-full.log](V99-api-full.log)。

## 验收逐条对应

- 订单实收 1000、两个同键退款 200：T1 数据库仅一条 succeeded、预留 200、权益按 200 扣回一次、退款归因一条、剩余 800 实际退款成功且订单转 refunded、金币清零。
- 不同键累计不超上限：T3 并发两笔 600 只成功一笔、拒绝 `exceeds`、DB 一条、预留 600。
- 失败重试不丢权益/不重复到账：T4 同键 failed_once → failed 预留 0 → retry 成功、debits=1、归因一条。
- 在途刷新竞争：T5 两次并发 refresh 均收敛为 succeeded/duplicate，实退只计一次、权益只扣一次、归因唯一。
- 沙箱退款后归因缺失补偿：T6 删除事件后 `compensateMissingAttribution` missingRefunds=1、compensatedRefunds=1、补一条 200 USD、无幂等误计。
- 自举空跑收口：默认全量仍 skip（未起服务），自举矩阵 refund/payment 全部 skipped=0 且通过。

## 边界

- 真实 Stripe/网关的 idempotencyKey 语义未联调；sandbox/stub 按同键返回同一结果模拟，符合 L70 既定设计。
- 历史残留「双预留但单台账」数据需按对账报告人工复核：本报告以隔离库复现与修复验证为主，未提供生产数据扫描（无生产访问授权）。
- 其余自举套件（reward/ad/playback/media/market/vip/checkout/admin）不在本任务范围，未逐一重跑。
