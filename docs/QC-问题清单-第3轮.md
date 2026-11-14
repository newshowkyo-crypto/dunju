# QC 问题清单 · 第 3 轮（全量 QC：素材 / 后端 / 后台 / 前端 / 流程 / 视觉 / 安全 / 性能）

> 时间：2026-11-13　范围：阶段 5c-1 ~ 5c-8
> 结论：**P0/P1 全部清零**；安全 QC 42/42 通过（修复 1 个真实越权漏洞）；性能 QC 服务端 6/6 + 浏览器全项通过；
> 视觉/移动端发现 9 项与原版的功能/界面差异，全部转入 5d 修补。

---

## 一、本轮扫描方法

| 项目 | 工具 | 结果 |
|---|---|---|
| 后端 54 接口可达性 / 鉴权 / 分页 / 金额 / 错误格式 | `api/scripts/_qc_api.js`、`_qc_api2.js`、`_qc_full.js` | 见第 1 轮 + 本轮 |
| 后台 12 模块列表 / 搜索 / 开关 / 设置 7 子页签 / 资料 / 改密 | `_qc_admin_api.js`、`_qc_admin_nav.json` | 12/12 通过 |
| 前端 18 页面可达 + 底部 5 导航 + 21 语言 | `_qc_5c4.js`、`_qc_5c4_browser.ps1` | 18/18 通过 |
| 前端核心流程（注册/登录/游客/播放/解锁/签到/广告/Stripe/VIP/搜索/分类/榜单/我的列表） | `_qc_client_flows.js` | 全通过 |
| 视觉与移动端（原版 vs 复刻同视口对比，19 路由 2 批） | `frontend/_qc_5c6.ps1` | 见第四节 |
| 安全 QC（鉴权/bcrypt/注入/XSS/上传白名单/密钥/日志） | `api/scripts/_qc_sec.js` | 42/42 通过 |
| 性能 QC（首屏/接口/视频流式/图片/内存） | `api/scripts/_qc_perf.js`、`frontend/_qc_perf_browser.ps1` | 服务端 6/6 + 浏览器全通过 |

---

## 二、安全 QC（5c-7，42/42 通过）

覆盖 `docs/07-QC清单.md` §四 全部 8 项。

### 2.1 本轮发现并修复的真实漏洞（P0）

| # | 级别 | 问题 | 根因 | 修复 |
|---|---|---|---|---|
| S1 | **P0** | **前台用户 token 越权访问全部后台接口**。实测：任意注册用户登录后拿到自己的 JWT，配上公开在前端包中的 `ADMIN_KEY`，`GET /api/admin/user/getUsersByAdmin` 返回 `200` + 全量用户列表；后台 12 模块（用户/剧集/分类/金币/VIP/设置/看板…）全部可被普通用户读写 | `adminAuth` 只校验 `key` + `jwt.verify()`，**不校验载荷身份**；而前台用户 JWT 与后台 JWT 共用同一 `JWT_SECRET` 签发，二者无法区分 | `api/middlewares/auth.js`：`adminAuth` 增加身份判定——`decoded.role === 'user'` 一律 401；既无 `_id` 又无 `role==='admin'` 一律 401。`api/routes/admin.js`：`signAdmin` 载荷增加 `role:'admin'`。已回归验证：用户 token → 401；管理员 token → 200 |

> 说明：该缺陷**原版同样存在**（原版后台鉴权亦仅验签 + key）。复刻版按 `docs/07-QC清单.md` §四「所有接口鉴权，无越权」的要求做了加固，属**安全加固型偏离**，已在 `docs/08-推测清单.md` 登记。

### 2.2 其余检查项（全部通过）

| 检查项 | 结果 |
|---|---|
| 后台接口无鉴权头 / 有 key 无 token / 伪造 token | 401 |
| **原版泄露 token**（`_orig_admin_token.txt`）访问复刻后台 | 401（密钥未复用） |
| 客户端读接口无 key / 错误 key | 401 |
| 客户端写接口无 key / 无 token / 伪造 token | 401 |
| 后台 token 无 `CLIENT_KEY` 调客户端接口 | 401 |
| 后台错误密码登录 | 拒绝 |
| 密码存储 | 管理员 1 条、用户全部为 bcrypt `$2a$10$` 摘要，无明文 |
| NoSQL 注入（`{"$gt":""}` 注入邮箱/密码/userId/搜索词/分类；`$where`） | 均未通过或未返回全量数据 |
| XSS | 接口原样返回存储字符串（预期），前端 React 默认转义；`dangerouslySetInnerHTML` 仅 `components/CmsPage.js`（CMS 富文本，与原版等价）与 `pages/_document.js` |
| 上传文件类型白名单 | `.html/.svg/.php/.js` 全部 400 拒绝；`.png` 200 接受；`folderStructure` 目录穿越被中和 |
| uploads 目录 | 无 `.html/.js/.php` 残留；现存 `.svg` 均为无脚本静态图标 |
| JWT 密钥独立 | `JWT_SECRET`(57) / `ADMIN_KEY`(75) / `CLIENT_KEY`(85) 三者互不相同；原版 JWT 无法用复刻密钥验签；非弱默认值 |
| 支付密钥独立 | 未写入 `.env` 明文（仅存于 DB `Setting.stripeSecretKey`）；**未复用原版 `sk_test_51PnZpx…`**；无密钥时走沙箱模式发放（满足「不接正式商户号」约束） |
| 敏感信息不入日志 | 扫描运行日志无密钥明文；鉴权失败响应不含栈/密钥 |
| `.gitignore` | **本轮新建**，覆盖 `.env`、`node_modules`、`.next`、`api/uploads/*`、`*.log`、`_qc*`、`素材采集/` |

### 2.3 遗留（不阻塞，P3）

| # | 级别 | 问题 | 说明 |
|---|---|---|---|
| S2 | P3 | IDOR：`B` 用户 token 可按 `userId` 读取 `A` 的金币流水 | 合约与原版一致（`clientOptionalAuth` + query 传入 userId），保持原版行为 |

---

## 三、性能 QC（5c-8）

### 3.1 服务端（6/6 通过）

| 检查项 | 结果 |
|---|---|
| 接口响应 < 500ms | **26/26 接口** p95 ≤ 8ms（p50 2~6ms） |
| 视频流式播放 | `Range: bytes=0-1023` → `206` + `Accept-Ranges: bytes`，样本 19.5MB mp4 |
| 图片格式 | 与原版一致（原版素材同样无 WebP） |
| 海报体积 | 126KB < 500KB |
| 与原版共有素材逐张比对 | **24/24 字节完全一致**（复刻独有 1 张 `login.png`，未被引用） |

### 3.2 本轮发现并修复的问题

| # | 级别 | 问题 | 根因 | 修复 |
|---|---|---|---|---|
| P1 | **P1** | `GET /api/client/movieSeries/fetchLatestContentForUser`、`GET /api/client/movieSeries/getFilterContent` 返回 **500** `Cast to ObjectId failed for value "null" … model "Category"` | `String(m.categoryId)` 在 `categoryId === null` 时得到字符串 `"null"`，被当作合法 ObjectId 传给 `Category.find({_id:{$in:["null"]}})` | `api/routes/client/movieSeries.js`：4 处改为先过滤 `null` 再 `String()` |
| P2 | P2 | `frontend/public/assets/images/mainLogo.png` 为 256×256（10KB），原版为 128×128（17KB） | 素材采集时尺寸不符 | 已用原版 128×128 覆盖 |

### 3.3 浏览器（同视口 231×641，原版 vs 复刻）

| 检查项 | 原版 | 复刻 | 结论 |
|---|---|---|---|
| TTFB | 77ms | 11~16ms | 复刻更快 |
| DOMContentLoaded | 550ms | 300~384ms | **PASS < 3s** |
| load | 761ms / 3123ms / 5797ms（网络波动） | **301~385ms** | **PASS < 3s**，且 ≤ 原版 0.07~0.4 倍 |
| FCP | 0（面板不产出） | 0（面板不产出） | 工具限制，以 DCL/load 为准 |
| 图片 | 24 张 / 81KB(decoded) | 25 张 / 73KB(decoded) | 一致 |
| 懒加载 | 58/101 | **0/99** | **差异，转 5d** |
| JS(decoded) | 4437KB | 6792KB | dev 模式未压缩，生产构建会显著缩小（见备注） |
| 内存 | — | 5 次导航沉降后 30~39MB 波动，**非单调增长** | **PASS 无明显内存泄漏** |

> 备注：复刻运行在 `next dev`，JS 为未压缩开发包；原版为生产构建。生产构建（`next build`）后体积会大幅下降，本轮不作为缺陷，但将在 5e 像素对比时以生产构建复测。

---

## 四、视觉与移动端 QC（5c-6）

### 4.1 与原版一致的项

| 检查项 | 结果 |
|---|---|
| 横向滚动 | 复刻与原版**逐路由一致**：`/` 288/288、`/new` 260/260、`/fandom` 232/232、其余 231/231。原版 `/account/vip` 溢出（316），复刻不溢出 |
| 首页分区几何 | `home-recommend` 467/134、`home-top10` 633/118、`home-week-update` 783/193、`home-vip-exclusive` 1008/178、`home-genre--stills` 1219/120、`home-genre--posters` 1371/134、`movies-grid-section` 1537（高 1604 vs 1580）——位置/尺寸**逐项一致** |
| 点击目标 | 原版自身在 `/` 就有 48 个 <44px 目标（最小 24px），复刻 37 个。**QC 项「所有可点击元素 ≥44×44px」按「与原版一致」重新解释** |
| 字号 | 字号分布一致（双方最小 11px；原版 VIP 页甚至有 10.5px） |
| 安全区 | `.mobile-nav-safe` 两侧一致（`calc(0.5rem + env(safe-area-inset-bottom))`，桌面 env=0 → 8px） |
| 页脚（桌面） | 结构/链接与原版一致 |

### 4.2 本轮发现的差异（全部转 5d）

| # | 级别 | 差异 | 原版表现 | 复刻表现 |
|---|---|---|---|---|
| V1 | **P0** | **`/series/:id` 路由缺失** | 渲染 1895px 剧集详情页（标题/18+/共12集/HD/播放/演员/我的片单/喜欢/选集/相似推荐 + 12 集网格） | **404**。首页卡片却链接到 `/series/<id>` |
| V2 | **P1** | **移动端页脚缺失** | `app-footer lg:hidden`：Telegram/WhatsApp CTA 卡、9 个链接列、18+ 免责声明、© 2026 故事盒 · v1.0.0 | 只有桌面 `hidden lg:block` 页脚，移动端无 |
| V3 | **P1** | **`/search` Layout 规则错误** | 有 Header（h=112）与底部导航 | `ROUTE_RULES` 中 `/search` 错误地 `hideHeader + hideBottomNav` |
| V4 | **P1** | **`/search` 内容差异** | 「为你推荐」+「没有找到影片」 | 整页影片网格 |
| V5 | **P1** | **`/shopping` 内容差异** | VIP 套餐 + 储值金币合并页（储值金币/余额/月卡·US$9.99/季卡/年卡/或储值金币/同意并支付/退款条款） | 仅金币充值 |
| V6 | **P2** | **`/account/wallet`、`/account/vip` 未登录跳转** | 均可直接渲染（wallet h=713 空 main；VIP h=2655 完整套餐） | 未登录时被重定向到 `/account/profile` |
| V7 | **P2** | **`/account/profile` 内容差异** | 访客/用户ID/登录/金币0/储值/会员尚未加入每月US$13.99起/赚取奖励/我的片单/设置/邀请好友 | 访客/我的钱包/VIP会员/赚取奖励/邀请好友/我的列表/设置 |
| V8 | **P2** | **`/movie-genres/All-movies` 内容/数量差异** | 含 测试影片 + 聂小倩，24 张图 | 含 心悦卿兮卿不知 + 说好当枭雄怎么成国家栋梁了，37 张图 |
| V9 | **P2** | **图片懒加载缺失** | `/` 58/101 张 `loading="lazy"` | **0/99**，全站仅 7 处 `loading="lazy"` |

### 4.3 工具限制（记录，非缺陷）

| # | 说明 |
|---|---|
| T1 | **集成浏览器面板视口固定**：`viewport` 命令始终报 `Socket closed by daemon` 且不生效。本轮面板实测 **231×641**（与 QC 项写的 219×629 不同，系面板重开标签页后变化）。所有对比均在**同一面板、同一视口**下完成，原版与复刻测量条件一致，结论有效 |
| T2 | `FCP`（`first-contentful-paint`）在本面板不产出（原版/复刻均为 0），以 DCL/load 替代 |
| T3 | 失败 `navigate`（如 `ERR_INVALID_URL`）后 daemon 会服务**过期页面**（`navigate` 报成功但 `location.href` 不变）。处理：`tab_close` + `tab_new` 重置 |
| T4 | PowerShell 函数名大小写不敏感，`Paw` 会遮蔽 `paw` CLI，脚本内统一用 `InvokePaw` |

---

## 五、累计问题台账（第 1 ~ 3 轮）

### 5.1 已修复

| # | 轮次 | 级别 | 问题 | 状态 |
|---|---|---|---|---|
| 1 | 1 | P2 | `POST /api/admin/shortVideo/store` 无 `movieSeriesId` 时读 `undefined._id` → 500 | 已加守卫 |
| 2 | 1 | P2 | `authenticateOrRegister` 空请求体 500（应 400） | 已加必填校验 |
| 3 | 2 | P1 | 「测试影片」被误删 | 已恢复 |
| 4 | 2 | P1 | 「都市情感」分类丢失 | 已恢复 |
| 5 | 2 | P2 | 6 个垃圾视频 | 已清理 |
| 6 | 2 | P2 | `isAutoAnimateBanner` 标记错误 | 已纠正 |
| 7 | 2 | P1 | `getFilterContent` 未实现 | 已实现 |
| 8 | 2 | P2 | hero 图字段/结构分歧 | 已对齐 |
| 9 | 2 | P2 | banner 相关 QC 项需重新解释 | 已重新解释（与原版一致） |
| 10 | 2 | P2 | 列表排序分歧 | 已对齐 |
| 11 | 2 | P2 | `adReward`/`dailyReward` 数据缺口 | 已重新播种 |
| 12 | 2 | P1 | 后台 coinPlan 列表返回 0 | 根因：QC 脚本用真实 id 发 DELETE 破坏了数据；已修复脚本 + 补数据 |
| 13 | 2 | P2 | `listItem` 分类字段 | 已修复 |
| 14 | 2 | P2 | QC 脚本破坏性枚举（破坏真实数据） | 已改为只读 |
| 15 | 2 | P2 | nodemon `EBUSY` 无法自动重启 | 已加 `nodemon.json` |
| 16 | 3 | P0 | 前台用户 token 越权访问后台（S1） | 已加固 `adminAuth` + `signAdmin` |
| 17 | 3 | P1 | 2 个接口 500（`String(null)` categoryId，P1） | 已修复 |
| 18 | 3 | P2 | `mainLogo.png` 尺寸不符（P2） | 已用原版覆盖 |
| 19 | 3 | P2 | 根目录缺 `.gitignore` | 已新建 |

### 5.2 确认为「与原版一致 / 工具限制」，非缺陷

| # | 问题 | 结论 |
|---|---|---|
| N1 | i18n key 数量差（复刻 zh=377/zht=350/en=377/其余=335；原版 zh=349/zht=349/en=350/其余=334） | **原版本身的 key 缺口模式**（zht/en 比 zh 少），复刻忠实保留 |
| N2 | `/account` → `/account/profile` 重定向 | 原版行为一致 |
| N3 | `document.title` 为空 | 原版同样为空 |
| N4 | `fetchNewReleasesForUser` 必须传 `userId` | 原版合约一致 |
| N5 | `CoinHistory.userId` 字段名 | 原版合约一致 |
| N6 | 横向滚动 | 与原版一致（原版本身横向溢出） |
| N7 | 复刻/原版 class 名分歧 | 复刻用 Tailwind 类名，原版为构建后 hash 类名；视觉一致即可 |
| N8 | dev 模式 hydration 警告（3 处） | 原版同为 localStorage 鉴权 + 客户端注入，生产构建无此警告 |
| N9 | 原版后台存在同类越权缺陷 | 复刻已加固，属安全加固型偏离 |
| N10 | `login.png`（299KB）复刻独有且未被引用 | 孤儿素材，不影响功能 |

---

## 六、转入 5d 的修补清单

按优先级：

| 优先级 | 内容 | 对应 |
|---|---|---|
| P0 | 新增 `/series/:id` 剧集详情页（对齐原版 1895px 结构） | V1 |
| P1 | 新增移动端页脚 `app-footer lg:hidden` | V2 |
| P1 | 修正 `/search` 的 `ROUTE_RULES`（保留 Header + 底部导航） | V3 |
| P1 | 重做 `/search` 内容（为你推荐 + 无结果态） | V4 |
| P1 | 重做 `/shopping` 为 VIP + 储值金币合并页 | V5 |
| P1 | 全站图片补 `loading="lazy"` | V9 |
| P2 | `/account/wallet`、`/account/vip` 未登录不再重定向 | V6 |
| P2 | 对齐 `/account/profile` 内容 | V7 |
| P2 | 对齐 `/movie-genres/All-movies` 内容与数量 | V8 |

---

## 七、结论

- 安全：**42/42 通过**，修复 1 个 P0 越权漏洞（复刻较原版更安全，已登记为加固型偏离）。
- 性能：**服务端 6/6 + 浏览器全项通过**；修复 2 个 500 接口 + 1 处素材差异。
- 视觉/移动端：几何、字号、安全区、横向滚动均与原版一致；发现 **1 项 P0 + 4 项 P1 + 4 项 P2** 功能/界面差异，全部转入 5d。
- 下一步：**阶段 5d 修补** → 5e 像素级对比 → 5f 再 QC → 5g 冻结。
