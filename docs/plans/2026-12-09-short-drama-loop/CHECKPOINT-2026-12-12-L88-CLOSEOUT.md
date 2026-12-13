# CHECKPOINT 2026-12-12 L88 收口

- 任务：L88 把账号举报和归因的真实浏览器验收接入 CI（P0 · 工程，依赖 L53、L74、L81、L83、L92–L97、L86、L103、L87）。
- 状态：done。证据 [V88](evidence/V88-ci-browser-matrix.md)。

## 结果摘要

- `tests/e2e/support-browser.spec.cjs`（新增，profile `support` = api 18221 / admin 18222 / web 18223）：H5 真机举报提交按会话身份落隔离库；后台真机分派→结案→HTTP 复核（timeline submit/assign/close、带鉴权头请求证据）；390×844 + ar-SA RTL 夹具；真实身份归因载荷白名单 + 沙箱订单本人关联（Order.user/historyOfUser.uniqueId）+ 两页客服 mailto 一致。
- `tests/e2e/harness.cjs`：新增 support profile 与 `assertBuildMarkerEnv` 启动前断言（构建内联 `NEXT_PUBLIC_API_BASE` 必须等于当前隔离实例）。
- 四个既有浏览器 spec 的 `loadPlaywright` 增加 `E2E_REQUIRE_BROWSER=1` 缺失即抛错守卫。
- `.github/workflows/verify.yml`：web job 固定 Playwright 1.66.0（`tests/e2e` lockfile）+ apt ffmpeg + `playwright install --with-deps chromium`，随后以 `E2E_REQUIRE_BROWSER=1` 独立运行五个矩阵（L83/L96/L97 归因、L81/L95 邮件、L88、L103 H5 音视频）；backend selfboot 输出 `api-selfboot.json` 并上传。
- `tests/e2e/package.json` + lockfile：锁定 playwright 1.66.0。

## 验证

| 命令 | 结果 |
| --- | --- |
| RED：`node --test tests/e2e/support-browser.spec.cjs` | [V88-red.log](evidence/V88-red.log)：4 fail（缺 support profile），EXIT=1 |
| 五矩阵（`E2E_REQUIRE_BROWSER=1`，逐条） | [support](evidence/V88-support-green.log) 4/4、[归因身份](evidence/V88-attribution-browser-green.log) 2/2、[撤回生命周期](evidence/V88-attribution-lifecycle-green.log) 6/6、[邮件](evidence/V88-email-green.log) 7/7、[H5 回退](evidence/V88-playback-green.log) 6/6，均 EXIT=0 |
| API 全量 | [V88-api-regression.log](evidence/V88-api-regression.log)：489 tests，407 pass / 0 fail / 82 skip（自举用例按 L74 另跑），EXIT=0 |
| 前端全量 | [V88-frontend-regression.log](evidence/V88-frontend-regression.log)：62 tests，57 pass / 0 fail / 5 skip，EXIT=0 |
| operations+market e2e | [V88-e2e-regression.log](evidence/V88-e2e-regression.log)：12 tests，11 pass / 0 fail / 1 skip（agent-browser 可选件），EXIT=0 |

复跑要点：改前端源码后先删除 `frontend/.lumedrama_e2e_build.json`；本机缺 headless-shell 时用 `E2E_CHROMIUM_EXECUTABLE`；转码场景需 `FFMPEG_BIN`/`FFPROBE_BIN`。

## 边界

GitHub Actions 实际执行未在本机运行（CI 接线 + 本地同命令逐条 GREEN，runner 结果待 workflow 证明）。产品无「工单」对象模型，受理/处理证据取 reportId + 后台 timeline（L42/L87），未接外部客服；邮件走隔离 outbox、支付走 Stripe 测试 token 沙箱。未提交、推送、部署。

台账已同步：`progress.json` L88=done、`tasks.json` 引用新增矩阵文件、`ALL-TASKS.md`、`CONTINUE.md`、runbook `ci-regression.md` 与 `attribution-consent-lifecycle.md`。
