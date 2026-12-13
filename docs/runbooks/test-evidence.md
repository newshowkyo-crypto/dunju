# 测试删库守卫与证据归档 Runbook（L75）

适用范围：`api/test/*.test.js`、`tests/e2e/harness.cjs`、`tests/smoke/web.spec.cjs` 以及 `docs/plans/*/evidence/` 下所有验证产物。目标是任何一轮测试都只清理自己创建的数据，且交付/交接包中不出现可用凭据或有识别性的会话内容。

## 1. 测试库命名与生命周期

- 默认隔离库统一为 `mongodb://127.0.0.1:27017/lumedrama_test_<套件名>__<运行后缀>`；运行后缀默认取 `PID+时间`，可用 `TEST_RUN_ID` 显式指定（父子进程共享同一后缀时指向同一个一次性库）。
- 库名去掉运行后缀后必须能被 `api/scripts/db-guard.js` 分类为 `demo` 或 `development`；生产 / 预发布 / 裸生产名（如 `lumedrama`、`lume`）一律拒绝。
- 连接只能走 `api/test/helpers/test-db.js`：`connectTestMongoose` / `createTestConnection` 在连接前校验目标、连接后核对实际库名；`dropGuarded` 只允许清理携带本次运行后缀的托管库，拒绝时不会触发 `dropDatabase`。
- 显式环境变量覆盖（如 `SMOKE_MONGO_URI`、`PUBLIC_CATALOG_MONGO_URI`）同样会被追加运行后缀，保证并行运行互不干扰；需要跨进程预置数据时，先用同一 `TEST_RUN_ID` 生成库名再投放。
- 派生库（备份、重建、用例克隆）用 `resolveTestMongoUri(base, envVar, '_backup')` 形式加段，禁止字符串拼接已带后缀的 URI。

## 2. 证据归档规范

- 每个任务至少一份 `V<编号>.md`：修改范围、执行命令与退出码、测试环境、结果矩阵、未验证项、清理记录；原始输出保存为同前缀 `.log` / `.json`。
- 断言真实可复跑：不得用历史通过记录代替本轮结论；缺真实样本时标注 mock / BLOCKED。
- 日志与 JSON 在落盘前必须脱敏：JWT / Bearer / `token=` / `key` / `secret` / `password` / `signature` 等键值替换为 `<redacted>`；失败快照沿用 `tests/e2e/harness.cjs` 的 `sanitize()`。
- 禁止把隐藏会话产物写入仓库：`.gitignore` 已忽略 `**/.*token*`、`**/evidence/.session*` 等模式；历史遗留（如 `evidence/.l38live-token`）已在 L75 删除。

## 3. 交接包检查清单

```text
# 1) 隐藏令牌类文件（应为空）
find docs -name ".*token*" -o -name "*.token"

# 2) 证据目录内嵌 JWT / Bearer / token=（应为空）
grep -rnE "eyJ[A-Za-z0-9_-]{10,}|Bearer [A-Za-z0-9._-]{20,}|token=eyJ" docs/plans/*/evidence

# 3) 密钥文件未被跟踪（应只列出 .env.example）
git ls-files | grep -E "\.env|\.token|secret"

# 4) 无绕过守卫的删库调用（应为空）
grep -rn "\.db\.dropDatabase(" api/test/*.test.js
```

第 4 条同时由 `api/test/test-db-guard.test.js` 的扫描契约自动把关；任何新增测试套件必须使用共享守卫，不得恢复直连删库。

## 4. 发现有效凭据的处置

- 先判断是否仍有效（`exp` / 使用方）；疑似有效的立即通知负责人，在其批准记录系统中登记引用并按需轮换，不得粘贴到聊天、代码或工单。
- 过期且仅属合成主体的测试凭据（如本地 `local.test` 账号 JWT）可直接删除并在 V 报告里留痕。
- 清理后重跑上面第 1、2 条检查，确保交接包干净。
