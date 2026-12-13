# V88 账号举报 / 归因真实浏览器验收接入 CI

任务：L88（P0 · 工程）。依赖 L53、L74、L81、L83、L92–L97、L86、L103、L87。

## 交付内容

- `tests/e2e/support-browser.spec.cjs`（新增，4 场景）：profile=`support`（api 18221 / admin 18222 / web 18223 + 显式 CORS）。
  1. H5 真机举报提交 → 隔离库落账（会话身份即提交人，`type=video`、理由、timeline[0]=submit）；
  2. 后台真机分派 → 结案 → HTTP 复核（assignee=管理员、timeline=[submit,assign,close]，带鉴权头请求证据）；
  3. 移动端 390×844 + RTL `ar-SA` 可复跑夹具（入口在视口内、无横向溢出、dir/lang 正确）；
  4. 真实身份归因（落地载荷仅 channel/eventId/type，落库归属本人）+ 沙箱支付订单本人关联（`Order.user` + `historyOfUser.uniqueId` 追溯）+ `/shopping` 与 `/account/vip` 客服 mailto 一致。
- `tests/e2e/harness.cjs`：新增 `support` profile；启动前新增 `assertBuildMarkerEnv`，核对 frontend/admin 构建标记内联的 `NEXT_PUBLIC_API_BASE` 等于当前隔离实例，避免复用其他端口构建导致「浏览器仍请求旧 API」。
- 守卫推广：`attribution-browser` / `attribution-lifecycle` / `email-links` / `rendition-playback` 的 `loadPlaywright` 在 `E2E_REQUIRE_BROWSER=1` 且缺失 Playwright 时直接抛错，不再静默 skip。
- `.github/workflows/verify.yml`：web job 增加稳定安装入口——`tests/e2e` 以 lockfile 固定 `playwright 1.66.0`（`npm ci`）、apt 安装 ffmpeg、`playwright install --with-deps chromium`；随后以 `E2E_REQUIRE_BROWSER=1` + `E2E_PLAYWRIGHT_PATH=<workspace>/tests/e2e/node_modules/playwright` 独立运行五个矩阵：L83/L96/L97 归因、L81/L95 邮件、L88 举报归因、L103 H5 音视频回退。backend job 自举套件改为输出 `api-selfboot.json` 并上传产物。
- `tests/e2e/package.json` + `package-lock.json`：锁定 Playwright 1.66.0。

## 验证（本地，均带退出码）

| 命令 | 结果 |
| --- | --- |
| RED：`node --test tests/e2e/support-browser.spec.cjs` | [V88-red.log](V88-red.log)：4 fail（boot('support') 缺 profile），EXIT=1 |
| `E2E_REQUIRE_BROWSER=1 … support-browser.spec.cjs` | [V88-support-green.log](V88-support-green.log)：4 pass / 0 fail，EXIT=0 |
| 归因身份/桶标记 | [V88-attribution-browser-green.log](V88-attribution-browser-green.log)：2 pass / 0 fail，EXIT=0 |
| 慢请求撤回 / 重新授权 | [V88-attribution-lifecycle-green.log](V88-attribution-lifecycle-green.log)：6 pass / 0 fail，EXIT=0 |
| 邮件链接/表单/响应头 | [V88-email-green.log](V88-email-green.log)：7 pass / 0 fail，EXIT=0 |
| H5 档位故障回退 | [V88-playback-green.log](V88-playback-green.log)：6 pass / 0 fail，EXIT=0（需 FFMPEG_BIN/FFPROBE_BIN；CI 由 apt 提供） |
| API 全量回归 | [V88-api-regression.log](V88-api-regression.log)：489 tests，407 pass / 0 fail / 82 skip（隔离库用例按 L74 由 selfboot 覆盖），EXIT=0 |
| 前端全量回归 | [V88-frontend-regression.log](V88-frontend-regression.log)：62 tests，57 pass / 0 fail / 5 skip，EXIT=0 |
| 既有 e2e 矩阵（operations+market） | [V88-e2e-regression.log](V88-e2e-regression.log)：12 tests，11 pass / 0 fail / 1 skip（agent-browser 可选件），EXIT=0 |

本地浏览器为 Chromium 1259（`PLAYWRIGHT_BROWSERS_PATH=D:\dev-tools\playwright-browsers`）；邮件矩阵另经 `E2E_CHROMIUM_EXECUTABLE` 指定完整 Chromium（本机缺 headless-shell 1259，CI 会同时安装两者）。

## 边界与未验证项（如实）

- **GitHub Actions 实际执行未在本机运行**：CI 接线为静态配置 + 本地同命令逐条 GREEN，真实 runner 结果待推送后由 workflow 证明。
- 产品无「工单」对象模型（全仓无 ticket/workOrder）：付费工单的「已受理/处理」以 reportId + 后台 timeline（L42/L87）作为同等可追踪证据；未接入外部客服。
- 邮件通过隔离 outbox 夹具验证链接、表单请求体与落地页安全响应头；未发送真实外部邮件。支付走 Stripe 测试 token 沙箱（`tok_test`），非生产扣款。
- 截图仅保存在本地 `.artifacts`，不落日志；证据 JSON 已脱敏（去除 bases/mongoUri）。
- 未提交、未推送、未部署。
