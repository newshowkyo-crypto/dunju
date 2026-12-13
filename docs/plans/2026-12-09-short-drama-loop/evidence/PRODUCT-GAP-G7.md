# 产品化缺口收口 · G7 VPS 迁移与外部通道验收

日期：2026-12-13（Asia/Shanghai）
阶段：G7 — VPS 预检、Compose、反代、TLS、备份、恢复、回滚的真实验收；公网/DNS/供应商缺失项登记 blocked。

## 结论

本地可完成的 VPS 工程链路全部真实通过，命令与退出码如下（均针对 Docker VM `docker-ubuntu` 上的隔离 Compose 项目 `lumedrama-g7-vps`）：

| 动作 | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| VPS 预检 | `node deploy/vps/vps.cjs preflight --env-file <合成环境>` | 0 | Engine 29.1.3 / compose 5.1.2 / `compose.yaml + compose.vps.yaml` 校验通过；磁盘检查在非 Linux 宿主跳过（warn） |
| 编排启动 | `docker compose -f deploy/compose.yaml -f deploy/compose.vps.yaml --project-name lumedrama-g7-vps up -d` | 0 | mongo(rs0) healthy → api healthy → frontend/admin/caddy/transcode-worker 依次启动 |
| 端到端 verify（含转码） | `node deploy/vps/vps.cjs verify --env-file <合成环境> --with-transcode` | 0 | 15 项检查全 ok（含反代与 TLS） |
| 快照备份 | `node deploy/vps/vps.cjs snapshot --env-file <合成环境>` | 0 | 数据库 EJSON 备份 + 上传卷 tar + 镜像 digest 清单 |
| 恢复（数据库） | `node deploy/vps/vps.cjs restore --from <快照> --yes` | 0 | 漂移探针被快照状态覆盖（A 回归、B 消失） |
| 回滚 | `node deploy/vps/vps.cjs rollback --snapshot <快照> --env-file <合成环境> --yes` | 0 | `down -v` → 按 manifest 恢复 → 指定 digest 拉起，服务恢复 |
| 媒体备份/恢复 | 同 snapshot/restore | 0 | 上传卷内 `g7-sentinel.txt` 删除后经快照恢复原样 |
| 收尾清理 | `docker compose ... down -v`（含 `COMPOSE_PROFILES=transcode`） | 0 | 按项目 label/卷名查询容器与卷均为空 |

原始日志：[PRODUCT-GAP-G7-preflight.log](PRODUCT-GAP-G7-preflight.log)、[PRODUCT-GAP-G7-up.log](PRODUCT-GAP-G7-up.log)、[PRODUCT-GAP-G7-up.err.log](PRODUCT-GAP-G7-up.err.log)、[PRODUCT-GAP-G7-verify.log](PRODUCT-GAP-G7-verify.log)、[PRODUCT-GAP-G7-verify-final.log](PRODUCT-GAP-G7-verify-final.log)、[PRODUCT-GAP-G7-snapshot-A.log](PRODUCT-GAP-G7-snapshot-A.log)、[PRODUCT-GAP-G7-snapshot-media.log](PRODUCT-GAP-G7-snapshot-media.log)、[PRODUCT-GAP-G7-restore-A.log](PRODUCT-GAP-G7-restore-A.log)、[PRODUCT-GAP-G7-restore-media.log](PRODUCT-GAP-G7-restore-media.log)、[PRODUCT-GAP-G7-rollback.log](PRODUCT-GAP-G7-rollback.log)、[PRODUCT-GAP-G7-down.log](PRODUCT-GAP-G7-down.log)。
快照证据：[PRODUCT-GAP-G7-snapshot-manifest.json](PRODUCT-GAP-G7-snapshot-manifest.json)、[PRODUCT-GAP-G7-db-backup.json](PRODUCT-GAP-G7-db-backup.json)、[PRODUCT-GAP-G7-uploads-snapshot.tar.gz](PRODUCT-GAP-G7-uploads-snapshot.tar.gz)。

## 反代与 TLS 真实验收

`verify` 在容器网络内对 Caddy 站点发起 SNI 探针，全部返回真实 HTTP 响应：

| 站点 | 探针 | 结果 |
| --- | --- | --- |
| H5 | `h5.local.test/` | HTTP/1.1 200 OK |
| API | `api.local.test/api/health` | HTTP/1.1 200 OK |
| 后台 | `admin.local.test/login` | HTTP/1.1 200 OK |

`VPS_TLS_MODE=internal`（Caddy `tls internal` 自签 CA）用于本地验收；`Caddyfile.template` + ACME 路径未在公网执行，见 blocked。`TRUST_PROXY=loopback`、`ADMIN_ACCESS_HOSTS`、`CORS_ALLOW_ORIGINS` 按预发布口径注入。

## 备份/恢复/回滚语义实测

- 备份格式：`lumedrama-db-backup@1`（EJSON，保留 ObjectId/Date）；上传卷快照为 tar.gz；manifest 记录镜像 digest、卷名、环境键名（不含取值）。
- 恢复只覆盖快照内已列出的集合（`restoreFromFile(drop=true)` 对备份清单内集合先删后插）；快照之后新增的**未知集合**不会被删除，这是刻意的非破坏性语义，已在实测中确认（`g7_marker` 集合保留）。回滚前应先备份现状。
- 媒体卷恢复：快照 tar 解包回 `api-uploads`，文件内容复核一致。

## 本地验收环境适配（如实说明）

Windows → 远程 Engine（`DOCKER_HOST=tcp://127.0.0.1:2375`）时，compose 会把宿主机绑定路径解析为 Windows 路径，Linux daemon 无法识别。为完成真实反代验收，把 `deploy/vps/Caddyfile.localtest` 经 `docker cp` 预置到 VM 命名卷，并将 `VPS_CADDYFILE` 指向该卷内 POSIX 绝对路径。该适配只影响本地绑定源，不改变 compose/TLS/反代逻辑；真实 Linux VPS 上仍使用 `./vps/Caddyfile.template` 等相对路径。

构建同样使用 `DOCKER_BUILDKIT=0`（legacy builder），原因与 G6 相同：中文工作区路径触发 BuildKit 会话头错误；镜像本身在 Engine 上真实构建并记录 digest。

## Blocked 登记（未冒充公网证据）

以下项目缺少负责人输入或真实资源，本轮只做本地等价验收，不能升级为公网/生产证据：

| # | Blocked 项 | 缺口 | 解锁动作（负责人） |
| --- | --- | --- | --- |
| 1 | 真实 VPS 主机与 SSH | 无 Host/Port/User/私钥；仅确认 2222 TCP 可达 | 在后台凭证中心录入并授权；随后用真实 `vps.cjs preflight/verify` 复跑 |
| 2 | 公网域名与 DNS | `example.test`/`local.test` 为合成/内网测试域，无 A/AAAA/CNAME | 提供三个域名与 DNS 服务商记录，验证解析与证书链 |
| 3 | ACME/正式 TLS | 仅 Caddy internal 自签；无 ACME 邮箱与 dnschallenge 授权 | 配置 `ACME_EMAIL`、`VPS_TLS_MODE=acme` 与 DNS 插件权限，观察证书签发与续期 |
| 4 | 支付渠道 | Stripe/Razorpay/Flutterwave 真实密钥与 sandbox 账户缺失 | 录入密钥并配置前缀策略，完成下单—Webhook—退款闭环抽检 |
| 5 | 邮件服务 | 无 Resend Key 或 SMTP 账户；未做真实投递 | 录入凭证，完成 delivered/failed/retrying 与 outbox 幂等回归 |
| 6 | 对象存储/CDN | 无 S3/R2/DO 真实 Bucket 与 CDN | 录入 Endpoint/Bucket/密钥，完成上传、签名 URL、私有播放与回退 |
| 7 | 广告归因/社交登录/通知客服 | 无 AdMob/Google/Apple/FCM/Telegram 等账户与回调授权 | 按各组字段录入并完成回调与撤销演练 |
| 8 | 版权片单与发行范围 | 无版权资料与市场审批 | 提供片单、地区发行与上线审批记录 |
| 9 | 业务开关决策 | 订阅/配音/原生应用/额外市场等未批准 | 在后台逐项审批并留痕（默认关闭） |

## 边界声明

- 本轮未连接任何真实公网服务，未使用真实密钥，未部署生产；所有外部通道真实连通性待负责人输入后按上表解锁。
- `live=false` 保持不变；本地 Docker VM 证据不得被解释为公网可用性证明。
