# V98 财务归因补偿可推进并按实收实退对账

日期：2026-12-12。环境：Windows 10、Node v24.18.0、仓库 `E:\童话短剧系统`；回环 MongoDB 隔离库（`lumedrama_test_l98_attribution_batches__<runtoken>`、归因回归库等，测试后清理）；合成账号与订单/退款记录；未使用真实支付渠道、对象存储或外部服务；未提交、推送、部署。

## TDD 过程

- RED：新增 `api/test/attribution-compensation-batches.test.js` 后先跑，6/6 fail（`V98-red.log`）。命中五类问题：limit=1 且首批已覆盖时漏扫后续；并发同一业务键汇总计数重复；实收口径未按 chargedAmountMinor/chargedCurrencyCode 出账；错币种退款在台账报告不可见；跨日迟到补偿事件时间落在执行日而非业务日。
- GREEN：修复后 6/6 pass（`V98-green-targeted.log`）。第 6 例曾暴露「台账报告退款记录仍按 createdAt 配对」，追加 `buildBusinessRange` 后转绿。

## 变更

- `api/services/attribution.js`
  - 新增 `validDate`/`businessTimeOf(doc)`（succeededAt→updatedAt→createdAt，非法日期视为 null）、`chargedAmountOf(order)`、`chargedCurrencyOf(order)`（以 charged* 实扣为准，旧数据回退 amountMinor/currencyCode）。
  - `recordEvent` 支持 `occurredAt`，落库为 `ts`；`attributeOrderSuccess`/`attributeRefund` 以 `businessTimeOf` 写入事件业务时间。
  - 新增扫描式 `scanMissingDocuments`（分批 skip/limit + 稳定排序 `createdAt,_id`，上限 50×2000），替代「先 limit 后过滤」；`ordersMissingSuccess`/`refundsMissingAttribution` 改为扫描缺失项，避免已覆盖/失败记录占满首批导致后续漏项。
  - `compensateMissingAttribution` 汇总新增 `duplicateOrders/duplicateRefunds/scannedOrders/completeOrders/scannedRefunds/completeRefunds`，幂等命中计 duplicate 不计 compensated。
  - `revenueByChannel`：事件窗口按 `ts`（业务时间）配对；核对期望金额改用实扣，新增币种不一致判定（`currency-mismatch`）。
  - `attributionLedgerReport`：新增 `buildBusinessRange`——订单/退款记录按 `succeededAt` 配对、旧数据（无该字段）回退 `createdAt`；事件行按 `ts`；订单期望值改用实扣并补币种核对；退款记录与所属订单/事件逐条核对币种差异。
- `api/models/Order.js`：新增 `succeededAt`（L98 成交时间，退款完成不覆盖）。
- `api/services/order-service.js`：`markOrderTerminal` 在首次转 `success` 时写入 `succeededAt`（幂等，不覆盖已有值）。

## 复跑命令与退出码

```powershell
node --test api/test/attribution-compensation-batches.test.js                          # RED 6/6 fail；GREEN 6/6，EXIT=0
node --test api/test/attribution.test.js api/test/attribution-financial-integrity.test.js   # 11/11，EXIT=0
MARKET_RECONCILE_SELF_BOOT=1 node --test --test-concurrency=1 api/test/payment-reconcile.test.js   # 11 pass / 0 fail / 8 skip，EXIT=0
MARKET_REFUND_SELF_BOOT=1 node --test --test-concurrency=1 api/test/gateway-refunds.test.js       # 9/9，EXIT=0
MARKET_FULFILL_SELF_BOOT=1 node --test --test-concurrency=1 api/test/payment-fulfillment.test.js  # 7/7，EXIT=0
node --test --test-concurrency=1 "api/test/*.test.js"                                  # 465 tests：389 pass / 0 fail / 76 skip，EXIT=0
```

证据日志：[V98-red.log](V98-red.log)、[V98-green-targeted.log](V98-green-targeted.log)、[V98-api-full.log](V98-api-full.log)。

## 验收逐条对应

- limit=1 且首批已覆盖时仍能扫到后续漏项，连跑三次收敛不漏：T1（`scanMissingDocuments` 跳过已覆盖继续向后）。
- 同一业务键并发只新增一条且汇总只计一次：T2（DB=1；两次响应 `missingOrders` 合计=2；created 合计=1；duplicates≥1）。
- 报价 1000 USD、实扣 900 CAD 出具 900 CAD 且报告无差异：T3。
- 错币种退款在台账报告中可见：T4（`report.refunds.mismatches` 含 `currency-mismatch`）。
- 跨日迟到补偿按业务时间落入原历史窗口：T5（事件 `ts≈` 业务日；窗口内 missing 不含）。
- 两笔部分退款实退合计与净额在数据库及 API 汇总一致：T6（库内 500；`revenueByChannel` USD 行 successCount=1/refundCount=2/gross=1000/refunded=500/net=500；`attributionLedgerReport.refunds.total=2`、attributed=2）。

## 边界

- 真实平台转化回传、营销抑制规则与 L90/L78 联调不在本任务范围；本任务只验证补偿/报告的事实来源与幂等。
- 未接入真实 Stripe/网关账单核对；`gateway-refunds`/`payment-reconcile` 自举用例使用 sandbox 适配器与本地回环，验证了退款归因链路未被本次改动破坏。
- 扫描上限 50×2000 为防失控的保守阈值；超量时 `completeOrders=false` 显式表示未扫完，不做静默截断。
