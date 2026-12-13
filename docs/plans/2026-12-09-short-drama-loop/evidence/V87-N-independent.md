# V87-N 独立复跑补充证据

2026 年 12 月 12 日。Node v24.18.0，Windows，回环 MongoDB 和一次性隔离库。

## 结果

```powershell
node --test test/extended-data-requests.test.js test/data-requests.test.js test/account-write-policy.test.js
# 39/39 pass, 0 fail, EXIT=0

node --test test/extended-data-requests.test.js
# 20/20 pass, 0 fail, EXIT=0

node --test --test-concurrency=1 "test/*.test.js"
# 450 tests, 374 pass, 0 fail, 76 skip, EXIT=0
```

V87-N 的普通完成、busy、superseded 和 alreadyCompleted 四个 HTTP 场景均通过，响应 `data.status` 与数据库台账状态一致。

## 全量并行复跑边界

默认并行执行 `node --test "test/*.test.js"` 时出现 1 条 E3 共享邮箱断言失败，另有多个固定端口连接拒绝和隔离库未连接错误。失败日志指向测试编排的并行资源冲突。相同源码使用 `--test-concurrency=1` 顺序运行后全量 450 项通过 374 项、0 失败、76 跳过。后续持续收口指令使用单并发全量回归，保留原任务独立并发场景作为专门的跨进程验收。
