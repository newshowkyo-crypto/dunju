# 视频处理与分发手册（L49 / L85）

面向样片从上传到发布的素材链路：独立转码队列、状态监控、多码率分发与 CDN 缓存口径。本手册覆盖已落地的台账/探针机制，以及尚待外部输入的真实通道边界（不静默假装成功）。

## 1. 链路与状态

```
上传原始文件（file.js / shortVideo.js 自动入队）
  → enqueueTranscode(videoId, inputKey, sourceVersion)
  → [pending]
  → worker FIFO 原子认领（leaseOwner + leaseExpiresAt）→ processing（attempts 自增）
  → 成功：outputs 写入 240p/480p/720p → succeeded
  → 失败：lastError 记录；attempts < maxAttempts 回到 pending，达到上限 → failed
发布后播放：pickRendition(outputs, 带宽估算) 选择不超过带宽的最高档
```

- 台账模型：`api/models/TranscodeJob.js`（videoId 唯一，重复入队不产生第二个任务）。
- Worker：`api/workers/transcode.js`；档位常量 `RENDITIONS = 240p/480p/720p`。
- **重试有上限**：默认 3 次，超限置 `failed` 并可被 `/api/ops/status` 的 `TRANSCODE_FAILED` 告警发现，不会无限重跑。
- **来源版本**（L85）：同一 videoId 再次入队且 `sourceVersion` 变化时，旧任务重排为 pending（attempts 归零），并把已有档位合并进 `previousOutputs`，绝不静默复用旧产物冒充新来源的结果。
- **入队点**：
  - 后台上传视频（`.mp4/.mov/.mkv/.webm/.ts`）成功后自动入队，`videoId=media:<url>`，`sourceVersion=<size>:<mtimeMs>`；图片/字幕不入队。响应 `data.transcode`（单文件）/`data.transcodeJobs`（多文件）给出 job 摘要。
  - 短剧 `store/createShortVideo/update/updateShortVideo` 在 `url` 存在时入队，`videoId=sv:<docId>`，`sourceVersion=url`；url 变更即触发重排。

## 2. 可观测信号

| 信号 | 端点 / 命令 | 说明 |
| --- | --- | --- |
| 队列与环境 | `GET /api/ops/transcode`（头 `x-ops-token: $OPS_TOKEN`） | configured/driver/ffmpeg、blockedReason、pending/processing/succeeded/failed、**staleProcessing**（租约已过期的 processing） |
| 任务明细 | `GET /api/ops/transcode/jobs?status=&limit=`（≤100） | 单条任务 videoId/状态/attempts/sourceVersion/lastError/租约到期时间，按 updatedAt 倒序 |
| 总状态并入 | `GET /api/ops/status` | data.transcode 摘要（含 staleProcessing）+ alerts 中的 TRANSCODE_FAILED |
| 单行探针 | `node api/scripts/ops-probe.js --base http://127.0.0.1:81 --ops-token "$OPS_TOKEN"` | 聚合检查 |

未配置对象存储驱动或 ffmpeg 时 `configured=false` 且 `blockedReason` 非空；worker 对未就绪任务**只报告跳过原因，不伪造产物**（`runOnce` 返回 `skipped:true`）。

## 3. 崩溃恢复与并发安全（L85）

1. **租约**：认领任务时生成 `leaseOwner` 并写 `leaseExpiresAt = now + TRANSCODE_LEASE_MS`（默认 60s，可用环境变量覆盖，下限 1s）。
2. **过期回收**：`runOnce` 每轮先执行 `recoverStaleJobs()`——把租约过期但仍为 processing 的任务重新放回 pending（若 attempts 已达上限则 failed，`lastError='lease-expired'`），并清除租约字段。
3. **迟到写回拒绝**：完成/失败必须持有有效租约；旧 worker 的迟到写回因 `leaseOwner` 不匹配而被丢弃，不会覆盖新 owner 的进度。存量无租约任务按持有者本人处理（兼容迁移前数据）。
4. **输出校验**：标记成功前校验 outputs 非空、档位名在 RENDITIONS 内、height>0、url 为 http(s)；非法输出抛错走重试/失败路径，**不得把空产物记成成功**。
5. 处置顺序：先看 `/api/ops/transcode` 的 `blockedReason`（缺凭据属环境未授权）；再用 `/api/ops/transcode/jobs?status=pending|processing` 定位卡住任务；达 `failed` 的任务查 `lastError` 后人工确认素材再重排。

## 4. 分发与 CDN 缓存

- 缓存策略由 `api/services/object-storage.js#cdnCachePolicy(visibility)` 统一给出：
  - 公开档位：`public, max-age=31536000, immutable`（内容随 key 版本化）；
  - 私有资源：`private, max-age=0, must-revalidate`，绝不跨授权边界长缓存复用。
- 低带宽切换：客户端按 `pickRendition` 口径（码率≤可用带宽的最高档，均超带宽取最低档）选择清晰度；服务端不按 IP/设备采集额外信息。

## 5. 当前边界（待外部输入，禁止伪造 real）

- 真实对象存储（S3/R2/DO Spaces）依赖与凭据未提供：`resolveObjectStorage()` 一律 fail-closed，仓库不携带云厂商 SDK。
- 真实转码命令装配未接入：`defaultTranscode` 在适配器缺失时显式抛错并计入重试/失败。
- 独立部署的常驻 worker 进程与对象存储事件触发尚未编排；本轮仅提供服务端状态机 + 探针 + 手册，测试注入仅用于验证逻辑，不作为真实转码证据。
- 真实 ffmpeg 分档产物验收（各档可播、音画同步、码率达标）需在 L86 具备真实转码通道后执行，本手册此时只声明口径。
