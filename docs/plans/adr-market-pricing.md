# ADR：市场定价与历史订单口径（L23）

- 状态：接受（Accepted）
- 日期：2026-12-09
- 相关任务：L23（定义市场价格与历史订单数据）；后续 L24+（地区定价）、L26+（支付/结算）消费本决策。

## 背景

现有支付链路（`CoinPlan` / `VipPlan` / `PaymentHistory`）以浮点数记录 `price` / `offerPrice`，没有市场维度、报价版本与结算币种；币种仅由后台单例 `Currency` 表表达，历史流水中也不落币种。这导致：

- 无法区分「用户看到的报价币种」与「渠道扣款 / 财务结算币种」；
- 多国运营时同一数字在不同小数位币种下含义不同（如 JPY 无小数位），浮点累加产生分位误差；
- 历史订单回填时容易把未知币种默认成 USD，污染结算与报表。

## 决策

1. **市场（Market）**：以 `countryCode`（ISO 3166 两位）+ `languageTag`（BCP47）唯一确定一个市场；每个市场声明 `quoteCurrencyCode`（报价）与 `settlementCurrencyCode`（结算），均为 ISO 4217 三字母代码。
2. **报价（OfferPrice）**：按「市场 × 产品（coin/vip）× 产品 ID」维护版本化价格；金额一律为**整数最小单位**（`amountMinor` / `offerAmountMinor`），`currencyCode` 决定小数位；`priceVersion` 单调递增，配合 `effectiveFrom/effectiveTo` 做时间窗口。
3. **订单（Order）**：保存报价快照（币种、最小单位金额、版本）与实扣 / 结算字段；历史流水回填时必须保留 legacy 原始数值与来源标记。
4. **证据优先的历史回填**：
   - 有可证明的币种证据（存在于业务覆盖清单的 `Currency` 文档或明确 ISO 代码）→ 换算为最小单位，`provenance.currencyProven=true`；
   - 无证据 → `currencyCode='UNKNOWN'`、`amountMinor=0`，仅保留 `legacy` 原始值，`currencyProven=false`；**任何情况下不把未知币种归为 USD**。
5. **显示层**：`formatMinorUnits` 按 ISO 小数位渲染（两位币种 `999→"9.99"`；零小数位 `1000→"1000"`）；不再对已存的最小单位做二次浮点运算。

## 后果

- 新增支付流程必须写 `Order` 快照；旧 `PaymentHistory` 继续作为流水源，回填脚本消费 `backfillOrdersFromPaymentHistory`。
- 报表与结算按 `currencyProven=true` 过滤；`UNKNOWN` 记录只用于人工追溯。
- 价格调整通过新版本号而非原地修改，保证历史订单快照不变。
- 待办：地区级定价生效逻辑（L24）、支付渠道对接（L26+）消费 `Market/OfferPrice`；本 ADR 只锁定数据口径。

## 被否决的方案

- **继续用浮点数 + 全局默认币种**：无法支持多币种/零小数位，且历史数据不可追溯。
- **全部换算成 USD 存储**：丢失原始报价币种信息，违背「历史价保留」。
- **在展示层按当前站点币种即时折算历史价**：汇率与时点不可复现，审计不可证明。
