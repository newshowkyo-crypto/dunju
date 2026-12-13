# CHECKPOINT 2026-12-12 · L87 收口

日期：2026-12-12　环境：Windows / Node v24.18.0 / 本机 mongod（回环）/ 一次性隔离库 `lumedrama_test_l87_*__<run>`，未连接生产、未提交/推送/部署。

## 结论

**L87 已完成（done）**。原有 V87-A～V87-D 断言全部保留并通过；独立复查发现的 V87-E～V87-H 四类问题已修复并有回归与全量证据。全量 107 项现为 **63 项完成、42 项待办、2 项受阻**；校验器 `--next` 返回 **L94**（邮件链接独立站点地址与部署配置），L94 依赖已满足可独立领取。

| 复查点 | 处理 | 结果 |
| --- | --- | --- |
| V87-E 主体范围取证与邮件处置 | 新增 `loadSubjectScope`/`scopeFromLoaded`：读取失败 `query_failed`、无账户 `missing_account`、空邮箱 `missing_contact`、共享邮箱计数；删除按 SOLE_ACCOUNT 才删 outbox（`toHash`=HMAC(邮箱) 且 purpose∈{verify,reset}），MISSING_CONTACT/SHARED_EMAIL/ACCOUNT_ALREADY_DELETED 登记 `deferred`；本地媒体仅删 `/uploads/` 下本人文件且有路径穿越防护 | 通过 |
| V87-F 台账检查点与并发认领 | `claimKey=del:<userHash>` + DataRequest 唯一部分索引 `drq_one_deletion_per_subject`（partialFilterExpression `{type:'deletion',claimKey:{$type:'string'}}`）+ 原子 upsert + 进程内 `runExclusive`；retention 组先写 `result.retentionCounts` 检查点再去标识化，跨组累积 max；媒体失败先落 `pendingMedia` 再抛错使台账 failed 可续做；单参数 `updateOne` 重载缺陷统一改为显式 `(filter,update)` | 通过 |
| V87-G 缺时间戳旧记录续页 | 游标 `{m:1,id}` 表示 createdAt 缺失/null；查询 `{createdAt:null,_id:{$lt}}`；排序保持缺失块在尾部；`data.truncated` 明示被截断集合，`pageInfo.total` 含全部记录 | 通过 |
| V87-H 实际 HTTP 合约 | `POST /api/client/user/requestDataExport` 响应含 `data.truncated`；`POST /api/client/report/reportByUser` 仅接受 `application/json`（可带 charset），表单/缺失/其它 Content-Type 一律 415 `UNSUPPORTED_MEDIA_TYPE` 且不落库 | 通过 |

## 复跑命令与退出码

```bash
node --test api/test/extended-data-requests.test.js        # tests 14 / pass 14 / fail 0   EXIT=0  → evidence/V87-r-extended.log
node --test api/test/data-requests.test.js                 # tests  5 / pass  5 / fail 0   EXIT=0  → evidence/V87-r-data-requests.log
node --test api/test/account-write-policy.test.js          # tests 14 / pass 14 / fail 0   EXIT=0  → evidence/V87-r-account-write-policy.log
node --test api/test                                       # tests 444 / pass 368 / skip 76 / fail 0  EXIT=0  → evidence/V87-r-api-full.log
node docs/plans/2026-12-09-short-drama-loop/validate.cjs --next    # 输出 L94，EXIT=0
```

迁移脚本隔离库实测：`node api/scripts/sync-datarequest-claim.cjs --dry-run` / `--apply` / 二次 `--apply`（幂等 plannedUpdates=0）均 EXIT=0，见 `evidence/V87-r-claim-backfill.log`；探针库已 `dropDatabase` 清理。

## 证据指针

- 修复明细与测试复核：[evidence/V87-EFGH.md](evidence/V87-EFGH.md)
- 原 L87 交付：[evidence/V87.md](evidence/V87.md)、[evidence/V87-independent.md](evidence/V87-independent.md)（独立复查）
- 运行日志：`evidence/V87-r-*.log`
- 进度台账：[progress.json](progress.json) L87（environment/testReview/evidence 全量）；[ALL-TASKS.md](ALL-TASKS.md)、[CONTINUE.md](CONTINUE.md) 已同步
- 运维手册：`docs/runbooks/privacy-requests.md`（outbox 处置、`m=1` 游标、claimKey/迁移、415）

## 残余风险（已在 testReview 声明）

多实例跨进程并发已由「唯一部分索引 + 执行租约 token」在两个独立 Node 进程实测；多实例 HTTP 压测仍待 L104/L105 Docker runner。共享邮箱夹具临时删除隔离库 User email 唯一索引（仅测试库）；媒体/查询失败为注入验证，非真实 IO；415 依赖 Express 中间件解析链，如改 json/urlencoded 顺序需回归。

## 二轮复验收口（V87-I～M，2026-12-12）

`CHECKPOINT-2026-12-12-L87-RECHECK.md` 的五处问题已全部修复并回归：执行归属（token/heartbeat/epoch，processing 租约接管、failed 立即重领、迟到写不覆盖完成态/计数）、HTTP 删后恢复（同一 DELETE 入口凭 requestId+邮箱续做，失败响应带 requestId，旧会话持续失效）、同邮箱前后台投递受众隔离（admin/无归属记录保留并登记 L107）、日期页接空日期页不漏行、认领索引迁移定向维护且保留独立运维索引。

证据：[evidence/V87-IJKLM.md](evidence/V87-IJKLM.md)；日志 `V87-r-extended.log`（19/19）、`V87-r-data-requests.log`（19/19）、`V87-r-api-full.log`（449: 373 pass/0 fail）均 EXIT=0。V87-A～H 断言全部保留。

## 三轮收口（V87-N，2026-12-12）

二轮独立复查发现删除路由把 `superseded` 结果固定序列化为 `completed`（`CHECKPOINT-2026-12-12-L87-ROUND2-RECHECK.md`）。已修复 `api/routes/client/user.js`：成功响应按执行权结果映射 `busy`/`superseded` → `data.status=processing`（带 requestId，迟到执行者不得回执 completed），`alreadyCompleted`/普通完成 → `completed`；HTTP code 保持 200 幂等回执语义。新增真实 HTTP 四场景回归：普通完成、外部进程持锁 busy、服务端暂停+跨进程接管后迟到 superseded、已完成台账经恢复入口幂等查询，均逐项核对数据库台账。

证据：[evidence/V87-N.md](evidence/V87-N.md)；日志 `V87-r-extended.log`（20/20）、`V87-r-data-requests.log`（19/19）、`V87-r-api-full.log`（450: 374 pass/0 fail）均 EXIT=0。V87-A～M 断言全部保留。

## 下一轮建议

按 `--next` 领取 **L94**（L02/L71/L81 前置已满足）。L106（账号最终提交与凭证恢复）、L107（三集合索引与历史 outbox）可独立推进；L89 等 L104、L105 与真实 Docker runner，L49 等媒体前置与外部资源，L11、L54 由负责人处理。
