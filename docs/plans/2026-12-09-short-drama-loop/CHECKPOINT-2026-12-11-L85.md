# 童话短剧系统 L85 执行报告

2026 年 12 月 11 日 · 转码队列可回收与媒体工作流接入

**本轮完成 L85。** RED→GREEN、L49 定向回归与 API 全量回归通过。最新版 Loop 共 99 项，已完成登记 59 项，待办 39 项，受阻 1 项（L49）。选择器下一项为 L86。证据见 [V85](evidence/V85.md)。

## 交付摘要

- **模型/租约**：`TranscodeJob` 增 `sourceVersion`、`previousOutputs`、`leaseOwner`、`leaseExpiresAt` 与 `{status:1,leaseExpiresAt:1}` 索引；worker 以 `TRANSCODE_LEASE_MS`（默认 60s）原子认领。
- **恢复与并发**：`runOnce` 先 `recoverStaleJobs()` 回收过期 processing；complete/fail 校验持有者租约，旧 worker 迟到写回被拒；无租约存量按原持有者兼容。
- **来源版本**：同 videoId 换源即重排（attempts 归零、清租约），旧 outputs 并入 `previousOutputs`；同版本仍幂等。
- **发布校验**：空/未知档位/非法高度/非 http(s) 输出不得标记成功。
- **接线**：后台视频上传自动入队 `media:<url>`（响应带 `data.transcode`/`transcodeJobs`，图片不入队）；短剧 store/update 在 `videoUrl` 存在时入队 `sv:<docId>`；ops 新增 `GET /transcode/jobs`，`/status` 摘要含 `staleProcessing`。
- **手册**：`docs/runbooks/video-operations.md` 更新状态机、回收处置与边界。

## 复跑结果（本次实跑）

| 命令（api） | 结果 |
| --- | --- |
| `node --test test/transcode-recovery.test.js`（RED 态） | tests 8 / pass 1 / fail 7（V85-red.log） |
| 同上（GREEN） | tests 11 / pass 11 / fail 0，EXIT=0（V85-green.log） |
| `node --test test/transcode-jobs.test.js`（L49 回归） | tests 6 / pass 6 / fail 0（V85-l49-regression.log） |
| `node --test "test/*.test.js"`（全量） | tests 403 / pass 333 / **fail 0** / skipped 70，EXIT=0（V85-api-full.log） |

基线对照：L83 全量 385/315/0/70、L84 全量 392/322/0/70；本轮增量恰为 L85 新增 11 个用例，skipped 集合不变。隔离库 `lumedrama_test_l85_transcode_recovery__<run-token>`（守卫仅回环 + lumedrama*），API 127.0.0.1:18150（L49 回归沿用 18149），合成 example.test 管理员与 ftyp 合成 mp4/png 字节，未触达真实对象存储/ffmpeg/生产数据。

## 过程更正（已修复）

- 输出校验错误文案不含字段名，断言无法区分 url/height 失败 → 文案改为显式字段名（等价修正）。
- 短剧 helper 误判地址字段：原版合约是 `videoUrl`（不存在顶层 `url`），导致静默不入队 → 改为 `videoUrl || url` 并补验收用例。
- 用例间台账残留污染 FIFO 与回收计数 → 新增 afterEach 清理，未删除任何既有断言；runOnce 用例过宽的 state 断言加强为「两条任务最终 succeeded 且清租约」。
- 补两条实现侧回归：`{status,leaseExpiresAt}` 索引存在且重复 `syncIndexes()` 幂等；无租约存量任务可正常写回。

## 诚实边界

真实对象存储/ffmpeg 未提供，本轮只验证状态机与接线，真实分档产物与播放闭环归 L86；`LEASE_MS` 需按真实转码时长评估；短剧地址取 `videoUrl||url`，前端唯一口径待 L86 联调确认；`previousOutputs` 保留旧产物，对外切换收口属 L86 发布流程。未提交、未推送、未部署，`features`/`targetGate` 保持 null。

## 交给下一轮

选择器首项 L86（本地转码分档到真实播放器闭环，deps 含 L85 已满足）。L96、L98、L99 仍为可独立领取的 P0；L97 待 L96。L11/L54 由负责人并行，L49 继续等待外部资源。
