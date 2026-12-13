# V91 · L91 评估 Express 5 迁移并交付回归记录（证据）

- 任务：L91（deps: L79；evidenceId=V91）
- 日期：2026-12-12
- 环境：Windows 10、Node v24.18.0、npm 官方 registry `https://registry.npmjs.org`、MongoDB 7.0（127.0.0.1）；隔离测试库与合成数据，仅回环地址。
- 定性：**done**——隔离副本兼容性验证 + 主仓迁移后全量回归通过；未提交、未推送、未部署，对外发布按既有审批口径。

## 结论

Express 由 `^4.19.2`（锁内 4.22.3）迁移到 **`^5.3.0`（锁内 5.3.0）**，path-to-regexp 升为 8.4.2。迁移前后同一全量入口结果完全一致（510 tests / 428 pass / 0 fail / 82 skipped，EXIT=0），路由字面量注册对比无差异，上传/原始支付 Webhook/错误处理专项通过。政策断言已同步为 5.x。

## 交付文件

- 修改：`api/package.json`（express ^5.3.0）、`api/package-lock.json`（express 5.3.0、path-to-regexp 8.4.2、router 2.x）
- 修改：`api/test/dependency-policy.test.js`（express 政策断言 4→5，先 RED 后 GREEN）
- 新增：`docs/runbooks/express5-evaluation.md`（评估方法、风险边界、复核日期）
- 修改：`docs/runbooks/dependency-maintenance.md`、`docs/01-规划.md`、`docs/09-交付说明.md`

## 评估命令与结果（本次实跑）

| # | 命令 / 动作 | 结果 |
| --- | --- | --- |
| 1 | 隔离副本构建：`.tmp-l91-express5/` 复制 `api/` 与夹具（排除 node_modules/uploads），`npm install express@^5.3.0` | EXIT=0，装 express 5.3.0 |
| 2 | 路由字面量探针（42 个文件、230 条唯一路径，分别在 4.22.3 / 5.3.0 注册） | `diffCount=0`，无差异（V91-route-compat.log） |
| 3 | 隔离副本定向套件（policy/deps-upgrade/net-boundary/支付/上传等 13 套） | 99 tests / 65 pass / 0 fail / 34 skip，EXIT=0（V91-scratch-targeted.log） |
| 4 | 隔离副本全量 `node --test --test-concurrency=1 "test/*.test.js"` | 510 / 428 / **0 fail** / 82 skip，EXIT=0（V91-scratch-api-full.log） |
| 5 | 主仓 RED：`node --test test/dependency-policy.test.js`（断言改为 5，包仍为 4） | 1 fail，EXIT=1（V91-red.log） |
| 6 | 主仓迁移：`npm install --registry=https://registry.npmjs.org` | EXIT=0；锁定 express 5.3.0、path-to-regexp 8.4.2；0 vulnerabilities（V91-npm-install.log） |
| 7 | 主仓政策 GREEN：`node --test test/dependency-policy.test.js` | 4/4，EXIT=0（V91-green.log） |
| 8 | 主仓全量 API | 510 / 428 / **0 fail** / 82 skip，EXIT=0（V91-api-full.log） |
| 9 | 前端全量 | 62 tests / 57 pass / 0 fail / 5 skip，EXIT=0（V91-frontend-regression.log） |
| 10 | config 契约 | 102/102，EXIT=0（V91-config-suite.log） |
| 11 | 自举矩阵 `node scripts/selfboot-tests.cjs`（支付/退款/媒体/策略等 13 套件） | 13/13 通过、失败 0，EXIT=0（V91-selfboot.log / V91-selfboot.json） |
| 12 | `npm audit --registry=https://registry.npmjs.org` | found 0 vulnerabilities，EXIT=0（V91-npm-audit.log） |

## 兼容面检查

- **路由**：无通配符/正则/可选参数写法；`:id` 与静态路径在 path-to-regexp 8 下解析一致（230/230）。
- **错误处理**：`createErrorHandler(err, req, res, next)` 签名不变；生产仅返回通用 500。Express 5 的 async rejection 转发为行为收敛（原先冒泡），现有显式 try/catch 语义不变。
- **上传**：multer 2.5.0 与 Express 版本解耦，diskStorage/.any/MulterError 契约测试通过。
- **原始支付 Webhook**：`express.raw({type:'application/json'})` 在 `express.json` 前挂载，`req.body` 保持 Buffer；payment-fulfillment / payment-reconcile（含自举 HTTP 套件）通过。
- **移除 API 检查**：未使用 `res.send(<number>)`、`app.del()`、`req.param()`，未写入 `req.query`。

## 关键判定

1. 先隔离副本验证再改主仓：避免把候选版本直接带进工作区；隔离副本完成全量后才执行主仓迁移。
2. 政策断言按 TDD 先改后迁：断言改为 5 时 RED（EXIT=1），迁移后 GREEN（4/4），防止“政策与锁文件漂移”。
3. 全量对比而非抽样：主仓基线（V107，Express 4）与迁移后（Express 5）计数、skip 数、失败集合一致，skip 全部来自需要额外隔离前提的自举用例。
4. 治理边界：本地迁移已完成且证据齐全；提交/推送/部署仍按既有授权与发布门禁执行。

## 诚实边界

- 未在真实生产流量、上游 nginx 分帧或长连接条件下验证；发布前应在预发布环境复跑同一全量入口。
- 自举矩阵覆盖本地 HTTP 启动路径，但不等于生产拓扑压测。
- 隔离临时目录 `.tmp-l91-express5/` 在证据归档后删除；scratch 日志已拷贝至本目录。

## 可重跑命令（脱敏）

```bash
cd api
npm view express dist-tags --json --registry=https://registry.npmjs.org
node --test test/dependency-policy.test.js
node --test --test-concurrency=1 "test/*.test.js"
node scripts/selfboot-tests.cjs
npm audit --registry=https://registry.npmjs.org
```
