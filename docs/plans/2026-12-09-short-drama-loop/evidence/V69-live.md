# V69 真机抽检（本地隔离实例 + Chromium）

时间：2026-12-10T14:16Z（UTC）
环境：Windows / Node v24；127.0.0.1 only。

## 隔离环境

- API：`127.0.0.1:18169`，`MONGO_URI=mongodb://127.0.0.1:27017/lumedrama_l69_live`，`NODE_ENV=test`，`PAYMENT_ADAPTER=sandbox`，合成 `CLIENT_KEY=l69-***` / `ADMIN_KEY=l69-***` / `JWT_SECRET=l69-***`，`CORS_ALLOW_ORIGINS=http://127.0.0.1:18253`。
- 前端：Next dev `127.0.0.1:18253`，`NEXT_PUBLIC_API_BASE=http://127.0.0.1:18169`，`NEXT_PUBLIC_CLIENT_KEY=l69-***`。
- 种子：Setting=USD；Market US/USD、JP/JPY、VN/VND；CoinPlan(100+10, price 9.99)；VipPlan(1 month, 19.99)；OfferPrice：US coin 999/799、US vip 1999、JP coin 1200/1000、JP vip 1999、VN coin 23000/21000。

## HTTP 口径（API 直连）

`GET /api/client/coinplan/fetchCoinplanByUser`，头 `key: l69-***`、`x-region: jp`：

```json
{"status":true,"data":[{"_id":"…","coin":100,"bonusCoin":10,"price":9.99,"offerPrice":7.99,
 "currencyCode":"JPY","currencySymbol":"","amountMinor":1200,"offerAmountMinor":1000,
 "priceVersion":1,"available":true}]}
```

结论：JP 行金额/币种来自 OfferPrice，未把 1000 当成 USD 分单位。

## 浏览器断言（Chromium，可见复用实例）

访问 `http://127.0.0.1:18253/shopping?region=jp`（自动跳转 `/en-US/shopping?region=jp`）：

- 页面文本包含 `JPY 1000`（金币实付）、`JPY 1999`（会员）；不包含 `$7.99/$9.99`。
- `document.body.innerText` 样本：`vip · JPY 1999 … JPY 1000 … Agree & pay JPY 1000`。

访问 `http://127.0.0.1:18253/shopping?region=vn`：

- 修复前：金币 `VND 21000` 正确；但缺失 VN VIP OfferPrice 时页面显示 `vip · VND 0`（`null` 被 `Number()` 变成 0），并出现 `VND 20` 级回退伪造风险。
- 处理：前端装载时过滤 `available === false` 的方案行（服务端已明确不可售），并补回归断言。
- 修复后 reload：`hasVnd0=false`，仍保留 `VND 21000`；VIP 缺报价方案不再渲染，杜绝伪造金额。

## 复跑命令

```bash
cd api && node .tmp-l69-live.cjs                       # 重建隔离库与合成数据
PORT=18169 MONGO_URI=mongodb://127.0.0.1:27017/lumedrama_l69_live \
  CLIENT_KEY=l69-*** ADMIN_KEY=l69-*** JWT_SECRET=l69-*** \
  PAYMENT_ADAPTER=sandbox NODE_ENV=test CORS_ALLOW_ORIGINS=http://127.0.0.1:18253 node server.js
cd frontend && NEXT_PUBLIC_API_BASE=http://127.0.0.1:18169 NEXT_PUBLIC_CLIENT_KEY=l69-*** npx next dev -p 18253
```

前端契约 RED→GREEN：`node --test test/critical-copy.test.cjs`（RED：0 !== 2；GREEN：13/13）。
验证结束已停止 18169/18253 实例、drop 隔离库并删除临时脚手架。
