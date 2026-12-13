# CHECKPOINT · 2026-12-12 · L107 收口

## 结论

L107「补齐邮件索引迁移与历史 outbox 处置」已完成并通过全部本地验证，证据 [V107](evidence/V107-email-index-outbox-disposition.md)。

- `sync-email-indexes.cjs`：默认差异预览（零写入、不建集合）；`--apply` 定向补齐三类集合 TTL/唯一索引并保留运维索引；同键冲突先给计划、需 `--rebuild-conflicts` 批准。
- `prune-email-outbox.cjs`：默认预览、`--now` 稳定截止；超期/缺日期/明文三类分账；`--include-undated` 与 `--scrub-plaintext` 分别显式批准；报告只含计数与安全标识。
- 共享 `api/scripts/lib/email-maintenance.js` 统一托管规格、连接库核对与生产目标保护（退出码 78）。

## 验证结果

| 命令 | 结果 | 退出码 |
| --- | --- | --- |
| `node --test api/test/email-index-migration.test.js` | 11/11 通过 | 0 |
| `node --test --test-concurrency=1 "api/test/*.test.js"` | 510 tests / 428 pass / 0 fail / 82 skipped | 0 |
| `node --test --test-concurrency=1 "frontend/test/*.test.cjs"` | 62 tests / 57 pass / 0 fail / 5 skipped | 0 |
| `node --test "tests/config/*.test.cjs"` | 102/102 通过 | 0 |
| `node docs/plans/2026-12-09-short-drama-loop/validate.cjs` | 校验通过 | 0 |

## 边界与说明

- 首次全量串行出现 Windows 子进程瞬时 0xC0000142（资源紧张），释放后复跑 0 失败；与本任务代码无关。
- 未验证：真实 mongod TTL 后台清理时序、Docker 容器内前滚（本机无 Docker runner，归 L89/部署任务）。
- 全程回环地址 + 一次性隔离 MongoDB + 合成数据；未提交、未推送、未部署。

## 下一步

运行 `validate.cjs --next` 继续领取后续工程任务。
