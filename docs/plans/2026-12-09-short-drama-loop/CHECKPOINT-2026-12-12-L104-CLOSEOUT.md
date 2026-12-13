# CHECKPOINT 2026-12-12 L104 收口

- 任务：L104 修通三应用镜像构建与 staging 运行配置（P0 · 工程，依赖 L06、L50、L71、L86）。
- 状态：done。证据 [V104](evidence/V104-image-staging-runtime.md)。

## 结果摘要

- `deploy/compose.yaml`：api/transcode-worker/admin/frontend 四个 `build.context` 改为 `..`（首个 compose 在 `deploy/`）；worker 增加 `command: ["node","scripts/transcode-worker.js"]`；frontend 增加运行期 `SERVER_API_BASE=${SERVER_API_BASE:-http://api:81}`。
- `admin/Dockerfile` / `frontend/Dockerfile`：命名 `build` 阶段并保留 `prod-deps`；运行期补 `scripts/` 与 `frontend/lib/`（admin 的 next.config 依赖 `../frontend/lib/locale`）。
- `api/Dockerfile`：基础层安装 ffmpeg（转码 profile 共用镜像）；保持单阶段生产依赖。
- `deploy/compose.staging.yaml`：worker 以 `!override` 使用 `staging-api-uploads`。
- `frontend/lib/server-fetch.js`：SSR 源改为 `SERVER_API_BASE || NEXT_PUBLIC_API_BASE || 默认`。
- `tests/deploy/compose-smoke.cjs`：新增导出 `syntheticStagingConfig()`（production/public-staging/HTTPS 公开站点/内网 SSR），合成配置由此通过 api 真实生产校验。
- `tests/config/deploy-image-runtime.test.cjs`（新增 4 契约）+ README/env 模板/runbook 同步。

## 验证

| 命令 | 结果 |
| --- | --- |
| RED：`node --test tests/config/deploy-image-runtime.test.cjs` | [V104-red.log](evidence/V104-red.log)：4 fail，EXIT=1 |
| GREEN：同命令 | [V104-green.log](evidence/V104-green.log)：4 pass / 0 fail，EXIT=0 |
| `node tests/deploy/compose-smoke.cjs --check-only` | 26 项预检全过，EXIT=0 |
| `node --test "tests/config/*.test.cjs"` | [V104-config-suite.log](evidence/V104-config-suite.log)：98/98，EXIT=0 |
| 前端全量 | [V104-frontend-regression.log](evidence/V104-frontend-regression.log)：62 tests，57 pass / 0 fail / 5 skip，EXIT=0 |
| API 全量 | [V104-api-regression.log](evidence/V104-api-regression.log)：489 tests，407 pass / 0 fail / 82 skip，EXIT=0 |
| PyYAML 离线结构核对 | 四个 context=仓库根；worker/api staging 卷一致；frontend SERVER_API_BASE 生效 |

## 边界

本机无 Docker CLI/Engine，**未执行真实镜像 build/up/事务**；按任务要求在无 Docker 环境交付结构、配置与启动合约，真实 runner 证据移交 L89。SSR/浏览器源分离为静态契约 + 源码分支，未做容器内请求级验证。合成域名为示例，不代表真实可达。未提交、推送、部署。

台账已同步：`progress.json` L104=done、`tasks.json` 引用新契约、`ALL-TASKS.md`、`CONTINUE.md`、runbook `deploy-rollback.md`。
