# CHECKPOINT · 2026-12-12 · L91 收口

## 结论

L91「评估 Express 5 迁移并交付回归记录」已完成：技术评估通过，主仓本地工作区已迁移到 `express@^5.3.0`（锁内 5.3.0），证据 [V91](evidence/V91-express5-migration.md)、[迁移评估](../../runbooks/express5-evaluation.md)。

- 隔离副本 `.tmp-l91-express5` 安装候选版本后先跑全量：510/428/0/82，与 Express 4 基线（V107）完全一致；未污染主仓。
- 路由兼容探针：42 个文件、230 条唯一路由字面量在 4.22.3 / 5.3.0 下注册结果 `diffCount=0`。
- 专项兼容：上传 multer 契约、原始支付 Webhook Buffer、四参错误处理器签名、无已移除 API 调用（`res.send(<number>)`/`app.del`/`req.param`/写 `req.query`）。
- 政策同步：`dependency-policy.test.js` 断言由 4 改 5，先 RED（EXIT=1）后 GREEN（4/4）；依赖维护手册、规划与交付说明同步。

## 验证结果

| 命令 / 动作 | 结果 | 退出码 |
| --- | --- | --- |
| 隔离副本定向套件（13 套） | 99 tests / 65 pass / 0 fail / 34 skip | 0 |
| 隔离副本全量 | 510 / 428 / 0 fail / 82 skip | 0 |
| `node --test api/test/dependency-policy.test.js`（RED） | 1 fail（预期） | 1 |
| `npm install --registry=https://registry.npmjs.org` | 锁定 express 5.3.0、path-to-regexp 8.4.2 | 0 |
| `node --test api/test/dependency-policy.test.js`（GREEN） | 4/4 通过 | 0 |
| `node --test --test-concurrency=1 "api/test/*.test.js"` | 510 tests / 428 pass / 0 fail / 82 skipped | 0 |
| `node --test --test-concurrency=1 "frontend/test/*.test.cjs"` | 62 tests / 57 pass / 0 fail / 5 skipped | 0 |
| `node --test "tests/config/*.test.cjs"` | 102/102 通过 | 0 |
| `node api/scripts/selfboot-tests.cjs` | 13/13 套件通过、失败 0 | 0 |
| `npm audit --registry=https://registry.npmjs.org` | found 0 vulnerabilities | 0 |

## 边界与说明

- 本地迁移与回归均通过；未提交、未推送、未部署，对外发布按既有审批口径执行。
- 未验证：真实生产流量与上游代理分帧、灰度观察、长连接压测。async rejection 行为由冒泡改为错误处理器 500，属预期收敛。
- 首次隔离副本全量因缺少 docs/frontend 夹具出现环境性 ENOENT；补齐镜像夹具后复跑与主仓基线一致，原失败不构成 Express 5 兼容性证据。
- 隔离临时目录 `.tmp-l91-express5/` 已清理；scratch 日志归档至 evidence。

## 下一步

运行 `validate.cjs --next` 继续领取后续工程任务。
