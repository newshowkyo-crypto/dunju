# P1 后台凭证中心验收证据

日期：2026-12-13（Asia/Shanghai）
阶段：产品化收口 · P1「后台凭证中心与供应商健康探针」
状态：代码与隔离验收完成；真实凭证值仍等待负责人填写。未 LIVE、未部署。

## 一、实际交付文件（与启动提示词的等价映射）

| 启动提示词入口 | 实际实现 | 说明 |
| --- | --- | --- |
| `admin/pages/credentials.js` | `admin/pages/credentials.js` | 分组表单、草稿保存、真实连接测试、启用/停用/轮换、历史回滚、脱敏导出、部署配置导入 |
| `api/models/ProviderCredential.js` | `api/models/Credential.js` + `api/models/CredentialHistory.js` + `api/models/CredentialAudit.js` | 当前值密文、可回滚历史快照、查看审计三者分离 |
| `api/routes/admin/credentials.js` | `api/routes/credentials.js`（挂载于 `/api/admin/credentials`） | 全程 `adminAuth` |
| `api/services/credential-vault.js` | `api/lib/credential-vault.js` | AES-256-GCM + SHA-256 域分隔派生 |
| `api/services/provider-health.js` | `api/services/credential-center.js` 内真实探针 | TCP / HTTP / 格式三类探针 |
| `api/lib/credential-policy.js` | `api/lib/credential-policy.js` | 启用前密钥前缀、格式、占位值校验 |
| 目录 | `api/lib/credential-catalog.js` | 十组字段、用途、敏感标记与测试策略 |
| 页面契约 | `frontend/test/credentials-page.test.cjs` | 5/5 |
| 安全契约 | `tests/config/credential-contract.test.cjs` | 7/7 |

## 二、功能矩阵

- 十组：站点与 SEO、邮件（SMTP/Resend）、支付、对象存储与 CDN、FFmpeg/Worker、广告归因 UTM、社交登录、通知客服、监控告警日志备份、VPS/仓库/Compose/反代。
- 写操作：保存草稿、测试连接、启用、停用、轮换、回滚、显式清除。
- 空值保护：空字符串且未传 `clear=true` → `409 CREDENTIAL_EMPTY_VALUE_REJECTED`，旧值不变。
- 启用门槛：最近一次测试必须为 `ok`，否则 `409 CREDENTIAL_TEST_REQUIRED`；再经密钥前缀/格式/占位策略校验。
- 审计：写操作进入 `CredentialHistory`（版本、动作、掩码、操作人）；查看目录/状态进入 `CredentialAudit`；两者均不含明文。
- 脱敏：GET/list/history/audit 均无 `value`/`iv`/`tag`/`data`/`valueSnapshot`；只返回尾部掩码、状态、版本、测试结论。
- 生产失败关闭：`NODE_ENV=production` 缺少 `CREDENTIAL_MASTER_KEY`（长度 ≥32、非占位）即拒绝启动；compose 以 `${CREDENTIAL_MASTER_KEY:?...}` 强制注入。

## 三、验收命令与退出码

| 命令 | 结果 | 日志 |
| --- | --- | --- |
| `cd api && L80_API_PORT=18280 npm test` | 521 tests / 439 pass / **0 fail** / 82 skipped，EXIT=0 | `PRODUCT-p1-api-default.log` |
| `cd api && npm run test:selfboot` | 13/13 套件、102 tests / **102 pass / 0 fail**，EXIT=0 | `PRODUCT-p1-selfboot.log` |
| `cd api && node --test test/credential-center.test.js` | 7/7 pass，EXIT=0（真实本地 TCP 探针 + 隔离 Mongo） | `PRODUCT-p1-credential-center.log` |
| `node --test frontend/test/credentials-page.test.cjs tests/config/credential-contract.test.cjs` | 12/12 pass，EXIT=0 | `PRODUCT-p1-contracts.log` |
| `cd admin && npm run build` | EXIT=0，`/credentials` 17.4 kB 静态路由 | `PRODUCT-p1-admin-build.log` |

说明：本机 Docker VM 的 VirtualBox 进程占用 `18180` 等端口，故全量 API 使用文档已支持的 `L80_API_PORT=18280` 覆盖；未 kill 未知进程。默认自举矩阵的固定端口未被占用。

## 四、真实性与边界

- 已真实执行：隔离 MongoDB（每次运行独立库名并守卫删除）、本地合成 TCP 服务探测、后台 HTTP 接口、AES-GCM 密文读写与 AAD 篡改失败、管理后台构建。
- 未执行（外部输入）：真实 SMTP/Resend、Stripe/Razorpay/Flutterwave、S3/R2/DO Spaces/CDN、FFmpeg worker、AdMob/归因、Google/Apple、Telegram/WhatsApp、真实 VPS/镜像仓库的连接与投递。后台已提供对应字段、测试入口和失败关闭规则；缺失时保持草稿/未启用，不伪造成功。
- `deploy/.env.product-p0.tmp` 仅含合成 staging 值且已补齐主密钥；验收后删除。真实密钥不得入聊天、代码、日志、截图或分析事件。
