# 生产部署编排（L06）

`compose.yaml` 用命名卷保存持久化数据，用 `environment` 注入配置；两者分离，镜像内不含任何密钥或数据。

## 数据库事务拓扑（L71）

`compose.yaml` 内置的 Mongo 以**单节点副本集 `rs0`** 启动（`mongod --replSet rs0`），由 `mongo-init` 服务幂等执行 `rs.initiate()`，健康检查以 `rs.status().ok` 为准。钱包账本（L17）依赖多文档事务：独立实例会静默降级为顺序写入 + 补偿，副本集下才具备原子性。

- `MONGO_URI` 必须带 `replicaSet=rs0`，例如 `mongodb://mongo:27017/lumedrama?replicaSet=rs0`；
- 生产可替换为托管副本集/分片，只需保证连接串声明对应 `replicaSet`，无需改代码；
- api 的就绪探针为 `/api/ready`（真实数据库就绪），admin/frontend 经 `depends_on: service_healthy` 门控；
- 单节点副本集仅用于预发布/单机部署；生产高可用应使用三节点副本集或托管服务。

## 必填环境变量

| 变量 | 用途 |
| --- | --- |
| `MONGO_URI` | API 数据库地址（生产应为可持久化的数据库服务地址） |
| `JWT_SECRET` | 客户端 JWT 签名密钥（≥16 位非占位） |
| `CLIENT_KEY` | 客户端接口 key（≥8 位非占位） |
| `ADMIN_KEY` | 后台接口 key（≥16 位非占位） |
| `FRONTEND_URL` | H5 站点源（L94）；公开部署必须为 HTTPS 公网地址，缺失启动失败关闭 |
| `ADMIN_URL` | 后台站点源（L94）；公开部署必须为 HTTPS 公网地址，缺失启动失败关闭 |

可选：`APP_DEPLOYMENT`（默认 `public`，允许 `local`/`development`/`public`/`public-staging`）、`UPLOAD_BASE`、`NEXT_PUBLIC_API_BASE`、`NEXT_PUBLIC_CLIENT_KEY`、`NEXT_PUBLIC_ADMIN_KEY`、`SERVER_API_BASE`、`FFMPEG_BIN`/`FFPROBE_BIN`、`STRIPE_SECRET_KEY`、`STRIPE_WEBHOOK_SECRET`、`PAYMENT_GATEWAY_MODE`、`PAYMENT_ADAPTER`、`OPS_TOKEN`。

L104 构建与运行口径：三份 Dockerfile 的构建上下文是**仓库根**（compose 首文件在 `deploy/`，故 `context: ..`）；admin/frontend 运行阶段除 `.next` 与生产依赖外，还必须复制 `scripts/` 与 `frontend/lib/`（`next start` 启动时会加载 `next.config.js`）。api 镜像内置 `ffmpeg/ffprobe`，转码 profile 与 api 共用镜像且以 `node scripts/transcode-worker.js` 覆盖启动命令；缺媒体凭据或 FFmpeg 时 worker 明确报阻塞。H5 的浏览器 API 源是构建期内联的 `NEXT_PUBLIC_API_BASE`（须公网可达），容器内 SSR 走运行期 `SERVER_API_BASE`（默认 `http://api:81`），两者不得混用。

L93 邮件隔离：`APP_DEPLOYMENT` 为 `public`/`public-staging` 或 `NODE_ENV=production` 时，明文测试收件箱恒定关闭；即使误设 `MAIL_INBOX_ISOLATION=1` 也会被启动校验拒绝，outbox 仅保存 `toHash`/`toMasked` 与脱敏正文。仅本地测试（`NODE_ENV=test` 且未标记公开部署）可保留合成明文链接。

L94 邮件站点源：验证/找回链接统一从 `FRONTEND_URL`（H5）与 `ADMIN_URL`（后台）生成，绝不回退到 API 端口或任意本机地址。生产、`public`、`public-staging` 以及已配置 `SMTP_URL` 的部署都要求两个站点源显式且为 HTTPS 公网地址；缺失、HTTP 或链接跨域会在启动或投递前失败关闭。本地隔离矩阵允许 `http://127.0.0.1:<port>`。

支付 Webhook 端点固定为 `POST /api/webhook/stripe`（容器内 81，对外由反向代理映射），在 Stripe 后台配置时使用完整 HTTPS 地址；签名密钥经 `STRIPE_WEBHOOK_SECRET` 注入，未配置时该路由不可用。

网络与请求边界（L09，详见 [环境与网络边界手册](../docs/runbooks/environment.md)）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `CORS_ALLOW_ORIGINS` | 生产为空（拒绝全部跨域） | 逗号分隔的完整 origin；**生产必须显式配置** H5/后台来源，禁止 `*` |
| `TRUST_PROXY` | `false` | API 位于代理后时按实际跳数或 `loopback` 配置 |
| `BODY_LIMIT` | `50mb` | 请求体上限，最大 64mb |
| `REQUEST_TIMEOUT_MS` | `30000` | 请求超时（1000–300000） |
| `RATE_LIMIT_MAX` / `AUTH_RATE_LIMIT_MAX` | `300` / `30` | 全局与认证入口限流（每客户端每分钟） |
| `ADMIN_ACCESS_HOSTS` | 空 | 非空时仅列出的 Host 可进入 `/api/admin/*` |
| `ADMIN_LEGACY_BANNER_PATHS` | `false` | 旧版 banner 直挂路径开关 |

> 后台服务（admin）在 compose 中**默认不发布端口**，仅容器网络内可达；请由反向代理/访问网关按 `ADMIN_ACCESS_HOSTS` 配置的域名接入，不要直接暴露 82 端口。

```bash
cd deploy
export MONGO_URI='mongodb://mongo:27017/lumedrama?replicaSet=rs0'   # 按实际环境填写
export JWT_SECRET='...' CLIENT_KEY='...' ADMIN_KEY='...'
docker compose config        # 校验配置（未设置必填变量会显式报错）
docker compose build         # 三个镜像：api / admin / frontend
docker compose up -d
```

## 初始化与迁移（容器内执行）

```bash
# 幂等初始化基线数据（不清库）
docker compose exec api node scripts/init-db.js
# 版本化迁移（含资金对账修复，可重复执行）
docker compose exec api node scripts/migrate.js --status
docker compose exec api node scripts/migrate.js
# L92/L107：EmailToken / RateLimitEntry / EmailOutbox 的 TTL 与唯一索引。
# 默认只输出差异预览（零写入、不建集合）；--apply 才定向补齐，保留库中独立运维索引；
# 同键冲突会给出明确计划，需显式 --rebuild-conflicts 才允许删除并重建该索引。
docker compose exec api node scripts/sync-email-indexes.cjs
docker compose exec -e ALLOW_PRODUCTION_INDEX_SYNC=1 api node scripts/sync-email-indexes.cjs --apply
# L93/L107：EmailOutbox 默认保留 30 天（createdAt TTL）。清理默认预览；--apply 才执行，
# 截止可用 --now 固定以便复跑核对；缺日期记录必须 --include-undated，明文收件地址必须
# --scrub-plaintext 才会清空（to=''）；报告只含计数与库名/分类等安全标识。
docker compose exec api node scripts/prune-email-outbox.cjs --older-than-days 30 --dry-run
docker compose exec -e ALLOW_PRODUCTION_PRUNE=1 api node scripts/prune-email-outbox.cjs --older-than-days 30 --apply
# 受控引导首个管理员（生产必做；空库 HTTP 注册已关闭）
docker compose run --rm -e ADMIN_BOOTSTRAP_TOKEN="$ADMIN_BOOTSTRAP_TOKEN" \
  -e ADMIN_INITIAL_EMAIL=ops@example.com -e ADMIN_INITIAL_PASSWORD='***' \
  api node scripts/bootstrap-admin.js --token "$ADMIN_BOOTSTRAP_TOKEN"

# 媒体包导入（先校验后写入，自动做引用可访问性检查）
docker compose exec api node scripts/import-assets.js /path/to/media-package --root /app/api/uploads
# 备份 / 恢复
docker compose exec api node scripts/migrate.js backup /backups
```

上传素材持久化在 `api-uploads` 卷（挂载 `/app/api/uploads`），MongoDB 数据在 `mongo-data` 卷；重建镜像不会丢失数据。

## CI 门禁

`.github/workflows/verify.yml` 依次执行 API 测试、前后台 lint/build/页面冒烟、容器编排校验；`release-gate` 逐项确认成功后才允许进入发布流程，任一失败即整体失败。建议在仓库分支保护中把 `backend`、`web`、`docker`、`release-gate` 设为必需检查。

> 本机未安装 Docker 时无法执行 `config/build/up`；这些步骤由 CI 或具备 Docker 的环境完成，本地已验证等价构建（Node 24 + npm ci + next build + 页面冒烟）。
