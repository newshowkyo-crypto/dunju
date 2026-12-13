# 童话短剧系统 L87 二轮收口独立复查

2026 年 12 月 12 日

**V87-I 至 V87-M 的交付回归通过，但接口语义复核发现 V87-N，L87 继续保持待办。** 两轮验收已经覆盖跨进程租约、删后恢复、邮件受众、跨日期分页和索引迁移。源码复核显示，服务层返回 `superseded` 时，删除路由仍固定把成功响应的 `status` 写成 `completed`。客户端可能在执行权已转移且删除尚未完成时误判完成。

## 独立复跑

| 项目 | 结果 |
| --- | --- |
| L87 定向 | 扩展数据请求 19/19，原数据请求与账户写入 19/19，合计 38/38，退出 0。 |
| API 全量 | 449 项，373 通过、0 失败、76 跳过，退出 0。 |
| V87-I 至 V87-M 旧证据 | 双进程接管、删后恢复、前后台邮箱受众、跨日期分页和定向索引迁移均按报告复现。迁移会保留自定义索引。 |
| 新增源码复核 | `requestDeletion()` 的迟到执行者返回 `superseded: true` 或 `busy: true`。`api/routes/client/user.js` 对成功分支使用 `outcome.busy ? 'processing' : (outcome.alreadyCompleted ? 'completed' : 'completed')`，因此 `superseded` 仍返回 `completed`。 |

测试使用 Windows、Node v24.18.0、回环 MongoDB、合成主体和一次性隔离库，未接触正式环境。原二轮证据见 [V87-IJKLM](evidence/V87-IJKLM.md)，本轮复查摘要见 [V87-round2-recheck](evidence/V87-round2-recheck.md)。

## V87-N 下一轮验收

修改 `api/routes/client/user.js` 的删除成功响应映射，并在 `api/test/extended-data-requests.test.js` 增加真实 HTTP 租约状态用例。

- `busy` 返回 `status: processing`，带 `requestId`，调用方继续查询状态。
- `superseded` 返回 `status: processing` 或稳定的处理中状态，带 `requestId`，不得返回 `completed`。
- `alreadyCompleted` 只有台账确实为 `completed` 时返回 `status: completed`。
- 普通首次完成仍返回 `status: completed`。
- 旧会话、错误邮箱证明、404 台账和失败回执的既有断言全部保留。

修复后复跑扩展、关联回归和 API 全量，重新检查响应与台账状态一致，再把 L87 置为 `done`。当前全量 **107 项，62 项完成、43 项待办、2 项受阻**。校验器下一项仍为 L94 的事实不变前，L87 应先完成 V87-N。L49、L89 仍受阻，L11、L54 仍待负责人。本轮只更新 Loop 和证据，未提交、推送或部署。
