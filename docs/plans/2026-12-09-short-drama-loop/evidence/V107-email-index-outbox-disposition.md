# V107 邮件索引迁移与历史 outbox 处置

日期：2026-12-12　任务：L107（依赖 L92）

## 交付内容

- `api/scripts/lib/email-maintenance.js`：共享维护口径——三类集合的托管索引规格（EmailToken `tokenHash_1` 唯一、`targetId_1_purpose_1`、`expiresAt_1` TTL 0；RateLimitEntry `bucket_1` 唯一、`expiresAt_1` TTL 0；EmailOutbox `toHash_1`、`createdAt_1` TTL 30 天）、实际连接库身份核对、目标分类批准、schema 漂移失败关闭。
- `api/scripts/sync-email-indexes.cjs`：改为默认差异预览（零写入、不建集合，显式关闭 mongoose autoIndex/autoCreate）；`--apply` 才定向 createIndex，保留独立运维索引；同键冲突输出明确计划，需 `--rebuild-conflicts` 才允许删除并重建该索引；执行后轮询复核托管索引全部就绪。
- `api/scripts/prune-email-outbox.cjs`：默认预览；截止 = now - olderThanDays，可用 `--now` 固定以便复跑核对；超期、缺日期、含明文收件地址三类分开盘点。`--apply` 删除到期记录；缺日期记录须显式 `--include-undated`；明文地址须显式 `--scrub-plaintext` 清空为 `to=''`；`--audience all|client|admin|unattributed` 限定范围。报告只含计数、截止、库名与分类等安全标识。
- `api/test/email-index-migration.test.js`：新增隔离回归 11 项；`api/test/mail-isolation.test.js` 同步到新的嵌套报告契约。
- 文档：`deploy/README.md` 前滚命令改为「先预览后 `--apply`」并说明冲突重建与清理批准开关；`docs/runbooks/privacy-requests.md` 记录历史 outbox 处置口径。

## 关键判定

| 场景 | 结果 |
| --- | --- |
| 索引预览 | 空库运行不创建集合；已建数据运行索引总数前后一致，运维索引保留。 |
| 索引执行 | 仅定向创建缺失索引；TTL=0（令牌/限流）与 30 天（outbox）、唯一约束按规格落实并轮询复核。 |
| 索引冲突 | 同键不同规格先列为 `conflict/drop-and-recreate`；未传 `--rebuild-conflicts` 退出码 78 且现场不变；批准后旧冲突索引被替换、运维索引保留。 |
| 唯一约束 | `tokenHash_1` 生效，重复 tokenHash 写入被 Mongo 拒绝（11000/11001）。 |
| outbox 预览 | `--now` 固定截止，重跑截止一致；预览零删除；超期按受众分类计数。 |
| 缺日期记录 | 不随到期范围删除；`--include-undated` 才处置，其余步骤保留待审批。 |
| 近期明文 | 单独盘点；`--scrub-plaintext` 清空 `to` 且不破坏 `toHash`/`toMasked`；报告不含明文地址。 |
| 目标保护 | NODE_ENV=production 永不执行；裸生产库名缺显式开关退出码 78（两个脚本一致）。 |
| 幂等 | 索引重跑 created/rebuilt/refused 均为 0；清理重跑计数收敛。 |

## 证据与退出码

| 命令 | 结果 | 日志 |
| --- | --- | --- |
| `node --test api/test/email-index-migration.test.js`（RED） | 预期失败（脚本行为缺口） | `V107-red.log`，`X_EXIT=1` |
| 同上（GREEN） | 11 tests / 11 pass / 0 fail | `V107-green.log`，`X_EXIT=0` |
| API 全量串行 `node --test --test-concurrency=1 "api/test/*.test.js"` | 510 tests / 428 pass / 0 fail / 82 skipped | `V107-api-regression.log`，`V107_API_REGRESSION_EXIT=0` |
| 前端 `node --test --test-concurrency=1 "frontend/test/*.test.cjs"` | 62 tests / 57 pass / 0 fail / 5 skipped | `V107-frontend-regression.log`，`V107_FRONTEND_EXIT=0` |
| 仓库配置契约 `node --test "tests/config/*.test.cjs"` | 102 tests / 102 pass / 0 fail | `V107-config-suite.log`，`V107_CONFIG_EXIT=0` |

说明：首次全量串行曾在新增套件后出现 Windows 子进程 0xC0000142 的瞬时资源失败（53 个文件 10ms 内未启动），释放资源后同命令复跑为 510 项 0 失败；该现象与本任务代码无关，已在复跑中排除。82 个 skipped 为既有 `*_SELF_BOOT`/隔离库开关用例。全部验证使用回环地址 + 一次性隔离 MongoDB 库 + 合成数据；未触碰正式库与真实通道。

## 复跑要点

- 本机 Node v24.18.0；测试库经 `api/test/helpers/test-db.js` 追加运行后缀，before drop、after drop。
- 脚本内已 `autoIndex:false, autoCreate:false`；若日后模型 schema 调整而脚本规格未同步，`assertManagedSpecsMatchSchemas` 会失败关闭而不是按过期口径建索引。
- 未验证边界：真实 mongod TTL 后台清理时序、真实 Docker 容器内前滚（本机无 Docker runner，仍归 L89/部署任务）。
