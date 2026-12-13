# V103 档位凭证/媒体流失败回退证据（L103）

- 任务：L103 在档位凭证或媒体流失败时回退原始播放（P0 · 工程，依赖 L22、L86）。
- 结论：done。真实 Chromium + 真实 FFmpeg 夹具下，剧集页与 For You 在选中档凭证失败、已签发流中断两类受控故障中均回退到其它可用档或原始媒体并继续播放，保留进度与字幕；授权拒绝不被回退绕过且无重复请求循环。

## 实现

- `frontend/lib/playback-source.js`（新增）：共享 `usePlaybackSource`。候选顺序为「选中档 → 其余档位按高度降序 → 原始媒体 → 私有原地址直链兜底」；凭证结果按地址缓存；`seqRef` 丢弃迟到响应；`handleMediaError` 由播放器 `error` 驱动、每次只前进一个候选，候选有限不会形成请求循环；凭证被拒（401/403）直接走原地址兜底以保持既有授权策略，全部不可用时进入 `exhausted` 终态。
- `frontend/lib/api.js`：新增 `fetchMediaStreamUrlDetailed`（区分 ok / denied / network），旧 `fetchMediaStreamUrl` 保持 `{ok:true}` 时返回 url 的契约。
- `frontend/pages/episodes/[slug].js`：移除旧「token 失败即直链」单路径，改接共享 hook；视频 `onError` 驱动有界回退；新增 `data-playback-status="exhausted"` 终态覆盖层；持续记录播放点（timeupdate）保证流中断回退后恢复进度；切档/切集仍保留原进度语义。
- `frontend/pages/for-you.js`：ReelSlide 改接共享 hook；竖屏视频 `onError` 驱动回退；同一 reel 内换源不清零、切 reel 归零；新增终态覆盖层。
- `frontend/lib/i18nData.json`：en/zh 新增 `playback.unavailable`（en/zh 键集一致，check-locales `ok:true`）。
- `tests/e2e/harness.cjs`：新增隔离 `playback` profile（api 18211 / admin 18212 / web 18213 + 显式 CORS，浏览器跨域调用 API 与 `crossOrigin=anonymous` 媒体所必需）。
- `tests/e2e/rendition-playback.spec.cjs`（plannedFile）：6 个真机场景。

## 验证

| 命令 | 结果 |
| --- | --- |
| `FFMPEG_BIN/FFPROBE_BIN=… node --test tests/e2e/rendition-playback.spec.cjs`（RED，第三趟 CORS 修复后） | [V103-red.log](V103-red.log)：1 pass / 5 fail（4 个回退场景超时，失败态 readyState=0、currentTime=0、error.code=4；授权场景等不到终态反馈） |
| 同命令（GREEN） | [V103-green.log](V103-green.log)：6/6 pass，EXIT=0，39.2s |
| `node --test --test-concurrency=1 frontend/test/*.test.cjs` | [V103-frontend-regression.log](V103-frontend-regression.log)：62 tests，57 pass / 0 fail / 5 skip，EXIT=0（含 L86/L103 源码契约 7/7） |
| `node --test --test-concurrency=1 "api/test/*.test.js"` | [V103-api-regression.log](V103-api-regression.log)：489 tests，407 pass / 0 fail / 82 skip，API_EXIT=0 |
| `node scripts/check-locales.cjs`（frontend） | `ok:true`，en/zh 各 611 键、missing 0 |

复跑要点：修改了前端源码后必须删除 `frontend/.lumedrama_e2e_build.json`（该 marker 只指纹 env，不指纹源码），否则 E2E 会复用旧构建；删除后由 harness 自动重建。

## 边界与未验证

- 隔离环境：回环 MongoDB `lumedrama_e2e_demo_l103_playback__<runtoken>`、合成账号/剧集、真实 FFmpeg 生成的 240p/480p/720p 发布档；失败用 Playwright route 对 token/stream 做受控 abort/403，非真实网络故障。
- 未接入对象存储/CDN 云通道（L49）、真实邮件/支付；未提交、推送、部署。
- 自适应 HLS/DASH 分片回退、真实弱网丢包下的播放器行为不在本轮；终态文案仅 en/zht 之外的补译按既有流程处理。
