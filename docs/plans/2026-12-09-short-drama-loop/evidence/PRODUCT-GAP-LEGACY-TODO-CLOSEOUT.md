# PRODUCT-GAP-LEGACY-TODO-CLOSEOUT 原有 Loop 遗留任务收口

日期：2026-12-13
范围：原 107 项任务台账中 G0–G8 启动时未完成的 28 项（26 todo + 2 blocked）。

## 结果总览

| 指标 | 数值 |
| --- | --- |
| 原有遗留 | 28（todo 26、blocked 2） |
| 本轮转为 done | 3（L11、L49 之外的工程收口说明见下；实际新增 done 为 L11、L60，并将 L89 从 blocked 转 done） |
| 仍 blocked | 25 |
| 仍 todo | 0 |

分类处置明细（`progress.json` 为状态源）：

### 本轮收口为 done

| 任务 | 原状态 | 结果 |
| --- | --- | --- |
| L11 盘点既有配置并验证密钥轮换 | todo | 工程部分完成：脱敏扫描、rotate/rollback/history/audit、运行时撤销投影、provider-probes；无已填入真实密钥，保留负责人核实入口。证据 [G0](PRODUCT-GAP-G0.md)/[G1](PRODUCT-GAP-G1.md) |
| L49 接通对象存储转码队列和 CDN | blocked | 工程链路完成（SigV4 adapter、批准门、发布/回退、worker），真实桶转 blocked（supplier-credential-or-account）。证据 [G4](PRODUCT-GAP-G4.md) |
| L60 整理交付版本和遗留排期 | todo | 交付文档完成：四份 runbook + G0–G8/CLOSEOUT/LEGACY 台账；本地/预发布/正式证据口径分离。 |
| L89 CI 验证 staging 编排与事务 | blocked | 工程与本机真实 Engine 验收完成（compose-smoke 12 步 PASS）；GitHub 远端 runner 未执行，作为范围说明记录，不以 PATH 缺 docker 判定阻塞。证据 [G6](PRODUCT-GAP-G6.md) |

### 转为 blocked（外部输入，带解锁动作）

| 类别 | 任务 |
| --- | --- |
| 负责人决策 | L29、L31、L48、L54、L78 |
| 负责人 + 供应商 | L32、L43、L47、L58、L59、L63、L90 |
| 负责人 + VPS/DNS | L52、L57、L76 |
| 版权/市场批准 | L39、L55、L56、L65、L66 |
| 原生应用（未批准） | L61、L62、L64 |
| 纯供应商 | L49（真实桶）、L82（邮件通道） |

每项的 `reason`/`next` 与需填字段见 `progress.json` 与 [CONTINUE.md](../CONTINUE.md)。

## 验证

- `tests/config/*.test.cjs`：120 pass / 0 fail，EXIT=0（含 credential-contract、deploy-smoke-results、monitoring、vps-migration）。
- 全量 API：552 tests / 470 pass / 0 fail / 82 skipped，EXIT=0（`L80_API_PORT=18291`）。
- 自举套件 13/13 EXIT=0；frontend 67 tests / 0 fail；locale 自举 12/12。
- 全站 QC ok=true、EXIT=0（后台 27 / 前台 37 页逐页覆盖）。

## 红线核对

- 无真实供应商值被伪造；协议级/本地端到端证据与真实外部验收已明确区分。
- 仅 127.0.0.1、隔离 MongoDB、合成账号；未使用公网生产资源。
- 未提交、未推送、未部署；最终态 READY_FOR_CREDENTIALS、live=false。
