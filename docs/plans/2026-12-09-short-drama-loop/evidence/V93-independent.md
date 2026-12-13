# V93 独立复跑摘要

2026 年 12 月 11 日。Windows 和 Node v24.18.0，MongoDB 在回环地址，测试数据为本次创建的合成数据。这里保留脱敏后的失败点、命令和结果。

## 默认环境

从 `api` 目录执行。

```powershell
node --test test/mail-isolation.test.js test/email-recovery-policy.test.js test/account-verification.test.js test/email-link-flows.test.js test/session-policy.test.js test/email-concurrency-lifecycle.test.js test/data-requests.test.js
node --test "test/*.test.js"
```

定向 44 项，43 通过、1 失败，退出 1。API 默认全量 427 项，350 通过、1 失败、76 跳过，退出 1。两次只在 `test/mail-isolation.test.js:168` 失败，查询出的非隔离 outbox 记录为 `null`。该断言按测试的固定合成密钥计算 HMAC。直接调用邮件模块的测试进程与它启动的 API 子进程使用了不同的环境。

## 合成配置对照

在测试子 shell 内，将当前 `JWT_SECRET` 设置为 `test/mail-isolation.test.js` 内声明的同一合成常量，重复上面两条命令。定向 44 项全部通过，退出 0。全量 427 项，351 通过、0 失败、76 跳过，退出 0。这项对照确认了失败原因，关闭任务仍要求测试夹具自带配置且默认命令通过。

## 数据探针

- 通过 `test/helpers/test-db.js` 连接一次性隔离库。插入一个合成账号和 501 条其搜索历史，调用现有 `requestExport`，实际返回 500 条搜索历史，通过响应键确认没有续页或截断提示。
- 向同一隔离库插入两条合成 outbox 记录，一条日期为当前，一条缺少日期。执行 `node scripts/prune-email-outbox.cjs --dry-run`，得到 `olderThanDays=30`、`matched=0`、`deleted=0`。记录数保持 2，本次预览前后均只有 `_id_` 索引。随后按带运行后缀的库名守卫清理。
- 用合成配置调用隔离判定，生产模式下显式开关仍返回 false，模拟公开部署的非生产配置下返回 true。此项为纯函数结果。当前 staging Compose 的 API 继承生产模式，实际公网反代验收留给 L76/L95。
- 对同一个合成邮箱使用两个不同的合成 HMAC 密钥，输出不同。真实密钥和任何个人信息未参与。
