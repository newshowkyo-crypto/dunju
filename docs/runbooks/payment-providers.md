# 支付渠道接入条件登记（L30）

- 日期：2026-12-09
- 用途：统一登记各支付渠道的接入前提，供后台「支付设置」、消费者结算页与验收对照。
- 唯一口径：`api/lib/payment-providers.js` 的 `describePaymentProviders(setting)`；客户端
  `retrieveSettingsForUser` 与后台 `fetchSettingByAdmin` 返回同一份目录。
- 展示状态：`available`（可用）/ `pending`（待联调）/ `off`（未接通）。
- 购买入口规则：仅 `purchasable=true`（`state=available` 且具备订单闭环）的渠道允许出现购买按钮；
  其余渠道只展示状态与原因。当前仅 Stripe 满足。

## 通用前置条件（所有渠道）

1. 后端适配器：实现 `createPaymentIntent`（金额=最小单位、币种=店铺市场币种），并返回可映射到
   `describePaymentIntent`/`decideFulfillment` 的状态（成功/处理中/3DS/失败/取消）。
2. 订单闭环：必须先有 `Order`（L25），履约走 webhook + 验签 + 幂等（L26），退款/拒付走台账（L27）；
   无订单闭环的渠道不得开放购买。
3. 结算准入：经 `assertCheckoutAllowed`（开关、套餐可售、币种/地区一致）后才创建意图。
4. 运营市场：渠道支持的国家/币种必须与 `Setting.currency`（countryCode/currencyCode）一致；
   不一致时前端不得展示购买入口。
5. 测试证据：隔离库 + 127.0.0.1 自举实例，覆盖成功/失败/重复投递/退款；禁止真实密钥与生产网关。

## 渠道登记

### Stripe（已接入）

- 后端模式：`integrated`（适配器 + 订单闭环 + webhook 验签 + 退款/拒付台账）。
- 配置：服务端 `STRIPE_SECRET_KEY`（`sk_test_`/`sk_live_`）+ `stripePublishableKey`；
  `stripeSwitch` 开启。演示环境用 `PAYMENT_ADAPTER=sandbox|stub`。
- 运营市场：由店铺币种决定，发卡/本地支付方式按 Stripe 账户开通范围。
- 测试证据：V25 订单+支付意图、V26 验签幂等履约、V27 退款/拒付对账（隔离库回归全绿）。
- 接入条件：已完成；新增支付方式只需在 Stripe 后台开通并在测试环境验证。

### Razorpay（待联调）

- 后端模式：`config_only`（仅有 `razorPaySwitch/razorPayId/razorSecretKey` 配置项，无适配器）。
- 独立接入条件：
  - 印度主体与 KYC 完成的 Razorpay 账户；确认支持币种（INR 等）与结算账户。
  - 新增适配器：`createPaymentIntent` 对应 Orders/Payment Link，webhook 事件
    `payment.authorized/paid/failed` 与 `refund.processed` 映射到 L26/L27 台账。
  - 订单闭环：复用 L25 订单与 L26 履约，但需以 Razorpay 的 `order_id`/`payment_id` 作为幂等键。
  - 测试证据：隔离库自造 webhook 签名用例（成功/失败/重复投递/退款），当前缺失。
- 完成定义：上述证据产出且 `describePaymentProviders` 中 Razorpay `orderLoop=true` 后才可置为 available。

### Cashfree（未接通）

- 后端模式：`none`（无配置字段、无适配器）。
- 独立接入条件：印度/国际账户与 KYC；确定币种与结算周期；新增配置字段（写入白名单）与适配器；
  webhook `ORDER_PAID_WEBHOOK`/`REFUND_STATUS_WEBHOOK` 接入台账；隔离用例。
- 完成定义：配置项进入 `setting-policy` 白名单，适配器与订单闭环验证通过。

### Paystack（未接通）

- 后端模式：`none`。
- 独立接入条件：尼日利亚/加纳/南非等目标市场账户与 KYC；币种（NGN/GHS/ZAR 等）与结算；
  新增配置字段与适配器；webhook `charge.success`/`refund.processing` 等接入台账；隔离用例。
- 完成定义：同上，且 `Setting.currency` 与目标市场一致时才可在该地区展示。

### Flutterwave（待联调）

- 后端模式：`config_only`（仅有 `flutterWaveSwitch/flutterWaveId`，无密钥与适配器）。
- 独立接入条件：确认经营主体国家与币种（NGN/KES/GHS 等）；补齐密钥配置并纳入私密白名单；
  新增适配器与 webhook（`charge.completed`/`refund.completed`）接入台账；隔离用例。
- 完成定义：适配器 + 订单闭环证据齐备后改为 integrated。

### Google Play（待联调，应用内计费独立交付）

- 后端模式：`native_billing`（H5 网页不产生购买入口）。
- 独立接入条件：
  - Google Play 开发者账号、应用包名与签名、数字商品（会员/金币）创建与税率配置。
  - 原生端购买后由服务端校验 Purchase Token（Google Play Developer API）并走 L25 订单 +
    L26 幂等履约；订阅类需处理续订/取消/宽限期事件。
  - 商店政策：数字内容须使用 Google Play 计费，禁止外部支付引导。
- 测试证据：沙箱许可证测试者 + 服务端 token 校验用例；当前 H5 侧仅登记状态。
- 完成定义：原生端 + 服务端校验闭环验收后单独发布，不改变 H5 渠道目录的 purchasable 规则。

## 变更流程

1. 新增渠道：在 `payment-providers.js` CATALOG 登记（backendMode/orderLoop/evidence），
   同步本文件与 `setting-policy` 白名单（如涉及配置字段）。
2. 接入开发：适配器 → 订单闭环 → 隔离测试（TDD RED→GREEN）。
3. 发布前：把该渠道 `orderLoop` 置真并补充 evidence；后台与消费者端自动同步状态。
4. 未接通渠道：保持 `off` 或 `pending`，前端不得渲染购买按钮。
