# CHECKPOINT 2026-12-12 L101 收口

- 任务：L101 补齐媒体可靠入队和缺失任务恢复（P0 · 工程，依赖 L85）。
- 状态：done。证据 [V101](evidence/V101-media-enqueue-recovery.md)。

## 结果摘要

- `api/workers/transcode.js`：`enqueueTranscode` 重构为「先查对账、唯一键冲突回读再对账」；已有任务在来源版本变化时重排（`attempts` 归零、旧产物移入 `previousOutputs`），同版本返回 `duplicate=true`，并发首次入队只落一条。
- `api/routes/file.js`：视频扩展名统一引用 `media-storage.VIDEO_EXTENSIONS`（补 `.m4v`，排除 HLS 清单 `.m3u8`）；队列写入失败按条目降级为 `transcode.status='failed'` 并保留错误信息，上传不再整单 500、成功项不受连坐。
- `api/routes/shortVideo.js`：新增 `sourceVersionForMedia`（本地文件 `size:mtimeMs`，远程回退 URL），保存响应统一携带 `transcode` 结果，写库使用 `toObject({ flattenMaps: true })` 修复字幕 Map 丢失回归。
- `api/routes/ops.js`：新增 `POST /ops/transcode/enqueue` 恢复入口，支持 `uploadUrl` 本地解析或显式 `videoId/inputKey/sourceVersion`，路径穿越与站外地址 400，复用入队幂等语义。
- 新增 `api/test/transcode-enqueue-recovery.test.js` 6 用例（端口 18161、隔离库），含 schema 校验故障注入模拟队列不可写。

## 验证

| 命令 | 结果 |
| --- | --- |
| `node --test api/test/transcode-enqueue-recovery.test.js` | RED 6/6 fail → GREEN 6/6，EXIT=0 |
| `node --test --test-concurrency=1 api/test/transcode-recovery.test.js api/test/transcode-jobs.test.js api/test/transcode-worker-lease.test.js api/test/subtitles.test.js` | 31/31，REG_EXIT=0 |
| `node --test --test-concurrency=1 "api/test/*.test.js"` | 483 tests：407 pass / 0 fail / 76 skip，API_EXIT=0 |

## 边界

队列不可写用 MongoDB 校验器（`collMod validator:$expr`）故障注入模拟，非真实磁盘分区或集群故障；批量上传仅部分成功、已下架任务恢复入口、客户端分档与真实对象存储/CDN 联调留待 L86/L49。真实 FFmpeg 执行与对象存储接线不在本轮范围。未提交、推送、部署。

台账已同步：`progress.json` L101=done、`ALL-TASKS.md`（71/34/2）、`CONTINUE.md`。
