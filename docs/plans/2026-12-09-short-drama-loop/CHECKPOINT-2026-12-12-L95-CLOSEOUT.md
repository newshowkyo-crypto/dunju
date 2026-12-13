# 童话短剧系统 L95 收口检查点

2026 年 12 月 12 日

**L95 已完成。** 邮件凭证页在 HTTP 与日志层收口：`frontend/lib/locale.js` 收敛出唯一凭证识别口径（`CREDENTIAL_PATHNAMES`、覆盖标准 BCP47 标签与旧别名 `zht` 前缀的 `isCredentialPathname`、`getCredentialHeaderSources()`、三项安全头常量），`frontend/next.config.js` 对 H5 全部凭证来源输出 `no-store, max-age=0`/`no-referrer`/`noindex, nofollow`，`admin/next.config.js` 仅保护 `/reset-password`；归因停用改用同一 `locale.isCredentialPathname` 口径，删除 `analytics.js` 本地重复清单；日志侧统一脱敏 token/password/authorization/cookie，错误中间件不透传 query/body。

## 独立复跑

| 项目 | 结果 |
| --- | --- |
| 配置契约（新建 email-page-headers） | 5/5，EXIT=0 |
| 前端+配置全量 | 154 项：149 通过 / 0 失败 / 5 跳过，EXIT=0 |
| API 全量 | 459 项：383 通过 / 0 失败 / 76 跳过，EXIT=0 |
| e2e email-links（真机 Chromium，email profile 重建两端构建） | 7/7（含 L95 两例），EXIT=0 |

关键验收：H5 默认/地区语言/`zht`/后台/`X-Forwarded-*` 代理入口真实 HTTP 响应均带三项安全头且不回显 token；Playwright 先以 `/?region=us` 证明归因链路有效，再依次打开 `/verify-email`、`/de-DE/reset-password`、`/zh-Hant/verify-email`、`/zht/reset-password` 断言零归因请求；近似路径不误伤；归因与安全头共口径由契约锁定。

证据 [V95-credential-pages-http-logs](evidence/V95-credential-pages-http-logs.md)；日志 `V95-frontend-full.log`、`V95-api-full.log`、`V95-e2e-email.log`。

边界：代理行为以请求头模拟，真实反代/CDN 缓存改写留待 L76；后台登录后页面 `/changePassword` 不在凭证清单内；自动归档审计归 L76/L88。

全量 107 项：67 完成、38 待办、2 受阻。校验器下一项 **L98**。本轮未提交、未推送、未部署。
