# 产品化收口复核纠偏

复核日期：2026-12-13（Asia/Shanghai）

结论：**拒绝将当前结果视为“填凭证即可运营”的闭环**。P0、P2、P3 的本地工程证据存在，P1 的加密凭证中心存在，但“后台填写的值进入实际运行时并完成真实供应商动作”尚未闭合。

## 已确认

- `PRODUCT-CLOSEOUT-QUEUE.json` 已将 P0–P4 标记为 `completed`，`readyForCredentials=true`，`live=false`。
- `tests/qc/qc-report.json` 存在，记录 API 挂载 26、端点 245、后台页 27、前台页 37、语言 22、未映射页面 API 0、浏览器 14 条且未跳过。
- `Credential` 使用 AES-256-GCM 密文包，列表和模型序列化会剔除密文，后台路由挂载 `adminAuth`。
- VirtualBox 的 `docker-ubuntu` 已注册并能启动，配置了 `127.0.0.1:2375` 和 `127.0.0.1:2222`。

## 阻断项

### 1. 凭证中心没有运行时投影

`api/services/credential-center.js` 的 `resolve()` 只在凭证中心服务内部导出，支付、邮件、对象存储、转码和运维模块仍直接读取 `process.env`。

已核对的运行时读取点包括：

- `api/config/payment-gateway.js` 读取 `STRIPE_SECRET_KEY`。
- `api/routes/paymentWebhook.js` 读取 `STRIPE_SECRET_KEY` 和 `STRIPE_WEBHOOK_SECRET`。
- `api/services/payments/refund-gateway.js` 读取 `STRIPE_SECRET_KEY`。
- `api/lib/mailer.js` 只检查 `SMTP_URL`/`MAIL_FROM`，真实发送分支仍返回 `transport-not-implemented`。
- `api/services/object-storage.js` 读取 `OBJECT_STORAGE_*`，即使凭证中心已保存值仍返回 `configured=false`，并明确写着 SDK 未实现。
- `api/services/local-transcode.js` 和 worker 读取 `FFMPEG_BIN`/`FFPROBE_BIN`。
- `api/routes/ops.js` 读取 `OPS_TOKEN`。

因此后台凭证表单当前是安全的“密文登记仓”，还不是运行时配置源。填入 Stripe、Resend、对象存储或 worker 值不会自动使对应模块生效。

### 2. 邮件真实传输未实现

`api/lib/mailer.js` 的 `realChannelConfigured()` 只返回布尔值。即使配置了环境变量，`sendEmail()` 仍落库 `channel: 'unconfigured'`、`reason: 'transport-not-implemented'`、`delivered:false`。

这不满足“填凭证后直接运营”的邮件要求。

### 3. 连接测试存在假阳性风险

`api/services/credential-center.js` 的 `httpProbe()` 将任何 HTTP 状态都视为 `result:'ok'`。401、403、404、500 也会通过“连通性测试”，之后可能满足启用前的 `lastTestResult==='ok'`。

Stripe、Resend、Telegram 的目录 URL 和期望状态也没有按供应商语义收紧，当前测试不能证明密钥有效或具备所需权限。

### 4. QC 不是全页面行为验收

`PRODUCT-qc.md` 自身记录了大量页面缺少 loading/error 关键词。`run-full-qc.cjs` 的浏览器矩阵只覆盖 `/`、`/for-you`、`/login`、`/account` 三种视口以及 `/ar/`、`/ur/`，共 14 条检查点。

这可以证明抽样页面的布局和基础可访问性，不能证明 27 个后台页、37 个前台页的每个按钮、表单提交、错误态、空态和分页行为均已实机闭环。

### 5. VPS 和正式外部通道仍未验收

P3 使用 VirtualBox Docker VM、本地自签域名和合成凭证。真实 VPS、DNS、ACME、生产 MongoDB、SMTP、支付、对象存储、CDN、广告和监控仍未执行。

### 5a. Docker VM 复核更正

复核时发现本机确实存在并运行 VirtualBox Docker VM，不能再以“Windows PATH 没有 docker CLI”作为 Docker 缺失结论。已现场确认：

- `D:\VirtualBox\VBoxManage.exe` 版本 `7.2.14r174565`；
- VM `docker-ubuntu` 状态为 `running`；
- NAT Docker API `127.0.0.1:2375` 可达；
- NAT SSH `127.0.0.1:2222` 可达；
- 当前 shell 没有 Docker CLI，VM SSH 用户和密钥仍未确认。

因此 G6 应优先通过 Docker Engine API 或 VM 内 Docker CLI 实跑。SSH 认证缺失只能限制 VM 内原始命令取证，不能跳过可由 2375 完成的真实 Compose 验收。

### 6. 全量 API 仍有 82 个 skip

报告中的 API 结果为 521 tests、439 pass、0 fail、82 skip。skip 有环境门控依据，但不能表述为“全量功能全部执行通过”。

## 必须补齐后才能重新接受

1. 增加运行时凭证投影层。服务启动或请求级配置读取必须从 `Credential` 解密 active 版本，并将值安全提供给支付、邮件、对象存储、转码、OPS、站点和代理模块。不得回写明文到数据库、日志或响应。
2. 邮件接入真实 Resend 或 SMTP 传输，成功、失败、重试和 webhook 结果都要有可复跑测试和脱敏审计。
3. 将连接测试改为供应商语义测试。2xx、认证失败、权限不足、超时和 DNS 失败必须分别处理。启用必须要求正确的供应商级成功结果。
4. 为每个运行时凭证增加“后台保存 → 测试 → 启用 → 服务重启/热加载 → 实际业务动作”集成测试。
5. 把后台 27 页和前台 37 页分成可重跑矩阵，至少为每页覆盖成功、加载、空数据、失败、权限和移动视口状态。启发式报告只能作为发现清单，不能作为通过条件。
6. 在 `docker-ubuntu` 内通过 SSH 或 VM 内 Docker CLI 留下 Engine、Compose、build、up、事务、重启和清理的原始证据。
7. 真实 VPS 和供应商授权凭证到位后，再执行公网 DNS、TLS、支付、邮件、对象存储、广告和监控验收。

## 复核状态

当前应保留为：`READY_FOR_CREDENTIALS`（工程草稿与本地验收），不可标记 `LIVE`，也不能宣称“只填后台凭证即可运营”。
