# P2 全站 QC 证据（前后台映射 + 五类用户 + 浏览器矩阵）

生成时间：2026-12-13
执行入口：`tests/qc/run-full-qc.cjs`
终态：`qc-report.json` 的 `ok=true`，静态映射、隔离栈角色矩阵、真实浏览器三视口矩阵全部通过。

## 1. 产物

| 产物 | 说明 |
| --- | --- |
| [tests/qc/run-full-qc.cjs](../../../../tests/qc/run-full-qc.cjs) | 静态映射扫描 + 隔离栈五类角色 + Playwright 三视口与 RTL 矩阵 |
| [tests/qc/route-page-map.json](../../../../tests/qc/route-page-map.json) | 26 个 API 挂载点、245 个端点、27 个后台页面、37 个前台页面的路由映射 |
| [tests/qc/page-api-map.json](../../../../tests/qc/page-api-map.json) | 每个页面对应的 API 调用、命中端点、加载/错误/空态标记 |
| [tests/qc/qc-report.json](../../../../tests/qc/qc-report.json) | 完整报告（findings、五类角色结果、14 条浏览器用例明细） |
| `docs/plans/2026-12-09-short-drama-loop/evidence/PRODUCT-qc-screens/*.png` | 桌面 1280×720、平板 820×1180、手机 390×844 截图共 12 张 + ar/ur RTL 各 1 张 |

## 2. 验收命令与退出码

| 命令 | 结果 | 退出码 |
| --- | --- | --- |
| `node tests/qc/run-full-qc.cjs --static-only` | `ok=true`；0 死菜单、0 孤儿路由、0 未映射页面 API、22 种语言无缺键 | 0 |
| `node tests/qc/run-full-qc.cjs` | `ok=true`；隔离栈五类角色全通过；浏览器 14/14 通过（未跳过） | 0 |
| `node --test --test-concurrency=1 "frontend/test/*.test.cjs"` | 62 pass / 0 fail / 5 skip | 0 |
| `node --test --test-concurrency=1 "tests/config/*.test.cjs"` | 109 pass / 0 fail / 0 skip | 0 |
| `cd api && L80_API_PORT=18280 npm test` | 521 tests：439 pass / 0 fail / 82 skip（skip 为需显式自举隔离库的套件） | 0 |
| `cd admin && pnpm --config.engine-strict=false run build` | 构建成功（含新菜单与 settingPage 跳转页） | 0 |

端口说明：`email-recovery-policy` 默认使用 18180，该端口被本机 VirtualBox headless 进程占用；遵循「不杀未知进程」，改用文档支持的 `L80_API_PORT=18280`。82 个 skip 均要求显式自举隔离库（如 market/payment reconcile），非功能失败。

浏览器说明：Playwright 期望的 `chromium_headless_shell-1259` 不存在，QC 入口自动回退到已安装的完整 Chromium（`D:/dev-tools/playwright-browsers/chromium-*` 中最高版本）。截图均为本机隔离实例。

## 3. 本轮发现并修复的问题

1. **后台奖励接口挂载路径与页面不一致**：`/reward` 页面调用 `/api/admin/adReward/*`、`/api/admin/dailyReward/*`，实际挂在 `/api/admin/adRewardCoin`、`/api/admin/dailyRewardCoin`，导致列表读取、更新、删除全部 404。已将 `api/app.js` 挂载改为页面契约路径；QC 的页面 API 映射由「19 条未映射」收敛为 0。
2. **死路由 `/banner`**：完整横幅 CRUD 页无任何入口。已在后台侧边栏「影片管理」加入「横幅管理」。
3. **空壳死路由 `/settingPage`**：原版遗留页只有 5 个无内容 tab。已改为跳转 `/setting` 的兼容性别名，保留历史直链不再落到空页。
4. **动态模板接口的误报**：`/api/admin/credentials/${action}`、`/api/admin/coinPlan/delete/${row._id}` 等动态路径此前按字面比对被判未映射。QC 现在对 `${...}` 占位符按字面前缀匹配真实端点（含 `:param` 路由），仍保留精确匹配优先。
5. **无障碍指标语义**：装饰性 `<img alt="">` 是合法的无障碍写法，原指标把空字符串当缺失。现仅标记既无 `alt` 又无 `aria-hidden="true"` 的图片；矩阵中的 12/5/12/10 张图均为带 `alt=""` 的图标/装饰图。

## 4. 五类用户结果（隔离栈 operations profile，127.0.0.1:18161-18163）

| 角色 | 预期 | 实测 |
| --- | --- | --- |
| 游客 | 前台首页 200；受保护接口拒绝 | `/` 200；`/api/client/user/fetchProfile` 401 |
| 正常已验证用户 | 注册 200、资料 200、`emailVerified=true` | 全部一致 |
| 封禁用户 | 注册可建号；登录 403 `ACCOUNT_BLOCKED` | 全部一致 |
| 未验证用户 | 可登录、可访问资料、`emailVerified=false` | 全部一致 |
| 无权限 | 客户端 key/令牌访问 `/api/admin/*` 拒绝 | 401 `INVALID_KEY` |

隔离边界：独立 MongoDB 测试库（运行后缀随机）、合成账号邮箱 `@example.test`、回环地址，无真实凭证。

## 5. 浏览器矩阵（14/14 通过）

覆盖页面：`/`、`/for-you`、`/login`、`/account`，视口 1280×720、820×1180、390×844；另加 `/ar/`、`/ur/` RTL 检查。

每条用例断言：HTTP 200；`document.scrollWidth <= clientWidth + 1`（无横向溢出）；无「缺 alt/aria-hidden 图片 + 无名按钮 + 无标签输入」基础无障碍问题；RTL 语言 `dir="rtl"`。截图见 `PRODUCT-qc-screens/`。

语言/货币/地区：`frontend/lib/i18nData.json` 22 种语言相对基准 `en-US` 无缺失键；`ar`、`ur` 路由实测 `dir=rtl`。

## 6. 缺失状态清单（启发式，报告项）

以下页面源码未直接出现 loading/error/empty 关键词，不代表运行时无状态处理（部分经共享组件或局部变量处理），列此供人工复核：

- 后台缺 loading 关键词：`/banner`、`/coinPlan`、`/coinPlanHistory`、`/dashboard`、`/episodeList`、`/filmCategory`、`/filmList`、`/market`、`/orderHistory`、`/profile`、`/reward`、`/setting`、`/settingPage`、`/user`、`/viewProfile`、`/viewProfileHistory`、`/vipPlan`
- 后台缺 error 关键词：`/AuthCheck`、`/dashboard`、`/settingPage`
- 前台缺 loading 关键词：`/404`、`/account`、`/account/history`、`/account/profile`、`/account/settings`、`/cms`、`/content/[slug]`、`/dashboard`、`/fandom`、`/fandom-article`、`/fandom/[slug]`、`/genres`、`/login`、`/mobile`、`/movie-genres/[slug]`、`/robots.txt`、`/share`、`/sitemap.xml`、`/terms-of-service`、`/watch`
- 前台缺 error 关键词：`/404`、`/account`、`/account/history`、`/cms`、`/content/[slug]`、`/dashboard`、`/fandom`、`/fandom-article`、`/fandom/[slug]`、`/filter`、`/genres`、`/login`、`/mobile`、`/movie-genres/[slug]`、`/ranking`、`/robots.txt`、`/sitemap.xml`、`/terms-of-service`、`/watch`

完整结构化结果见 `tests/qc/qc-report.json` 的 `findings` 字段。

## 7. 真实性与边界

- 未使用真实供应商凭证、真实 VPS、真实支付/邮件/广告；所有外部能力仍为草稿或待负责人填写。
- 浏览器矩阵使用本机隔离 Next 构建产物与本地 MongoDB；未连接公网服务。
- 本阶段未提交、未推送、未部署。
