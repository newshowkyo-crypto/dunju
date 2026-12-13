# V97 同步归因启动与地区隐私选择验收

日期：2026-12-12。环境：Windows 10、Node v24.18.0、仓库 `E:\童话短剧系统`；回环 MongoDB 隔离库（`lumedrama_*__<runtoken>`、`lumedrama_e2e_demo_l83_attribution__<token>`，测试后清理）；合成账号与游客；Playwright 位于 `tests/e2e/_tmp_pw`，复用本机 Chromium（`chromium-1259/chrome-win64/chrome.exe`）。未使用真实供应商账号或外部服务；未提交、推送、部署。

## 变更

- `frontend/lib/consent.js`：新增 `KNOWN_REGIONS`（ISO 3166-1 alpha-2 官方码表）与三档 `regionRule()`（opt-in / default / unknown）；`defaultPurposes()` 仅在可确认的一般地区默认开启分析；缺失、非法或不可确认（如 `zz`）一律保守关闭。
- `frontend/lib/analytics.js`：
  - `resumeAnalyticsAfterConsent()`（同页首次授权即时恢复采集，无需刷新），`sessionStarted` + `sessionStorage` 落地标记双重去重；重新授权只发新事件，旧队列/旧标记已在撤回时清除，不复活。
  - `initAnalytics()` 改为 async 并复用 `sessionStarted`，消除「面板保存触发 resume 后又 init 二次启动」导致的重复 landing/retention。
  - `trackSessionEvents()` 串行 `await`，且新增 `inflightPosts`/`postGuarded()`：同一 `eventId` 只允许一个在途请求，补发循环跳过在途条目，杜绝会话事件与 flush 并发重复发送。
  - `canPersistState()` 存储探测：偏好/队列不可持久化（隐私模式、存储禁用、写入失败）时采集侧整体失败关闭。
  - 凭证页（含语言前缀路径）继续零归因、零补发。
- `frontend/components/ConsentSettings.js`：初值与保存/撤回的地区改用市场地区 `resolveRegionFromWindow()`（不再由界面语言推导）；`setConsentPurposes/withdrawConsent` 返回 null 时提示 `privacy.saveFailed`，不更新界面、不关闭面板。
- `frontend/lib/i18nData.json`：zh/en 新增 `privacy.saveFailed`（其余语言按既有规则回退英文）。
- 测试：harness 扩展 `pathname/brokenStorage` 装载选项与 `tick()`，新增 5 个 L97 用例（同页授权、重授权不复活、未知/缺失地区、凭证页、存储不可用）；`attribution-contract.test.cjs` 更新 granted 门契约并新增 L97 契约用例；`tests/e2e/attribution-lifecycle.spec.cjs` 新增 3 个真机用例（DE 同页授权、zz 零请求零入库、撤回后同页重授权）。
- 新增 `docs/runbooks/attribution-consent-lifecycle.md`。

## 复跑命令与退出码

```powershell
cd frontend && node --experimental-loader ./test/_l83_loader.mjs --test ./test/attribution-consent.harness.mjs   # 13/13，EXIT=0
cd E:\童话短剧系统
node --test "frontend/test/*.test.cjs" "tests/config/*.test.cjs"                                               # 149：144 pass / 0 fail / 5 skip，EXIT=0
node --test --test-concurrency=1 "api/test/*.test.js"                                                           # 459：383 pass / 0 fail / 76 skip，EXIT=0
$env:E2E_PLAYWRIGHT_PATH='E:\童话短剧系统\tests\e2e\_tmp_pw\node_modules\playwright'
$env:E2E_CHROMIUM_EXECUTABLE='D:\dev-tools\playwright-browsers\chromium-1259\chrome-win64\chrome.exe'
node --test --test-concurrency=1 tests/e2e/attribution-lifecycle.spec.cjs                                      # 6/6（L96+L97 真机），EXIT=0
node --test --test-concurrency=1 tests/e2e/attribution-browser.spec.cjs                                        # 2/2（L83 真机回归），EXIT=0
```

日志：`V97-frontend-full.log`、`V97-api-full.log`、`V97-e2e-lifecycle.log`、`V97-e2e-browser.log`。

## 结论

- DE 冷启动未授权：真机请求 0、库内增量 0；同页面板只开启分析并保存后，同页恰好发出 1 条 landing 且落库，reload 不重复本会话 landing——满足「同页首次授权按策略生效，无需刷新」。
- `region=zz` 与缺失地区：新会话零请求、零库内增量，且不写落地/留存标记。
- 撤回后同页重新授权：只新增 1 条 landing（新 eventId），旧队列无残留、旧事件不复活。
- 未知/缺失地区、不可保存偏好均按安全口径失败关闭；凭证页（含 `/zh-CN/reset-password`）始终零归因。
- 存储受限的真机场景未在浏览器复现（会连带影响站点其它存储读写），改由 harness `brokenStorage` 用例与契约覆盖；已登记为验证边界。

## 边界与未覆盖

- `KNOWN_REGIONS`/opt-in 清单需负责人按首发市场与官方来源复核（L78 服务端政策口径联动）；本任务只落地分档机制与保守默认。
- 真实广告 SDK 平台回传、跨设备归因归 L88/L90，不在本任务范围。
