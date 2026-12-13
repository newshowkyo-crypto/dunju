# CHECKPOINT 2026-12-12 L105 收口

- 任务：L105 修正 staging 冒烟判定和环境隔离（P0 · 工程，依赖 L50、L71、L74）。
- 状态：done。证据 [V105](evidence/V105-smoke-verdict-isolation.md)。

## 结果摘要

- `tests/deploy/compose-smoke.cjs` 新增 `cleanupVerdict / smokeOutcome / isHealthyTxnPayload / composeEnvironment`：清理需 down + 容器/卷查询全部成功且无残留；结论三态 failed=1 / blocked=78 / passed=0；事务要求单事务提交 ≥2、回滚 0；合成环境值覆盖 shell 同名变量。
- 事务脚本改为「一次事务写两条 + 另一次事务抛错回滚」并分别核实；就绪等待失败、worker 启动失败、停机缺容器均进入 failed；显式转码缺 FFmpeg 为 blocked。
- 合并配置步骤断言有效项目名、staging 卷、API 的 MONGO_URI/SERVER_API_BASE、worker 卷与端口回环绑定。
- staging 端口由 `"181:81"` 等改为 `"127.0.0.1:181:81"` 显式回环。
- 新增 `tests/config/deploy-smoke-results.test.cjs` 4 契约；monitoring-contract 端口断言同步。

## 验证

| 命令 | 结果 |
| --- | --- |
| RED | [V105-red.log](evidence/V105-red.log)：4 fail，EXIT=1 |
| GREEN | [V105-green.log](evidence/V105-green.log)：4 pass / 0 fail，EXIT=0 |
| `--check-only` | [V105-checkonly.log](evidence/V105-checkonly.log)：预检全过，EXIT=0 |
| 无 Docker 调用 `--json` | [log](evidence/V105-no-docker-blocked.log)/[json](evidence/V105-no-docker-blocked.json)：blocked、退出 78、JSON 落盘 |
| config 套件 | [V105-config-suite.log](evidence/V105-config-suite.log)：102/102，EXIT=0 |
| 前端全量 | [V105-frontend-regression.log](evidence/V105-frontend-regression.log)：62 tests，57 pass / 0 fail / 5 skip，EXIT=0 |
| API 全量 | [V105-api-regression.log](evidence/V105-api-regression.log)：489 tests，407 pass / 0 fail / 82 skip，EXIT=0 |

## 边界

本机无 Docker CLI/Engine，真实构建/up/事务/清理证据未产生，留 L89 收口。staging 端口回环绑定是安全收紧，可能影响从非回环地址访问 staging 的既有习惯；生产编排不变。未提交、推送、部署。

台账已同步：`progress.json` L105=done、`tasks.json` 引用新契约、`ALL-TASKS.md`、`CONTINUE.md`、runbook `deploy-rollback.md`。
