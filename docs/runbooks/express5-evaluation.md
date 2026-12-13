# Express 5 迁移评估（L91）

- 任务：L91（deps: L79；evidenceId=V91）
- 日期：2026-12-12
- 结论：**技术评估通过，已在本地工作区迁移到 `express@^5.3.0`（锁内 5.3.0）**。未提交、未推送、未部署；对外发布仍按现有审批口径执行。
- 环境：Windows 10、Node v24.18.0、npm（官方 registry）、MongoDB 7.0（127.0.0.1）；仅回环地址、隔离测试库与合成数据。

## 1. 候选与版本事实（官方 registry）

| 项 | 版本 |
| --- | --- |
| express latest | 5.3.0 |
| express latest-4 | 4.22.3（原锁定版本） |
| 迁移后锁内 express | 5.3.0 |
| 迁移后 path-to-regexp | 8.4.2（不再由 Express 顶层暴露） |
| multer | 2.5.0（与 Express 版本解耦，L79 已升级） |
| npm audit（迁移后） | found 0 vulnerabilities |

## 2. 评估方法

1. **隔离副本**：把 `api/` 与评估所需夹具（`docs/`、`frontend/`、`tests/`、`deploy/` 等）复制到仓库外临时目录 `.tmp-l91-express5/`（排除 `node_modules` 与 `uploads`），安装 `express@^5.3.0`，避免污染主仓。
2. **路由字面量对比**：从 `api/app.js` 与 `api/routes/**` 提取 42 个文件中的 230 条唯一路由字面量，分别在 Express 4.22.3 与 5.3.0 下逐条注册，比较成功/异常结果。
3. **全量回归对比**：同一测试入口在两个版本下运行，确认计数与失败集合一致。
4. **兼容面专项检查**：路由/错误中间件、上传、原始支付 Webhook、查询与响应 API。

## 3. 结果

| 检查 | 结果 |
| --- | --- |
| 路由注册对比（230 条字面量） | `diffCount=0`，无路径在 5.x 下解析失败或行为不同（[V91-route-compat.log](../plans/2026-12-09-short-drama-loop/evidence/V91-route-compat.log)） |
| 隔离副本全量（Express 5） | tests 510 / pass 428 / **fail 0** / skipped 82，EXIT=0 |
| 主仓基线（Express 4，V107） | tests 510 / pass 428 / fail 0 / skipped 82，EXIT=0 |
| 主仓迁移后全量（Express 5） | tests 510 / pass 428 / **fail 0** / skipped 82，EXIT=0（[V91-api-full.log](../plans/2026-12-09-short-drama-loop/evidence/V91-api-full.log)） |
| 自举集成矩阵（13 套：支付/退款/媒体/策略） | 13/13 通过、失败 0，EXIT=0（[V91-selfboot.log](../plans/2026-12-09-short-drama-loop/evidence/V91-selfboot.log)） |
| 前端全量 | 62 tests / 57 pass / 0 fail / 5 skip，EXIT=0 |
| config 契约 | 102/102，EXIT=0 |
| 依赖政策守卫 | RED（断言改为 5 时 1 失败，EXIT=1）→ 迁移后 4/4，EXIT=0 |

## 4. 兼容面结论

- **路由**：代码未使用通配符（`*`）、正则路径、可选/重复参数等 path-to-regexp 8 语法敏感写法；`:id` 参数形式两版一致。404 中间件与四参数错误处理器签名不变。
- **错误处理**：自定义 `createErrorHandler` 仍为 `(err, req, res, next)`，生产环境仅返回通用 500。Express 5 会把 async 路由的 rejected promise 转交错误处理器（4.x 会冒泡为未捕获异常），属行为收敛而非合约破坏；现有 async 路由的显式 `try/catch` 语义不变。
- **上传**：`multer@2.5.0` 独立于 Express 主版本，`diskStorage/.any()` 与 MulterError 契约由 `deps-upgrade.test.js` 覆盖并通过。
- **原始支付 Webhook**：`/api/webhook/stripe` 在 `express.json` 之前挂载 `express.raw({ type: 'application/json' })`，`req.body` 为 Buffer；`payment-fulfillment` / `payment-reconcile` 全绿。
- **已移除 API 使用检查**：未发现 `res.send(<number>)`、`app.del()`、`req.param()`、对 `req.query` 的写入赋值；无受影响调用。

## 5. 政策与文档同步

- `api/test/dependency-policy.test.js`：Express 政策断言由 `=== 4` 调整为 `=== 5`（先 RED 后 GREEN，见证据）。
- `api/package.json`：`express` `^4.19.2` → `^5.3.0`；`package-lock.json` 锁定 5.3.0，直接依赖主版本与声明一致。
- `docs/runbooks/dependency-maintenance.md`：升级表、政策守卫说明与复核触发条件已同步。
- `docs/01-规划.md`、`docs/09-交付说明.md`：技术栈版本表述更新为 Express 5。

## 6. 风险边界与复核

- **残余风险**：本评估仅覆盖本地回环 + 隔离库 + 合成数据；真实生产流量、上游代理分帧与长连接行为未在本轮验证。发布前应在预发布环境复跑同一全量入口，并按发布门禁审批。
- **行为变化点**：async rejection 由“进程级未捕获”变为“错误处理器 500 JSON”。如后续新增 async 路由，应保留显式错误处理与日志，不得依赖旧冒泡行为。
- **未来路径**：若新增通配符路由，须使用 path-to-regexp 8 命名语法（如 `/*splat`），不再使用裸 `*`。
- **复核日期**：2027-03-10（季度例行）；提前触发条件：express 新公告/新版本、Node engines 边界变化、线上出现路由/中间件相关回归。
- **回退口径**：`git checkout -- api/package.json api/package-lock.json && npm install`（本地可逆）；回退后政策断言需同步还原为 4.x。

## 7. 证据

- [V91-red.log](../plans/2026-12-09-short-drama-loop/evidence/V91-red.log)：政策断言改为 5 后的预期失败（EXIT=1）
- [V91-npm-install.log](../plans/2026-12-09-short-drama-loop/evidence/V91-npm-install.log)：官方源安装 Express 5.3.0（EXIT=0）
- [V91-green.log](../plans/2026-12-09-short-drama-loop/evidence/V91-green.log)：依赖政策 4/4（EXIT=0）
- [V91-route-compat.log](../plans/2026-12-09-short-drama-loop/evidence/V91-route-compat.log)：230 条路由字面量在 4.22.3 / 5.3.0 下注册结果无差异
- [V91-api-full.log](../plans/2026-12-09-short-drama-loop/evidence/V91-api-full.log)：主仓全量 510/428/0/82（EXIT=0）
- [V91-frontend-regression.log](../plans/2026-12-09-short-drama-loop/evidence/V91-frontend-regression.log)：前端 62/57/0/5（EXIT=0）
- [V91-config-suite.log](../plans/2026-12-09-short-drama-loop/evidence/V91-config-suite.log)：config 102/102（EXIT=0）
- [V91-selfboot.log](../plans/2026-12-09-short-drama-loop/evidence/V91-selfboot.log) / [V91-selfboot.json](../plans/2026-12-09-short-drama-loop/evidence/V91-selfboot.json)：自举集成矩阵 13/13（EXIT=0）
- [V91-npm-audit.log](../plans/2026-12-09-short-drama-loop/evidence/V91-npm-audit.log)：迁移后官方源 0 vulnerabilities

> 证据文件位于 `docs/plans/2026-12-09-short-drama-loop/evidence/`；隔离临时目录 `.tmp-l91-express5/` 在证据归档后删除。
