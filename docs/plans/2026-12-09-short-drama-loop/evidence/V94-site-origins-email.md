# V94 站点源与邮件链接验收

日期：2026-12-12。环境：Windows、Node v24.18.0、回环 MongoDB、隔离库 `lumedrama_*__<runtoken>`、合成账号与一次性令牌；浏览器使用本机已缓存 Chromium（`chromium-1259/chrome-win64/chrome.exe`，headless）。

## 变更

- 新增 `api/lib/site-urls.js`：`normalizeOrigin/readOrigins/validateDeploymentOrigins/isPublicDeployment/requiresPublicMailOrigins/mailOrigin/assertLinkAudience`；仅接受 http(s) origin，公开部署（`NODE_ENV=production` 或 `APP_DEPLOYMENT∈{public,public-staging}`）强制 HTTPS 公网，正式发信（配置 `SMTP_URL` 或公开部署）拒绝 HTTP。
- `api/config/env.js`：启动校验接入 `validateDeploymentOrigins`，`loadEnv()` 暴露 `FRONTEND_URL/ADMIN_URL`。
- `api/lib/mailer.js`：`sendEmail` 在落库前执行 `assertLinkAudience(link, audience||'client')`，跨域/缺失即抛错且无 outbox。
- `api/routes/client/user.js`、`api/routes/admin.js`：验证/找回链接改用 `mailOrigin('client'|'admin')`，删除对内联 `127.0.0.1` 回退。
- `admin/pages/forgotPassword.js`：邮箱正则放宽为 `[A-Za-z]{2,}`，支持长 TLD。
- `tests/e2e/harness.cjs`：`ensureBuilds(profileEnv)` 按构建指纹重建 frontend/admin，解决 `NEXT_PUBLIC_API_BASE/CLIENT_KEY/ADMIN_KEY` 仅在 `next build` 内联导致真机请求默认 81 的问题；api 进程显式注入 `FRONTEND_URL/ADMIN_URL`。
- `deploy/compose.yaml`、`api/.env.example`、`deploy/.env.staging.example`、`deploy/README.md`：补充两个站点源的必填与说明。
- 新增 `api/test/email-origin-config.test.js`；`tests/e2e/email-links.spec.cjs` 改为从 outbox 提取完整 URL 并由浏览器直接打开 H5 verify/H5 reset/admin reset，增加三种 URL 归属与长 TLD 后台请求体用例。
- 相关既有回归（account-verification、email-link-flows、email-recovery-policy、email-concurrency-lifecycle、mail-isolation、admin-bootstrap、deployment-topology）补齐显式站点源后保持原断言。

## 复跑命令与退出码

```powershell
node --test api/test/email-origin-config.test.js api/test/env.test.js   # 16/16，EXIT=0
node --test --test-concurrency=1 "api/test/*.test.js"                    # 459 项：383 通过 / 0 失败 / 76 跳过，EXIT=0
$env:E2E_PLAYWRIGHT_PATH='E:\童话短剧系统\tests\e2e\_tmp_pw\node_modules\playwright'
$env:E2E_CHROMIUM_EXECUTABLE='D:\dev-tools\playwright-browsers\chromium-1259\chrome-win64\chrome.exe'
node --test --test-concurrency=1 tests/e2e/email-links.spec.cjs          # 5/5（含真机三流程），EXIT=0
```

日志：`evidence/V94-api-full.log`、`evidence/V94-e2e-email.log`、`evidence/V94-frontend-build.log`、`evidence/V94-pw-chromium.log`。

## 结论

- 三个邮件 URL（H5 verify、H5 reset、admin reset）均出自配置的 `FRONTEND_URL/ADMIN_URL`，路径与携带令牌正确；长 TLD（`.technology`）后台邮箱经真实请求体成功签发。
- 生产/公开预发布缺站点源或误用 HTTP/私网时启动失败关闭；`SMTP_URL` 存在时 HTTP 站点源拒绝投递。
- 浏览器直接从三种邮件完整地址进入并完成确认/重置，未重拼地址、未记录凭证（测试仅保留脱敏截图）。
- Playwright 包安装在 `tests/e2e/_tmp_pw`（未污染主工程依赖）；headless-shell 下载超时，改用本机完整 Chromium 完成验收。未提交、未推送、未部署。
