# 部署与回滚手册（L50）

覆盖预发布（staging）与生产（production）的隔离部署、HTTPS 与配置来源、可回滚发布、备份恢复与迁移兼容性。本地无 Docker/平台凭据时可完整演练流程（见第 6 节）。

## 0. 事务拓扑（L71）

- compose 内置 Mongo 为单节点副本集 `rs0`（`mongod --replSet rs0`），由 `mongo-init` 幂等初始化，健康检查以 `rs.status().ok` 为准。
- `MONGO_URI` 必须带 `replicaSet=rs0`；账本多文档事务依赖该拓扑，独立实例会静默降级为顺序写入 + 补偿。
- 回滚/恢复时保持同一拓扑口径：备份与恢复均针对副本集执行；迁移以 `__dbMigrations.applied` 幂等。若替换为托管副本集，连接串参数同步更新。

## 1. 环境矩阵与隔离

| 维度 | 本地演练 | staging | production |
| --- | --- | --- | --- |
| 编排文件 | `deploy/compose.yaml`（自取端口） | `compose.yaml` + `compose.staging.yaml` | `compose.yaml` |
| compose 项目名 | `lumedrama` | `lumedrama-staging` | `lumedrama` |
| 端口 | 空闲端口（示例 181/182/183） | 181 / 182 / 183（`!override` 替换） | 81 / 后台不发布 / 83 |
| 数据卷 | 临时目录 | `staging-mongo-data` / `staging-api-uploads` | `mongo-data` / `api-uploads` |
| 事务拓扑 | 本地单节点副本集（等价验证） | 继承基础编排的 `rs0` | 单节点 `rs0` 或托管副本集 |
| 数据库 | 隔离库名 | `lumedrama_staging`（独立 MONGO_URI） | 生产库 |
| 密钥 | 合成值 | 独立注入，不复用生产 | 平台密钥管理注入 |
| HTTPS | 不终止 | 反向代理自签/正式证书 | 反向代理正式证书 |

隔离红线：禁止 staging 与 production 共用数据库、卷或密钥；`docker compose -f compose.yaml -f compose.staging.yaml config` 在启动前必须通过（未设置必填变量会显式报错）。

## 1.1 staging 冒烟判定与隔离（L105）

`node tests/deploy/compose-smoke.cjs [--check-only] [--with-transcode] [--json out.json]` 的判定必须三态且可复跑，避免「清理失败仍算通过」或「环境不具备被误判失败」：

- 退出码：`0` passed、`1` failed、`78` blocked（无 Docker/版本不足）。任何退出路径都写 `--json`，blocked 也必须落盘证据，绝不伪造 passed。
- 收尾清理以 `down -v` 退出码 **且** 容器/卷按项目 label 的查询成功为前提；查询本身非零或与 stdout 有残留一律判失败，不以「down 返回 0」代替核验。
- Mongo 事务必须真实提交 ≥2 个文档且回滚 0（单次 `withTransaction` 内两次写入并核实计数），副本集拓扑不可用时如实 blocked。
- compose 调用注入合成 staging 配置（`NODE_ENV=production`、`APP_DEPLOYMENT=public-staging`、HTTPS 公开地址、`SERVER_API_BASE=http://api:81`），合成值覆盖调用 shell 的 `process.env`，防止宿主环境串入；端口固定绑定 `"127.0.0.1:181|182|183"`，不监听公网。
- 转码 profile 缺 ffmpeg/ffprobe 只记 blocked 步骤，不吞成 failed；worker 优雅停机以容器状态 `exited` 为准。

## 2. HTTPS 与配置来源

- TLS 在反向代理/CDN 终止，容器内仍为 HTTP；`TRUST_PROXY` 按实际跳数或 `loopback` 配置，严禁 `true` 裸信。
- 对外地址只经环境注入：`UPLOAD_BASE`、`NEXT_PUBLIC_API_BASE` 必须为 HTTPS 且非私网（生产校验见 `api/config/env.js`）。H5 容器内 SSR 另走运行期 `SERVER_API_BASE`（默认 `http://api:81`），不要把容器地址内联进浏览器包。
- 镜像构建上下文为仓库根（compose 首文件在 `deploy/`，`context: ..`）；admin/frontend 运行阶段必须复制 `scripts/` 与 `frontend/lib/`，否则 `next start` 加载 `next.config.js` 失败。api 镜像内置 ffmpeg/ffprobe；转码 profile 以 `node scripts/transcode-worker.js` 覆盖启动命令并与 api 共用 staging 上传卷。
- 密钥来源仅为部署平台密钥/环境文件：`MONGO_URI / JWT_SECRET / CLIENT_KEY / ADMIN_KEY / OPS_TOKEN`。镜像与仓库不含密钥；`.env*` 中只有 `*.example` 入库。
- CORS/后台入口：`CORS_ALLOW_ORIGINS` 显式列出 H5 与后台 origin（禁 `*`）；`ADMIN_ACCESS_HOSTS` 限定后台 Host。

## 3. 发布流程（ staging → production ）

```bash
# 0) 本地等价门禁（CI 同款）：测试、lint/build、页面冒烟、容器编排校验
node --test "tests/config/*.test.cjs"
cd api && CLIENT_KEY=<key> node --test "test/*.test.js"
npm --prefix frontend run build && npm --prefix admin run build

# 1) staging：构建并启动（项目名/端口/卷由 override 隔离）
cd deploy
docker compose -f compose.yaml -f compose.staging.yaml --env-file .env.staging up -d --build
docker compose -f compose.yaml -f compose.staging.yaml exec api node scripts/migrate.js --status
docker compose -f compose.yaml -f compose.staging.yaml exec api node scripts/migrate.js

# 2) staging 验收信号
node ../api/scripts/ops-probe.js --base http://127.0.0.1:181 --ops-token "$OPS_TOKEN"   # exit 0
# 后台/客户端冒烟、私有媒体播放、支付 sandbox 闭环

# 3) 生产发布前备份（数据库 + 媒体卷快照）
docker compose exec api node scripts/migrate.js backup /backups
# 记录镜像 digest 与当前 MIGRATION_VERSION，作为回滚锚点
```

## 4. 回滚

### 4.1 容器层回滚（首选，秒级）

```bash
# 用上一稳定镜像标签重新部署（保留数据卷与数据库不变）
docker compose images            # 记录当前与历史镜像
docker compose up -d --no-build api   # 或指定上一 digest/标签
node api/scripts/ops-probe.js --base http://127.0.0.1:81 --ops-token "$OPS_TOKEN"
```

适用：新版本进程错误、健康检查失败、功能回归，但数据库迁移尚未执行或迁移可安全保留。

### 4.2 数据库回滚

原则：**先备份现状，再恢复目标快照**；恢复前先比对版本与迁移状态。

```bash
# 1) 备份当前（含回滚动作本身，便于二次还原）
docker compose exec api node scripts/migrate.js backup /backups
# 2) 恢复目标快照（格式 lumedrama-db-backup@1，EJSON 保留 ObjectId/Date）
docker compose exec api node scripts/migrate.js restore /backups/lumedrama-backup-<时间>.json
# 3) 核对迁移状态与前滚/回退
docker compose exec api node scripts/migrate.js --status
```

若只需撤销最近一次代码迁移产生的数据写入：`migrate.js --rollback`（down 精确撤销本次修复流水，可再次 up）。**不要**用 `--rollback` 代替整库恢复；两者组合时顺序为「整库恢复 → 按需 rollback」。

### 4.3 回滚包内容清单

一个可复核的回滚包必须包含：

1. 目标镜像标识（digest 或不可变标签）与前端/admin 对应构建；
2. 数据库快照文件（`lumedrama-db-backup@1`）及其 `documentCount/collections` 校验；
3. 媒体卷快照说明（卷名、快照时间；恢复时不得清空 `api-uploads`）；
4. 迁移锚点：`MIGRATION_VERSION=20261209120000`、应用状态截图/JSON；
5. 配置差异清单（仅键名，不含取值）与 `docker compose config` 输出；
6. 回滚后验证结果（探针 exit 0、关键页面 200、支付/媒体抽检）。

### 4.4 迁移兼容性

- 迁移以 `__dbMigrations.applied` 幂等；`api/scripts/migrate.js` 内 `migrations[]` 即兼容清单，`--status` 显示已应用/计数器。
- 代码回退到旧版本时，若旧代码不识别新迁移产生的字段/流水，必须先恢复对应快照再回退容器，禁止「先回容器、后回数据」。
- 备份格式版本 `lumedrama-db-backup@1`；跨格式恢复一律先转储为 EJSON，禁止普通 JSON 往返（会丢失 ObjectId/Date 类型）。
- `/api/ops/status` 的 `MIGRATION_PENDING` 用于发现「代码已前进、数据库未跟进」，是回滚窗口的高优先级告警。

## 5. 验证清单（每次发布/回滚后）

- [ ] `ops-probe` exit 0，`alerts` 为空（或已知告警有处置记录）；
- [ ] `migrate.js --status` 与代码迁移清单一致；
- [ ] `/api/health`、`/api/ready` 200，日志出现 `server.listening`/`server.closed` 配对；
- [ ] 关键页面 200（首页/剧集/后台 dashboard），私有媒体 Range 请求正常；
- [ ] 支付 sandbox 下单—履约—退款闭环抽检；失败流水有告警且无自动发奖；
- [ ] 回滚演练有起止时间与退出码留档。

## 6. 无平台凭据的本地演练

Docker 不可用时，用 Node 进程在隔离端口复刻同一流程：

```bash
# 备份/恢复与迁移（对隔离库执行）
cd api
MONGO_URI=mongodb://127.0.0.1:27017/lumedrama_l50_local \
JWT_SECRET=l50-jwt-0123456789 CLIENT_KEY=l50-client-key ADMIN_KEY=l50-admin-key-0123456789 \
node scripts/migrate.js backup .l50-backups
MONGO_URI=... node scripts/migrate.js restore .l50-backups/<快照>.json
MONGO_URI=... node scripts/migrate.js --status

# 重启演习 + 探针（见 monitoring.md 第 4 节）
```

演练结束后删除隔离库与临时目录；不得触碰默认 81/82/83 与生产库。
