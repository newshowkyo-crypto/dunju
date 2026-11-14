# QC 问题清单 · 第 1 轮（总体 QC）

> 时间：2026-11-12　范围：前端 29 路由 + 后台 18 路由 + API 160 路由
> 结论：**P0/P1 全部清零**，遗留 3 项 P3（dev 模式 hydration 警告，不影响生产构建）

## 一、扫描方法

| 项目 | 工具 | 结果文件 |
|---|---|---|
| 前端逐页渲染/错误浮层/空白页 | `paw browser-action`（`_qc_browser.ps1`） | `_qc_browser_result.json` |
| 前端逐页控制台错误 | 同上（`_qc_console.ps1`） | `_qc_console_result.json` |
| 前端逐页资源 404 / 破损图片 | 同上（`_qc_assets.ps1`） | `_qc_assets_result.json` |
| 后台逐页渲染/资源 | `_qc_admin_console.ps1` | `_qc_admin_console_result.json` |
| API 全路由可达性 | `_qc_api.mjs`（解析 `server.js`/`client/index.js` 挂载前缀） | `_qc_api_result.json` |

## 二、前端（29 路由）

- 29/29 渲染成功，无 `Unhandled Runtime Error` / `Application error` 浮层。
- 29/29 无 4xx/5xx 资源、无 `naturalWidth === 0` 的破损图片。
- 控制台仅有 3 类 **dev 模式 hydration 警告**（详见第四节），无运行时异常、无接口报错日志。

数据为空的页面已逐一与原版比对，确认**原版同样为空**，非缺陷：

| 路由 | 现象 | 原版比对 |
|---|---|---|
| `/cms` | 「404 内容加载失败」 | 原版 `retrieveContentPages` 返回 `{status:true,data:[]}`，页面同样报错 |
| `/fandom/1` | 「未找到文章 / 返回粉丝社区」 | 原版同样无文章 |
| `/watch` | 空容器 | 原版 `/watch` 无 `?s=` 参数时 SSR 即为空 `<main>` |
| 后台 `/banner` | 空表「暂无数据！」 | 原版无 banner 数据 |

## 三、后台（18 路由）

- 18/18 可进入，无错误浮层、无资源 404、无破损图片。
- `/viewProfile` 文本较短但功能正常（input 的 `value` 不进入 `innerText`），字段值核对无误（姓名/邮箱/登录方式/金币）。
- 仪表盘统计：4 用户 / 3 分类 / 71 短视频 / 11 剧集 / 33 收入。

## 四、API（160 路由）

- 46 个 client 路由 + 114 个 admin 路由全部可路由（无 `Route not found`）。
- 空请求体探测产生 48 条 500，逐条核对后全部为 **Mongoose 校验/CastError 被统一错误处理转成 500**，属预期行为（原版同构），非缺陷。

### 本轮修复

| # | 级别 | 问题 | 修复 |
|---|---|---|---|
| 1 | P2 | `POST /api/admin/shortVideo/store` 在请求体未携带 `movieSeriesId` 时读取 `undefined._id` 直接 500 | `api/routes/shortVideo.js`：`store` / `delete` 两处增加 `movieSeries?._id` 守卫 |
| 2 | P2 | `POST /api/client/user/authenticateOrRegister` 空请求体返回 500（与 `loginOrSignUp` 的 400 不一致） | `api/routes/client/user.js`：补充必填校验，返回 400 + 统一文案 |

### 遗留（P3，不阻塞）

| # | 级别 | 问题 | 说明 |
|---|---|---|---|
| 3 | P3 | dev 模式 hydration 警告：`AccountLayout` 侧栏 `UserMinusIcon` 结构不匹配 | SSR 未登录态 vs 客户端 localStorage 已登录态；原版同为 localStorage 鉴权，行为一致。生产构建无此警告 |
| 4 | P3 | dev 模式 hydration 警告：`Shopping` 页 `h1` 文案 `访客 Guest` 不一致 | 同上，用户名为客户端注入 |
| 5 | P3 | 通用 hydration 提示「server HTML was replaced with client content」 | 同上，由 #3/#4 触发 |

> 处理策略：**保持与原版一致**（原版同为 localStorage 鉴权 + 客户端注入），不引入 `mounted` 门闩以免 SSR 输出偏离原版。若后续像素对比需要，再评估 `suppressHydrationWarning`。

## 五、后续轮次待办

- [ ] 第 2 轮 UI/UX：移动端 219×629 逐页检查、点击热区、安全区
- [ ] 第 3 轮全量 QC：逐接口带参调用 + 支付/VIP/解锁回归
- [ ] 第 4 轮漏洞修补：安全项（越权/注入/XSS/上传白名单）
- [ ] 第 5 轮像素对比：与原版同屏截图 diff
