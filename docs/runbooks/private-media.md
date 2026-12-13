# 私有媒体分发 Runbook（L22）

适用范围：本站 `api/uploads` 下存储的图片、视频与字幕素材，以及客户端播放链路的授权与 Range 读取。外部 CDN / 对象存储地址由 L49 治理，本手册不覆盖。

## 默认姿态

- **图片与字幕**（`.jpg/.jpeg/.png/.gif/.webp/.avif/.bmp/.svg/.vtt/.srt`）：公共素材，`/uploads/...` 可直接匿名读取。
- **视频**（`.mp4/.m4v/.mov/.mkv/.webm/.ts/.m3u8`）：默认私有。直链 `/uploads/<video>` 仅当「无用户身份也满足 L20 播放策略」时免费样片放行；付费/会员内容一律 `403 Private media requires authorization`。
- 未在 `ShortVideo.videoUrl` 登记的 `/uploads` 视频路径无法解析权益，按拒绝处理。

## 客户端播放流程

1. API 列表（L20 `projectVideo`）只返回已授权内容的 `videoUrl`；锁定集为空串，前端不应尝试播放。
2. 若 `videoUrl` 是 `/uploads/` 视频：前端调用 `GET /api/client/media/token?path=<videoUrl>&region=<region>`（携带 `key` 头与 `Authorization: Bearer <token>`）。
   - 成功：`data.url` 为一次性短时流地址（`/api/client/media/stream?token=...&path=...`），作为 `<video src>`。
   - 失败（未登录 / 未解锁）：回退直链；免费样片仍可匿名播放，付费集不会因此泄露字节（直链已被静态层拦截）。
3. 流接口按 HTTP `Range` 返回 `206 + Content-Range`（首帧、拖动、续播），非法范围 `416`，无 Range `200` 全量；凭证过期 `401`。

## 档位失败回退（L103）

- 剧集页与 For You 共用 `frontend/lib/playback-source.js`：列表正常但选中档不可用时，按「选中档 → 其余可用档（高度降序）→ 原始媒体 → 私有原地址直链兜底」依序尝试。
- 凭证结果按地址缓存；每次推进由凭证失败或播放器 `error` 驱动，候选数量有限，不会出现请求循环；迟到响应按序号丢弃。
- 授权拒绝（401/403）不逐个重试其它档凭证，直接走原地址兜底，仍由服务端拒绝未授权媒体；全部不可用时显示终态文案（`data-playback-status="exhausted"`）。
- 同一集内换源保留播放点与字幕轨，切集归零；修改前端源码后须删除 `frontend/.lumedrama_e2e_build.json` 再跑 E2E（marker 只指纹 env）。

## 凭证与密钥

- 凭证为 HMAC-SHA256 短时 token（L20 `playback-policy`，TTL 15 分钟），绑定 `uid/vid/sid/region/iat/exp`。
- 密钥取 `MEDIA_CREDENTIAL_SECRET`，缺省回退 `JWT_SECRET`。生产必须显式设置 `MEDIA_CREDENTIAL_SECRET` 并定期轮换；轮换会使在途凭证立即失效（预期行为）。
- 流接口以凭证为能力凭据，不重复要求登录头；凭证与请求路径必须匹配同一 `videoUrl`，否则 `403`。

## 旧地址迁移

1. 历史数据里的 `/uploads/...` 视频地址无需改写：新链路用同一路径换 token。
2. 迁移至对象存储 / CDN（L49）时，将旧地址 301 到新地址，并在 CDN 侧关闭“裸对象公开读”，仅允许带签名参数的回源。
3. 兼容域名白名单之外的 Referer / 域名组合不得回源；失效签名返回 403 而非降级公开。

## 遗留公开副本的处置

切换私有对象后，历史公开副本（旧 bucket、备份快照、图片床缓存）必须归档或撤下；CDN 侧对旧地址执行封禁而非回源，直到确认无公开索引。排查入口：

```text
# 检查是否仍有 /uploads 视频被匿名 200 读取（应仅命中免费样片）
curl -s -o /dev/null -w '%{http_code}\n' https://<host>/uploads/<known-private-video>
```

## 免费样片

试看集（`Setting.freeEpisodesForNonVip`，默认前 2 集）与 `isLocked=false` 的样片保持匿名可播；新增样片时不要把它标记为 `isLocked=true`，也不要把 `videoUrl` 指向付费存储桶。

## 限制与后续

- 自适应分段（HLS/DASH：`.m3u8/.ts`）当前按私有单文件管控，播放器分片需先解析到登记视频；完整的字幕与自适应分发在 L38 / L49 落地。
- 真实 CDN、对象存储与转码队列交互未验证（本任务仅本地隔离实例与合成媒体）。
- 凭证明文出现在 `<video src>` URL 中属预期（一次性、15 分钟、绑定单集）；日志采集应脱敏 `token` 参数。
