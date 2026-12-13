# V105 staging 冒烟判定与环境隔离

任务：L105（P0 · 工程，依赖 L50、L71、L74）。修正 [L89 复查](CHECKPOINT-2026-12-11-L89-REVIEW.md) 发现的误报与隔离缺口。

## 交付内容

- `tests/deploy/compose-smoke.cjs`：
  - 新增纯函数 `cleanupVerdict`（down 非零 / 容器或卷查询失败 / 有残留 → 不通过）、`smokeOutcome`（failed=1 / blocked=78 / passed=0 三态）、`isHealthyTxnPayload`（提交 ≥2 条且回滚 0 条）、`composeEnvironment`（合成值覆盖 shell，防止 CI 同名变量泄漏）。
  - 清理改为命令 + 两类查询同时验证；此前「查询失败输出为空」会被当成无残留。
  - 摘要统一经 `emitSummary` 输出并写 `--json`，受阻（无 Docker）路径同样落盘；summary 增加 `code/exit/docker.host/isolated`。
  - 事务脚本改为一次 `withTransaction` 提交 2 条文档 + 另一次事务抛错回滚 1 条，分别核实 `committed===2`、`rolledBack===0`。
  - compose 合并配置步骤增加有效项目名/数据库/卷/`SERVER_API_BASE`/worker staging 卷/端口回环绑定的隔离断言。
  - 就绪等待（含重启）失败抛错进入 failed；转码 worker 启动失败记 step 失败，缺 FFmpeg 记 blocked，停机无容器判失败。
- `deploy/compose.staging.yaml`：api/admin/frontend 端口显式绑定 `127.0.0.1`（原 `"181:81"` 会监听 0.0.0.0）。
- `tests/config/deploy-smoke-results.test.cjs`（新增，4 契约）：用受控输入复现两类误报并锁定三态退出码、事务载荷、shell 覆盖优先级与回环端口。
- `tests/config/monitoring-contract.test.cjs`：staging 端口断言更新为回环绑定形式（保留独立端口/卷隔离断言）。

## 验证（均带退出码）

| 命令 | 结果 |
| --- | --- |
| RED：`node --test tests/config/deploy-smoke-results.test.cjs` | [V105-red.log](V105-red.log)：4 fail（纯函数缺失），EXIT=1 |
| GREEN：同命令 | [V105-green.log](V105-green.log)：4 pass / 0 fail，EXIT=0 |
| `node tests/deploy/compose-smoke.cjs --check-only` | [V105-checkonly.log](V105-checkonly.log)：预检全过，EXIT=0 |
| 无 Docker 完整调用 `--json …` | [V105-no-docker-blocked.log](V105-no-docker-blocked.log)/[.json](V105-no-docker-blocked.json)：`code=blocked`、退出 78、JSON 落盘 |
| `node --test "tests/config/*.test.cjs"` | [V105-config-suite.log](V105-config-suite.log)：102 pass / 0 fail / 0 skip，EXIT=0 |
| 前端全量 | [V105-frontend-regression.log](V105-frontend-regression.log)：62 tests，57 pass / 0 fail / 5 skip，EXIT=0 |
| API 全量 | [V105-api-regression.log](V105-api-regression.log)：489 tests，407 pass / 0 fail / 82 skip，EXIT=0 |

复跑要点：本地无 Docker 时脚本以 78 退出并产出 blocked JSON；`--check-only` 不依赖 Docker。

## 边界（如实）

- **未在真实 Docker runner 执行**：本机无可用 Docker CLI/Engine，构建/up/事务/清理的真实证据由 L89 收口；本轮只证明判定逻辑、隔离口径与退出码契约。
- 「shell 环境优先于 --env-file」的防护通过 `composeEnvironment()` 在调用处注入合成值实现，并已用临时覆盖 `MONGO_URI` 的受控用例验证合成值胜出。
- staging 示例端口改为回环绑定是安全收紧，可能影响既有从非回环地址访问 staging 的习惯；生产 compose（81/83）不变。
- 未提交、推送、部署。
