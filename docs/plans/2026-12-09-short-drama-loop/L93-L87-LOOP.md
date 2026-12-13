# L93 复验与 L87 数据处置实施 Loop

**目标**　恢复干净环境的一键验收，明确邮件隔离与公开找回的边界，再从用户入口核对导出、删除和留存。

**架构与技术栈**　沿用 Express、Mongoose 和 Node 测试运行器。继续使用现有找回路由、数据请求服务、三类邮件集合和受控运营日志。使用 `api/test/helpers/test-db.js` 创建合成账户和回环测试库。

## 验收案例

| 编号 | 层级 | 输入与结果 |
| --- | --- | --- |
| V93-A | 单元、契约 | 清除当前测试进程继承的邮件和签名配置，直接运行 L93。单测自行注入固定合成密钥并在结束后恢复环境。非隔离记录可按预期 HMAC 查询，收件原文和可用令牌缺席，隔离记录可供测试取件。 |
| V93-B | 配置、系统 | 分别验证现有 staging 配置、生产、明确标记为公开预发布的部署以及批准的隔离 harness。前两类公共服务配置和任何公开预发布错配按明确规则拒绝明文收件箱。现有隔离测试仍能取到合成邮件。以仓库采用的部署配置标识验证，不仅切换 `NODE_ENV`。 |
| V93-C | 服务故障 | 用测试替身模拟已知账户的投递或 outbox 写入失败，同时覆盖正常、未知、非法、节流和封禁/停用两端。前端和后台公开回包一致，运营日志能分辨失败阶段，归档中没有邮箱、凭证、链接和供应商原始错误。 |
| V87-A | HTTP、数据库 | 建两个用户并创建邮件凭证、节流桶、outbox、举报、归因、订单和钱包流水。按用户入口导出，核对字段白名单、本人归属、历史记录和跨用户隔离。 |
| V87-B | HTTP、数据库 | 对 501 条以上、若干条创建时间相同的数据导出。页间顺序稳定，数量和覆盖范围可查，单页大小有上限。验证继续领取或完整交付。 |
| V87-C | HTTP、数据库 | 从 H5 提交带合成标记的举报，正文只走 JSON，运营可处理并结案，访问和普通应用日志没有正文。 |
| V87-D | 系统 | 核对删除后的数据和会话状态、举报与财务最小事实、保留依据与具体到期。注入一次写入或文件处置失败，重试能续做，最终台账对得上实际处置。 |
| V107-A | 运维、数据库 | 在已知隔离副本中准备现有自定义索引、旧索引冲突、近期历史明文和缺失有效时间的旧记录。核对 dry-run 的零变更、应用目标和稳定截止范围、重复执行及事后核验。 |

## 执行顺序

1. **L93 先复现并修正测试夹具。** 检查 `api/test/mail-isolation.test.js` 中 API 子进程与测试进程的密钥来源。让直接调用 `sendEmail()` 的测试显式管理自己的合成环境。用 `node --test api/test/mail-isolation.test.js` 验收 V93-A，再与关联用例合跑。
2. **L93 补齐公开配置与故障合同。** 在 `api/config/env.js`、`api/lib/mailer.js` 和部署配置中使用一套隔离条件，按 V93-B 校对本地、CI、公开预发布和生产。对 `api/routes/client/user.js`、`api/routes/admin.js` 的找回入口补 V93-C，按稳定的错误码和步骤记录受控运营事件。更新 `.env.example`、部署文档及 `V93` 证据。日志与代理的端到端联动继续由 L95/L76 验收。
3. **L93 结束后领取 L87。** 在 `api/test/extended-data-requests.test.js` 先写 V87-A 至 V87-D。检查 `api/services/data-requests.js` 及数据请求路由、邮件、举报、归因和财务模型。登记归属键、审批后的可导出字段、处置动作、目的、访问范围和期限。区分可关联与无法安全关联的旧记录。HMAC 的旧版本识别及密钥轮换可核实性写进清单和 L11/L78 的交接。
4. **L87 从现有用户入口接通完整流程。** 举报先对齐 `frontend/lib/api.js` 和 `api/routes/client/report.js` 的 JSON 合约与日志。数据请求继续从原 API 入口验证，保留原有已批准字段，通过稳定排序和总数/续页语义处理大数据集。导出排除令牌、凭证哈希、原始投递数据和第三方个人字段。用两账户核查删除、保留与重试，归档 `V87`。市场正式口径由 L78 确认。
5. **L107 可独立推进。** 在 `api/scripts/sync-email-indexes.cjs` 和 `api/scripts/prune-email-outbox.cjs` 复用同一目标确认策略。覆盖 EmailToken、RateLimitEntry 和 EmailOutbox，明确索引变更和历史数据处置的不同授权。默认预览保留现有索引，应用采用已确认的目标和截止条件。针对近期历史明文和缺时间的记录先盘点，经批准后再选择脱敏或处置。验证 V107-A，归档 `V107` 后供 L82 使用。

## 复跑与记账

```powershell
node --test api/test/mail-isolation.test.js api/test/email-recovery-policy.test.js api/test/account-verification.test.js api/test/email-link-flows.test.js api/test/session-policy.test.js api/test/email-concurrency-lifecycle.test.js
node --test api/test/data-requests.test.js api/test/extended-data-requests.test.js
node --test api/test/email-index-migration.test.js
node --test "api/test/*.test.js"
node docs/plans/2026-12-09-short-drama-loop/validate.cjs --next
node docs/plans/2026-12-09-short-drama-loop/validate.cjs --status
```

新增测试文件在对应任务中创建。记录预期失败、修复后结果、退出码、实际通过和跳过数。每轮复审失败原因，确认测试本身不依赖本机环境，也能捕获对应的业务回归。任务的完整验收实跑通过后，从 `progress.json` 更新结果，并同步全量清单与余项清单。
