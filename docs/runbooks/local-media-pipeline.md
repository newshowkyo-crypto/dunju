# 本地媒体转码分档 Runbook（L86）

适用范围：`api/uploads` 下的源视频经本地 FFmpeg 转码为多清晰度档位，并通过既有私有媒体链路（L22/L20）授权播放。对象存储 / CDN 云通道属 L49，本手册仅覆盖本地隔离通道；队列租约、迟到写回与存量回收的收尾属 L100/L101。

## 链路与产物

1. 入队：`workers/transcode.js` 以 `TranscodeJob` 记账（`videoId` 形如 `sv:<ShortVideo._id>` 或 `media:<path>`），按 FIFO 认领，失败有重试上限。
2. 执行：worker 读取 `inputKey`（`/uploads/...`）→ 本地 ffmpeg 逐档转码 → ffprobe 校验（存在视频流、宽高为正、时长为正、高度等于目标档位）。
3. 产物：`api/uploads/transcoded/<encodeURIComponent(videoId)>/<档位>.mp4`，例如 `/uploads/transcoded/sv%3A<id>/240p.mp4`。目录名保留 URL 编码形态，鉴权比较前会统一规范化，勿手工改写。
4. 发布前检查 `.staging/<videoId>/<来源版本>-<租约>/` 中的全部档位，将在播文件复制到 `.archive/` 归档（默认保留 7 天，`TRANSCODE_ARCHIVE_RETAIN_MS` 可覆盖）。归档期间旧文件仍可读。复核租约后逐档改名发布，改名失败时从归档恢复已替换的文件。文件切换与数据库写回分步执行，进程意外中断后需核对各档文件和 `TranscodeJob.publishedOutputs/publishedSourceVersion` 是否一致。
5. 下发与鉴权：`GET /api/client/media/renditions?videoId=<id>` 按发布指针对外下发（附带 sourceVersion/publishedSourceVersion）；`/token`、`/stream` 的作用域为原始地址与该任务全部已发布档位，归属查询按 `videoId` 唯一索引精确命中（501 条以上成功任务也不漏）。

## 环境要求

| 变量 | 说明 |
| --- | --- |
| `MONGO_URI` | 必填；缺省直接启动失败并输出 `startup-failed` |
| `FFMPEG_BIN` / `FFPROBE_BIN` | 显式路径优先；留空则探测 PATH。任一缺失时 worker 明确报 `blockedReason`，队列保持 pending/failed 可观测 |

本机验证使用 `D:\tools\ffmpeg\ffmpeg-master-latest-win64-gpl\bin\{ffmpeg,ffprobe}.exe`（含 libx264/aac）。容器镜像 `api/Dockerfile` 未内置 ffmpeg——启用 `deploy/compose.yaml` 的 `transcode-worker`（profile `transcode`）前，必须改用含 ffmpeg 的镜像或在 environment 指定镜像内可用二进制。

## 启停操作

```text
# 单发一轮（排障 / cron）
node scripts/transcode-worker.js --once
npm run transcode:once

# 常驻轮询（默认间隔 15s，可 TRANSCODE_WORKER_INTERVAL_MS 覆盖）
node scripts/transcode-worker.js
npm run transcode:worker

# 容器（可选服务，默认不随 compose 启动）
docker compose --profile transcode up -d transcode-worker
```

- 输出为每行一条 JSON 事件（`start/run/run-error/shutdown/exit/startup-failed/fatal`），不含凭据。
- 优雅停机：Linux 容器用 `SIGTERM`；Windows 上 `SIGTERM` 为无条件终止，监听器不执行，请改用 stdin 指令 `stop`/`shutdown`（`docker stop` 场景请在编排层改用 `docker kill -s SIGTERM` 之外的停止方式时同样适用本通道）。
- 每轮先回收过期租约再认领；进程被杀时未过期的任务会在租约到期后被其他 worker 接走。

## 授权口径（不可绕过）

- 分档地址只映射「当前发布档位」（`publishedOutputs`，缺失时兼容旧数据 `outputs`）中登记过的精确 url，按 `videoId` 精确查询；且仅对 `sv:` 前缀任务放行，`media:` 后台素材不入客户端授权。
- 未授权 / 未登录：`renditions` 返回 403 不下发任何档位；`/token` 拒绝换流。
- 锁集、撤下（takedown）、地区限制、会员门槛与账号封禁沿用 L20/L36：撤下/封禁即时生效，到期凭证 TTL 15 分钟自然失效；市场切换（可选销售市场）只影响展示与准入，不改变版权地区判定。
- 播放器（`frontend/pages/episodes/[slug].js`）在多档时提供清晰度切换，拉档失败自动回退原 `videoUrl`；字幕轨道逻辑不变。For You 信息流按默认最高档播放，不提供控件。

## 验证与复跑

```text
# 后端闭环（真实两档 + 授权 + Range + 坏输入收敛）
cd api && FFMPEG_BIN=<ffmpeg> FFPROBE_BIN=<ffprobe> node --test test/local-transcode-flow.test.js

# 启停入口（单发 / 常驻停机 / 端到端转码）
cd api && FFMPEG_BIN=<ffmpeg> FFPROBE_BIN=<ffprobe> node --test test/transcode-worker-entry.test.js

# 真实 Chromium 解码回放（隔离库 lumedrama_test_l86_playback，退出码 0 为通过）
node docs/plans/2026-12-09-short-drama-loop/evidence/l86-playback-check.cjs

# 前端接线契约
cd frontend && node --test test/*.test.cjs
```

最近证据：`evidence/V86-green.log`（7/7）、`V86-worker-entry.log`（3/3）、`V86-playback.log`（readyState=4、currentTime 推进、427x240）、`V86-frontend.log`（58 用例全过）。

## 故障排查

- 任务一直 pending：检查 worker 是否运行、`environmentStatus` 的 `blockedReason`（多为缺 ffmpeg/ffprobe）。
- `run-error`：查看消息定位；任务级失败已落 `failed`，不会静默丢失。
- 播放 403：确认凭证 scope 与请求路径一致（含编码/解码归一），且该档位在 `succeeded` 任务 outputs 中。
- `Format error`：确认档位文件为 H.264 baseline + AAC（`-pix_fmt yuv420p`），并避免给 `<video>` 误加 `crossorigin="anonymous"` 而响应无 CORS 头。

## 限制与交接

- 云驱动（S3/R2/Spaces）与 CDN 未接线，留给 L49；本地通道输出仍为 `/uploads/transcoded/...` 受管地址。
- 并发首次入队同 `videoId`、存量无租约 `processing` 回收、worker 迟到写回、版本化发布与精确归属查询已由 L100/L101/L102 收口；剩余 H5 真机回放与对象存储联调留给 L86 复测/L49。
