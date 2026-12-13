# 归因与同意生命周期手册（L83/L96/L97）

适用范围：H5 前端 `frontend/lib/consent.js`、`frontend/lib/analytics.js`、`frontend/components/ConsentSettings.js`，以及服务端 `/api/client/attribution/event` 落库口径。目标是「默认按地区保守、同页授权即时生效、撤回即清零、不可保存或无法确认时失败关闭」。

## 一、地区分档（唯一口径）

地区来源优先级：URL `?region=` / `?market=` → `sessionStorage` 缓存（`LumeDrama_region_v1`）→ 缺失。`resolveRegionFromWindow()` 只做解析与缓存，不推导版权地区；界面语言（locale）不得用作分析用途适用地区。

| 分档 | 判定 | 无记录时分析用途 |
| --- | --- | --- |
| opt-in | `OPT_IN_ANALYTICS_REGIONS`（EU/EEA + UK/CH，共 31 个 ISO alpha-2） | 默认关 |
| default | 在 `KNOWN_REGIONS`（ISO 3166-1 alpha-2 官方码表，约 249 个） | 默认开 |
| unknown | 缺失、空串、非法或不在码表（如 `zz`） | 默认关 |

实现：`regionRule()` / `defaultPurposes()`（consent.js）。`KNOWN_REGIONS` 只允许官方 ISO 3166-1 alpha-2 码；调整清单需重新核对官方来源，找不到原文记 unverified，不得猜测。首发市场的政策口径由 L78 在服务端 `api/services/market-region.js` 复核。

## 二、同意记录与保存

- 版本化记录键 `LumeDrama_consent_v1`，含 `version=CONSENT_VERSION`、`purposes{necessary,analytics,ads}`、`policyVersion`、`updatedAt` 与最小事件（仅 type/version/purposes/ts/source）。
- 旧布尔键 `LumeDrama_adConsent=granted` 只迁移「广告」，分析保持关闭。
- 损坏或版本不符的记录按无记录处理（fail-closed），绝不沿用旧用途。
- **存储不可用**（读取即抛错、写入失败、配额满）：`setConsentPurposes/withdrawConsent` 返回 `null`，面板提示 `privacy.saveFailed`，不更新界面、不关闭面板、不提示已保存；采集侧 `canPersistState()` 探测失败整体不发事件。

## 三、采集生命周期

1. **启动**：`_app.js` 调 `initAnalytics()`（异步）。凭证页（`/verify-email`、`/reset-password`，含语言前缀路径）直接返回，零归因、零补发。
2. **未授权**：清理队列/渠道/落地/留存标记，不发任何非必要请求。
3. **同页授权**：面板保存 → `setConsentChangeHandler` → `resumeAnalyticsAfterConsent()`：同一页面会话内立即发送本会话 landing（无需刷新）；每会话一次，由 `sessionStarted` + `sessionStorage` 落地标记双重去重。
4. **撤回**：立即清空全部账号桶队列、渠道、`LumeDrama_landing_reported_v1`、`LumeDrama_seen_before_v1`；`revokeFlush()` 自增代数并 abort 在途请求，迟到响应一律丢弃。
5. **重新授权**：只发送新事件（新 eventId），旧队列与旧标记已被撤回清除，不得复活。
6. **跨标签页**：任一标签页写同意键或队列键触发本标签页 `storage` 事件，同样作废旧补发并清空本地状态。
7. **账号桶隔离**：队列按 `userId` 分桶（游客 `guest`），切换身份后旧桶条目保留但不发送，切回后补发；响应期间身份切换不得把结果写进新桶。
8. **失败分类**：429/5xx/网络错误留队重试（最多 5 次、TTL 7 天），其余 4xx/非法载荷直接丢弃；同一 `eventId` 只有一个在途请求，服务端按该 ID 幂等。

## 四、常用复跑命令

```bash
# 单元（harness 经 loader 实跑 ESM）
cd frontend && node --experimental-loader ./test/_l83_loader.mjs --test ./test/attribution-consent.harness.mjs
node --test tests/config/consent.test.cjs frontend/test/attribution-consent.test.cjs

# 真机（隔离 profile=attribution：18194/18195/18196）
$env:E2E_PLAYWRIGHT_PATH='E:\童话短剧系统\tests\e2e\_tmp_pw\node_modules\playwright'
$env:E2E_CHROMIUM_EXECUTABLE='D:\dev-tools\playwright-browsers\chromium-1259\chrome-win64\chrome.exe'
node --test --test-concurrency=1 tests/e2e/attribution-lifecycle.spec.cjs
node --test --test-concurrency=1 tests/e2e/attribution-browser.spec.cjs
```

多个 e2e spec 共用回环端口时必须 `--test-concurrency=1`。Playwright 依赖不污染主工程：CI 由 `tests/e2e/package.json` lockfile 固定 1.66.0（L88），本地可用 `tests/e2e/_tmp_pw`；headless-shell 不可用时改用本机 Chromium 可执行文件（`E2E_CHROMIUM_EXECUTABLE`）。发布 CI 设 `E2E_REQUIRE_BROWSER=1`，缺失即失败而非跳过。

## 五、排障对照

| 现象 | 先查 |
| --- | --- |
| 未授权却有请求 | 地区是否被 `sessionStorage` 缓存成一般地区；记录是否损坏被迁移 |
| 同页授权无请求 | `isCredentialPath()` 是否误判；`sessionStarted` 是否已被置位；存储探测是否失败 |
| 重复 landing | `sessionStorage` 的 `LumeDrama_landing_reported_v1` 是否存在；`inflightPosts` 是否命中 |
| 撤回后仍有请求 | `clearAnalyticsState()` 是否清队列；`revokeFlush()` 代数是否递增；storage 事件是否触发 |
| 面板显示已保存但无记录 | `setConsentPurposes` 返回 null 时是否走了 `saveFailed` 分支 |
