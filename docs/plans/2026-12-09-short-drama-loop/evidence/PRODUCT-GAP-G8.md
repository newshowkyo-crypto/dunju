# PRODUCT-GAP-G8 最终门禁回归与收口（证据）

日期：2026-12-13（Asia/Shanghai）
结论：**全部可工程化门禁通过；真实外部输入（供应商凭证/VPS/DNS/版权/负责人决策）按类别登记 blocked，未伪造。**

## 最终门禁命令与退出码

| # | 命令 | 结果 | 退出码 | 日志/产物 |
| --- | --- | --- | --- | --- |
| 1 | `node --test --test-concurrency=1 tests/config/*.test.cjs`（仓库根） | 120 pass / 0 fail / 0 skipped | 0 | `PRODUCT-GAP-G8-config-test.log`（末尾 `EXIT=0`） |
| 2 | `cd api && L80_API_PORT=18291 node --test --test-concurrency=1 "test/*.test.js"` | 552 tests / 470 pass / 0 fail / 82 skipped / 0 todo | 0 | `PRODUCT-GAP-G8-api-test.log`（末尾 `EXIT=0`） |
| 3 | `cd api && node scripts/selfboot-tests.cjs --json <证据.json>` | 13/13 套件通过，失败 0 | 0 | `PRODUCT-GAP-G8-selfboot.log`、`PRODUCT-GAP-G8-selfboot.json` |
| 4 | `cd frontend && node --test --test-concurrency=1 "test/*.test.cjs"` | 67 tests / 62 pass / 0 fail / 5 skipped | 0 | `PRODUCT-GAP-G8-frontend-test.log`（末尾 `EXIT=0`） |
| 5 | `cd frontend && FRONTEND_LOCALE_SELF_BOOT=1 node --test --test-concurrency=1 "test/locale.test.cjs"` | 12 pass / 0 fail | 0 | `PRODUCT-GAP-G8-frontend-locale-selfboot.log`/`.exit.txt` |
| 6 | `node tests/qc/run-full-qc.cjs`（真实 Chromium 三视口） | ok=true；admin 27 / frontend 37 / apiEndpoints 245 / i18n 22；unmappedPageApis=0 | 0 | `PRODUCT-GAP-G8-qc.log`、`tests/qc/qc-report.json` |
| 7 | G0/G1 定向（runtime-credentials/credential-center/feature-flags/public-settings/market-region/localized-content/email-origin-config/provider-probes） | 50 pass / 0 fail | 0 | `PRODUCT-GAP-G1-targeted.log` |

> 全量 API 套件端口说明：默认探针端口 18180 被 VirtualBox VRDE 占用，统一改用 `L80_API_PORT=18291`，未终止任何未知进程；`email-recovery-policy` 等七项在占用场景下曾失败（首轮 7 fail），换隔离端口后定向 7/7、全量 0 fail。

## RED → GREEN 记录

| 项 | RED | 修复 | GREEN |
| --- | --- | --- | --- |
| `tests/config` 契约 | 119 pass / 1 fail：`smtp.resendApiKey 测试策略非法`（实现已支持 resend 语义探针但枚举未覆盖） | 扩展契约枚举至 format/tcp/http/stripe/resend/telegram（新增断言，未删除既有断言） | 120/120 EXIT=0 |
| 全量 API 首轮 | 551 tests / 462 pass / 7 fail：邮件找回集成因 127.0.0.1:18180 被占超时 | 端口隔离 `L80_API_PORT=18291`，不改产品代码 | 552 tests / 470 pass / 0 fail EXIT=0（含新增 public-settings 用例） |
| G0 断链 | 36 个投影键无运行时消费者 | 接线 DEFAULT_REGION/DEFAULT_LANGUAGE/API_PUBLIC_URL/STRIPE_PUBLISHABLE_KEY/HEALTH_CHECK_URL/MONITORING_TOKEN/ALERT_WEBHOOK_URL；移除无消费者的 seoTitle/seoDescription | 定向 50/50 EXIT=0；核心要求①逐项有读取模块（见 G1） |

## 遗留收口

- `progress.json`：107 项中 done 82 / blocked 25 / todo 0。blocked 全部为 allowedFinalBlockers 类别（owner-input、supplier-credential-or-account、vps-ssh、dns-acme、copyright-or-market-approval），每项带 reason/next 解锁动作。
- 分类明细见 `PRODUCT-GAP-LEGACY-TODO-CLOSEOUT.md`；队列状态更新为 READY_FOR_CREDENTIALS、live=false（见 `PRODUCT-GAP-CLOSEOUT-QUEUE.json`）。
- 真实供应商值缺失项（Resend/Stripe/S3/Telegram/SMTP/广告渠道等）只登记 blocked 与解锁动作，本轮未使用任何假供应商响应冒充通过。

## 边界

- 仅 127.0.0.1、隔离 MongoDB、合成账号；无公网部署、无生产数据。
- 本机 PATH 无 docker：G6 改用 VirtualBox `docker-ubuntu` VM 内 Engine 29.1.3（DOCKER_HOST=tcp://127.0.0.1:2375）实跑，原始日志见 `PRODUCT-GAP-G6-exit.txt`/`-run.log`；未以 PATH 判定 Docker 缺失。
- GitHub Actions 远端 runner 未执行（本机无公网 runner 权限），CI 步骤已在 `.github/workflows/verify.yml` 就位，验收以本机真实 Engine 证据为准（范围说明，非冒充 CI 通过）。
- 未提交、未推送、未部署。
