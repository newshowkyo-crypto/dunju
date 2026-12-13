# PRODUCT-GAP-G4 对象存储 / CDN / 转码发布（本轮证据）

日期：2026-12-13

## 实现要点

- `api/services/object-storage.js`（约 609 行，自实现 AWS SigV4，不依赖 SDK）
  - 驱动：`s3` / `r2` / `spaces`；批准门：`APPROVAL_ENV` 从运行时投影读取 `OBJECT_STORAGE_S3_APPROVED` / `OBJECT_STORAGE_SPACES_APPROVED`（来源为后台 active Credential）。未批准一律 `{configured:false}`，不产生假成功。
  - 适配能力：put / get / head / delete / list / presign / publicUrl / downloadTo / uploadFile；path-style 统一，避免签名 host 与公开 URL 不一致。
  - 不可变发布：`releaseManifestKey(videoId, version)` + `currentManifestKey(videoId)`；`publishVersion` / `rollbackVersion` 支持旧版本回退；MIME 含 `video/x-m4v`。
  - 错误语义：HTTP 状态/ XML Code → invalid/unauthorized/forbidden/not_found/upstream_error。
  - `publishRenditionFiles`：逐档（240p/480p/720p/1080p）上传 mp4+m4v，写 release manifest 并原子推进 current 指针，CDN base 写入清单。
- 接线：`api/workers/transcode.js`
  - `transcodeViaObjectStorage({job, adapter,...})`：`/uploads` 本地输入直接用；云 key 先 `downloadTo` 临时文件，转码后 `publishRenditionFiles(visibility private)`，finally 清理临时文件。
  - `runOnce` 非 local 时经 `createObjectStorageAdapter(env)` 装配；适配器缺失直接抛错，不静默降级为本地假成功。

## 实际命令与退出码（本轮重跑）

| 命令 | 结果 | 退出码 | 日志 |
| --- | --- | --- | --- |
| `node --test test/object-storage.test.js` | 7 pass / 0 fail | 0 | `PRODUCT-GAP-G4-object-storage.log` |
| `node --test test/transcode-jobs.test.js` | 6 pass / 0 fail | 0 | `PRODUCT-GAP-G4-transcode-jobs.log` |

覆盖：批准门、参数校验、SigV4 PUT/GET/HEAD/DELETE、预签名、CDN/publicUrl、错误映射、发布/回滚、`publishRenditionFiles`（mp4+m4v、manifest/current）、`buildObjectKey` 编码口径。

## 真实桶验收（blocked）

- 需要负责人提供已授权 S3/R2/Spaces 桶（endpoint、region、AK/SK、bucket、可选 CDN 域名），并在后台凭证中心批准。
- 解锁动作：填入真实桶凭证 → 测试探针 `ok` → 启用 → 在隔离环境跑一次实际上传/读取/删除/转码发布/回滚并保留原始日志。
- 本轮未使用任何公网真实桶，也未把 `configured=false` 或本地 stub 当作真实通过；合成 stub 仅用于协议级回归。
