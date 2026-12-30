# CI 回归命令与跳过说明（L74）

适用范围：本仓库的本地复跑与 `.github/workflows/verify.yml`。目标是「干净环境可复跑、关键用例实际执行、错误退出非零、允许跳过必须列明原因与替代证据」。

## 一、默认命令（保持不变，可复跑）

```bash
# API 全量（并发；自举套件按设计记 skip）
cd api && npm test

# API 全量（串行，输出按文件分组，便于定位）
cd api && node --test --test-concurrency=1 "test/*.test.js"
```

基线（本机 Windows + 本地 mongod）：`356 tests / 286 pass / 0 fail / 70 skipped`，EXIT=0（V74-api-default.log、V74-serial.log）。

## 二、统一自举套件矩阵（新增，L74）

```bash
cd api && npm run test:selfboot
# 等价：node scripts/selfboot-tests.cjs
# 过滤：node scripts/selfboot-tests.cjs --only payment
# 汇总：node scripts/selfboot-tests.cjs --json out.json
```

`api/scripts/selfboot-tests.cjs` 串行执行下列 13 个 `*_SELF_BOOT` 套件，逐个注入开关与固定端口。每次启动都分配独立的 `TEST_RUN_ID`，完整标识在测试库守卫保留的前 20 个字符内。每套须正常退出、实际执行至少一个测试、全部通过且无跳过。统计缺失、跳过或未全部通过时，运行器退出 1。`api/test/selfboot-matrix.test.js` 校验开关覆盖、端口唯一性、文件、运行标识和汇总判定。

| 套件 | 开关 | 端口 |
| --- | --- | --- |
| reward-policy | REWARD_POLICY_SELF_BOOT | 18119 |
| ad-policy | AD_POLICY_SELF_BOOT | 18120 |
| playback-policy | PLAYBACK_POLICY_SELF_BOOT | 18121 |
| media-stream | MEDIA_STREAM_SELF_BOOT | 18123 |
| market-display | MARKET_DISPLAY_SELF_BOOT | 18124 |
| payment-intent | MARKET_PAYMENT_SELF_BOOT | 18125–18127 |
| payment-fulfillment | MARKET_FULFILL_SELF_BOOT | 18128 |
| payment-reconcile | MARKET_RECONCILE_SELF_BOOT | 18129 |
| gateway-refunds | MARKET_REFUND_SELF_BOOT | 18130 |
| payment-providers | PAYMENT_PROVIDERS_SELF_BOOT | 18131 |
| vip-term | VIP_TERM_SELF_BOOT | 18132 |
| market-checkout | MARKET_CHECKOUT_SELF_BOOT | 18169 |
| market-admin | MARKET_ADMIN_SELF_BOOT | 18170 |

每套通过 `api/test/helpers/selfboot-api.js` 启动仅监听 `127.0.0.1` 的测试 API。子进程通过 IPC 确认实际监听地址和端口后才发健康检查。端口已用时测试会失败，不能借用已有服务。三套策略测试按各自的端口配置访问本次子进程，忽略 `API_TEST_BASE`。支付仅使用 sandbox 或 stub。收尾等待子进程退出，再通过 `dropGuarded` 清理本次隔离库。主服务原有监听默认值保持不变。

V74 历史结果为 13/13 套件通过，合计 `102 tests / 102 pass / 0 fail / 0 skipped`，EXIT=0（`evidence/V74-selfboot.log` + `V74-selfboot.json`）。当时默认全量中有 69 个关键支付、退款、媒体、策略用例因未开自举而跳过。当前用例数以本次 `--json` 汇总为准。

说明：gateway-refunds 与 vip-term 历史默认端口同为 18130，L74 为两者增加 env 覆盖（`L70_API_PORT`/`L28_API_PORT`），vip-term 默认改为 18132，消除并发撞端口风险。

## 三、语言与浏览器视口场景

```bash
# 从仓库根目录运行 H5 全部测试，包含语言路由 SSR、播放断点、结算文案及跨端契约
# 需 frontend 已完成构建。语言路由自举仅监听 127.0.0.1，默认端口 18250。
(cd frontend && FRONTEND_LOCALE_SELF_BOOT=1 node --test --test-concurrency=1 "test/*.test.cjs")

# 端到端矩阵（admin+frontend 已 build，mongo 可用）
node --test --test-concurrency=1 tests/e2e/operations.spec.cjs tests/e2e/market.spec.cjs
# 本次：12 tests / 11 pass / 0 fail / 1 skip，EXIT=0（V74-e2e.log）
```

浏览器视口用例（market.spec.cjs「移动端与 RTL 页面外壳」）在未提供 `E2E_BROWSER_CLI`（agent-browser）时跳过，原因逐字记录为：「未提供 agent-browser CLI，跳过真机视口检查（服务端 lang/dir 合约仍由 operations 矩阵覆盖）」。替代证据：operations 矩阵的 SSR `lang/dir` 与路由合约、locale 集成用例、历史 V35 真机抽检（`evidence/V35-viewport/`）。CI 不安装 agent-browser，故该单条 skip 属允许项并长期保留；若引入无头浏览器，可设置 `E2E_BROWSER_CLI` 打开真机校验。

## 四、默认全量的 70 个 skipped 逐条归属

| 来源 | 数量 | 原因 | 替代证据 |
| --- | --- | --- | --- |
| 13 个自举套件 | 69 | 需 `*_SELF_BOOT=1` 与隔离库/服务 | `npm run test:selfboot`：102/102 实跑通过（V74-selfboot.*） |
| test-db-guard 集成用例 | 1 | 需 `L75_GUARD_INTEGRATION=1`（真实建/删隔离库） | `L75_GUARD_INTEGRATION=1 node --test api/test/test-db-guard.test.js`：10/10（V75-guard-integration.log） |

即：默认全量不存在「无原因 skip」；开启对应开关后关键用例全部实际执行。

## 五、浏览器真机矩阵（L88，发布 CI 强制实跑）

安装入口（web job）：`cd tests/e2e && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci`（lockfile 固定 `playwright 1.66.0`）→ apt `ffmpeg` → `./node_modules/.bin/playwright install --with-deps chromium`。五个矩阵以 `E2E_REQUIRE_BROWSER=1` + `E2E_PLAYWRIGHT_PATH=<workspace>/tests/e2e/node_modules/playwright` 串行执行：attribution-browser（真实身份 A/B/游客）、attribution-lifecycle（慢请求撤回/重新授权）、email-links（链接/表单/响应头）、support-browser（H5 举报落库、后台分派结案、移动/RTL、归因+沙箱订单关联）、rendition-playback（H5 档位故障回退）。缺失浏览器时这些 spec 直接抛错，不再静默 skip；证据与截图由既有 artifact 步骤上传，截图不落日志。`harness.cjs` 启动前断言构建标记内联的 `NEXT_PUBLIC_API_BASE` 等于当前隔离实例。

本地等价命令（Windows）：

```bash
$env:E2E_REQUIRE_BROWSER='1'; $env:E2E_PLAYWRIGHT_PATH="$PWD/tests/e2e/_tmp_pw/node_modules/playwright"
$env:PLAYWRIGHT_BROWSERS_PATH='D:\dev-tools\playwright-browsers'
node --test --test-concurrency=1 tests/e2e/support-browser.spec.cjs
```

本机若缺 `chromium_headless_shell-<rev>`，可设 `E2E_CHROMIUM_EXECUTABLE` 指向完整 Chromium（如 `chromium-<rev>\chrome-win64\chrome.exe`）；转码场景另需 `FFMPEG_BIN`/`FFPROBE_BIN`。

## 六、CI 映射（verify.yml）

- backend：mongo:7.0 service → `npm test` → `npm run test:selfboot -- --json api-selfboot.json`（产物上传为 `api-selfboot`）。
- web 在三个应用安装完依赖后，从仓库根目录运行 `node --test --test-concurrency=1 "tests/config/*.test.cjs"`，检查配置与部署契约。随后执行语言检查、lint/build、页面冒烟、H5 全部测试（`FRONTEND_LOCALE_SELF_BOOT=1`）、e2e operations+market（视口单条按原因 skip）和第五节的浏览器矩阵。
- 任一 job 失败，release-gate 禁止发布。

## 七、数据库生命周期与命名约束

- 所有测试库经 `api/test/helpers/test-db.js` 追加运行后缀（`TEST_RUN_ID` 或 `p<pid>t<时间>`）；`TEST_RUN_ID` 会被截断到 20 字符，保证库名 ≤ MongoDB 63 上限（超限直接拒绝并抛错）。
- 每次运行独有库名；连接前校验、连接后核对身份、清理前再校验；非法目标（生产/预发布/非回环/缺后缀）拒绝且不触发 dropDatabase。
- 自举运行器为每个套件设置独立 `TEST_RUN_ID`，父子进程共享同一变量即指向同一个一次性隔离库。
