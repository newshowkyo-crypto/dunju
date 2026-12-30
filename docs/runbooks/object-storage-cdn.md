# 对象存储 / CDN / 转码发布手册

适用范围：媒体上传、私有播放、多码率转码发布、旧版本回退与 worker 恢复。

## 1. 批准驱动适配器

`api/services/object-storage.js` 自实现 AWS SigV4（不依赖 SDK），驱动 `s3` / `r2` / `spaces`。

- 批准门：运行时投影中的 `OBJECT_STORAGE_S3_APPROVED` / `OBJECT_STORAGE_SPACES_APPROVED` 必须为 `'true'`；未批准一律 `{configured:false}`，不产生假成功。
- 能力：put / get / head / delete / list / presign（私有签名 URL）/ publicUrl / downloadTo / uploadFile。
- 错误语义：HTTP 状态/XML Code → invalid / unauthorized / forbidden / not_found / upstream_error。

## 2. 分档发布与回退

- `publishRenditionFiles` 为每次上传分配独立目录 `transcoded/<videoId>/<uploadId>/<档位>.<扩展名>`，支持 240p、480p、720p、1080p 的 MP4 和 M4V。客户端沿用清单或发布记录中的 URL，旧固定地址无需改写。
- 所有档位上传成功后，`publishVersion` 先写 `releaseManifestKey(videoId, version)`，再写 `currentManifestKey(videoId)`。Worker 在每次清单写入前复核租约。失租时停止后续发布，已经发出的请求仍可能完成。
- 同一来源版本重试会重写对应版本清单。中断可能留下未引用对象，回收前需核对当前及历史引用。
- `rollbackVersion` 只更新桶内 current 指针。回退后需核对历史 URL 对应的实际文件，以及 MongoDB 中的 `publishedOutputs` 和 `publishedSourceVersion`。桶内指针和数据库记录不会自动同步。

## 3. worker 接线

Compose 给 API 探针和转码 Worker 注入相同的 `FFMPEG_BIN`、`FFPROBE_BIN`。留空时使用镜像内置路径。独立 Worker 默认使用本地卷。

后台凭证刷新只影响 API 进程。当前独立 Worker 尚未接入后台存储凭证投影，不能根据 API 探针判定云转码可用。不要将主密钥、存储密钥或审批标记直接写入 Compose。接入前需核对 Worker 启动日志、实际轮询和发布产物。显式选择云驱动但配置不完整时，Worker 会保留待处理任务并报告原因。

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
