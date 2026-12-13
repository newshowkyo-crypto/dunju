# V101 媒体可靠入队与缺失任务恢复

2026 年 12 月 12 日 · L101 收口证据

## 范围与口径

对应任务 [L101](../../tasks.json)「补齐媒体可靠入队和缺失任务恢复」，验收 [L85 复查](../../CHECKPOINT-2026-12-11-L85-REVIEW.md)新增四项缺口：合法 M4V 上传不入队、队列不可写时上传 500 / 短剧保存无反馈、同版本并发首次入队冒重复键、恢复重试缺入口。本轮只验证接收—入队—恢复链路与台账幂等；真实对象存储/ffmpeg 属 L49/L86 外部输入，未伪造转码产物。

统一后的口径：

- 入队格式判定与私有媒体判定共用 `media-storage.VIDEO_EXTENSIONS`（含 M4V，排除 HLS 清单 `.m3u8`），接收层接受的视频必进入队列。
- `enqueueTranscode` 首次并发写同一 `videoId` 时唯一索引只允许一条，竞争方捕获 11000/11001 后回读既有任务：同版本返回 `duplicate:true`，不同版本按最新已保存来源重排。
- 上传/短剧落库后入队失败不再把成功操作变成 500 或静默吞掉：响应携带 `transcode: {status:'failed', error}`，文件与文档保持可用。
- 新增鉴权恢复入口 `POST /api/ops/transcode/enqueue`：按 `uploadUrl` 或 `sv:/media:` 身份重入队，幂等，只重试既有台账身份，不产生新文件；拒绝路径穿越与站外地址。

## 修改范围

- `api/workers/transcode.js`：拆出 `requeueJob`/`reconcileExistingJob`，`enqueueTranscode` 捕获唯一键竞争并回读对账。
- `api/routes/file.js`：入队扩展名改用 `VIDEO_EXTENSIONS`；`queueMediaTranscode` 逐项捕获失败并返回 `failed` 结果，不再向外抛。
- `api/routes/shortVideo.js`：来源版本优先取本地文件大小+修改时间（同地址换文件可识别，远程回退 URL）；四个保存入口响应带 `transcode` 结果；入队失败统一 `status:'failed'`。响应改走 `toObject({ flattenMaps: true })`，保留 `subtitleUrls` Map 序列化契约。
- `api/routes/ops.js`：新增 `POST /transcode/enqueue` 恢复入口（OPS_TOKEN 鉴权、路径校验、幂等）。
- `api/test/transcode-enqueue-recovery.test.js`（新增 plannedFile）：6 用例。

## TDD 记录

RED：`node --test api/test/transcode-enqueue-recovery.test.js` → **6/6 fail**，日志 [V101-red.log](V101-red.log)。失败即复查缺口：M4V 无 transcode 字段、并发入队抛重复键、上传 500、短剧 500/无反馈、恢复入口 404。

GREEN：同命令 → **6/6 pass / 0 fail / 0 skip**，日志 [V101-green-targeted.log](V101-green-targeted.log)。

回归：`node --test --test-concurrency=1 api/test/transcode-recovery.test.js api/test/transcode-jobs.test.js api/test/transcode-worker-lease.test.js api/test/subtitles.test.js` → **31/31 pass / 0 fail / 0 skip**，日志 [V101-regression.log](V101-regression.log)。其中字幕套件最初因响应改造 `toObject()` 丢失 Map 序列化而 8 项失败，已改 `flattenMaps` 修复并复跑通过。

API 全量：`node --test --test-concurrency=1 "api/test/*.test.js"` → **483 tests：407 pass / 0 fail / 76 skip，EXIT=0**，日志 [V101-api-full.log](V101-api-full.log)。跳过项仍为需要隔离库/自举环境的历史路径，打印诊断不计失败。

## 用例要点

1. M4V 上传：HTTP 200、响应带任务、库内 `pending` 且 `sourceVersion` 非空，ops `/transcode/jobs` 可查。
2. 同版本并发首次入队：两路都有结果、同一 `videoId`、库内 1 条、至少一路 `duplicate`。
3. 队列不可写（服务端 schema 校验故障注入）：上传仍 200，`transcode.status==='failed'` 且带原因，文件仍在磁盘；恢复入口首次建任务、二次 `duplicate`，文件数不增长。
4. 短剧保存队列不可写：保存成功且响应 `transcode.status==='failed'`；恢复入口对 `sv:<id>` 幂等，只生成一条任务。
5. 保存响应带转码结果；换源后按最新版本重排（attempts 归零），同版本重复提交 `duplicate:true`。
6. 恢复入口拒绝缺参、`/uploads/../../` 穿越与站外 URL（400）。

## 复跑命令

```powershell
node --test api/test/transcode-enqueue-recovery.test.js
node --test --test-concurrency=1 api/test/transcode-recovery.test.js api/test/transcode-jobs.test.js api/test/transcode-worker-lease.test.js api/test/subtitles.test.js
node --test --test-concurrency=1 "api/test/*.test.js"
```

## 诚实边界

- 「队列暂不可写」用隔离库上的服务端 schema 校验故障注入模拟；未在真实网络分区/权限故障下验证。
- 恢复入口需 OPS_TOKEN，生产监控需配置告警联动；本任务未接入告警规则。
- 批量上传部分成功、已下架内容恢复、L86 真实产物合并后的播放联动留待后续任务；L49 云接线仍需对象存储与 ffmpeg。
