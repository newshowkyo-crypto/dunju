# 变更证据与交接快照手册（L77）

适用范围：把工作区当前源代码状态固化为可核查、可追溯、不含真实凭据的交接快照，并把发布结论关联到明确版本与证据编号。本手册对应任务 L77 的验收：「从受控快照能重建对应源代码状态，差异和哈希可核查，证据不含真实凭据，发布可追溯至明确版本」。

## 0. 授权边界（重要）

- 本轮**未取得本地提交授权**，因此采用「非敏感交接包 + 机器可读清单」路线，不执行 git commit/push。
- 若后续获得 scoped 提交授权，可从 `V77-manifest.json` 按 `tasks` 字段挑选该任务相关文件提交；提交前后各跑一次快照，`treeHash` 的变化应仅来自预期文件。
- 正式发版、迁移、计费、投放与商店提审仍需负责人批准留痕；快照本身不等于发布批准。

## 1. 生成快照

```bash
node scripts/release-snapshot.cjs \
  --out docs/plans/2026-12-09-short-drama-loop/evidence/V77-manifest.json \
  --index-out docs/plans/2026-12-09-short-drama-loop/evidence/V77-evidence-index.json \
  --package docs/plans/2026-12-09-short-drama-loop/evidence/handoff-lumedrama-<版本>.tar.gz \
  --version lumedrama-handoff-<日期>-<任务>
```

产物：

| 文件 | 作用 |
| --- | --- |
| `V77-manifest.json` | 582 个受控文件的 path/status/bytes/sha256/所属任务；含 `baselineCommit`、`treeHash`、`counts` |
| `V77-evidence-index.json` | 全部 `V*` 证据文件与 79 个任务的 `evidenceId`/状态映射 |
| `handoff-*.tar.gz` | 非敏感交接包（源码 + 证据索引；排除密钥/依赖/构建产物/会话产物） |
| `handoff-*.tar.gz.sha256` | 包体 sha256 sidecar + 对应 manifest 路径 |

命名与排除规则见 `scripts/release-snapshot.cjs` 头部；`.env*`（示例除外）、`node_modules`、`.next`、`.mongodb`、隐藏 API 会话目录、`*.token`、`.session` 等一律不进包。

## 2. 复核步骤（接收方/审查者）

```bash
# ① 包体哈希与 sidecar 一致
sha256sum handoff-*.tar.gz   # 对比 handoff-*.tar.gz.sha256 首列

# ② 敏感性扫描（应只剩 .env.example 之类允许项）
tar -tzf handoff-*.tar.gz | grep -iE '\.env$|token|node_modules|\.next|\.mongodb'

# ③ 解压并逐文件核对清单
mkdir _verify && tar -xzf handoff-*.tar.gz -C _verify
node -e "/* 读取 V77-manifest.json，对每个 files[].path 计算 sha256 并比对 */"
```

本次实测：解压后 582/582 文件 sha256 与清单一致；两次同参数生成的 `treeHash` 相同（内容级确定性），交接包字节级 sha256 也相同（tar 固定 mtime/属主/排序）。

## 3. 可追溯口径

- **版本** = `--version` 标签（如 `lumedrama-handoff-2026-12-10-L77`）。
- **快照 ID** = `treeHash`（对 `path\tsha256` 排序后 sha256），与生成时间、机器无关。
- **基线** = `baselineCommit`（当前 `11d016a…`）；清单同时记录 tracked/modified 与 untracked，因此基线无法复原的工作区改动全部落在包内。
- **任务归属**：文件经 `tasks.json` 的 `plannedFiles`/`evidenceId` 反查标注；未标注文件仍参与哈希，只是暂无任务映射。
- **证据链**：`V77-evidence-index.json` 中 task→evidenceId→实际 `V*.md/log`；证据脱敏与隐藏令牌规则见 `docs/runbooks/test-evidence.md`。

## 4. 发布追溯示例（模板）

```text
版本：lumedrama-handoff-2026-12-10-L77
快照 treeHash：<manifest.treeHash>
基线 commit：<manifest.baselineCommit>
包体 sha256：<sidecar 首列>
关键证据：V74（回归与跳过）、V75（测试守卫）、V77（本快照）
放行条件：仅当目标关卡及全部前置任务在 progress.json 均为 done 且有 V* 证据
```

任何「发布可追溯至明确版本」的结论都必须引用上述三元组（版本、treeHash、证据编号），不得只写「测试通过」。
