# 产品化收口纠偏启动提示词

你现在负责修复并重新验收 `E:\童话短剧系统` 的产品化收口断链。不要把现有 P0–P4 的 completed 标记当成通过依据，先读取：

```powershell
cd E:\童话短剧系统
Get-Content docs/plans/2026-12-09-short-drama-loop/evidence/PRODUCT-CLOSEOUT-REVIEW-2026-12-13.md
Get-Content docs/plans/2026-12-09-short-drama-loop/PRODUCT-CLOSEOUT-QUEUE.json
```

连续完成以下纠偏，不能在第一个阶段后停止：

1. 实现 active `Credential` 到运行时模块的安全读取层。覆盖 Stripe/Webhook/退款、Resend/SMTP、对象存储、FFmpeg/FFprobe、OPS_TOKEN、站点/CORS/地区和告警。支持启动前加载或明确的热加载策略，并写“后台保存→测试→启用→重启或热加载→实际动作”集成测试。
2. 接入真实邮件传输适配器。Resend 使用 HTTPS API，SMTP 使用受控 SMTP 客户端或已批准依赖。发送成功、失败、重试、脱敏、outbox 状态和管理员审计必须闭环。
3. 收紧供应商测试。HTTP 探针不能把任意 4xx/5xx 当成功。Stripe、Resend、Telegram、对象存储、CDN、VPS、Webhook 按供应商语义断言认证和权限。连接失败不得启用。
4. 实现对象存储真实 adapter 接口和 CDN 配置接线。缺凭证时保持 fail-closed，凭证启用后可上传、读取、转码、发布和回收。
5. 扩充 QC 为页面矩阵。逐一覆盖所有后台页和前台页的成功、加载、空、失败、权限、保存回读和移动视口。启发式缺关键词只做发现，不得作为通过条件。
6. 通过 `D:\VirtualBox\VBoxManage.exe` 检查 `docker-ubuntu`，优先 SSH 进入 VM 执行 Docker Engine、Compose 和 staging 真实冒烟。保存原始脱敏日志。
7. 真实 VPS 和供应商凭证未提供时，保持 blocked 并写清输入。不得伪造公网、付款、邮件、广告、对象存储或 CDN 成功。

每个阶段先 RED 再 GREEN，相关回归和全量测试必须串行执行。最终只有在运行时映射、邮件传输、供应商测试、对象存储、全页 QC 和真实 Docker 证据全部成立时，才可把状态更新为 `READY_FOR_CREDENTIALS`。在此之前保持非 LIVE，并生成新的 `PRODUCT-CLOSEOUT-REPAIR.md` 证据。
