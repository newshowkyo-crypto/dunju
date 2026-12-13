# 童话短剧系统 L97 收口检查点

2026 年 12 月 12 日

**L97 已完成。** 归因启动与地区隐私选择同步收口：`consent.js` 以 ISO alpha-2 官方码表落地三档 `regionRule/defaultPurposes`，无法确认（含 `zz`、缺失）时分析用途保守关闭；`analytics.js` 新增同页授权即时恢复 `resumeAnalyticsAfterConsent`（会话单次启动 + 会话落地标记双去重），并修复面板保存与 `initAnalytics` 并发导致的重复 landing/retention（`trackSessionEvents` 串行化 + `inflightPosts`/`postGuarded` 同 ID 单飞）；存储不可持久化时采集侧失败关闭，隐私面板保存失败明确提示不假装成功。

## 独立复跑

| 项目 | 结果 |
| --- | --- |
| 归因 harness | 13/13（L83 4、L96 4、L97 5），EXIT=0 |
| 前端+配置全量 | 149 项：144 通过 / 0 失败 / 5 跳过，EXIT=0 |
| API 全量 | 459 项：383 通过 / 0 失败 / 76 跳过，EXIT=0 |
| e2e lifecycle（真机 Chromium） | 6/6（L96 3 + L97 3），EXIT=0 |
| e2e browser（L83 回归，真机） | 2/2，EXIT=0 |

关键验收：DE 冷启动未授权请求 0、库内增量 0；同页面板只开启分析并保存后同页恰好发出 1 条 landing 且落库，reload 不重复本会话 landing；`region=zz` 新会话零请求零增量且不写标记；撤回后同页重新授权仅新增 1 条新 landing（新 eventId），旧队列无残留复活。凭证页（含 `/zh-CN/reset-password`）始终零归因。

证据 [V97-attribution-consent-sync](evidence/V97-attribution-consent-sync.md)；日志 `V97-frontend-full.log`、`V97-api-full.log`、`V97-e2e-lifecycle.log`、`V97-e2e-browser.log`；新增 runbook `docs/runbooks/attribution-consent-lifecycle.md`。

边界：存储受限的真机场景会连带影响站点其它存储读写，未在浏览器复现，改由 harness `brokenStorage` 用例与静态契约覆盖；`KNOWN_REGIONS`/opt-in 清单仍需负责人按首发市场与官方来源复核（与 L78 服务端政策口径联动）。

全量 107 项：66 完成、39 待办、2 受阻。校验器下一项 **L95**。本轮未提交、未推送、未部署。
