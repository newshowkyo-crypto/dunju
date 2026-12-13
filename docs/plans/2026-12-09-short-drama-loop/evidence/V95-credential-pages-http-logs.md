# V95 在 HTTP 与日志层保护邮件凭证页验收

日期：2026-12-12。环境：Windows 10、Node v24.18.0、仓库 `E:\童话短剧系统`；回环 MongoDB 隔离库（`lumedrama_e2e_demo_l81_email__<token>`，测试后清理）；合成账号与游客；Playwright 位于 `tests/e2e/_tmp_pw`，复用本机 Chromium（`chromium-1259/chrome-win64/chrome.exe`）。未使用真实供应商账号或外部服务；未提交、推送、部署。

## 变更

- `frontend/lib/locale.js`：新增凭证页唯一识别口径——`CREDENTIAL_PATHNAMES`（`/verify-email`、`/reset-password`）、`LOCALE_PATH_PREFIX_RE`（默认语言 + 标准 BCP47 标签 + 旧别名 `zht` 等三位主语言前缀）、`normalizeCredentialPathname`/`isCredentialPathname`、`getCredentialHeaderSources()` 与 `CREDENTIAL_SECURITY_HEADERS`（`Cache-Control: no-store, max-age=0`、`Referrer-Policy: no-referrer`、`X-Robots-Tag: noindex, nofollow`），经 `module.exports` 导出。
- `frontend/next.config.js`：`headers()` 按 `getCredentialHeaderSources()`（含 `/:locale(...)` 来源）输出三项安全头，仅命中凭证路径。
- `admin/next.config.js`：`headers()` 复用同一 `CREDENTIAL_PATHNAMES`/`CREDENTIAL_SECURITY_HEADERS`，但只保护 `/reset-password`（后台另有 `/changePassword` 属登录后页面，不在此列）。
- `frontend/lib/analytics.js`：凭证页识别改为 `locale.isCredentialPathname(window.location.pathname)`，删除本地 `LOCALE_PATH_RE`/`CREDENTIAL_PATHS` 重复清单；归因停用与安全头自此共用唯一口径。
- `tests/config/email-page-headers.test.cjs`（新建）：5 个契约用例——路径识别（默认语言、标准标签、旧别名、近似路径不误伤）、H5 headers 覆盖全部来源×3 头且仅限凭证页、后台 headers 只含 `/reset-password`、归因与安全头共用口径、日志脱敏（`token/password/authorization/cookie` 形态一律 `[REDACTED]`，errors 中间件不含 `req.query`/`req.body`，路由日志字段不含 token）。
- `tests/e2e/email-links.spec.cjs`：新增 2 个真机用例——纯 HTTP 响应头矩阵（H5 默认/地区语言/旧别名 `zht`/后台/带 `X-Forwarded-*` 代理入口，断言三项安全头且不回显 token）；Playwright 归因隔离（先以 `/?region=us` 产生归因请求证明链路有效，再依次打开 `/verify-email`、`/de-DE/reset-password`、`/zh-Hant/verify-email`、`/zht/reset-password` 断言零归因请求）。
- `frontend/test/attribution-contract.test.cjs`：原 L83 凭证路径静态用例升级为「L83/L95 共用唯一口径」，断言清单集中于 `locale.js`、`analytics.js` 不再维护独立清单。

## 复跑命令与退出码

```powershell
cd E:\童话短剧系统
node --test "frontend/test/*.test.cjs" "tests/config/*.test.cjs"                     # 154：149 pass / 0 fail / 5 skip，EXIT=0
node --test --test-concurrency=1 "api/test/*.test.js"                                 # 459：383 pass / 0 fail / 76 skip，EXIT=0
$env:E2E_PLAYWRIGHT_PATH='E:\童话短剧系统\tests\e2e\_tmp_pw\node_modules\playwright'
$env:E2E_CHROMIUM_EXECUTABLE='D:\dev-tools\playwright-browsers\chromium-1259\chrome-win64\chrome.exe'
node --test --test-concurrency=1 tests/e2e/email-links.spec.cjs                     # 7/7（含 L95 两例），EXIT=0
```

日志：`V95-frontend-full.log`、`V95-api-full.log`、`V95-e2e-email.log`（email profile 启动时按 env 指纹重建了 H5 与后台生产构建）。

## 结论

- 真实 HTTP 响应满足验收：`/verify-email`、`/reset-password` 及其地区语言/旧别名变体在 H5 均返回 `no-store, max-age=0`、`no-referrer`、`noindex, nofollow`；后台 `/reset-password` 一致；带 `X-Forwarded-Host/Proto` 的代理入口同源生效。
- 令牌不回显：L81 既有真机用例继续通过（验证/重置页 HTML 与跳转不回显 token），本任务未改变该行为。
- 归因隔离：各语言/旧别名凭证页真机零归因请求；同会话随后打开正常页 `/?region=us` 仍产生归因请求——证明停用是凭证页专属，L83 正常归因行为不受影响。
- 日志：查询串 `token`、`password`、`authorization`、`cookie` 形态在统一 logger 下被脱敏；错误中间件不透传 `req.query`/`req.body`，路由日志字段不含 token。

## 边界与未覆盖

- 代理场景以请求头模拟（`X-Forwarded-*`），真实反代/CDN 的缓存与响应头改写行为留待 L76 实地验收。
- 后台 `/changePassword`（登录后页面）不在凭证页清单内；如后续要求同等保护，需负责人确认口径后再扩展清单。
- 「仅归档经过检查的测试证据」依赖 CI 归档规则，本任务落地了日志脱敏契约，自动归档审计归入 L76/L88 相关任务。
