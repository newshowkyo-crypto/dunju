# V87-E~H 独立复查收口证据

日期：2026-12-12
环境：Windows 10、Node v24.18.0、本机 mongod `127.0.0.1:27017`；全部用例使用带运行后缀的一次性隔离库（`lumedrama_*__<runtoken>`）与合成账号；未提交、未推送、未部署。一次性探针库 `lumedrama_probe_demo`、`lumedrama_test_l87_claim_demo__s1` 已删除。

## 一、结论总览

| 复查项 | 收口实现 | 定向用例 | 结果 |
| --- | --- | --- | --- |
| V87-E 邮件处置范围 | 删除前重新取证主体邮箱独占权（`query_failed`/`missing_account`/`missing_contact`/独占/共享）；不确定状态不进入无条件邮件清理，登记 `result.deferred`；outbox 查询限定 `purpose ∈ {verify,reset}` | E1/E2/E3 | 3/3 通过 |
| V87-F 台账检查点与并发认领 | `claimKey=del:<userHash>` 唯一部分索引 + 原子 upsert + 进程内串行；留存计数先写 `result.retentionCounts`（跨组累积、max 收敛）；媒体先写 `pendingMedia` 再删，失败可重试；完成状态可重试 | F1–F4 | 4/4 通过 |
| V87-G 缺时间戳旧记录与 HTTP 合约 | 游标新增 `{m:1,id}` 语义（缺 `createdAt` 时过滤 `createdAt:null` + `_id` 前进），导出 HTTP 顶层补 `truncated` | G | 1/1 通过 |
| V87-H 实际 HTTP 合约 | 举报路由对非 `application/json`（含无 Content-Type、表单）返回 415 `UNSUPPORTED_MEDIA_TYPE`，测试夹具镜像 `app.js` 的 json+urlencoded 解析链 | H | 1/1 通过 |

原 V87-A~D 断言未删减，随本轮一起复跑通过。

## 二、命令与退出码

```bash
node --test api/test/extended-data-requests.test.js          # EXIT=0  tests 14 pass 14 fail 0
node --test api/test/data-requests.test.js                   # EXIT=0  tests 5  pass 5  fail 0
node --test api/test/account-write-policy.test.js            # EXIT=0  tests 14 pass 14 fail 0
node --test "api/test/*.test.js"                             # EXIT=0  tests 444 pass 368 fail 0 skip 76
MONGO_URI=<隔离库> node api/scripts/sync-datarequest-claim.cjs --dry-run   # EXIT=0
MONGO_URI=<隔离库> node api/scripts/sync-datarequest-claim.cjs             # EXIT=0
MONGO_URI=<隔离库> node api/scripts/sync-datarequest-claim.cjs             # 二次执行 EXIT=0（plannedUpdates=0）
```

日志：`V87-r-extended.log`、`V87-r-data-requests.log`、`V87-r-account-write-policy.log`、`V87-r-api-full.log`、`V87-r-claim-backfill.log`（同目录）。

## 三、四类结果明细

### V87-E 邮件处置范围

- E1 注入 `User.findById` 抛错：`requestDeletion` 返回 `DELETE_FAILED`，账户/内容/留存均未处置，`EmailOutbox.deleteMany` 与 `RateLimitEntry.deleteMany` 零调用，台账 `status=failed`、`result.mailScope=null`。
- E2 直接清空历史账号邮箱（`MISSING_CONTACT`）：内容/令牌/本人 verify 桶删除；forgot 桶与 outbox 保留；台账 `deferred` 同时含 `emailoutbox`、`ratelimit:forgot`；`contactHash=''`。
- E3 临时删除 `User` email 唯一索引后构造两个同邮箱账号：导出按邮箱范围互相可见 outbox 掩码元数据（各 2 条），令牌严格按 `targetId` 隔离；删除 A 后 B 的账户/内容/令牌/forgot/outbox 全保留，台账 `SHARED_EMAIL`、`emailAccountCount=2`、两类 deferred 齐全；finally 重建唯一索引并断言恢复。

### V87-F 台账检查点与并发认领

- F1 `Promise.all` 并发两次首请求：同一 `requestId`、仅 1 条 deletion 台账、计数准确（watchhistories/emailtokens/ratelimitentries=2/emailoutbox=1）、`mailScope=SOLE_ACCOUNT`。
- F2 首次注入 `DataRequest.updateOne` 在 `result.retentionCounts` 检查点抛错：去标识化未提前发生；恢复后重试沿用原 requestId，`paymenthistories/orders/coinhistories kept=1`，计数未被覆盖为 0。
- F3 首次注入 `fs.unlinkSync` 抛错：文件保留、台账 `pendingMedia` 落检查点且 `status=failed`；重试清除文件并 `removedFile=true`。
- F4 首次注入完成状态写入失败：账户已删事实不回滚，重试收敛 `completed`、`error=''`、仍只有 1 条台账。

### V87-G 缺 createdAt 旧记录分页

插入 2 条有日期 + 501 条无 `createdAt` 的 `SearchHistory`（共 503）：首页 500（2 有日期 + 498 缺时间戳）、`total=503`、`hasMore=true`，末条已进入缺时间戳块；游标解码为 `{m:1,id}` 且不含 `c`；第二页 3 条、`hasMore=false`、两页合并与 `{createdAt:-1,_id:-1}` 全量顺序完全一致；无 RangeError；HTTP `data.truncated=['searchHistory']`。

### V87-H 实际 HTTP 合约

测试夹具同时挂载 `express.json()` 与 `express.urlencoded({extended:true})`（对齐 `api/app.js`）：表单 POST 返回 415 `UNSUPPORTED_MEDIA_TYPE`、举报零落库；无 Content-Type 同样 415；`application/json; charset=utf-8` 正常 200 并落库。

## 四、迁移脚本（旧数据兼容 / 回滚 / 重复执行）

新增 `api/scripts/sync-datarequest-claim.cjs`：历史 deletion 台账按 `userHash` 分组，最新一条回填 `del:<hash>`、其余 `legacy:<requestId>`；export 不参与；已是目标值的不重复写。支持 `--dry-run`、`--drop-index`，生产需 `ALLOW_PRODUCTION_INDEX_SYNC=1`。隔离库实测：3 条历史 deletion（其中 2 条同主体）干跑计划正确，实跑 3 条 modified，唯一部分索引 `drq_one_deletion_per_subject` 就绪，`remainingEmptyClaimKey=0`；二次执行 `plannedUpdates=0`。回滚口径：索引可由 `--drop-index` 移除；字段回填可反向改回空串（脚本未提供自动回退，变更前备份数据库即可）。

## 五、测试复核（覆盖 / 脆弱性 / 并发边界）

- 并发用例验证的是**进程内 Promise.all + claimKey 唯一部分索引**双层收敛；多实例跨进程竞态只由唯一索引保证，未做跨进程实测（单台账单语义依赖该索引，属可接受残余风险）。
- 共享邮箱夹具会临时删除 `User.email` 唯一索引，并在 `finally` 中断言恢复；仅允许在带运行后缀的隔离库执行，正式库禁止。
- 媒体失败以 `fs.unlinkSync` 注入模拟，未覆盖真实权限/磁盘 IO 故障；查询失败仅注入 `User.findById` 拒绝，未模拟网络分区等其他形态。
- 修复过程中发现并修正三处实现缺陷：① 留存组完成写入误用单参数 `updateOne`（与 checkpoint 同形态，行为随 Mongoose 重载漂移）改为显式 `(filter, update)`；② 各留存组分别整体覆盖 `result.retentionCounts` 导致前组计数丢失，改为跨组累积；③ 媒体删除失败被吞掉并记成已处理，改为先落 `pendingMedia` 再让台账失败重试。
- 调试注入的临时输出已全部移除；`read_lints` 对改动文件无错误。
