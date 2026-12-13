# 对象存储 / CDN / 转码发布手册

适用范围：媒体上传、私有播放、多码率转码发布、旧版本回退与 worker 恢复。

## 1. 批准驱动适配器

`api/services/object-storage.js` 自实现 AWS SigV4（不依赖 SDK），驱动 `s3` / `r2` / `spaces`。

- 批准门：运行时投影中的 `OBJECT_STORAGE_S3_APPROVED` / `OBJECT_STORAGE_SPACES_APPROVED` 必须为 `'true'`；未批准一律 `{configured:false}`，不产生假成功。
- 能力：put / get / head / delete / list / presign（私有签名 URL）/ publicUrl / downloadTo / uploadFile。
- 错误语义：HTTP 状态/XML Code → invalid / unauthorized / forbidden / not_found / upstream_error。

## 2. 不可变发布与回退

- `releaseManifestKey(videoId, version)` + `currentManifestKey(videoId)`；
- `publishVersion` 上传逐档产物并原子推进 current 指针；`rollbackVersion` 回退到历史版本；
- `publishRenditionFiles` 支持 240p/480p/720p/1080p 的 mp4+m4v，CDN base 写入清单；MIME 含 `video/x-m4v`。

## 3. worker 接线

`api/workers/transcode.js`：

- `/uploads` 本地输入直接使用；云 key 先 `downloadTo` 临时文件，转码后 `publishRenditionFiles(visibility private)`，finally 清理临时文件；
- 非 local 驱动经 `createObjectStorageAdapter(env)` 装配；适配器缺失直接抛错，绝不静默降级为本地假成功；
- 任务台账：videoId 幂等入队、FIFO 认领、attempts/maxAttempts、outputs 登记、失去租约不得写回。

## 4. 真实桶验收（blocked → 负责人输入）

本轮仅协议级回归（合成 stub），**未使用任何公网真实桶**。解锁动作：

1. 后台凭证中心录入已授权 S3/R2/Spaces 的 endpoint/region/bucket/AK/SK 与可选 CDN 域名；
2. 运行测试探针并启用批准开关；
3. 在隔离环境执行实际上传 → 读取 → 删除 → 预签名私有播放 → 转码发布 → 旧版本回退，保留原始日志；
4. 验证私有资源缓存不跨授权边界。

## 5. 相关证据

- `docs/plans/2026-12-09-short-drama-loop/evidence/PRODUCT-GAP-G4.md`
- 回归命令（在 `api/` 目录下执行）：`node --test test/object-storage.test.js`、`node --test test/transcode-jobs.test.js`。
