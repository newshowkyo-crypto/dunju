# V96 撤回/账号切换中止归因补发验收

日期：2026-12-12。环境：Windows、Node v24.18.0、回环 MongoDB 隔离库（`lumedrama_*__<runtoken>`、`lumedrama_e2e_demo_l83_attribution__<token>`）；合成账号 A/B 与游客；浏览器使用本机已缓存 Chromium（`chromium-1259/chrome-win64/chrome.exe`，headless）。未使用真实供应商账号或外部服务；未提交、推送、部署。

## 变更

- `frontend/lib/analytics.js`：
  - 补发循环引入代数 `flushEpoch` 与 `AbortController`；`revokeFlush()` 自增代数并尽量 abort 在途请求；
  - `postEvent(payload,{signal,ownerBucket})`：账号桶不符 held、信号中止 aborted、网络异常按 aborted/retry 分类；**状态优先于响应体**（429/5xx 留队、其余非 2xx 丢弃），无 JSON 不改变状态分类；
  - `flushAnalyticsQueue/trackAnalytics` 在每次发起与异步返回写队列前重新校验同意、账号桶与代数；响应期间账号切换时保留原桶、禁止写新桶（服务端 eventId 幂等兜底）；
  - `clearAnalyticsState()` 先 `revokeFlush()`；新增跨标签页 `storage` 监听，其他标签页写队列/同意键时本作废旧补发并清空本地状态。
- `frontend/test/attribution-consent.harness.mjs`：网络桩扩展为可挂起/释放（含 AbortSignal）、可注入无 JSON 响应、可派发 storage 事件；新增 4 个 L96 回归（在途撤回零复活、跨标签同步、无 JSON 状态分类、响应期切换不写错桶）。
- `tests/e2e/attribution-lifecycle.spec.cjs`（新增）：首条补发在途时经隐私面板真实 Reject optional，断言第二条零出网/首条零入库/队列不复活；跨标签页撤回同步中止在途补发；合成账号真实登录/退出后 landing 入库 userId 依次为 null/A/null/B，且 guest 桶遗留条目不在 A 身份下发出。
- `tests/e2e/attribution-browser.spec.cjs`：真机启动支持 `E2E_CHROMIUM_EXECUTABLE`；L83 D/E 段隔离跨标签存储影响（关闭历史页面、E 段独立上下文），保持原断言不变。
- 顺带修复既有红：`frontend/lib/errorCopy.js` + `frontend/lib/i18nData.json` 补齐 4 个稳定错误码文案映射（`INVALID_EXPORT_COLLECTION/INVALID_EXPORT_CURSOR/INVALID_EXPORT_LIMIT/UNSUPPORTED_MEDIA_TYPE`），消除 critical-copy 对账缺失。

## 复跑命令与退出码

```powershell
node --test frontend/test/attribution-consent.test.cjs                 # harness 8/8（L83 4 + L96 4），EXIT=0
node --test "frontend/test/*.test.cjs" "tests/config/*.test.cjs"       # 148 项：143 pass / 0 fail / 5 skip，EXIT=0
node --test --test-concurrency=1 "api/test/*.test.js"                  # 459 项：383 pass / 0 fail / 76 skip，EXIT=0
$env:E2E_PLAYWRIGHT_PATH='E:\童话短剧系统\tests\e2e\_tmp_pw\node_modules\playwright'
$env:E2E_CHROMIUM_EXECUTABLE='D:\dev-tools\playwright-browsers\chromium-1259\chrome-win64\chrome.exe'
node --test --test-concurrency=1 tests/e2e/attribution-browser.spec.cjs tests/e2e/attribution-lifecycle.spec.cjs   # 5/5，EXIT=0
```

日志：`evidence/V96-frontend-full.log`、`evidence/V96-api-full.log`、`evidence/V96-e2e-attribution.log`。

## 结论

- 撤回后未发出的后续事件零出网、零入库；迟到失败响应不恢复已清队列、不再发下一条（单元与真机双覆盖）。
- 跨标签页撤回立即作废本页在途补发并清空本地队列，迟到响应不复活。
- 真实合成账号登录/退出切换后，队列桶与入库 userId 与有效身份一致（游客 null）；原 L83 验收全部保持。
- 边界：多标签页场景在同源共享存储下有意互相清理（L96 预期行为），故 L83 既有用例做了页面/上下文隔离；真实多账户并发登录、真实广告平台回传分别归 L88/L90。
