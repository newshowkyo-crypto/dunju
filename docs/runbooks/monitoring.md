# 监控与告警手册（L50）

面向预发布与生产：如何看到服务重启、业务异常与媒体/支付风险，以及如何在无平台凭据的本地环境完成同样的观测与故障演习。

## 1. 可观测信号

| 信号 | 端点 / 命令 | 说明 |
| --- | --- | --- |
| 存活 | `GET /api/health` | 进程可响应即 200；重启期间连接失败/502 即为事件 |
| 就绪 | `GET /api/ready` | 实际 ping 数据库；库不可用返回 503，恢复后自动回 200 |
| 业务探针 | `GET /api/ops/status`（头 `x-ops-token: $OPS_TOKEN`） | 数据库、迁移、支付、退款、拒付、媒体与告警码 |
| 素材 URL 可达性 | `node api/scripts/check-assets.js` | 逐条 HTTP 探测 banner/视频/字幕引用 |
| 单行探针 | `node api/scripts/ops-probe.js --base http://127.0.0.1:81 --ops-token "$OPS_TOKEN"` | 聚合 health/ready/ops 信号并给出退出码 |

`/api/ops/status` 未配置 `OPS_TOKEN` 时返回 503（fail-closed），令牌错误/缺失返回 401。令牌与密钥同级管理，不入库、不打印。

## 2. 结构化日志与脱敏

API 统一经 `api/lib/logger.js` 输出到 stdout（由部署平台采集）：

- `LOG_FORMAT=json`（生产/staging 默认）每行一条 JSON：`time / level / service / event / message / fields`；
- `LOG_LEVEL=debug|info|warn|error`（默认 info）；
- 字段名命中 `password/passwd/secret/token/apiKey/authorization/cookie/credential/cvv/card/otp/bearer` 时整值替换为 `[REDACTED]`；消息中的 `key=value` / `key: value` 敏感赋值同样替换；
- 错误处理只记录 `method/path/statusCode`，**不记录请求体**，避免密码/令牌进入日志。

关键事件：`server.listening`、`server.shutdown`、`server.shutdown_timeout`、`server.closed`、`server.start_failed`、`request.error`。

```bash
# 重启窗口确认（示例：staging）
docker compose -f deploy/compose.yaml -f deploy/compose.staging.yaml logs --since=10m api | grep -E 'server\.(listening|shutdown|closed)'
# 错误聚合
docker compose -f deploy/compose.yaml logs api | grep '"event":"request.error"' | tail -50
```

## 3. 告警码与阈值

`/api/ops/status` 的 `alerts[]` 每项含 `code / level / message`。当前阈值集中在 `api/routes/ops.js`：

| code | level | 触发条件 | 处置 |
| --- | --- | --- | --- |
| `DB_NOT_READY` | critical | `/api/ready` 失败（近 24h 窗口外的即时状态） | 先确认 Mongo 与网络，再执行回滚/恢复流程（见回滚手册） |
| `PAYMENT_FAILED` | warning | 近 24h `paymenthistories.status='failed' > 0` | 核对支付网关 sandbox/正式密钥与 webhook；失败流水不自动重试发奖 |
| `REFUND_FAILED` | warning | `refundrecords.status='failed' > 0` | 人工复核退款单，禁止重复提交同一 `idempotencyKey` 以外的金额 |
| `DISPUTE_OPEN` | warning | `disputerecords.status='open' > 0` | 在后台财务/拒付台账处理并留痕 |
| `MEDIA_MISSING` | warning | 文档引用的 `/uploads/*` 文件缺失（近 500 条媒体） | 用 `check-assets.js` 定位；缺失期间前端不得展示不可播放内容 |
| `MIGRATION_PENDING` | warning | `__dbMigrations.applied` 少于代码内迁移数 | 先在 staging 跑 `migrate.js --status/应用`，再决定生产窗口 |

探针退出码：`0` 健康；`2` 有告警或 ready 未就绪（需人工复核）；`1` 不可达/鉴权失败/探针未配置（失败关闭）。

## 4. 本地故障演习（无需平台凭据）

目标：证明「重启与依赖故障有可观测信号」。使用隔离端口 181（staging 语义）或任意空闲端口与隔离库。

```bash
# 1) 启动隔离 API（记下 PID 便于精确结束，不要动未知进程）
cd api
PORT=181 MONGO_URI=mongodb://127.0.0.1:27017/lumedrama_l50_drill \
  JWT_SECRET=drill-jwt-0123456789 CLIENT_KEY=drill-client-key ADMIN_KEY=drill-admin-key-0123456789 \
  OPS_TOKEN=drill-ops-token NODE_ENV=test node server.js > .l50-drill.log 2>&1 &

# 2) 健康 + 业务探针基线
node scripts/ops-probe.js --base http://127.0.0.1:181 --ops-token drill-ops-token   # 期望 exit 0

# 3) 依赖故障演习：停止该隔离实例的数据库连接（或临时指向坏 URI 重启实例）
#    观察 /api/ready -> 503、探针 exit 2、日志出现 request.error / 告警

# 4) 恢复后复跑探针，确认 /api/ready 回到 200、exit 0

# 5) 清理：仅结束第 1) 步启动的 node 进程，drop lumedrama_l50_drill
```

窗口要求：任何告警触发后必须留下「触发时间 / 信号 / 处置人 / 恢复时间」记录；无记录视为未演练。

## 5. 与后台看板的关系

后台 dashboard 的收入/退款/拒付数据来自同一批台账（`api/routes/dashboard.js` 的 `financialSummary`）。当 `/api/ops/status` 告警时，应同时核对后台「待办与风险」对应条目；两者口径不一致时以数据库原始记录为准并登记缺陷。
