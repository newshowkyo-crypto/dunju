# 备份恢复与素材交接演练手册（backup-restore）

适用：L51。用于验证「MongoDB 数据 + 媒体素材 + 配置口径」在隔离环境中的可复跑恢复与核对，并产出可签收的恢复指标（RTO / RPO / 恢复窗口）。

> 边界：正式恢复生产库不直接运行本手册的演练脚本；生产恢复走第 4 节的手工流程，并在发布负责人见证下执行。演练脚本会**清空目标库**，只接受 demo/development 分类的隔离库。

## 一、组成与前置条件

一次完整恢复涉及三类对象：

| 对象 | 形态 | 校验方式 |
| --- | --- | --- |
| MongoDB 数据 | 备份文件 `lumedrama-db-backup@1`（BSON EJSON，保留 ObjectId/Date） | `migrate.js restore`；恢复前后指纹一致 |
| 媒体素材 | 媒体包 `lumedrama-media-package@1`（manifest + files/） | `import-assets.js`；本地 `/uploads/` 引用 0 缺失 |
| 配置口径 | `deploy/.env.staging.example` 同构 env（MONGO_URI/密钥/CORS/TRUST_PROXY/OPS_TOKEN） | 恢复后逐项比对，不在本手册自动注入 |

前置条件：

- 本机 MongoDB 可达（默认 `127.0.0.1:27017`），Node ≥ 22；
- 源库已具备业务数据；若为空，演练可用 `--fixture` 造合成夹具（仅空库允许）；
- 目标库为独立隔离库，命名含 `demo/dev/test/local` 等限定词；生产裸名（如 `lumedrama`）、预发布（`staging/preprod`）会被守卫拒绝；
- 媒体样本优先取仓库内真实小素材（`api/uploads` 下扫描），缺失时才用合成字节，报告逐条标注 `synthetic`。

## 二、可复跑演练（一条命令）

```bash
node scripts/restore-drill.js \
  --source mongodb://127.0.0.1:27017/lumedrama_v51_demo_source \
  --target mongodb://127.0.0.1:27017/lumedrama_v51_demo_target \
  --uploads .v51/uploads \
  --fixture \
  --report docs/plans/2026-12-09-short-drama-loop/evidence/V51-drill.json
```

流程：合成夹具（可选）→ `migrate.js backup` 生成 EJSON 备份 → 清空目标库 → 计时恢复 → 构建/导入媒体包 → 指纹与业务核对 → 输出指标 JSON。二次执行去掉 `--fixture` 即为纯恢复路径，结果必须同样通过（复跑性即此验证）。

手工等价步骤（与脚本一一对应，便于正式环境人工执行）：

```bash
# 1) 备份（源库）
MONGO_URI=<源库URI> node scripts/migrate.js backup <备份目录>
# 2) 恢复（目标库；正式恢复保留现有数据时去掉内部 drop，改用按 _id 覆盖语义并先人工确认）
MONGO_URI=<目标库URI> node scripts/migrate.js restore <备份文件>
# 3) 媒体包导入 + 数据库引用校验
MONGO_URI=<目标库URI> node scripts/import-assets.js <媒体包目录> --root <目标uploads目录>
# 4) 服务在线后复核 HTTP 层可用性
node scripts/check-assets.js   # 见 docs/runbooks/content-import.md
```

> 备份格式必须是 `lumedrama-db-backup@1`。普通 `JSON.stringify` 会把 `ObjectId`/`Date` 降级为字符串，恢复后类型静默损坏；跨格式请先转储为 EJSON。

## 三、核对口径

演练对以下集合做**逐字段指纹**（排序后 SHA-256，含用户余额/流水/订单/剧集/字幕/素材引用），恢复前后必须完全一致：

| 维度 | 核对内容 |
| --- | --- |
| 订单 | `status`、`amountMinor`、`chargedAmountMinor`、`currencyProven` 全量一致 |
| 余额 | 每个用户 `coins == purchasedCoin + 流水净额`，且 `rewardCoin == 正向流水合计` |
| 剧集 | `movieseries` 数量与 `banner/thumbnail/totalShortVideos` 一致；`shortvideos` 集数与 `videoImage/videoUrl` 一致 |
| 字幕 | `subtitles[]` 的 `language/url/status/sortOrder` 全量一致（含旧 `subtitleUrls` Map 未覆盖的新字段） |
| 素材 | 本地 `/uploads/*` 引用逐条存在（含字幕轨内地址），外部 http(s) 仅计数、由 `check-assets.js` 运行时复核 |
| 样片 | 落地文件的字节数与清单声明一致；导入器已在写入前强制校验 SHA-256 |

夹具口径示例（用于验证公式本身）：`coins=72 = purchasedCoin(100) + 净流水(-28)`，`rewardCoin=40 = 正向流水(40)`，成功订单实扣 6800 minor = 流水支出 68 金币 × 100。

## 四、指标定义与记录

| 指标 | 定义 | 来源字段 |
| --- | --- | --- |
| RTO（恢复时间目标） | 从「开始清空目标库」到「数据+媒体核对通过」的耗时（含恢复、媒体导入、核对） | `metrics.rtoMs` |
| RPO / 恢复窗口 | 备份时刻 → 恢复开始时刻的时间差，即灾难时可能丢失的数据时间上界 | `metrics.recoveryWindowMs` |
| 计划停机窗口 | 演练起点 → 核对完成的端到端耗时 | `metrics.plannedWindowMs` |
| 分段耗时 | 恢复 / 媒体导入 / 核对各自毫秒数，用于定位瓶颈 | `metrics.restoreMs/mediaImportMs/verifyMs` |

结果记录：演练 JSON 报告（`format=lumedrama-restore-drill@1`）需归档，至少包含 `backup{documentCount,generatedAt,sizeBytes}`、`checks{...}`、`media{checked,missing,entries,synthesized}`、`metrics{...}`。**实测值随数据量变化**，首次基线见本轮证据（V51-drill.json）；正式恢复后应重新实测并更新验收阈值。

退出码：`0` 全部核对通过；`1` 演练或核对失败（`errors` 非空）；`2` 参数/守卫失败（生产库、同源、缺参）。

## 五、责任分工与签收

| 角色 | 职责 | 状态 |
| --- | --- | --- |
| 运营负责人 | 指定并到场签收演练结论、确认 RTO/RPO 阈值是否满足运营要求 | **待指定**（不得代签） |
| 后端/运维工程师 | 执行备份、恢复、媒体导入与核对，归档报告 | 工程侧本轮已完成 |
| 复核人 | 以独立上下文复跑同一命令并比对报告指纹 | 由验收方指派 |

> 「运营负责人」为联合任务的签收位，本手册不代填真人；未签收前，演练结论仅作为工程证据，不代表运营验收通过。

## 六、故障排查

| 现象 | 原因与处理 |
| --- | --- |
| `只接受 demo/development 隔离库` | 目标库命名不含限定词；换用带 `demo/dev/test` 的库名，禁止指向生产/预发布 |
| `源库与目标库相同` | 原地恢复无意义且危险；必须提供独立目标库 |
| 指纹不一致 | 备份被改动或恢复中途写入；重新备份，检查是否有旁路进程连接目标库 |
| 余额与流水不自洽 | 源库本身漂移；先跑 `migrate.js` 的对账修复再备份（见 L04/V04） |
| 素材 MISSING | 媒体包未覆盖全部引用（尤其字幕轨）；补齐后重跑 `import-assets.js` |
| `synthesized` 条目 | 仓库内无同类真实样本；属预期，需在签收时说明样片为合成字节 |
| `目标已存在且哈希不一致` | 复用了上一次的 `--uploads` 目录且样本已变化；清空该目录或换一个新目录重跑（演练脚本不做隐式 `--force`） |
| 恢复耗时长 | 大库恢复时间随文档数增长；以分段指标定位是 DB 写入还是媒体导入 |

## 七、与其他手册的关系

- 备份格式与迁移兼容：`docs/runbooks/deploy-rollback.md`（第 2、5 节）；
- 媒体包格式与导入：`docs/runbooks/content-import.md`；
- 监控与告警：`docs/runbooks/monitoring.md`（恢复后探针应恢复 `exit 0`）。

## 八、诚实边界

- 本轮演练使用 127.0.0.1 隔离库与合成夹具，未验证生产数据量下的真实 RTO/RPO；指标数值仅为小样本基线。
- 未接入 Docker/HTTPS/代理环境；compose 卷恢复（`staging-mongo-data`/`api-uploads`）按 deploy-rollback 手册执行，不在本演练内自动完成。
- 媒体「样片」指本地引用可访问且哈希与清单一致；真实播放可用性（CDN/编码）需服务在线后用 `check-assets.js` 复核。
