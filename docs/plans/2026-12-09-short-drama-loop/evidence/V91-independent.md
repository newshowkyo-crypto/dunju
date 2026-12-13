# V91 Express 5 独立复跑摘要

2026 年 12 月 12 日。Node v24.18.0，Windows，API 使用回环 MongoDB 隔离库。

```powershell
cd api
node --test test/dependency-policy.test.js
node --test --test-concurrency=1 "test/*.test.js"
node scripts/selfboot-tests.cjs

cd ../frontend
node --test "test/*.test.cjs"

cd ..
node --test "tests/config/*.test.cjs"
```

结果为依赖政策 4/4、API 510/428/0/82、前端 62/57/0/5、配置 102/102、自举 13/13，全部退出 0。`validate.cjs --status` 显示 79 done、26 todo、2 blocked，`--next` 返回 null。
