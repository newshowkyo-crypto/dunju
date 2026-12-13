# 内容媒体包导入手册（content-import）

适用：L05 交付的可校验媒体导入包。用于把**媒体素材**（图片/视频/字幕等）以可验证、可复跑的方式投放到 `api/uploads/`，并自动校验数据库引用可访问。

> 边界：本流程只处理媒体文件。用户、订单、流水、支付等数据不属于媒体包，请走 `seed` / 迁移 / 后台导入流程；媒体包内混入此类文件会被整包拒绝。

## 一、包格式 `lumedrama-media-package@1`

```
package/
  manifest.json
  files/            # 任意子目录结构
```

`manifest.json` 示例：

```json
{
  "format": "lumedrama-media-package@1",
  "name": "batch-2026-12",
  "generatedAt": "2026-12-10T00:00:00.000Z",
  "entries": [
    {
      "source": "files/filmBanner/banner-a.jpg",
      "target": "/uploads/LumeDrama/admin/filmBanner/banner-a.jpg",
      "kind": "banner",
      "sha256": "474ebe266cd7f9ed28807fa3fdfe0c04cdb3cef931cdda5c08b15910fcc8184",
      "bytes": 4
    }
  ]
}
```

| 字段 | 说明 |
| --- | --- |
| `format` | 必须为 `lumedrama-media-package@1` |
| `entries[].source` | 包内相对路径（禁止绝对路径与 `..` 穿越） |
| `entries[].target` | 站点引用地址，必须以 `/uploads/` 开头，且扩展名在媒体白名单内 |
| `entries[].kind` | 可选分类：`banner/poster/episodeImage/video/subtitle/ui/admin/other` |
| `entries[].sha256` | 64 位十六进制 SHA-256，导入前强制核对 |
| `entries[].bytes` | 文件字节数，导入前强制核对 |

允许的扩展名：`.png .jpg .jpeg .webp .gif .svg .ico .bmp .avif .mp4 .mov .m4v .webm .m3u8 .ts .srt .vtt .ass .ssa .mp3 .m4a .aac`。

生成清单可用任意脚本按上表计算 `sha256`/`bytes`；导入器只信任清单声明的值并在写入前逐一复核。

## 二、导入命令

```bash
# 仅校验不写入
node scripts/import-assets.js <包目录> --dry-run

# 导入到默认 uploads 根（api/uploads），随后自动做数据库引用校验
MONGO_URI=mongodb://127.0.0.1:27017/lumedrama node scripts/import-assets.js <包目录>

# 指定 uploads 根 / 跳过库校验 / 输出报告 / 覆盖哈希冲突
node scripts/import-assets.js <包目录> --root ./api/uploads --no-db-check --report ./import-report.json
node scripts/import-assets.js <包目录> --force   # 目标已存在且哈希不一致时覆盖（默认报错退出）
```

也可 `npm run import-assets -- <包目录>`。

## 三、退出码与行为

| 场景 | 退出码 | 行为 |
| --- | --- | --- |
| 全部通过 | 0 | 复制新文件、跳过哈希一致的既有文件，输出计数 |
| 缺文件 / 大小不符 / SHA-256 不符 | 1 | **写入前**失败，一个文件都不落盘 |
| target 越界、外部 URL、协议相对地址、非法扩展名 | 1 | 同上，错误信息点名具体 entry |
| 包内混入用户数据/密钥文件 | 1 | 整包拒绝 |
| 目标已存在且哈希不一致 | 1 | 需显式 `--force` 才覆盖 |
| 本地 `/uploads/` 引用缺文件（库校验开启时） | 1 | 输出 `MISSING` 清单 |

幂等性：已存在且哈希一致的文件跳过，重复执行不产生副本、不改变内容。

## 四、与其他脚本的关系

| 脚本 | 职责 |
| --- | --- |
| `map-assets.js` | 旧版一次性映射（按 `asset_urls.csv` 复制）；新投递统一用 `import-assets.js` |
| `check-assets.js` | 运行时对 **HTTP 地址** 的可访问性检查（需服务在线，含外部 URL） |
| `import-assets.js` | 离线文件级校验 + 导入 + 本地 `/uploads/` 引用存在性校验 |
| `seed.js` | JSON 业务数据重建（仅限显式许可的演示库，见 L04 守卫） |
| `init-db.js` / `migrate.js` | 幂等初始化与版本化迁移/备份恢复（L04） |

建议发布顺序：`backup` → `migrate` → `import-assets`（含库校验）→ `check-assets`（服务在线后复核）。

## 五、故障排查

| 现象 | 原因与处理 |
| --- | --- |
| `SHA-256 不符` | 包在传输中被改动或清单过期；重新生成清单再导入 |
| `大小不符` | 同上，或清单 `bytes` 写错 |
| `target 必须以 /uploads/ 开头` | target 必须是站点引用路径，不是绝对路径/URL |
| `目标已存在且哈希不一致` | 目的文件被别的版本占用；确认后加 `--force` |
| `MISSING /uploads/...` | 数据库引用了包外文件或尚未上传；补齐素材或修正引用 |
| `包内发现用户数据/密钥文件` | 媒体包与用户数据必须分离，移出后重试 |

## 六、安全边界

- 只接受白名单媒体扩展名；脚本、压缩包、密钥文件一律拒绝。
- `target` 被限制在 `/uploads/` 下且做真实路径包含校验，杜绝目录穿越写到 uploads 之外。
- 不读取、不导入任何数据库导出物；媒体包不做用户数据交换。
- 校验失败采取 fail-fast（默认不覆盖），避免「半包」状态被静默接受。
