# V87 独立验收摘要

2026 年 12 月 12 日。在 `api` 目录使用 Node v24.18.0 执行。数据库为回环地址及运行后缀隔离库。

```powershell
node --test test/mail-isolation.test.js test/email-recovery-policy.test.js test/account-verification.test.js test/email-link-flows.test.js test/session-policy.test.js test/email-concurrency-lifecycle.test.js test/data-requests.test.js test/extended-data-requests.test.js test/account-write-policy.test.js
node --test "test/*.test.js"
```

定向 65 项全过，全量 435 项中 359 通过、76 跳过，两条命令退出 0。默认环境没有注入此前的对照合成 `JWT_SECRET`。

独立探针复用 `api/test/helpers/test-db.js`，结束后以运行后缀守卫清理。

| 边界 | 本轮观察 |
| --- | --- |
| 资料读取异常后的数据处置范围 | 在内部资料读取处模拟一个故障。邮件模型的删除替身发现过滤器为空，立即中止，无条件删除未送到数据库。 |
| 留存步骤与审计计数 | 写入一笔合成支付，模拟保留操作之后的台账写入故障。续做沿用同一个请求号，财务行被保留并移除用户关联，完成台账的保留计数为 0。 |
| 同一主体首次删除并发 | 两路到达台账创建位置后放行。隔离库实际存在两条台账、两个请求号，一条完成。 |
| 旧数据续页 | 隔离库插入 501 条同一合成用户的无时间戳搜索历史。调用配置单集合的导出服务，生成下一页游标时抛出 `RangeError: Invalid time value`。 |

源码复查另见 `api/services/data-requests.js` 的 outbox 当前按邮箱匹配、`api/routes/client/user.js` 的导出序列化不含 `truncated`，以及 `api/app.js` 的表单解析和举报路由的请求体处理。以上三点按源码观察记录，未作为真实浏览器或外部环境验收结果。
