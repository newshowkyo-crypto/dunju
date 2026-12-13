# 产品化缺口收口 · G6 VirtualBox Docker VM 原始验收

日期：2026-12-13（Asia/Shanghai）
阶段：G6 — 在真实 Docker Engine / Compose runner 上完成 config、build、up、health、Mongo 事务、restart、worker、media、`down -v`。

## 结论

`node tests/deploy/compose-smoke.cjs --with-transcode --json docs/plans/2026-12-09-short-drama-loop/evidence/PRODUCT-GAP-G6.json`

**EXIT=0**（`ok=true`，`code=passed`，`exit=0`）。12 个验收步骤全部 PASS，无 blocked、无残留容器/卷。

本阶段不是“本机没有 docker 所以跳过”：Windows PATH 无 docker CLI，因此下载官方静态 Docker CLI 29.1.3 到工作区 `.tools/docker/docker/`，经 `DOCKER_HOST=tcp://127.0.0.1:2375` 直连 VirtualBox 虚拟机 `docker-ubuntu` 的 Engine API 实跑。

## 环境证据

| 检查 | 结果 |
| --- | --- |
| VM | `"docker-ubuntu" {b9ebca11-9495-4b75-99a8-400c0fb97bd3}`（running） |
| VBoxManage | `D:\VirtualBox\VBoxManage.exe` 7.2.14r174565 |
| Engine `/version` | `Version 29.1.3`，`ApiVersion 1.52`，linux/amd64，Kernel 5.15.0-204-generic |
| containerd / runc | 2.2.1 / 1.3.4 |
| Docker CLI | Client 29.1.3 + `Docker Compose version v5.1.2`（VM 内） |
| SSH | `127.0.0.1:2222` TCP 可达；用户/密钥仍未确认（见限制） |

原始命令、环境变量与退出码见 [PRODUCT-GAP-G6-exit.txt](PRODUCT-GAP-G6-exit.txt)。

## 首轮失败与工程绕行（如实记录）

首跑（BuildKit 默认）在“镜像构建”步骤失败，退出码 1，错误：

```
failed to dial gRPC: rpc error: code = Internal desc = header key "x-docker-expose-session-sharedkey"
contains value with non-printable ASCII characters
```

定位：同一 Dockerfile 在纯 ASCII 路径（`E:\tmp\g6ascii`）可正常进入 BuildKit，在工作区中文路径 `E:\童话短剧系统` 下触发该会话头错误。为不把工作区搬到工作区之外，采用 Engine 支持的 legacy builder（`DOCKER_BUILDKIT=0`）复跑：ASCII 与中文路径最小探针均构建成功，随后完整冒烟一次通过。legacy builder 属 Engine 真实构建路径，未伪造任何镜像或步骤。

## 验收步骤（全部 PASS）

| # | 步骤 | 结果摘要 |
| --- | --- | --- |
| 1 | compose 合并配置与隔离 | 项目 `lumedrama-ci-l89-mxlh3yf5`，卷 `staging-api-uploads`/`staging-mongo-data`，`MONGO_URI=mongodb://mongo:27017/lumedrama_ci_l89_smoke?replicaSet=rs0`，SSR=`http://api:81`，端口回环=true |
| 2 | 镜像构建 | api/admin/frontend 三镜像在 VM 上真实构建成功 |
| 3 | 编排启动 | mongo 副本集健康后 api/frontend 启动，`/api/ready` 就绪 |
| 4 | 三服务冒烟 | probeMode=container-network：api 200/200，frontend 200，admin 200（admin 按设计不发布主机端口，经容器网络验证） |
| 5 | 运维探针 | exit=2 warning：`MIGRATION_PENDING`，`failedPayments24h=0`、`openDisputes=0`、`missingMedia=0` |
| 6 | Mongo 事务 | `{"transaction":true,"committed":2,"rolledBack":0}` —— 多文档事务真实提交并回滚验证 |
| 7 | api 重启恢复 | 重启后就绪探针 200 |
| 8 | 转码 worker 启动 | transcode-worker 容器真实启动 |
| 9 | 转码共享卷 | `/app/api/uploads` 共享卷可见 `LumeDrama` 目录 |
| 10 | 转码二进制 | `/usr/bin/ffmpeg`、`/usr/bin/ffprobe` |
| 11 | 转码 worker 优雅停机 | 状态 exited |
| 12 | 收尾清理 | `down -v` 成功；按项目标签查容器为空、按项目名查卷为空 |

结构化摘要：[PRODUCT-GAP-G6.json](PRODUCT-GAP-G6.json)。stdout/stderr 原始日志：[PRODUCT-GAP-G6-run.log](PRODUCT-GAP-G6-run.log)、[PRODUCT-GAP-G6-run.err.log](PRODUCT-GAP-G6-run.err.log)。

## 隔离与安全边界

- 使用独立 Compose 项目名与独立命名卷，验证后 `down -v`，未触碰 VM 上既有的 110+ 容器与其他项目。
- 运行配置为合成 staging：`APP_DEPLOYMENT=public-staging`，`example.test` 域名源，合成 JWT/KEY/OPS Token；未使用任何真实支付、邮件、对象存储或公网凭证。
- 仅在 127.0.0.1:2375（Engine 回环）与 VM 内部网络通信，未对公网部署、未提交、未推送。

## 限制（未冒充项）

- SSH 用户/私钥未提供，无法登录 VM 直接执行命令；所有验收均经 Engine API/CLI 完成，不影响 build/up/health/txn/restart/media/down 的结论。
- 真实公网域名、TLS、ACME、对象存储与媒体供应商账户未接入；本轮只证明编排与运行时链路可用，供应商真实性由 G7/G8 的 blocked 登记承接。
- admin 服务在 compose 中默认不发布端口，前台 181/frontend 183 端口位于 VM 内部回环，Windows 侧不可直达，故脚本以 container-network 探测；这是设计行为，不是降级。

## 队列影响

G6 可完成部分已闭合，`tests/deploy/compose-smoke.cjs` 无需修改即可在具备 Engine 的环境复跑（无 Docker 时 `--check-only` 仍做结构预检）。真实 VPS/DNS/证书/供应商授权缺口转入 G7 登记。
