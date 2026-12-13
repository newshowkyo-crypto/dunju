# 上线手册（P3/P4）

本手册定义从 `READY_FOR_CREDENTIALS` 到正式运营的执行顺序。**当前终态不是 LIVE**：代码、后台、部署脚本、页面 QC、前后台映射与验收入口已就绪，仍缺真实外部凭证、VPS/域名和负责人决策。

## 1. 上线前门禁（全部必须通过）

- [ ] `node tests/qc/run-full-qc.cjs` EXIT=0（静态映射 + 隔离栈五类角色 + 浏览器矩阵）
- [ ] `cd api && L80_API_PORT=<空闲端口> npm test` EXIT=0（skip 仅限显式自举套件）
- [ ] `node --test --test-concurrency=1 "tests/config/*.test.cjs"` EXIT=0
- [ ] `node --test --test-concurrency=1 "frontend/test/*.test.cjs"` EXIT=0
- [ ] `npm --prefix admin run build` / `npm --prefix frontend run build` EXIT=0
- [ ] `node deploy/vps/vps.cjs preflight --env-file deploy/.env.product` EXIT=0
- [ ] `node deploy/vps/vps.cjs verify --env-file deploy/.env.product --with-transcode` EXIT=0
- [ ] 数据库 `migrate.js --status` 与代码迁移清单一致；索引同步已 apply
- [ ] 备份与恢复演练各至少一次，回滚演练有起止时间与退出码留档

任一失败不得进入发布步骤；`PARTIAL` 不写成 PASS。

## 2. 负责人填写顺序（凭证中心）

进入后台「凭证中心」，按组填写并逐项「测试连接」→「启用」；未通过测试的字段保持草稿，空值不会覆盖既有配置。

1. 站点/SEO：域名、公开地址、索引白名单
2. SMTP 或 Resend：发信与回执
3. Stripe/Webhook：`sk_live_...`、`pk_live_...`、Webhook 签名，Stripe 后台填 `https://<API_DOMAIN>/api/webhook/stripe`
4. S3/R2/DO Spaces、CDN、`UPLOAD_BASE`
5. FFmpeg/FFprobe/worker：真实对象存储驱动参数
6. 广告平台与归因回传、UTM
7. Google/Apple 社交登录
8. 通知/客服/Telegram/WhatsApp
9. 健康检查/告警 Webhook/日志/备份
10. VPS/SSH/镜像仓库/Compose/反代（运维侧，不入凭证密文时按字段约定）

主密钥 `CREDENTIAL_MASTER_KEY` 只经部署环境注入，不在后台输入；轮换主密钥需要灾备方案，当前版本未实现明文迁移，务必先备份。

## 3. DNS 与证书切换

1. 三个域名 A 记录指向 VPS，TTL 调低以便回退。
2. `VPS_TLS_MODE=acme` + 真实 `ACME_EMAIL`，首次 `up -d` 由 Caddy 签发；失败时保留旧站/旧证书，不得直接切流。
3. 证书签发成功后再把负载均衡/CDN 源切到 VPS；H5/API/后台分别验证 200 与 Set-Cookie/HSTS。
4. Webhook、邮件链接、OAuth 回调一次性改为新 HTTPS 域名。

## 4. 发布与监控

```bash
node deploy/vps/vps.cjs snapshot --env-file deploy/.env.product --out deploy/snapshots
docker compose -f deploy/compose.yaml -f deploy/compose.vps.yaml --env-file deploy/.env.product up -d --build
node deploy/vps/vps.cjs verify --env-file deploy/.env.product --with-transcode
node deploy/vps/vps.cjs alert-smoke --base https://<API_DOMAIN> --ops-token "$OPS_TOKEN"
```

观察窗口建议 ≥30 分钟：错误率、`/api/ready` 503 次数、支付失败流水、媒体上传/转码心跳、邮件 outbox 分类。异常时先 `alert-smoke` 取证，再决定容器层回滚还是数据回滚。

## 5. 回滚决策

| 现象 | 动作 |
| --- | --- |
| 新版本进程错误、健康检查失败 | 容器层回滚：用快照 manifest 中的镜像 ID 重新 `up -d`，数据不动 |
| 迁移导致数据异常 | 先 `snapshot` 备份现状，再 `rollback --snapshot` 恢复数据库与媒体卷 |
| 证书/DNS 异常 | 回退 DNS/负载均衡，Caddy 保留旧证书，容器不回滚 |
| 支付/Webhook 异常 | 停用对应凭证（凭证中心 disable），保留审计，不直接清值 |

任何回滚后必须重跑 `verify` 与 `qc-report` 关键项。

## 6. 终态口径

- `READY_FOR_CREDENTIALS`：工程侧完成，等待真实输入。
- `LIVE`：仅在负责人完成凭证/VPS/域名/版权/市场决策，并通过公网验收后才可使用。
- 未提交、未推送、未部署是本轮默认状态；发布动作需负责人明确授权。
