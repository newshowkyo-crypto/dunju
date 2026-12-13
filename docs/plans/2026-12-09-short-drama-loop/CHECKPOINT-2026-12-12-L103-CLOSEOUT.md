# CHECKPOINT 2026-12-12 L103 收口

- 任务：L103 在档位凭证或媒体流失败时回退原始播放（P0 · 工程，依赖 L22、L86）。
- 状态：done。证据 [V103](evidence/V103-playback-fallback.md)。

## 结果摘要

- `frontend/lib/playback-source.js`（新增）：共享 `usePlaybackSource`，候选顺序「选中档 → 其余可用档（高度降序）→ 原始媒体 → 私有原地址直链兜底」；凭证按地址缓存；`seqRef` 丢弃迟到响应；`handleMediaError` 由播放器错误驱动、每次只前进一个候选；凭证被拒直接原地址兜底；候选用尽进入 `exhausted`。
- `frontend/lib/api.js`：新增 `fetchMediaStreamUrlDetailed`（区分 ok/denied/network），旧 `fetchMediaStreamUrl` 契约不变。
- `frontend/pages/episodes/[slug].js` / `frontend/pages/for-you.js`：移除旧「token 失败即直链」单路径，改接共享 hook；`video onError` 驱动有界回退；终态覆盖层 `data-playback-status="exhausted"`；持续 timeupdate 记录播放点，流中断回退后恢复同集进度并保留字幕轨。
- `frontend/lib/i18nData.json`：en/zh 新增 `playback.unavailable`（check-locales `ok:true`）。
- `tests/e2e/harness.cjs`：新增隔离 `playback` profile（18211/18212/18213 + 显式 CORS）；`tests/e2e/rendition-playback.spec.cjs` 6 场景。

## 验证

| 命令 | 结果 |
| --- | --- |
| `FFMPEG_BIN/FFPROBE_BIN=… node --test tests/e2e/rendition-playback.spec.cjs`（RED） | [V103-red.log](evidence/V103-red.log)：1 pass / 5 fail（回退场景 readyState=0、error.code=4；授权场景无终态） |
| 同命令（GREEN） | [V103-green.log](evidence/V103-green.log)：6/6，EXIT=0，39.2s |
| `node --test --test-concurrency=1 "frontend/test/*.test.cjs"` | [V103-frontend-regression.log](evidence/V103-frontend-regression.log)：62 tests，57 pass / 0 fail / 5 skip，EXIT=0 |
| `node --test --test-concurrency=1 "api/test/*.test.js"` | [V103-api-regression.log](evidence/V103-api-regression.log)：489 tests，407 pass / 0 fail / 82 skip，API_EXIT=0 |

复跑要点：改动前端源码后须先删除 `frontend/.lumedrama_e2e_build.json`（该 marker 只指纹 env，不指纹源码），否则 E2E 复用旧构建——本轮首次 GREEN 曾因此出现与 RED 完全一致的假失败。

## 边界

故障用 Playwright route 受控注入（abort/403），非真实弱网；未接入对象存储/CDN 云通道（L49）、真实邮件/支付；未提交、推送、部署。

台账已同步：`progress.json` L103=done、`ALL-TASKS.md`（73/32/2）、`CONTINUE.md`、`tasks.json` 引用新增模块、runbook `docs/runbooks/private-media.md`。
