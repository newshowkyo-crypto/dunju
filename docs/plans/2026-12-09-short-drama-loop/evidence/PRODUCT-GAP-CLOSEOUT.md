# PRODUCT-GAP-CLOSEOUT 产品化缺口收口总报告

日期：2026-12-13（Asia/Shanghai）
终态：**READY_FOR_CREDENTIALS**，`live=false`。
范围：G0–G8 连续执行；原 Loop 107 项台账同步为 done 82 / blocked 25 / todo 0。

## 阶段结论

| 阶段 | 结论 | 证据 |
| --- | --- | --- |
| G0 基线扫描 | 凭证目录 10 组 60 字段、映射 60 provider key → 61 环境键；核心断链已接线或明确分类处置 | [G0](PRODUCT-GAP-G0.md)、`PRODUCT-GAP-G0-baseline-scan.log`(EXIT=0) |
| G1 运行时投影 | active 凭证启用即投影并覆盖环境注入；停用/轮换同请求撤销；支付/退款/Webhook/邮件/存储/CDN/FFmpeg/OPS/站点/CORS/地区/告警逐项有真实读取模块 | [G1](PRODUCT-GAP-G1.md)、`PRODUCT-GAP-G1-targeted.log`(50/50, EXIT=0) |
| G2 邮件 | Resend HTTPS + SMTP 适配器、outbox 状态机（pending/retrying/delivered/failed/permanent）、幂等/信封脱敏、mail-recover | [G2](PRODUCT-GAP-G2.md) |
| G3 探针 | 2xx/401/403/超时/DNS 分类语义，失败绝不返回 ok；格式非法本地关闭 | [G3](PRODUCT-GAP-G3.md) |
| G4 对象存储/CDN/转码 | SigV4 adapter（s3/r2/spaces）+ 批准门、不可变发布与旧版本回退、mp4+m4v、worker 恢复链路 | [G4](PRODUCT-GAP-G4.md) |
| G5 全站 QC | 后台 27 页 / 前台 37 页 / API 端点 245 / i18n 22，浏览器三视口矩阵 | [G5](PRODUCT-GAP-G5.md) |
| G6 Docker VM | VirtualBox `docker-ubuntu` Engine 29.1.3：build/config/up/事务/restart/media/transcode/down 12 步全 PASS | [G6](PRODUCT-GAP-G6.md)、[G6-exit](PRODUCT-GAP-G6-exit.txt)(EXIT=0) |
| G7 VPS | preflight/up/verify(含 transcode)/snapshot/restore(A-B+媒体 sentinel)/rollback/down 全 EXIT=0；真实 VPS/DNS/ACME 登记 blocked | [G7](PRODUCT-GAP-G7.md) |
| G8 最终门禁 | config 120/120、API 552 tests 0 fail、selfboot 13/13、frontend 67 tests、QC ok=true | [G8](PRODUCT-GAP-G8.md) |

## 最终门禁退出码

| 命令 | 结果 | EXIT |
| --- | --- | --- |
| `node --test --test-concurrency=1 tests/config/*.test.cjs` | 120 pass / 0 fail | 0 |
| `cd api && L80_API_PORT=18291 node --test --test-concurrency=1 "test/*.test.js"` | 552 tests / 470 pass / 0 fail / 82 skipped | 0 |
| `cd api && node scripts/selfboot-tests.cjs --json <证据.json>` | 13/13 套件通过 | 0 |
| `cd frontend && node --test --test-concurrency=1 "test/*.test.cjs"` | 67 tests / 62 pass / 0 fail / 5 skipped | 0 |
| `cd frontend && FRONTEND_LOCALE_SELF_BOOT=1 node --test "test/locale.test.cjs"` | 12 pass / 0 fail | 0 |
| `node tests/qc/run-full-qc.cjs` | ok=true（27 后台页 / 37 前台页 / 245 端点；unmappedPageApis=0） | 0 |

> API 默认探针端口 18180 被 VirtualBox VRDE 占用，统一改用 18291；未终止未知进程。

## Docker VM 原始验收（要点）

- `D:\VirtualBox\VBoxManage.exe list runningvms` → `"docker-ubuntu" {b9ebca11-...}` running。
- `DOCKER_HOST=tcp://127.0.0.1:2375` `/version` → Engine **29.1.3**（ApiVersion 1.52，linux/amd64）；CLI docker 29.1.3 / compose v5.1.2（`.tools/docker/docker`）。
- 首跑 BuildKit 在中文工作区路径报 `x-docker-expose-session-sharedkey` non-printable ASCII；最小探针确认与路径编码相关后改用 `DOCKER_BUILDKIT=0` legacy builder，完整冒烟 12 步 PASS、EXIT=0（原始记录见 `PRODUCT-GAP-G6-run.err.log` 与 `-run.log`）。
- 未以「PATH 没有 docker」判定 Docker 缺失；未触碰用户既有实例。

## 未完成与阻塞（如实登记）

25 项 blocked，全部属允许的外部类别；没有可由当前工程完成的遗留 TODO。分类与解锁动作见 [CONTINUE.md](../CONTINUE.md)，明细字段见 progress.json：

- 负责人决策：L29、L31、L48、L54、L78（含可选能力启用批准）。
- 供应商凭证/账户：L32、L43、L47、L49、L58、L59、L63、L82、L90。
- VPS/SSH、域名/证书：L52、L57、L76。
- 版权/市场批准：L39、L55、L56、L65、L66。
- 原生应用未批准：L61、L62、L64。

未提供真实供应商值时，所有对应链路保持 fail-closed：支付不可用即拒绝、存储 configured=false、邮件无传输保持 pending、探针失败不返回 ok。未使用任何假邮件、假对象存储、假支付、假 FFmpeg 或公网部署冒充通过。

## 范围说明

- GitHub Actions 远端 runner 未实际执行（本机无公网 runner 权限）；CI 步骤已就位，Docker 验收以本机真实 Engine 原始日志为准。
- 全部测试仅使用 127.0.0.1、隔离 MongoDB 与合成账号；无生产数据。
- 未提交、未推送、未部署；`live=false`。
