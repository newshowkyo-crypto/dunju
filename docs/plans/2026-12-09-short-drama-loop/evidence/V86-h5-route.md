# V86 补充 · L86 实际 H5 剧集路由与清晰度切换验收

- 任务：L86（重开轮次；deps: L22 / L38 / L68 / L85；evidenceId=V86）
- 日期：2026-12-11
- 结论：**本轮通过**——实际剧集路由 SSR 200、默认最高档播放、切档持续播放且进度保留、字幕轨保留；剧集页与 For You 在拉档失败时均回退原始地址仍可播放。
- 环境：Windows 10、Node v24.18.0、mongoose 9.13.3、真实 FFmpeg/FFprobe（`D:\tools\ffmpeg\ffmpeg-master-latest-win64-gpl\bin`）、Playwright Chromium（`D:/dev-tools/playwright-browsers`）；隔离库 `lumedrama_test_l86_h5_route`（守卫仅回环 + `lumedrama*`）；隔离 API `127.0.0.1:18170`、Next dev `127.0.0.1:18083`（独立 `NEXT_DIST_DIR=.next-l86dev`，用后删除）；合成 example.test 账号、合成 H.264/AAC 视频与 SRT 字幕；未触达对象存储/CDN/生产数据；正式凭据留密钥系统。

## 修复内容

1. 根因：`EpisodePlayerView` 内部直接引用 `renditions` / `renditionName` / `setRenditionName`，三者既未在组件内定义、也未由父组件传入；显式 ESLint `no-undef` 恰好命中 4 处，运行时即 `ReferenceError: renditions is not defined`，实际路由 HTTP 500。
2. 修复：页面把 `renditions` / `renditionName` / `onSelectRendition` 下发给播放视图；切换控件改用 `onSelectRendition?.()`。
3. 进度保留：新增 `resumeRef` + `resumeVideoRef`。换源（切档或自动选档）前捕获同一集进度，换源后 `loadedmetadata` 恢复；切集时按 `_id` 重置为 0。首版用 `timeupdate` 持续写入会被换源清空的 0 覆盖，实测暴露后改为独立恢复位。

## 命令与结果（本次实跑）

| # | 命令 | 结果 |
| --- | --- | --- |
| 1 | `npx eslint --no-eslintrc --env browser,es2022 … --rule '{"no-undef":"error"}' pages/episodes/[slug].js` | 修复前 4 errors（781/784/785/789）；修复后 0 errors |
| 2 | `node --test frontend/test/l86-renditions.test.cjs` | tests 5 / pass 5 / fail 0，EXIT=0 |
| 3 | `node --test frontend/test/*.test.cjs` | tests 59 / pass 54 / fail 0 / skipped 5，EXIT=0 |
| 4 | `cd api && FFMPEG_BIN=… FFPROBE_BIN=… node --test test/local-transcode-flow.test.js test/transcode-worker-entry.test.js` | tests 10 / pass 10 / fail 0，EXIT=0 |
| 5 | `FFMPEG_BIN=… FFPROBE_BIN=… node docs/plans/2026-12-09-short-drama-loop/evidence/l86-h5-route-check.cjs` | EXIT=0（见下方场景） |

复跑命令（仓库根）：

```bash
$env:FFMPEG_BIN="D:\tools\ffmpeg\ffmpeg-master-latest-win64-gpl\bin\ffmpeg.exe"
$env:FFPROBE_BIN="D:\tools\ffmpeg\ffmpeg-master-latest-win64-gpl\bin\ffprobe.exe"
node docs/plans/2026-12-09-short-drama-loop/evidence/l86-h5-route-check.cjs
```

## 真实浏览器场景（V86-h5-route.log）

| 场景 | 实测 |
| --- | --- |
| 1. 剧集路由 + 默认档 + 切档 | `/episodes/episode-1-<id>` SSR **HTTP 200**；默认 720p（427×240→1280×720 档位尺寸正确），`readyState=4`、`currentTime≈0.80`；切到 240p 后 src 指向 240p 分档流，恢复播放至 `currentTime≈1.00`（未回退到 0），`track` 字幕轨保留 |
| 2. 剧集页拉档失败回退 | abort `/api/client/media/renditions` 后无清晰度控件，src 回退原始 `/uploads/LumeDrama/test/l86h5/fixture.mp4` 的短时凭证流，`readyState=4` 且持续播放 |
| 3. For You 默认档 | `/for-you` reel 视频 src 为 720p 分档凭证流，`readyState=4`、`currentTime>0` |
| 4. For You 拉档失败回退 | abort renditions 后 src 回退原始媒体地址凭证流，持续播放 |

日志已对播放凭证脱敏（`token=<redacted>`），不含正式会话或密钥。

## 诚实边界

- 分档版本回滚与「501 条成功任务后正常签发」的凭证查找属 **L102**，本任务的联合验收待 L100 租约修复后进行。
- 匿名 401、锁定集/撤下/封禁 403、坏输入不伪造产物等后端契约沿用 `local-transcode-flow.test.js`（本轮 10/10 复跑），未在浏览器重复造测。
- 本轮未运行 Docker；现有 Compose `transcode` profile 仍需含 FFmpeg/FFprobe 的镜像验收（属 L49 / L89）。
- 真实浏览器为 headless Chromium；生产跨源媒体 CORS 由部署层 `CORS_ALLOW_ORIGINS` 保证，本脚本已在 API 侧显式放行 `http://127.0.0.1:18083`。
