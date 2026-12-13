# CHECKPOINT 2026-12-12 L98 收口

- 任务：L98 让财务归因补偿可推进并按实收实退对账（P0 · 工程，依赖 L84）。
- 状态：done。证据 [V98](evidence/V98-financial-attribution-compensation.md)。

## 结果摘要

- 新增 `api/test/attribution-compensation-batches.test.js`，RED 6/6 fail → GREEN 6/6（`evidence/V98-red.log`、`evidence/V98-green-targeted.log`）。
- `api/services/attribution.js`：扫描式 `scanMissingDocuments` 替代先 limit 后过滤；幂等命中计 duplicate 不计 compensated；事实来源统一为实扣 `chargedAmountMinor/chargedCurrencyCode`；事件业务时间 `ts=succeededAt||updatedAt||createdAt`；`buildBusinessRange` 让报告窗口按业务时间配对（旧数据回退 createdAt）；补币种不一致核对。
- `api/models/Order.js` 新增 `succeededAt`；`api/services/order-service.js` 首次转 success 写入且不覆盖。

## 验证

| 命令 | 结果 |
| --- | --- |
| `node --test api/test/attribution-compensation-batches.test.js` | RED 6/6 fail；GREEN 6/6，EXIT=0 |
| `node --test api/test/attribution.test.js api/test/attribution-financial-integrity.test.js` | 11/11，EXIT=0 |
| `MARKET_RECONCILE_SELF_BOOT=1 node --test --test-concurrency=1 api/test/payment-reconcile.test.js` | 11 pass / 0 fail / 8 skip，EXIT=0 |
| `MARKET_REFUND_SELF_BOOT=1 node --test --test-concurrency=1 api/test/gateway-refunds.test.js` | 9/9，EXIT=0 |
| `MARKET_FULFILL_SELF_BOOT=1 node --test --test-concurrency=1 api/test/payment-fulfillment.test.js` | 7/7，EXIT=0 |
| `node --test --test-concurrency=1 "api/test/*.test.js"` | 465 tests：389 pass / 0 fail / 76 skip，EXIT=0（`evidence/V98-api-full.log`） |

## 边界

真实平台转化回传与营销抑制规则属 L90/L78；本任务只验证补偿/报告的事实来源与幂等。未使用真实支付渠道、对象存储或外部服务；未提交、推送、部署。

台账已同步：`tasks.json`/`progress.json` L98=done、`ALL-TASKS.md`（68/37/2）、`CONTINUE.md`。
