# VPS 搬迁手册（P3）

目标：把 LumeDrama 从本机 Docker VM 搬到一台 Linux VPS，并保留 Mongo 副本集事务、媒体卷、转码 worker、HTTPS 反向代理、备份/恢复/回滚能力。本文中的命令默认在仓库根目录执行；脚本内部会把工作目录固定到 `deploy/`。

## 0. 负责人需要先提供的输入

| 输入 | 用途 | 未提供时 |
| --- | --- | --- |
| VPS IP / SSH 账号 / 授权密钥 | 登录并执行部署 | BLOCKED，无法做真机验收 |
| 镜像仓库地址与只读拉取凭据（或发布 tar） | `docker compose pull/build` | 可在 VPS 上本地构建 |
| H5/API/后台三个域名与 DNS A 记录 | Caddy ACME 签发 | 只能 `VPS_TLS_MODE=internal` 自签验收 |
| MongoDB 生产连接串（托管或自建副本集） | 账本多文档事务 | 可先用内置单节点 `rs0` |
| SMTP/Resend、Stripe+Webhook、对象存储/CDN、FFmpeg worker、广告归因、社交登录、监控 Webhook | 凭证中心逐项测试/启用 | 保持草稿，不影响启动 |

输入填写到 `deploy/.env.product`（从 [.env.template](../.env.template) 复制，权限 600）。真实值禁止入库、禁止进聊天。

## 1. 首次预检

```bash
node deploy/vps/vps.cjs preflight --env-file deploy/.env.product
```

检查项：Docker Engine / Compose v2.24+、必填变量非占位、主密钥 ≥32 位、公开地址均为非私网 HTTPS、三域名与站点源一致、TLS 模式与 ACME 邮箱、Caddyfile 存在、内置副本集连接串含 `replicaSet`、`compose config` 校验、磁盘余量。退出码：0 通过、1 失败、78 环境不具备（BLOCKED）。

## 2. 首次部署

```bash
cd deploy
docker compose -f compose.yaml -f compose.vps.yaml --env-file .env.product build
docker compose -f compose.yaml -f compose.vps.yaml --env-file .env.product up -d
# 需要转码时追加 --profile transcode
node ../deploy/vps/vps.cjs verify --env-file .env.product --with-transcode
```

拓扑：`caddy` 独占 80/443；api/frontend 的直连端口被 `!override` 移除；admin 始终只在容器网络内，经 `ADMIN_DOMAIN` + `ADMIN_ACCESS_HOSTS` 访问。容器内 SSR 走 `SERVER_API_BASE=http://api:81`，浏览器走构建期内联的 `NEXT_PUBLIC_API_BASE`。

## 3. 数据库迁移与索引同步

```bash
node deploy/vps/vps.cjs verify --env-file deploy/.env.product   # 含 mongo 副本集与 migrate --status

docker compose -f deploy/compose.yaml -f deploy/compose.vps.yaml --env-file deploy/.env.product \
  exec api node scripts/init-db.js        # 幂等基线数据，不清库
docker compose ... exec api node scripts/migrate.js --status
docker compose ... exec api node scripts/migrate.js
# 维护脚本守卫：NODE_ENV=production 永不执行，必须用一次性容器以非生产 env 运行；
# 库名分类为 production 时还需显式 ALLOW_PRODUCTION_INDEX_SYNC=1。
docker compose ... run --rm -e NODE_ENV=maintenance api node scripts/sync-email-indexes.cjs
# 生产分类库（库名含 prod/production）追加：-e ALLOW_PRODUCTION_INDEX_SYNC=1 --apply
docker compose ... run --rm -e NODE_ENV=maintenance api node scripts/sync-email-indexes.cjs --apply
```

索引同步默认只预览零写入；`--apply` 才定向 `createIndex`，保留库中独立运维索引；同键冲突需 `--rebuild-conflicts`。TTL/唯一索引用于邮件令牌、限流与 outbox。生产库执行前必须先备份并走 `verify` 复核。

## 4. 媒体卷与转码 worker

- 上传与转码产物持久化在命名卷 `<project>_api-uploads`（挂载 `/app/api/uploads`），重建镜像不丢数据。
- worker 复用 api 镜像但入口为 `node scripts/transcode-worker.js`，与 api 共享同一卷。
- 验证：`verify --with-transcode` 检查 worker 日志心跳与容器内 `ffmpeg/ffprobe`；缺 FFmpeg 时 worker 明确报阻塞，不伪造成功。
- 对象存储/R2/CDN 由凭证中心保存并在应用侧启用；未填值时本地驱动可用，外部驱动保持草稿。

## 5. HTTPS / H5 / 后台 / API / Webhook / 邮件链接

| 通道 | 配置 |
| --- | --- |
| H5 | `H5_DOMAIN` → `frontend:83`，HSTS |
| API | `API_DOMAIN` → `api:81` |
| 后台 | `ADMIN_DOMAIN` → `admin:82`，X-Frame-Options DENY |
| Stripe Webhook | `POST https://<API_DOMAIN>/api/webhook/stripe`，签名密钥经 `STRIPE_WEBHOOK_SECRET` 注入 |
| 邮件验证/找回链接 | 统一从 `FRONTEND_URL`/`ADMIN_URL` 生成，绝不回退端口或本机地址；公开部署强制 HTTPS 且明文测试收件箱关闭 |

`verify` 会以域名为 SNI 经容器网络连到 `caddy:443`，对 `*.local.test`（自签）或真实域名验证证书链与已知路径（H5 `/`、后台 `/login`、API `/api/health`）；正式环境另需在公网客户端复核证书透明度与 HSTS。

## 6. 备份 / 恢复 / 回滚

```bash
# 数据库备份（JSON 转储，EJSON 保留 ObjectId/Date）
node deploy/vps/vps.cjs backup --env-file deploy/.env.product --out deploy/backups
# 完整快照（数据库 + uploads.tar.gz + 镜像 ID + 环境键名，不含取值）
node deploy/vps/vps.cjs snapshot --env-file deploy/.env.product --out deploy/snapshots
# 恢复（会覆盖当前数据，必须 --yes）
node deploy/vps/vps.cjs restore --env-file deploy/.env.product --from <文件|快照目录> --yes
# 快照回滚（停栈 → 恢复数据库/媒体卷 → 重启 → ready 探针）
node deploy/vps/vps.cjs rollback --env-file deploy/.env.product --snapshot <快照目录> --yes
```

回滚原则（与 [deploy-rollback.md](deploy-rollback.md) 一致）：先备份现状，再恢复目标快照；代码回退到不识别新字段的旧版本时，必须先恢复数据再回容器。快照 `manifest.json` 只含镜像 ID 与环境键名，不含任何真实取值。

## 7. 健康与告警

```bash
node deploy/vps/vps.cjs alert-smoke --base https://<API_DOMAIN> --ops-token "$OPS_TOKEN"
# 可选外部投递：仅 ALERT_ALLOW_SEND=1 且显式 --webhook 才发送
```

`verify` 覆盖：compose 服务状态、Mongo 副本集、`/api/health`、`/api/ready`、`migrate --status`、媒体卷可写、FFmpeg 存在、H5/API/后台内网代理、TLS 站点、worker 心跳。告警内容不含密钥与明文凭证。

## 8. 当前阻塞（无真实 VPS）

本机 Docker VM（`docker-ubuntu`，Engine TCP 2375）可完成：compose 校验、镜像构建、副本集、迁移/索引、媒体卷、worker、自签 TLS 代理、备份/恢复/重启/回滚脚本演练。**真机公网验收仍 BLOCKED**，等待：VPS 地址与 SSH 授权、三个域名 DNS、镜像仓库/发布方式、生产 Mongo 连接串。未完成项不标记 LIVE。

### 本机实测记录（2026-12-13）

- G6：`tests/deploy/compose-smoke.cjs --with-transcode --json ...` 在真实 Engine 29.1.3 上 12 步全 PASS、EXIT=0；原始命令/退出码见 `docs/plans/2026-12-09-short-drama-loop/evidence/PRODUCT-GAP-G6-exit.txt` 与 `-run.log`/`-run.err.log`。中文工作区路径需 `DOCKER_BUILDKIT=0`（BuildKit 会话头 non-printable ASCII）。
- G7：`vps.cjs preflight/up/verify(含 transcode)/snapshot/restore(A-B + 媒体 sentinel)/rollback/down` 全 EXIT=0；内部 TLS `*.local.test` 三站点 200。证据 `evidence/PRODUCT-GAP-G7.md` 及同前缀归档。
- 上述为本地可完成范围；公网域名/DNS/ACME、真实 VPS、对象存储/CDN 与供应商凭证仍为外部输入，登记于 `evidence/PRODUCT-GAP-CLOSEOUT.md`。
