# 童话短剧系统 L87 收口与全量 Loop 交接

2026 年 12 月 11 日

**L87 已完成并记 done。** 新增业务数据全部进入用户数据请求口径：导出新增 `emailTokens`/`rateLimitEntries`/`emailOutbox`/`reports`/`attributionEvents` 白名单集合，固定 13 键排序；单集合单页上限 500、`{createdAt:-1,_id:-1}` 稳定排序、base64url 游标续页并给出 `total/hasMore/nextCursor/truncated`，非法 collection/cursor/limit 走稳定错误码。删除补 `EmailToken`、本人节流桶与当前密钥可关联 outbox；财务/订单/币去标识化留存 5 年，举报去标识化留存 3 年（时间线 `by` 清空）、归因去标识化留存 5 年；`processing/failed` 台账按步骤续做复用 `requestId`。H5 举报改为只读 JSON body、忽略 URL 查询且日志脱敏。

## 本机复跑

| 验收 | 结果 |
| --- | --- |
| `node --test <mail-isolation + email-recovery/account-verification/email-link-flows/session-policy/email-concurrency-lifecycle>` | 41/41 pass，退出 0 |
| `node --test api/test/data-requests.test.js api/test/extended-data-requests.test.js` | 10/10 pass（L44 旧 5 + L87 新 5），退出 0 |
| `node --test api/test/account-write-policy.test.js` | 14/14 pass，退出 0 |
| `node --test "api/test/*.test.js"` | 435 tests：359 pass / 0 fail / 76 skipped（既有「需要隔离库」人工待办），退出 0 |

证据：[V87](evidence/V87.md) · [定向邮件](evidence/V87-targeted-mail.log) · [数据请求](evidence/V87-data-requests.log) · [账户写策略](evidence/V87-account-write-policy.log) · [全量](evidence/V87-api-full.log)。运行手册同步更新至 [privacy-requests.md](../../runbooks/privacy-requests.md)。

## 验收对照

- **V87-A 导出契约**：两账户经真实入口导出；字段仅白名单；历史记录按本人归属且跨账户隔离；令牌哈希、桶键、原始投递字段均不回显。
- **V87-B 大数据集**：505 条同 `createdAt` 稳定排序；单页封顶 500、续页闭合、总量可查；非法 cursor/collection 400。
- **V87-C 举报 JSON**：前端夹具验证 URL 无查询、正文在 body；服务端忽略查询；后台可结案；日志无正文。
- **V87-D 删除与留存**：内容清零、凭证/桶/outbox 处置正确、无关记录保留；财务/举报/归因最小事实与到期日可对账；注入失败后同 `requestId` 续做成功，幂等且删后旧令牌失效。

## 修复与脆弱性

- 初版 4 处实现/用例问题已修复：清单契约误把 profile 合法 email 全局禁止；完成时未清 `error`；`removeLocalUpload` 误为 async 返回 Promise；`retention` 误写 `result` 子字段而模型与状态接口读顶层。
- 旧账户写策略中的查询串举报用例按 L87 新合约改写为 JSON body 并保留全部校验断言，另加“仅查询串不得创建”；无既有断言删除。
- 未验证：真实 SMTP/代理/TTL 调度、HMAC 轮换后历史 outbox 全量处置、跨副本集游标行为，分别归 L82/L94/L95/L107。

## 交接

完整套件含 **107 项**，63 项已完成、42 项待办、2 项受阻，合计 **44 项未完**。选择器下一项 **L94**（邮件链接独立站点地址与部署配置）。L96、L98、L99、L100、L101、L103、L104、L105、L106、L107 可单独领取；L97 等 L96，L102 等 L100，L82 等 L94/L95/L106/L107 与真实通道，L88 等 L94/L95/L96/L97/L103。L89 等 L104、L105 和真实 Docker runner；L49 与 L89 仍为受阻，L11/L54 由负责人推进。

本轮只做 L87 及其回归；未提交、未推送、未部署，未触碰生产库与真实外部服务。

[完整任务清单](ALL-TASKS.md) · [全部 44 项余项](CONTINUE.md) · [闭环执行卡](L93-L87-LOOP.md)
