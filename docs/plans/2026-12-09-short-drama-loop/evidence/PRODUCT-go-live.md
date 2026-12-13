# P4 · 上线前全量验收与 READY_FOR_CREDENTIALS

- 阶段：产品化收口阶段五（上线前验收）
- 日期：2026-12-13
- 状态：**READY_FOR_CREDENTIALS**（工程侧完成；未部署、未上线、未提交、未推送）
- 环境：Windows 10、Node v24.18.0、VirtualBox `docker-ubuntu`（Docker Engine 29.1.3 / Compose 5.1）、隔离 MongoDB 与合成账号、仅回环地址

## 1. 终态结论

代码、后台、部署脚本、页面 QC、前后台映射、验收入口与证据已齐；剩余事项只包括：

1. 负责人在后台凭证中心填写真实供应商值并逐项测试启用；
2. 提供 VPS 地址/SSH/镜像仓库与域名 DNS/ACME；
3. 提供 MongoDB 生产连接串、`CREDENTIAL_MASTER_KEY` 等部署密钥；
4. 业务决定（首发市场/语言/币种/版权/订阅/支付渠道/配音/社交登录/奖励广告/原生应用）；
5. 外部开通与正式资源（对象存储桶、FFmpeg worker、广告账户、监控告警通道）。

上述任何一项未完成前，状态保持 `READY_FOR_CREDENTIALS`，**不是 `LIVE`**。

## 2. 全量命令与退出码

| # | 命令 | 结果 | 退出码 |
| --- | --- | --- | --- |
| 1 | `node --test --test-concurrency=1 api/test/*.test.js` | tests 521 / pass 439 / **fail 0** / skip 82（需隔离库的 82 项按环境门控跳过，未冒充通过） | 0 |
| 2 | `node --test --test-concurrency=1 frontend/test/*.test.cjs` | tests 67 / pass 62 / **fail 0** / skip 5 | 0 |
| 3 | `node --test --test-concurrency=1 tests/config/*.test.cjs` | tests 120 / pass 120 / **fail 0**（含本轮新增 compose-smoke 契约 5 项） | 0 |
| 4 | `node api/scripts/selfboot-tests.cjs` | 13/13 通过，失败 0 | 0 |
| 5 | `node tests/qc/run-full-qc.cjs` | `ok=true`，映射计数见第 3 节，浏览器 14/14 | 0 |
| 6 | `npm run build`（frontend） | 生产构建成功 | 0 |
| 7 | `npm run build`（admin） | 生产构建成功 | 0 |
| 8 | `node tests/deploy/compose-smoke.cjs --with-transcode --json evidence/PRODUCT-go-live-compose-smoke.json` | 12/12 步通过，`probeMode=container-network`，清理无残留 | 0 |

复跑命令（第 8 项需先设置 Docker VM 通道）：

```bash
cd E:/童话短剧系统
export PATH="/c/Users/Administrator/.codex/tools/docker-29.1.3/docker:$PATH"
export DOCKER_HOST=tcp://127.0.0.1:2375
export DOCKER_BUILDKIT=0
node tests/deploy/compose-smoke.cjs --with-transcode \
  --json docs/plans/2026-12-09-short-drama-loop/evidence/PRODUCT-go-live-compose-smoke.json
```

说明：本机 Docker CLI 通过 VirtualBox NAT 连接 `docker-ubuntu`，发布的 `127.0.0.1:181/182/183` 绑定在 daemon 宿主机回环而非 Windows 客户端。冒烟因此按拓扑自动选择 `container-network` 探针（容器网络内 API/前端/后台 HTTP 全通），发布端口绑定仍由合并配置断言校验；本地 daemon 运行时自动退回发布端口直连，不弱化断言。

## 3. QC 映射与真实浏览器矩阵

`tests/qc/run-full-qc.cjs` 输出（`tests/qc/qc-report.json`，EXIT=0）：

| 指标 | 值 |
| --- | --- |
| API 挂载 | 26 |
| API 端点 | 245 |
| 后台页面 | 27 |
| 前台页面 | 37 |
| 语言 | 22 |
| 未映射页面 API | **0** |
| 死菜单 | 0 |

五类用户运行态全部符合预期：

| 角色 | 结果 |
| --- | --- |
| 游客 | 首页 200，受保护页 401 |
| 普通用户 | 注册 200，资料 200，邮箱已验证 |
| 封禁用户 | 登录 403 `ACCOUNT_BLOCKED` |
| 未验证用户 | 登录 200，资料 200，邮箱未验证 |
| 无权限 | 401 `INVALID_KEY` |

浏览器矩阵：桌面/平板/手机共 14 个检查点，全部 200、无横向溢出、无未命名按钮/未标记输入/缺 alt 图片，无障碍问题 0，截图见 [PRODUCT-qc-screens](PRODUCT-qc-screens)。

## 4. compose 冒烟明细（EXIT=0）

12 步全部 PASS：

1. compose 合并配置与隔离：项目名唯一、独立卷 `staging-mongo-data`/`staging-api-uploads`、`MONGO_URI` 指向合成库、SSR 源 `http://api:81`、端口显式回环；
2. 镜像构建：api/frontend/admin 成功；
3. 编排启动：mongo/api healthy；
4. 三服务冒烟：`mode=container-network` api health/ready 200/200、frontend 200、admin 200；
5. 运维探针：健康且业务探针 ok（仅 `MIGRATION_PENDING` 警告，新隔离库未应用迁移属预期）；
6. Mongo 事务：提交 2 条、回滚 0 条残留；
7. api 重启恢复：轮询就绪探针 200；
8. 转码 worker 启动；
9. 转码共享卷可见；
10. `/usr/bin/ffmpeg`、`/usr/bin/ffprobe` 存在；
11. worker 优雅停机为 exited；
12. `down -v --remove-orphans --profile transcode` 后容器/卷无残留。

## 5. 本轮缺陷修复（TDD）

均为先暴露失败再修复并加回归断言：

1. `composeFileArgs()`：每份 `-f` 独立，修复第二份编排被当成子命令；
2. 合并配置断言改查 `frontend.SERVER_API_BASE`，并在 `--with-transcode` 时带 profile 读取 worker；
3. 远端 docker VM 的容器网络探针模式（本地仍走发布端口，无静默降级）；
4. ops 探针退出码 2（健康但有告警）不再误判为失败，未就绪/未鉴权仍失败；
5. Mongo 事务内联脚本多余大括号导致语法错误，抽为 `mongoTxnScript()` 并加语法/语义回归；
6. 重启后 health 状态滞后改为轮询真实 `/api/ready`；
7. `down` 补 `--profile transcode`，消除已停 worker 残留；
8. 所有 `waitForService` 调用改为 `await`，消除主流程退出后的未处理拒绝。

回归用例：[compose-smoke-contract.test.cjs](../../../../tests/config/compose-smoke-contract.test.cjs) 5/5、[deploy-smoke-results.test.cjs](../../../../tests/config/deploy-smoke-results.test.cjs) 更新事务脚本匹配后通过。

## 6. BLOCKED / 仅缺负责人输入

| 阻塞项 | 最小解锁条件 |
| --- | --- |
| 真实 VPS 部署与 HTTPS | VPS 地址、SSH 或 runner、域名 DNS/ACME 权限；部署脚本已就绪并本机 Docker VM 验收 |
| 生产数据库 | MongoDB 生产连接串；迁移/索引同步/备份恢复已脚本化 |
| 邮件投递 | SMTP 或 Resend 授权测试凭证；回环测试投递已验证模板链路 |
| 支付 | Stripe/Razorpay/Flutterwave 测试密钥与 Webhook；沙箱边界已实现 |
| 媒体 | S3/R2/Spaces 桶与 CDN、FFmpeg worker 共享卷；worker 已验证 ffmpeg/ffprobe 与优雅停机 |
| 广告/归因 | 广告平台 App ID、广告位 JSON、归因 Webhook |
| 社交登录/通知/监控 | 各供应商测试凭证与告警 Webhook |
| 正式内容 | 片单、版权证明、首发市场与客服政策 |

未提供真实值时不伪造投递、对象存储、支付、广告或 worker 成功。

## 7. 交付证据

- [PRODUCT-go-live-api.log](PRODUCT-go-live-api.log)、[PRODUCT-go-live-frontend.log](PRODUCT-go-live-frontend.log)
- [PRODUCT-go-live-config.log](PRODUCT-go-live-config.log)、[PRODUCT-go-live-selfboot.log](PRODUCT-go-live-selfboot.log)
- [PRODUCT-go-live-qc.log](PRODUCT-go-live-qc.log)、[PRODUCT-qc.md](PRODUCT-qc.md)
- [PRODUCT-go-live-compose-smoke.json](PRODUCT-go-live-compose-smoke.json)、[PRODUCT-go-live-compose-smoke-final.log](PRODUCT-go-live-compose-smoke-final.log)
- [PRODUCT-go-live-frontend-build.log](PRODUCT-go-live-frontend-build.log)、[PRODUCT-go-live-admin-build.log](PRODUCT-go-live-admin-build.log)
- 上游阶段证据：[PRODUCT-docker-vm.md](PRODUCT-docker-vm.md)、[PRODUCT-credentials.md](PRODUCT-credentials.md)、[PRODUCT-vps.md](PRODUCT-vps.md)

## 8. 边界声明

- 仅使用 127.0.0.1、隔离 MongoDB、合成账号与示例域名；未连接真实生产数据。
- 未提交、未推送、未部署；未标记 `LIVE`。
- 真实 VPS/HTTPS/供应商链路仍需在负责人提供值后按 [go-live.md](../../../runbooks/go-live.md) 执行并留存新证据。
