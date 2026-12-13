# P3 · VPS 搬迁脚本、runbook 与本机 Docker VM 复验

- 阶段：产品化收口阶段四（VPS 搬迁准备）
- 日期：2026-12-13
- 状态：**DONE（本机 Docker VM 验收通过）**；真实 VPS 地址/SSH/正式域名/证书/外部凭证未提供，相关项登记 BLOCKED
- 环境：Windows 10 + VirtualBox `docker-ubuntu`，Docker Engine 29.1.3、Compose 5.1.2、MongoDB `mongo:7.0`（单节点副本集 `rs0`）、Caddy 2.8-alpine
- 拓扑：`caddy` 独占 80/443；api/frontend 直连端口被 `!override []` 移除；admin 仅容器网络可达；api/admin/frontend/transcode-worker 全部真实构建运行

## 1. 交付物

| 文件 | 说明 |
| --- | --- |
| [deploy/.env.template](../../../../../deploy/.env.template) | 40 个部署变量，全部占位，无真实密钥 |
| [deploy/compose.vps.yaml](../../../../../deploy/compose.vps.yaml) | 反代独占入口、备份卷与属主初始化 |
| [deploy/vps/Caddyfile.template](../../../../../deploy/vps/Caddyfile.template) | H5/API/后台路由、HSTS、X-Frame-Options DENY、Webhook 说明 |
| [deploy/vps/Caddyfile.localtest](../../../../../deploy/vps/Caddyfile.localtest) | `tls internal` + `*.local.test` 本机自签验收 |
| [deploy/vps/Dockerfile.caddy](../../../../../deploy/vps/Dockerfile.caddy) | 把选定 Caddyfile 打进配置镜像（规避远端 daemon bind 路径差异） |
| [deploy/compose.vps-localtest.yaml](../../../../../deploy/compose.vps-localtest.yaml) | 本地验收 override（配置镜像 + 状态卷） |
| [deploy/vps/vps.cjs](../../../../../deploy/vps/vps.cjs) | preflight / verify / backup / snapshot / restore / rollback / alert-smoke |
| [docs/runbooks/vps-migration.md](../../../runbooks/vps-migration.md) | 预检、迁移索引、媒体 worker、TLS 通道、备份恢复回滚、阻塞清单 |
| [docs/runbooks/go-live.md](../../../runbooks/go-live.md) | 上线门禁、DNS 切换、监控与回滚决策 |
| [tests/config/vps-migration.test.cjs](../../../tests/config/vps-migration.test.cjs) | 模板/编排/Caddy/CLI/卷归属回归 6/6 |

## 2. 验收命令与结果（全部实跑，cwd=`deploy`，合成 env `.env.vps-localtest.tmp`）

| # | 命令 | 结果 | 退出码 |
| --- | --- | --- | --- |
| 1 | `node ../deploy/vps/vps.cjs preflight --env-file .env.vps-localtest.tmp`（经 `VPS_EXTRA_COMPOSE=compose.vps-localtest.yaml`） | DOCKER_ENGINE / COMPOSE_VERSION / COMPOSE_CONFIG / DISK_FREE 全 ok | 0 |
| 2 | `docker compose -f compose.yaml -f compose.vps.yaml -f compose.vps-localtest.yaml ... build caddy` | `lumedrama-caddy-localtest:latest` 构建成功 | 0 |
| 3 | `... --profile transcode up -d` | mongo/api healthy，frontend/admin/worker/caddy Up | 0 |
| 4 | `node ../deploy/vps/vps.cjs verify --env-file .env.vps-localtest.tmp --with-transcode` | **16/16 checks ok**，EXIT=0 | 0 |
| 5 | `... backup --out .vps-backups` | 数据库快照落盘（EJSON） | 0 |
| 6 | `... snapshot --out .vps-snapshots` | 数据库备份 + `uploads.tar.gz` + manifest（格式 `lumedrama-vps-snapshot@1`） | 0 |
| 7 | `... restore --from <snapshot> --yes` | 恢复后探针分类 `__restore_probe_cat` 由 1 → 0 | 0 |
| 8 | `... rollback --snapshot <snapshot> --yes` | 停栈→恢复 DB/媒体卷→整体拉起→ready 探针；探针分类 1 → 0 | 0 |
| 9 | `... alert-smoke --base <合成 200 目标>`（ALERT_ALLOW_SEND=0） | ok=true、sent=false | 0 |
| 10 | `... alert-smoke --base <不可达端口>` | ok=false、负载含 health/ready 失败明细 | 1 |
| 11 | `... alert-smoke --webhook http://127.0.0.1:18778/hook`（ALERT_ALLOW_SEND=1） | sent=true，回环接收器收到完整告警 JSON | 1 |
| 12 | `exec api node scripts/migrate.js` | 新应用 1 个迁移 `20261209120000` | 0 |
| 13 | `run --rm -e NODE_ENV=maintenance api node scripts/sync-email-indexes.cjs [--apply]` | 预览 0 写入；apply 全部 kept、created=0 | 0 |
| 14 | `node --test tests/config/vps-migration.test.cjs` | 6/6 通过 | 0 |

### verify 16 项明细

`compose-ps`、`mongo-replicaset`、`api-health`、`api-ready`、`migrate-status`、`media-volume-writable`、`ffmpeg-present`、`proxy-h5-internal`、`proxy-admin-internal`、`proxy-api-internal`、`tls-h5`（h5.local.test/ → HTTP/1.1 200）、`tls-api`（api.local.test/api/health → 200）、`tls-admin`（admin.local.test/login → 200）、`transcode-worker-heartbeat`、`transcode-worker-ffmpeg` 均 ok。

日志：[PRODUCT-vps-preflight.log](PRODUCT-vps-preflight.log)、[PRODUCT-vps-build-caddy.log](PRODUCT-vps-build-caddy.log)、[PRODUCT-vps-up-worker.log](PRODUCT-vps-up-worker.log)、[PRODUCT-vps-verify.log](PRODUCT-vps-verify.log)、[PRODUCT-vps-backup.log](PRODUCT-vps-backup.log)、[PRODUCT-vps-snapshot.log](PRODUCT-vps-snapshot.log)、[PRODUCT-vps-restore.log](PRODUCT-vps-restore.log)、[PRODUCT-vps-rollback.log](PRODUCT-vps-rollback.log)、[PRODUCT-vps-probe-*.log](PRODUCT-vps-probe-before.log)、[PRODUCT-vps-alert-*.log](PRODUCT-vps-alert-ok.log)、[PRODUCT-vps-alert-hook-body.json](PRODUCT-vps-alert-hook-body.json)、[PRODUCT-vps-migrate.log](PRODUCT-vps-migrate.log)、[PRODUCT-vps-index-*.log](PRODUCT-vps-index-preview.log)（均在本目录）。

## 3. 本轮暴露并修复的真实缺陷（先 RED 后 GREEN）

1. **备份目录权限**：容器根 `/backups` 对 node(1000) 不可写。修复为命名卷 `vps-backups` 挂到 `/app/api/backups`，并加一次性 `vps-backup-init`（busybox）`chown -R 1000:1000`；CLI 统一 `BACKUP_DIR`。
2. **CLI 相对路径错位**：`compose` 子进程 cwd 为 `deploy/`，用户传入的 `--out/--from/--snapshot` 相对仓库根。修复：`resolveCliPath()` 按调用者 cwd 绝对化。
3. **TLS 探测失败**：busybox wget 与 Caddy 内部 CA 不兼容（alert 40/80）；且 SNI=IP 时 Caddy 无匹配证书。修复：`tlsProbeScript()` 用 api 镜像内置 Node `tls.connect({servername:<域名>})` 连 `caddy:443` 并发 HTTP/1.1，同时覆盖证书链与路由。
4. **媒体卷归档路径**：远端 Linux daemon 拒绝 Windows 客户端的一次性容器 bind（`invalid mode: /out`）。修复：改由 api 容器在共享卷内 `tar`，再 `compose cp` 落地/回灌，远端/本机均可用。
5. **回滚顺序**：先停 api 导致媒体卷恢复 `exec` 失败。修复：上传卷恢复前移，停服后再整体 `up`。
6. **镜像清单为空**：Compose v5 在该客户端版本解析 go-template 失败。修复：`images --format json` 解析 Repository/Tag/ID。
7. **索引维护守卫**：`NODE_ENV=production` 恒拒绝，原 runbook 的 `exec -e ALLOW_PRODUCTION_INDEX_SYNC=1` 无法生效。已改为 `compose run --rm -e NODE_ENV=maintenance`，并在 runbook 注明生产分类库仍需显式 `ALLOW_PRODUCTION_INDEX_SYNC=1`。
8. **Docker CLI 发现**：未设置 `DOCKER_BIN` 时 Windows PATH 无 docker。`dockerBin()` 现按序探测候选客户端并对 spawn 空输出做防御。

## 4. 恢复/回滚真实性证明

- 快照完成后向 `categories` 插入 `{slug:"__restore_probe_cat"}`（COUNT=1）；
- `restore` 后 COUNT=0；回滚前再次插入 `__rollback_probe_cat`（COUNT=1），`rollback --yes` 后 COUNT=0 且 `/api/ready` 200。
- 说明：`migrate.js restore` 按备份中的集合做 drop+insert，快照后新增的**其他集合**不会被清除；这是既有「整库恢复」口径，需在生产回滚前以快照为准评估。

## 5. 边界 / BLOCKED（等待负责人输入）

- 真实 VPS 地址与 SSH 凭据、正式域名 DNS 切流、ACME 正式证书签发与公网客户端证书/HSTS 复核：未提供，未验证。
- Stripe 真实密钥与 Webhook 签名、SMTP 真实投递、对象存储/R2/CDN 凭据、外部转码存储：均未提供；本机仅验证到 worker 心跳与 ffmpeg/ffprobe 存在。
- 本机验收使用合成域名 `*.example.com` + `*.local.test` 自签与合成 JWT/密钥；未连接任何真实外部服务。
- 生产分类库（库名含 prod/production）执行索引维护需负责人显式批准并先备份。

## 6. 清理

关键日志已归档到本目录；合成 env `deploy/.env.vps-localtest.tmp`、快照/备份目录与临时脚本删除，Docker VM 栈以 `down -v` 清理，避免残留真实形态的密钥或数据。
