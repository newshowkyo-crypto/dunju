# V104 三应用镜像构建与 staging 运行配置

任务：L104（P0 · 工程，依赖 L06、L50、L71、L86）。承接 [L89 复查](CHECKPOINT-2026-12-11-L89-REVIEW.md) 发现的构建上下文错位、阶段缺失、合成配置被生产校验拒绝、worker/卷未接线四类问题。

## 交付内容

- `deploy/compose.yaml`：四处 `build.context` 改为 `..`（首个 compose 在 `deploy/`，Dockerfile 内 `COPY api/...` 需仓库根上下文）；transcode-worker 增加 `command: ["node","scripts/transcode-worker.js"]`；frontend 环境新增 `SERVER_API_BASE=${SERVER_API_BASE:-http://api:81}`。
- `api/Dockerfile`：基础层安装 `ffmpeg`（转码 profile 与 api 共用镜像）；保留单阶段生产依赖口径。
- `admin/Dockerfile` / `frontend/Dockerfile`：显式命名 `build` 阶段；运行期除 `.next`、`prod-deps/node_modules`、package/next.config/public 外，补 `COPY scripts` 与 `COPY frontend/lib`（admin 的 next.config 还 require `../frontend/lib/locale`）——否则 `next start` 启动即失败。
- `deploy/compose.staging.yaml`：transcode-worker 以 `!override` 使用 `staging-api-uploads`，与 api 上传卷一致。
- `frontend/lib/server-fetch.js`：SSR API 源改为 `SERVER_API_BASE || NEXT_PUBLIC_API_BASE || 默认`，浏览器仍用构建期内联的公开地址。
- `tests/deploy/compose-smoke.cjs`：新增导出 `syntheticStagingConfig()`（NODE_ENV=production、APP_DEPLOYMENT=public-staging、HTTPS 公开站点源、`SERVER_API_BASE=http://api:81`），`syntheticEnv()` 由它派生。
- `deploy/README.md`、`deploy/.env.staging.example`：补齐上下文、运行期依赖、SSR/浏览器 API 源分离与 FFmpeg 口径。
- `tests/config/deploy-image-runtime.test.cjs`（新增，4 契约）：上下文解析、阶段与运行依赖、worker 入口与 staging 卷、SSR/浏览器源分离 + 合成 staging 通过真实生产校验且 HTTP/回环仍被拒绝。

## 验证（均带退出码）

| 命令 | 结果 |
| --- | --- |
| RED：`node --test tests/config/deploy-image-runtime.test.cjs` | [V104-red.log](V104-red.log)：4 fail（context 解析到 deploy/、缺 build 阶段、worker 无 command、合成配置默认 development 未校验/回环未被拒），EXIT=1 |
| GREEN：同命令 | [V104-green.log](V104-green.log)：4 pass / 0 fail，EXIT=0 |
| `node tests/deploy/compose-smoke.cjs --check-only` | 26 项预检全过，EXIT=0 |
| `node --test "tests/config/*.test.cjs"` | [V104-config-suite.log](V104-config-suite.log)：98 pass / 0 fail / 0 skip，EXIT=0 |
| 前端全量 | [V104-frontend-regression.log](V104-frontend-regression.log)：62 tests，57 pass / 0 fail / 5 skip，EXIT=0 |
| API 全量 | [V104-api-regression.log](V104-api-regression.log)：489 tests，407 pass / 0 fail / 82 skip，EXIT=0 |
| PyYAML 结构核对（临时脚本，已删除） | 四个 context 均解析到仓库根；worker command、frontend SERVER_API_BASE、staging worker/api 共用卷均正确 |

复跑要点：`server-fetch` 改动不影响 e2e harness（其未设 SERVER_API_BASE，回退原值）；`compose-smoke --check-only` 不依赖 Docker。

## 边界（如实）

- 本机无可用 Docker CLI/Engine：**未执行真实镜像 build/up/事务**，按任务要求在无 Docker 环境先交付结构与启动合约；真实 runner 证据移交 L89 收口。
- SSR/浏览器源分离目前由静态契约 + 源码分支保证，未在容器内做请求级验证。
- 合成 staging 的公开域名（`staging.example.test`）仅用于通过生产校验与本地 HTTP 冒烟，不代表真实可达；正式 URL 口径保留并已用反例断言（HTTP/回环必须拒绝）。
- 未提交、推送、部署。
