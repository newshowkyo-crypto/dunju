# CHECKPOINT 2026-12-12 L102 收口

- 任务：L102 让分档按版本发布并修复播放凭证查找（P0 · 工程，依赖 L85、L100）。
- 状态：done。证据 [V102](evidence/V102-transcode-publication.md)。

## 结果摘要

- `api/models/TranscodeJob.js`：新增发布指针 `publishedOutputs` 与 `publishedSourceVersion`；`outputs` 为候选产物（重排清空），`previousOutputs` 保留历史台账。
- `api/services/local-transcode.js`：新增 `.staging/<videoId>/<sourceVersion>-<leaseOwner>` 暂存写入、`commitRenditions` 原子发布、`archivePublishedRenditions` 旧版归档（默认 7 天）、`purgeArchivedRenditions` 到期回收；移除「转码开始即删除已发布旧档」的破坏性行为。
- `api/workers/transcode.js`：`runOnce` 提交前二次校验租约，失去租约不归档不提交；`completeJob` 才推进发布指针与发布版本。
- `api/services/media-storage.js` / `api/routes/client/media.js`：归属与凭证作用域改按 `videoId` 精确查询，`publishedOutputs` 优先；`renditions` 对待处理/失败任务继续下发旧发布档并暴露版本字段。

## 验证

| 命令 | 结果 |
| --- | --- |
| `node --test api/test/transcode-publication.test.js`（真实 ffmpeg/ffprobe） | RED 6/6 fail → GREEN 6/6，EXIT=0 |
| 转码链路回归（recovery/jobs/worker-lease/enqueue-recovery） | 29/29，REG_EXIT=0 |
| `local-transcode-flow.test.js`（真实 ffmpeg） | 7/7，REG_FFMPEG_EXIT=0 |
| `node --test --test-concurrency=1 "api/test/*.test.js"` | 489 tests：407 pass / 0 fail / 82 skip，API_EXIT=0 |

## 边界

501 条任务为合成台账数据；归档到期用参数模拟；对象存储/CDN 与 H5 真机属 L49/L86/L103 外部输入，本轮未触碰。未提交、推送、部署。

台账已同步：`progress.json` L102=done、`ALL-TASKS.md`（72/33/2）、`CONTINUE.md`、runbook `docs/runbooks/local-media-pipeline.md`。
