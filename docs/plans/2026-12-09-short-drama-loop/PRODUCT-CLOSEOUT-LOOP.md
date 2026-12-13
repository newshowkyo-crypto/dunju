# 产品化收口 Loop 套件

这是一套一次启动、连续执行的产品化收口计划。它建立在现有 107 项工程 Loop 之上，目标是把系统做到只等待负责人填写真实凭证即可运营，并完成前后台映射、全页面 QC、Docker VM 验收和 VPS 搬迁准备。机器可读队列见 [PRODUCT-CLOSEOUT-QUEUE.json](PRODUCT-CLOSEOUT-QUEUE.json)。

## 运行方式

把 [PROMPT-PRODUCT-CLOSEOUT.md](PROMPT-PRODUCT-CLOSEOUT.md) 全文交给妙手。启动时要求它从仓库根目录执行，不要逐项等待。

## 运行阶段

| 阶段 | 交付 | 终态证据 | 状态 |
| --- | --- | --- | --- |
| P0 | VirtualBox `docker-ubuntu` 发现、SSH/Docker/Compose 连接和真实冒烟 | `evidence/PRODUCT-docker-vm.md` | 已完成（真实 Docker VM 构建/健康/事务/重启/清理） |
| P1 | 加密凭证中心、供应商健康探针、轮换和审计 | `evidence/PRODUCT-credentials.md` | 已完成（7/7 接口回归、12/12 页面与契约、后台构建通过） |
| P2 | 前后台/API/页面/语言/权限映射与页面 QC | `evidence/PRODUCT-qc.md` | 已完成（245 端点映射、五类角色、14/14 浏览器矩阵） |
| P3 | VPS 预检/Compose/反代/TLS/副本集/迁移索引/备份恢复回滚 | `evidence/PRODUCT-vps.md` | 已完成（Docker VM 16/16 verify；真实 VPS 项 BLOCKED） |
| P4 | 全量回归、真实浏览器矩阵、发布门禁和负责人填写清单 | `evidence/PRODUCT-go-live.md` | 已完成（API 0 fail / 前端 0 fail / config 120/120 / selfboot 13/13 / QC 0 / compose-smoke 0） |

**当前终态：`READY_FOR_CREDENTIALS`（非 `LIVE`）。工程侧交付完成，未提交、未推送、未部署；剩余仅负责人填写真实凭证与外部开通。**

## 负责人只需填写的内容

- 正式域名和 DNS
- VPS 地址、SSH 方式和镜像仓库
- MongoDB 生产连接串
- 站点、API 和后台公开地址
- SMTP 或 Resend
- Stripe 和 Webhook
- S3、R2 或 Spaces、CDN 和 FFmpeg worker
- 广告平台与归因回传
- 社交登录供应商
- 监控告警 Webhook
- 首发市场、版权证明和客服政策
- 是否启用订阅、多支付渠道、配音、社交登录、奖励广告、原生应用和更多市场

## 交付约束

- 凭证中心不返回明文密钥。
- 运行时密钥使用部署主密钥加密，主密钥只在部署环境注入。
- 所有测试使用隔离库和合成主体，真实供应商只在负责人提供授权测试凭证后测试。
- 未提供真实 Docker VM、VPS 或供应商凭证时，只记录阻塞，不伪造已上线。
- 所有阶段完成后标记 `READY_FOR_CREDENTIALS`，而不是 `LIVE`。

## 现有 Docker VM 线索

本机 VirtualBox 注册表已发现：

- 虚拟机名：`docker-ubuntu`
- 配置文件：`D:\VirtualBox\VMs\docker-ubuntu\docker-ubuntu.vbox`
- VirtualBox 主目录：`D:\VirtualBox\VMs`
- 主机仅有 VirtualBox 注册信息，不代表当前 VM 一定正在运行

妙手必须在 P0 重新检查 VM 状态和网络地址，不得根据 Windows PATH 是否存在 `docker.exe` 判断 Docker 是否可用。

## 终态输出

最终必须生成：

- `evidence/PRODUCT-docker-vm.md`
- `evidence/PRODUCT-credentials.md`
- `evidence/PRODUCT-qc.md`
- `evidence/PRODUCT-vps.md`
- `evidence/PRODUCT-go-live.md`
- `docs/runbooks/credential-center.md`
- `docs/runbooks/vps-migration.md`
- `docs/runbooks/go-live.md`
- `docs/plans/2026-12-09-short-drama-loop/PRODUCT-INPUTS.md`

`PRODUCT-INPUTS.md` 只列出负责人需要填写的真实字段、格式、测试按钮和启用条件，不保存真实值。
