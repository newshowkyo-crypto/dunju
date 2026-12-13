# V102 分档按版本发布与播放凭证查找修复（L102）

- 任务：L102 让分档按版本发布并修复播放凭证查找（P0 · 工程，依赖 L85、L100）。
- 状态：done。日期：2026 年 12 月 12 日。

## 背景缺口（L86/L100/L101/L102 复查复现）

- 换源重排后任务变为 `pending`/`failed`，`renditions` 只查 `status=succeeded`，列表变 0；已签发凭证的作用域也只认 succeeded 任务输出，旧档立刻 403，待处理/失败期间旧版不可播。
- `media-storage.findVideoForTranscodedRel` / `authorizedRenditionUrls` 全表扫描成功任务（limit 500/50），隔离库铺 501 条成功任务后目标剧集归属查询落空，凭证返回 403/`not_found`。
- 本地转码开始时直接删除已发布目录内旧档，处理中/失败会破坏线上版本；无发布版本记录，无法区分「排队版本」与「当前发布版本」。

## 实现摘要

- `api/models/TranscodeJob.js`：新增 `publishedOutputs`（当前发布档位）与 `publishedSourceVersion`（当前发布来源版本）。`outputs` 仍为候选产物（重排时清空），`previousOutputs` 保留历史台账。
- `api/services/local-transcode.js`：真实本地通道写入 `.staging/<videoId>/<sourceVersion>-<leaseOwner>/` 暂存目录，ffprobe 全部通过后 `commitRenditions` 逐档原子改名发布；切换前 `archivePublishedRenditions` 把旧版归档到 `.archive/...`（默认保留 7 天，`TRANSCODE_ARCHIVE_RETAIN_MS` 可覆盖），`purgeArchivedRenditions` 按保留期回收；不再删除已发布目录中的旧文件。
- `api/workers/transcode.js`：`runOnce` 生成「来源版本+租约」暂存标识；提交前二次校验租约，失去租约时清理暂存并返回 `lost-lease`，不归档不提交；`completeJob` 推进发布指针（旧发布档并入 previousOutputs）。
- `api/services/media-storage.js`：分档归属与凭证作用域改为按 `videoId` 唯一索引精确查询，`publishedOutputs` 优先、缺失兼容旧数据；501 条以上成功任务命中目标。
- `api/routes/client/media.js`：`renditions` 不再限定 succeeded，按发布指针对外下发，响应附带 `sourceVersion`/`publishedSourceVersion`。

## 验证命令与结果

| 命令（环境：本机 FFMPEG_BIN/FFPROBE_BIN） | 结果 |
| --- | --- |
| `node --test api/test/transcode-publication.test.js` | RED 6/6 fail → GREEN 6/6，GREEN_EXIT=0 |
| `node --test --test-concurrency=1 api/test/transcode-recovery.test.js api/test/transcode-jobs.test.js api/test/transcode-worker-lease.test.js api/test/transcode-enqueue-recovery.test.js` | 29/29，REG_EXIT=0 |
| `node --test api/test/local-transcode-flow.test.js`（带 ffmpeg env） | 7/7，REG_FFMPEG_EXIT=0 |
| `node --test --test-concurrency=1 "api/test/*.test.js"` | 489 tests：407 pass / 0 fail / 82 skip，API_EXIT=0 |

用例要点：T1 版本 A 发布字段+列表+Range 206；T2 换源 pending→failed 期间旧档持续可播且 sha256 不变；T3 501 条成功任务下目标精确签发 206；T4 租约被接管后迟到本地产物不覆盖已发布文件；T5 两版切换哈希变化、旧版归档可寻回、暂存目录清理、保留期到期归档回收；T6 伪造凭证 401、撤下后列表/签发 403。

## 边界

- 归档保留期到期用 `retainMs` 参数模拟，非真实时间流逝；未接入对象存储/CDN（L49），未做 H5 真机回放（与 L86/L103 复测衔接）。
- 未提交、推送、部署。
