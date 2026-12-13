# V93 收口证据（独立复查退回后）

- 日期：2026-12-11
- 范围：L93 测试夹具、公开部署隔离配置、邮件故障公开合同
- 环境：Windows、Node v24.18.0、回环 MongoDB 与 API；**父进程不继承 JWT_SECRET/APP_DEPLOYMENT**，测试自带合成配置
- 结论：干净环境定向 53/53、API 默认全量 430 项（354 通过 / 0 失败 / 76 跳过），退出码均为 0

## 1. 对应验收

| 编号 | 结果 |
| --- | --- |
| V93-A 干净环境夹具 | `mail-isolation.test.js` 直接调用 `sendEmail()` 前显式注入固定合成 `JWT_SECRET`、清理 `APP_DEPLOYMENT`，并在 finally 恢复；不再依赖 API 子进程或本机配置。干净父进程下 `node --test test/mail-isolation.test.js` 8/8 通过。 |
| V93-B 公开部署配置 | `isInboxIsolationEnabled` 同时检查 `NODE_ENV` 与 `APP_DEPLOYMENT`：生产、`public`、`public-staging`、`staging` 一律非隔离；显式 `0` 优先关闭。`config/env.js` 拒绝未知部署身份。`deploy/compose.yaml` API 注入 `${APP_DEPLOYMENT:-public}`，`compose.staging.yaml` 显式 `public-staging`，`.env.staging.example`/`api/.env.example`/`deploy/README.md` 同步说明。 |
| V93-C 故障公开合同 | 客户端/后台找回把凭证签发、outbox 写入、投递包在受控 try/catch 中：故障只记 `stage` + `reason(code)`，随后仍返回中性 200 合同。新增回归用测试替身覆盖「抛错」与「返回 delivered=false」两种故障，两端回包均 deepEqual `{status:true,message:NEUTRAL_FORGOT_MESSAGE}`；日志不含邮箱、链接凭证或供应商原始错误。另补封禁用户、停用后台账号公开合同断言。 |

## 2. 命令与结果

```powershell
# 干净环境（移除继承的邮件/部署配置）
Remove-Item Env:JWT_SECRET -ErrorAction SilentlyContinue
Remove-Item Env:APP_DEPLOYMENT -ErrorAction SilentlyContinue
node --test api/test/mail-isolation.test.js                 # 8/8, EXIT=0
node --test <8 个关联文件>                                   # 53/53, EXIT=0
node --test "api/test/*.test.js"                            # 430: 354 pass / 0 fail / 76 skip, EXIT=0
```

证据日志：

- [V93-closeout-mail-isolation.log](V93-closeout-mail-isolation.log)（8/8）
- [V93-closeout-targeted.log](V93-closeout-targeted.log)（53/53）
- [V93-closeout-api-full.log](V93-closeout-api-full.log)（430 项，0 失败）

## 3. 修改范围

- `api/lib/mailer.js`：部署身份门控；outbox 落库失败按 `stage=persist` 记录受控字段并如实 `delivered=false`。
- `api/config/env.js`：`APP_DEPLOYMENT` 白名单校验；生产拒绝明文开关文案更新。
- `api/routes/client/user.js`、`api/routes/admin.js`：投递/落库故障不改变公开合同，日志仅 `stage`/`reason(code)`。
- `api/test/mail-isolation.test.js`：矩阵加入公开部署失败关闭、显式关闭优先、本地批准；补封禁/停用分支、落库故障与两端故障合同回归。
- `api/test/env.test.js`：未知部署身份拒绝、合法身份放行。
- `deploy/compose.yaml`、`deploy/compose.staging.yaml`、`deploy/.env.staging.example`、`deploy/README.md`、`api/.env.example`。

## 4. 脆弱性与边界

- 故障合同测试通过替换 mailer 模块导出实现（进程内 app 装配前注入），未在生产代码引入测试开关；测试结束恢复缓存与环境。
- `APP_DEPLOYMENT` 未设置时按本地处理，因此本地 `NODE_ENV=test` 仍可用于隔离 harness；任何对外编排必须显式标记公开身份（仓库 compose 已标记）。
- 未验证真实 SMTP 供应商错误、真实代理日志与副本集 TTL 调度，分别归 L82/L94/L95 与后续 L107 历史处置。
