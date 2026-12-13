# 童话短剧系统 L94 收口检查点

2026 年 12 月 12 日

**L94 已完成。** 邮件链接站点源集中到 `api/lib/site-urls.js`：H5 验证/找回使用 `FRONTEND_URL`，后台找回使用 `ADMIN_URL`；`sendEmail` 落库前 `assertLinkAudience`，跨域或缺失抛错且零 outbox；生产、`public`、`public-staging` 启动强制两个 HTTPS 公网地址，已配置 `SMTP_URL` 时同样拒绝 HTTP；本地隔离测试允许回环 HTTP。

## 独立复跑

| 项目 | 结果 |
| --- | --- |
| 站点源/环境单测 | 16/16，退出 0 |
| API 全量 | 459 项：383 通过 / 0 失败 / 76 跳过，退出 0 |
| e2e email（真机 Chromium） | 5/5，含 H5 verify、H5 reset、admin reset 完整 URL 点击流，退出 0 |

关键修复：`tests/e2e/harness.cjs` 原先只检查 `.next/BUILD_ID`，而 `NEXT_PUBLIC_API_BASE/CLIENT_KEY/ADMIN_KEY` 仅在 `next build` 内联，导致 production 浏览器请求默认 `127.0.0.1:81`。现按 profile 构建指纹自动重建，真机三流程走通。Playwright 临时安装在 `tests/e2e/_tmp_pw`，headless-shell 下载超时后复用本机 `chromium-1259` 完成验收；未污染主工程依赖。

证据 [V94-site-origins-email](evidence/V94-site-origins-email.md)；日志 `V94-api-full.log`、`V94-e2e-email.log`。全量 107 项：64 完成、41 待办、2 受阻。校验器下一项 **L96**。本轮未提交、未推送、未部署。
