# P0 · VirtualBox Docker VM 产品化验收

- 阶段：产品化收口阶段一（Docker VM）
- 日期：2026-12-12
- 状态：**DONE**（真实 Docker Engine / Compose / Mongo 副本集 / staging 栈构建与运行验证；SSH shell 未具备可用凭据，改用 Docker Engine TCP 完成更强证据）
- 环境：Windows 10、VirtualBox **7.4.14**、VM `docker-ubuntu`（Ubuntu 24.04，已注册并运行）、Docker Engine **29.1.3**、Compose **v2.44.10**、MongoDB `mongo:7.0`

## 1. VM 发现与网络

| 项 | 实测 |
| --- | --- |
| VBoxManage | `D:\VirtualBox\VBoxManage.exe --version` → 7.4.14 |
| 注册/运行 | `list vms` 含 `docker-ubuntu`；`list runningvms` 显示 running；本次会话开始时由 `--type headless` 启动并确认 |
| 网卡 | NAT `nic1`；存在 host 127.0.0.1 → guest 的 NAT 转发 |
| 端口转发 | `ssh`：host `127.0.0.1:2222` → guest `:22`；`docker`：host `127.0.0.1:2375` → guest `:2375`（VBoxManage `showvminfo --machinereadable`） |
| Docker TCP | `curl http://127.0.0.1:2375/version` → Server Version **29.1.3**，EXIT=0 |
| SSH | 未取得可用账号/授权密钥（VirtualBox 配置、仓库证据与本机 SSH 目录均无记录）；未用猜测口令。Docker 验收通过官方 Docker CLI 走 Engine TCP 完成 |

访问方式：本机 Docker CLI `C:\Users\Administrator\.codex\tools\docker-29.1.3\docker\docker.exe` + `DOCKER_HOST=tcp://127.0.0.1:2375`（真实容器/卷/网络）。

## 2. 构建期缺陷与修复（TDD）

在 VM 上首次 `docker compose build` 暴露三个真实 Dockerfile 缺陷，均按先 RED 后 GREEN 修复并加回归用例 `api/test/docker-build-deps.test.js`：

1. **前端构建缺 devDependencies**：构建阶段 `ENV NODE_ENV=production` 后 `npm ci` 跳过 tailwindcss/postcss，`next build` 报 `Cannot find module 'tailwindcss'`。修复：`frontend/Dockerfile` 构建阶段改为 `npm ci --include=dev`。
2. **prod-deps 阶段无 WORKDIR**：新 `FROM` 重置工作目录，`cd frontend && npm ci` 产物落到 `/frontend/node_modules`，运行期 COPY `/app/frontend/node_modules` 失败。修复：frontend/admin 的 prod-deps 阶段补 `WORKDIR /app`。
3. **runtime 阶段无 WORKDIR**：`./frontend/...`、`./admin/...` 落到根目录，运行镜像 `/app/frontend` 为空，容器 crash-loop。修复：两个 runtime 阶段补 `WORKDIR /app`。

证据：`PRODUCT-p0-red.log`、`PRODUCT-p0-red2.log`（测试边界修正）、`PRODUCT-p0-red3.log`、`PRODUCT-p0-red4.log`、`PRODUCT-p0-green.log`（3/3，EXIT=0）。

> 另记环境怪癖：Windows 客户端默认 BuildKit 对远端 daemon 报 `header key x-docker-expose-session-sharedkey ... non-printable`；本次使用 `DOCKER_BUILDKIT=0`（legacy builder）完成构建。Linux VPS 不受影响，属本机客户端/daemon 通道问题，不是仓库缺陷。

## 3. 验收命令与结果（全部实跑）

| # | 命令（cwd=`deploy`，合成 env `.env.product-p0.tmp`） | 结果 | 退出码 |
| --- | --- | --- | --- |
| 1 | `docker compose -f compose.yaml -f compose.staging.yaml --env-file .env.product-p0.tmp config` | 配置校验通过 | 0 |
| 2 | `... build`（首轮，BuildKit） | 失败：BuildKit 会话头错误 | 1 |
| 3 | `... build`（修复 devDeps 前） | 失败：tailwindcss 缺失 | 1 |
| 4 | `... build`（修复 WORKDIR 后，DOCKER_BUILDKIT=0） | api/frontend/admin/worker 镜像构建成功 | 0 |
| 5 | `... --profile transcode up -d` | mongo/api healthy，frontend/admin/worker Up | 0 |
| 6 | 容器内探针 | api health/ready 200；frontend `/`、`/search` 200 HTML；admin `/login` 200 | 0 |
| 7 | mongosh 多文档事务 | `TX_OK {"_id":"p0-tx-1","n":2}` | 0 |
| 8 | `... restart api` + 轮询 `/api/ready` | 恢复 200（约数秒内） | 0 |
| 9 | worker 日志 | `mode=daemon driver=local configured=true blockedReason=""`，连续 `run` 心跳 | 0 |
| 10 | `... --profile transcode down -v` | 容器/网络/mongo-data/api-uploads 卷清理完成 | 0 |

## 4. 证据文件

- [PRODUCT-p0-config.log](PRODUCT-p0-config.log)：compose config
- [PRODUCT-p0-build.log](PRODUCT-p0-build.log)、[PRODUCT-p0-build2.log](PRODUCT-p0-build2.log)：构建过程与最终成功
- [PRODUCT-p0-up3.log](PRODUCT-p0-up3.log)：up -d
- [PRODUCT-p0-health3.log](PRODUCT-p0-health3.log)：六路服务探针
- [PRODUCT-p0-transaction2.log](PRODUCT-p0-transaction2.log)：副本集事务
- [PRODUCT-p0-restart2.log](PRODUCT-p0-restart2.log)：API 重启恢复
- [PRODUCT-p0-worker-final.log](PRODUCT-p0-worker-final.log)：worker 状态与日志
- [PRODUCT-p0-down-final.log](PRODUCT-p0-down-final.log)：down -v 清理
- [docker-build-deps.test.js](../../../../api/test/docker-build-deps.test.js)：Dockerfile 构建路径回归 3/3

## 5. 边界

- staging 域名为合成 `*.example.com`，仅用于容器间站点源与 CORS 校验；未做公网 DNS/HTTPS。
- worker 以本地 ffmpeg driver 在镜像内验证连接与心跳；真实对象存储凭据/桶未提供，外部转码存储链路仍待负责人输入（阶段三 L49）。
- SSH shell 未直接登录（无授权凭据）；所有 Docker 操作经 Engine API 真实执行，可复跑。
- 临时合成 env 与脚本位于 `deploy/`，验收完成后删除。
