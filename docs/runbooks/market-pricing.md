# 市场与报价维护 Runbook（L69）

适用范围：后台「市场报价」页、`/api/admin/market/*`、客户端套餐展示与结算。
目标：不同国家/语言市场使用各自报价币种与整数最小单位价格，订单锁定下单时的商品权益与报价快照，履约不再回读当前套餐。

## 1. 概念与唯一口径

- **地区来源**：仅来自显式 `?region=` / `?market=` / `x-region` 头或部署默认市场 `DEFAULT_MARKET_REGION`；界面语言（locale）只决定文案，不推导版权地区。
- **市场（Market）**：`countryCode + languageTag` 唯一；包含报价币种 `quoteCurrencyCode` 与结算币种 `settlementCurrencyCode`。
- **报价（OfferPrice）**：某市场下某套餐（coin/vip + productId）的版本化价格；`amountMinor` 为整数最小单位，`offerAmountMinor=0` 表示无折扣，`priceVersion` 越大越优先。
- **生效窗口**：`isActive=true` 且 `effectiveFrom <= now < effectiveTo`（空值表示不限）。同一产品命中多条时取 `priceVersion` 最高者，版本相同取最新创建者。
- **兼容回退**：完全未配置市场的地区，沿用站点 `Setting.currency` + 套餐主单位价格，并按 ISO 4217 换算成最小单位。已配置但被撤销、或配置了市场但缺有效报价时，**拒绝新订单**，展示标记不可售，不回退伪造金额。

## 2. 小数位规则（ISO 4217）

金额一律按整数最小单位处理，禁止对零小数位币种乘 100：

| 币种 | 主单位示例 | 最小单位 | amountMinor |
| --- | --- | --- | --- |
| USD/EUR/MXN 等两位小数 | 7.99 | 分 | 799 |
| JPY/KRW/VND 等零小数位 | 1000 | 元/盾 | 1000 |
| 历史未知币种 | - | 无法证明 | 保留原值并标记 `currencyProven=false` / 显示 UNKNOWN |

切换站点币种后，沿用站点定价的套餐原价和优惠价都必须符合新币种的小数位。旧价无法精确表示时，套餐暂停销售，请在后台重新核定价格。例如切换到 JPY 后，原价 9.99、优惠价 7.99 不会自动取整为 10 和 8。

新增币种前确认其 ISO 4217 小数位已登记在 `api/lib/market-pricing.js` 与 `frontend/lib/money.js`；未知币种不得静默折算成 USD。

## 3. 后台维护

入口：后台侧边栏「套餐 → 市场报价」，两个页签「市场」「报价」。

### 3.1 新建市场

```
POST /api/admin/market/store
{ "countryCode": "jp", "languageTag": "ja-JP", "quoteCurrencyCode": "JPY", "settlementCurrencyCode": "USD", "isActive": true }
```

校验：国家码两位字母、币种三位字母并归一大写；同国家+语言重复返回 409。

### 3.2 新建报价

```
POST /api/admin/market/offer/store
{
  "market": "<Market._id>",
  "productType": "coin",
  "productId": "<CoinPlan._id>",
  "currencyCode": "JPY",
  "amountMinor": 1200,
  "offerAmountMinor": 1000,
  "priceVersion": 1,
  "effectiveFrom": "2026-01-01T00:00:00.000Z",
  "effectiveTo": null
}
```

约束：

- `currencyCode` 必须等于所属市场的 `quoteCurrencyCode`，否则 400；
- 金额为非负整数；`offerAmountMinor <= amountMinor`；`offerAmountMinor=0` 表示按标价出售；
- `priceVersion >= 1`。新增时留空开始时间或编辑时主动清空开始时间，均从服务器当前时间生效。结束时间必须晚于开始时间，留空表示不设截止日期。
- 仍被报价引用的市场不允许删除（409），请先删除该市场全部报价。

### 3.3 调价与停售

- 编辑市场或报价时，后台将打开表单时的 `updatedAt` 作为 `expectedUpdatedAt` 提交。若记录已被其他人修改，接口返回 409 和 `EDIT_CONFLICT`，本次修改未保存。列表刷新后请重新核对启停状态、套餐、币种、金额和有效期，再编辑。旧客户端省略版本时没有这项检查。
- 调价优先新增更高 `priceVersion` 的报价行并设置生效窗口，避免直接改写历史版本；旧订单仍以订单锁定快照履约。
- 暂停整个地区的新购时，向 `PUT /api/admin/market/update/:id` 提交 `{"isActive":false}`。重复提交仍保持停用，其他市场字段不变。
- 单独停用某版报价时，向 `PUT /api/admin/market/offer/update/:id` 提交 `{"isActive":false}`。系统会重新选择有效版本，仍有旧版生效时用户可以按旧版价格购买。请在后台核对当前生效报价。
- 开关使用 JSON 布尔值。币种异常的报价可以单独停用，重新启用前须先修正配置。
- 删除市场/报价属于会改变可售状态的操作，执行前确认当前无进行中的支付意图；已落库订单不受影响。

## 4. 结算链路（运维视角）

`prepareCheckout` 解析地区报价 → `assertCheckoutAllowed`（开关/套餐/适配器准入）→ `createPendingOrder`（写入市场/报价版本与商品权益快照）→ 创建支付意图 → 履约发放订单锁定的金币/VIP。

H5 购物页和会员页随请求提交页面显示的应付金额 `expectedAmountMinor`（币种最小单位）。与当前服务端报价不一致时返回 409 和 `CHECKOUT_PRICE_CHANGED`，本次不创建订单或支付意图。刷新页面核对新价格后再购买。旧客户端未传该字段时仍按服务端报价结算。

Webhook 与主动查询共用同一 `fulfill.js` 口径；订单含 `benefits` 快照时不回读当前 CoinPlan/VipPlan，因此后台改套餐不影响已付款订单。

## 5. 支付网关模式

- `PAYMENT_GATEWAY_MODE=test|live`；缺省时按 `NODE_ENV`（production→live，其余→test）。
- Stripe 密钥必须匹配模式：test 用 `sk_test_`，live 用 `sk_live_`；不匹配时启动即失败关闭，拒绝用测试密钥上生产。
- 沙箱/存根适配器用于本地与隔离测试（`PAYMENT_ADAPTER=sandbox|stub`）；正式环境必须使用真实适配器与密钥系统注入的密钥，不得把密钥写入仓库或聊天。

## 6. 故障排查

| 现象 | 先查 | 处理 |
| --- | --- | --- |
| 某地区显示不可售 | Market.isActive、OfferPrice.isActive、生效窗口、productId 是否等于套餐 `_id` | 修正市场/报价状态或补报价 |
| 扣款金额多/少 100 倍 | 币种小数位是否登记、报价是否按最小单位录入 | 修正 `market-pricing.js` / `money.js` 与 OfferPrice |
| 展示金额与订单不一致 | 前端是否消费 `amountMinor/offerAmountMinor/currencyCode` | 以行内报价字段为准，禁止再用 `currency:'usd'` 硬编码 |
| 旧历史订单币种错误 | PaymentHistory/Order 的 `currencyProven` | 保持 UNKNOWN 展示；回填需负责人批准并保留审计轨迹 |
| 启动报 payment_gateway key_mode_mismatch | `PAYMENT_GATEWAY_MODE` 与 STRIPE_SECRET_KEY 前缀 | 改为匹配模式的密钥；真实密钥走密钥系统 |

## 7. 变更检查清单

- [ ] 新市场/报价的币种与站点/结算口径确认；
- [ ] 生效窗口与版本优先级确认；
- [ ] 撤销/缺报价地区在客户端展示不可售且新订单被拒；
- [ ] 下单后篡改当前套餐，已付款订单仍按订单快照履约；
- [ ] 隔离库回归通过；生产迁移/回填由负责人批准后留痕。
