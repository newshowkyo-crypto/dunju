# 产品化收口负责人输入表

- **当前状态：`READY_FOR_CREDENTIALS`**（工程侧完成，未部署、未上线）
- 此文件只记录字段定义，不填写真实密钥。真实值应在后台凭证中心或部署环境中录入。

## 部署前最后输入（对应 `deploy/vps/.env.template` 与 `deploy/vps/vps.cjs`）

| 类别 | 字段 | 录入位置 | 验证方式 |
| --- | --- | --- | --- |
| 域名 | H5/API/后台域名与 DNS A/AAAA 或 CNAME | 部署环境 + DNS 服务商 | `vps.cjs preflight`、Caddy 证书签发 |
| 域名 | ACME 邮箱、`VPS_TLS_MODE`（dnschallenge/internal） | 部署 `.env` | HTTPS 探针与证书链检查 |
| VPS | SSH Host/Port/User、镜像仓库、Compose 项目、反代主机 | 后台凭证中心 · VPS 与反代 | TCP 测试、VPS 预检、镜像拉取和回滚 |
| 数据库 | MongoDB 生产连接串 | VPS 环境（不写入普通 Setting） | `/api/ready`、事务和备份恢复 |
| 安全 | `CREDENTIAL_MASTER_KEY`（≥32 位随机值）、`JWT_SECRET`、`CLIENT_KEY`、`ADMIN_KEY`、`OPS_TOKEN` | 部署 Secret / `.env`，compose 强制注入 | 加密凭证解密与轮换检查 |
| 备份 | 备份保留策略、异地 Bucket/端点 | 部署环境 + 后台凭证中心 | `vps.cjs backup/snapshot/restore/rollback` |
| 站点 | H5/API/后台公开 HTTPS 地址、CORS、代理信任主机 | 后台凭证中心 · 站点与 SEO | 格式测试、邮件链接检查、SEO/CORS 回归 |

## 必填部署输入

| 类别 | 字段 | 录入位置 | 验证方式 |
| --- | --- | --- | --- |
| 站点 | H5 公网 HTTPS 地址 | 后台凭证中心 · 站点与 SEO | 格式测试、邮件链接检查、SEO 检查 |
| 站点 | 后台公网 HTTPS 地址 | 后台凭证中心 · 站点与 SEO | 格式测试、CORS、后台登录 |
| 站点 | API 地址 / CORS / 代理信任主机 | 后台凭证中心 · 站点与 SEO | 跨域与代理边界回归 |
| 数据库 | MongoDB 生产连接串 | VPS 环境（不写入普通 Setting） | `/api/ready`、事务和备份恢复 |
| 安全 | `CREDENTIAL_MASTER_KEY`（≥32 位随机值） | 部署 Secret / `.env`，compose 强制注入 | 加密凭证解密与轮换检查 |
| VPS | SSH Host/Port/User、镜像仓库、Compose 项目、反代主机 | 后台凭证中心 · VPS 与反代 | TCP 测试、VPS 预检、镜像拉取和回滚 |

## 供应商输入（均在后台「凭证中心」逐项填写并测试）

| 组 | 负责人需填写 | 测试/启用条件 |
| --- | --- | --- |
| 邮件 | SMTP Host/Port/User/Password/From 或 Resend Key；回复地址 | TCP/HTTP/格式测试通过；测试投递与链接点击 |
| 支付 | Stripe Secret/Publishable/Webhook、Razorpay、Flutterwave、模式 | HTTP 探针 + 前缀策略；测试支付、Webhook、退款 |
| 存储与 CDN | S3 Bucket/Region/Endpoint/Access/Secret、R2 Account、DO Space、CDN Base | Endpoint/CDN HTTP 探测；上传、转码、播放 |
| 媒体 | FFmpeg/FFprobe 路径、Worker URL、共享卷 | 路径格式与 Worker HTTP；分档、发布、故障恢复 |
| 广告归因 | AdMob App ID、广告位 JSON、归因 Webhook、UTM JSON、归因窗口/同意策略 | Webhook HTTP；同意、回传、退款补偿 |
| 社交登录 | Google Client ID/Secret、Apple Client ID/Private Key、回调地址 | 前缀/PEM 策略；登录、撤销、账号绑定 |
| 通知客服 | FCM、OneSignal、Telegram Token、WhatsApp 号码、站内消息/客服地址 | Telegram HTTP；真实通知抽样 |
| 监控运维 | 健康检查 URL、告警 Webhook、日志端、备份 Bucket、监控令牌 | HTTP 探测；健康、错误、转码和支付告警演练 |

未测试通过的字段保持「草稿」，不会被运行期解析为已启用；空值不会覆盖既有生效凭证。

## 业务决定

- 首发国家和地区
- 首发语言
- 币种和税务规则
- 版权片单和地区发行范围
- 是否启用订阅
- 是否启用其他支付渠道
- 是否启用配音
- 是否启用社交登录
- 是否启用奖励广告
- 是否交付原生应用
- 是否扩展更多市场

每个决定必须在后台或发布记录中留有审批人、时间和版本号。
