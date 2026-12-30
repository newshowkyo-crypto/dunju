# 隐私数据请求手册（privacy-requests）

适用：L44 交付的账号数据导出、账号删除与合规留存。用于客服/运维在**本人核验通过**后处理用户的访问、导出与删除诉求，并说明哪些数据会被删除、哪些按法定义务留存。

> 边界：本流程只处理用户主体数据请求。内容媒体包导入、支付对账、后台收入报表不属于本手册；涉及真实生产库的批量操作必须先备份并走变更审批。测试一律使用 `127.0.0.1` 隔离库与合成账号。

## 一、数据清单与处理规则

服务端唯一口径在 `api/services/data-requests.js`（`DATA_INVENTORY`）：

| 类别 | 对象 | 处理 |
| --- | --- | --- |
| 删除 | `watchhistories`、`searchhistories`、`unlockhistories`、`uservideolists`、`notifications`、`emailtokens` | 随删除请求物理删除（L87：邮件凭证一并失效，避免旧链接在删除后仍可用） |
| 留存（去标识化） | `paymenthistories`、`orders`、`coinhistories`（5 年） | 断开 user 关联（字段置空）但保留交易事实，用于账单、退款、争议、反作弊与审计；每类记录目的、法律依据、期限与访问范围 |
| 留存（去标识化） | `reports`（3 年，`REPORT_RETENTION_YEARS`）、`attributionevents`（5 年，`ATTRIBUTION_RETENTION_YEARS`） | L87：主体字段置空，举报 `timeline[].by` 清空；保留类型、状态、事件事实用于内容审核与收入核对，不回指个人 |
| 失效 | 会话 | 账户文档删除后 JWT 校验无法通过，旧令牌自然失效 |
| 聚合 | 应用日志 | 不保存可直接识别到个人的字段；如需按请求清理属运维流程，须另行执行并留痕 |
| 媒体 | 用户自有本地上传（如头像） | 仅删除 `/uploads/` 下该用户文件，且有路径穿越防护；平台媒体与对象存储内容不属于用户数据 |
| 留存（最小化） | `emailoutbox`（发件 outbox） | 非隔离环境只保存 `toHash`（HMAC，不可逆）/`toMasked`（掩码）、主题与脱敏正文，不保存原始收件邮箱与明文链接；`NODE_ENV=test` 或本地显式批准的隔离测试才会保留明文链接，生产禁止开启；默认保留 30 天（`createdAt` TTL）。L107 起清理脚本默认预览（可用 `--now` 固定截止复跑核对）：`--apply` 才删除到期记录，缺日期记录必须显式 `--include-undated`，残留明文地址必须显式 `--scrub-plaintext` 清空为 `to=''`；生产需 `ALLOW_PRODUCTION_PRUNE=1`。报告只含计数与库名/分类等安全标识，不含邮箱或正文 |

法定/合规留存期限：财务类 **5 年**（`LEGAL_RETENTION_YEARS = 5`）、归因 **5 年**（`ATTRIBUTION_RETENTION_YEARS = 5`）、内容举报 **3 年**（`REPORT_RETENTION_YEARS = 3`），均自删除完成日起算。留存记录字段：`purpose`（目的）、`legalBasis`（依据）、`retentionUntil`（到期日）、`accessScope`（访问范围），并以 `result.retentionPolicyVersion` 标记口径版本。

`emailoutbox` 属于运营排障记录而非用户内容，默认保留 30 天（`createdAt` TTL）。L87 删除流程只在**能证明邮箱独占权**时删除 `toHash = HMAC(当前密钥, 邮箱)` 且 `purpose ∈ {verify, reset}` 且 `audience = client` 的记录；密钥轮换前生成的旧 `toHash` 无法用当前密钥安全关联，不在删除时猜测匹配，交由 30 天 TTL 与 L107 历史盘点处置，避免误删他人记录或漏删后无凭据可循。共享邮箱、缺联系方式或账户已不存在的请求不删除任何邮件数据，改为在台账 `result.deferred` 登记（`emailoutbox` / `ratelimit:forgot`）交 L107 受控处置。后台找回投递写 `audience = admin`，前台账户导出/删除均不可见、不可处理；历史无 `audience` 字段的记录无法可靠归属，同样保留并登记 `emailoutbox:unattributed` 交 L107。

L107 对历史 outbox 的处置口径：`sync-email-indexes.cjs` 默认差异预览且零写入（关闭隐式建索引/建集合），`--apply` 才定向补齐 EmailToken/RateLimitEntry/EmailOutbox 的 TTL 与唯一索引并保留独立运维索引，同键冲突须 `--rebuild-conflicts` 明确批准；`prune-email-outbox.cjs` 把超期、缺日期、含明文收件地址三类分开盘点：超期记录按 `--older-than-days`/`--now` 截止删除，缺日期记录不随到期范围删除（须 `--include-undated`），近期明文地址须 `--scrub-plaintext` 脱敏为空串而不破坏 `toHash`/`toMasked`。两者都核对实际连接库与目标分类，生产目标缺显式开关（`ALLOW_PRODUCTION_INDEX_SYNC` / `ALLOW_PRODUCTION_PRUNE`）时拒绝执行。

### 导出集合与字段白名单（L87）

导出共 13 个集合（顶层键固定排序）：`profile` 加 `watchHistory`、`searchHistory`、`unlockHistory`、`userVideoLists`、`notifications`、`coinHistory`、`payments`、`orders`、`reports`、`attributionEvents`、`emailTokens`、`rateLimitEntries`、`emailOutbox`。

- 每个集合只输出 `EXPORT_FIELD_ALLOWLIST` 批准字段：不含密码、会话版本、令牌哈希、节流桶键、原始投递地址/正文；
- `emailTokens` 不回显 `tokenHash`/`email`；`rateLimitEntries` 输出 `bucketKind` 而非 `bucket`；`emailOutbox` 不输出 `to`/`toHash`/`subject`/`text`；
- 单集合单页上限 **500** 条（`EXPORT_LIMIT_PER_COLLECTION`），排序稳定为 `{createdAt:-1,_id:-1}`，游标为 base64url(`{c,id}`)，只向前翻页；
- 历史记录可能缺失 `createdAt`：排序下沉降在尾部，游标改用 base64url(`{m:1,id}`)（m=1 表示“缺时间戳块”，过滤 `createdAt:null` 并按 `_id` 继续向前），不得用 `new Date(undefined)` 直接解析；
- 响应含 `pageInfo:{total,returned,hasMore,nextCursor}`：`total` 为该集合总量，`hasMore=true` 时用 `nextCursor` 续取；HTTP 成功响应顶层 `data.truncated` 显式列出被截断的集合；非法 collection/cursor/limit 返回稳定错误码 `INVALID_EXPORT_COLLECTION`/`INVALID_EXPORT_CURSOR`/`INVALID_EXPORT_LIMIT`。

### 主体范围取证与并发认领（V87-E/F）

删除前必须重新取证主体邮箱独占权，任一不确定状态都**不得**进入无条件邮件清理分支：

| 取证状态 | 含义 | 邮件处置 |
| --- | --- | --- |
| `query_failed` | `User.findById`/邮箱计数查询抛错 | 台账置 `failed`，不删除任何内容/邮件数据 |
| `missing_account` | 账户已不存在 | 内容/令牌按 userId 处置；`ACCOUNT_ALREADY_DELETED` 延后邮件 |
| `missing_contact` | 历史账号无可用邮箱 | 同上，`MISSING_CONTACT` 延后邮件 |
| `ok` 且同邮箱账号数 = 1 | 独占 | `delete-mail`：删除本人 verify/forgot 节流桶与 verify/reset outbox |
| `ok` 且同邮箱账号数 > 1 | 共享邮箱 | `SHARED_EMAIL`：他账号数据、forgot 桶与 outbox 全部保留并登记 `deferred` |

同一主体由 `claimKey = del:<userHash>` 唯一部分索引 + 原子 upsert + 进程内串行队列保证**单台账单 requestId**；并发首次请求收敛到同一 `requestId`，多实例部署由唯一索引兜底。历史重复台账用 `api/scripts/sync-datarequest-claim.cjs` 回填（每组最新一条 `del:<hash>`，其余 `legacy:<requestId>`；支持 `--dry-run`/`--drop-index`，幂等）。

### 执行归属、删后恢复与分页边界（V87-I~M）

- **数据库级执行归属**：台账 `result.execution={token,heartbeat,epoch}`。所有进度/计数/状态写都必须带本进程租约 `token` 且台账未完成；跨进程只有当前租约持有者可写，processing 台账超过 `EXECUTION_LEASE_MS`（默认 5s，可用 `DATA_REQUEST_EXECUTION_LEASE_MS` 覆盖）未心跳才可被接管，failed 立即可重领。另一进程只回执既有 `requestId`（`busy:true`），迟到进程不得覆盖完成状态、计数或错误。
- **删后恢复（同一 HTTP 入口）**：`DELETE /api/client/user/deleteUserAccount` 带本人令牌时执行删除；账户已删、旧令牌失效时，凭不可猜测的 `requestId + 注册邮箱`（与状态查询同一持有证明）+ `confirm=true` 从首个未完成步骤续做至完成。错误持有证明返回 403/404，不泄露台账；任何失败响应都携带顶层 `requestId` 作为可查询回执。旧会话在恢复完成后仍保持失效。
- **投递受众归属**：`emailoutbox.audience` 区分 `client`/`admin`；普通用户只能读取/删除 `audience=client` 且当前 HMAC、用途匹配的记录，后台投递与无归属历史记录保留并登记 L107。
- **分页稳定续取**：游标 `{c,id}` 为日期定位；`{m:1,id}` 表示缺/空时间戳尾部块。从日期页翻到缺日期页时条件同时包含 `createdAt < c`、同日 `_id` 与 `createdAt = null`，不漏行不重复；`pageInfo.total` 为全量总数，`data.truncated` 显式列出截断集合。
- **认领索引迁移**：`sync-datarequest-claim.cjs` 只定向创建/对齐 `drq_one_deletion_per_subject`（唯一部分索引），不做全量 `syncIndexes`，库中其它独立运维索引不受影响；生产需 `ALLOW_PRODUCTION_INDEX_SYNC=1`，默认 `--dry-run` 预览。

### 删除失败续做（L87/V87-F）

删除台账保存 `result.steps`（如 `contentDeleted`、`financeRetained`、`reportsRetained`、`attributionRetained`、`throttleBucketsDeleted`、`outboxDeleted`、`mediaRemoved`、`userDeleted`）与 `deleted` 计数。关键检查点：留存计数先写 `result.retentionCounts` 再去标识化（跨组累积，重试取最大值，不得把已处置记成 0）；媒体路径先写 `result.pendingMedia` 再删文件，删除失败则台账转 `failed` 并凭检查点重试；完成状态写入失败可重试收敛为 `completed`。任一步失败时台账置 `status=failed` 并记录 `error`；同一主体再次提交 `confirm=true` 时复用原 `requestId`，从首个未完成步骤继续，已完成步骤不重复执行。完成后 `error` 清空、`status=completed`；已完成请求再提交返回 `alreadyCompleted=true`。

内容、限流桶和邮件投递在删除前按同一筛选条件记录 `result.deletionCounts`。中断后，`result.deleted` 对各集合取原有计数、中断前匹配数与本次删除数的最大值。若记录在重试前自然过期或有并发写入，这些数量不能用于逐条审计。前台注销只清除对应用户的 `kind=user` 邮件凭证。缺少邮箱的旧账号也会保存本地头像路径，供重试清理。

## 二、接口契约

所有接口都需要客户端 `key` 头。登录用户申请导出、注销或提交举报时另需本人 `Authorization: Bearer <token>`。注销后查回执或恢复未完成的注销时，按下表提供请求编号和注册邮箱。

| 用途 | 方法与路径 | 关键约束 |
| --- | --- | --- |
| 申请导出 | `POST /api/client/user/requestDataExport` | body 可选 `{collection?,limit?,cursor?}`；返回白名单脱敏快照（不含密码、会话令牌、令牌哈希、桶键、原始投递数据）；每集合最多 500 条并给出总量/续页游标 |
| 申请删除 | `DELETE /api/client/user/deleteUserAccount` | 必须显式 `{"confirm": true}`；缺失返回 400；重复请求幂等返回原 `requestId`；失败响应顶层携带 `requestId` 可查回执；账户已删除时可凭 `confirm + requestId + email` 经同一入口恢复续做；成功响应 `data.status` 与台账一致：`busy`/`superseded` → `processing`（带 requestId，继续查询），`alreadyCompleted`/普通完成 → `completed`，迟到执行者不得回执 completed |
| 查询状态 | `GET /api/client/user/dataRequestStatus?requestId=…` | 已登录按本人和指定请求编号查询，兼容账号删除后的邮箱核对 |
| H5 查询注销回执 | `POST /api/client/user/deletionStatus` | 将 `requestId`、`email` 放入 JSON 请求体，避免邮箱进入网址。只返回匹配的注销请求编号和状态 |
| 提交内容举报 | `POST /api/client/report/reportByUser` | L87：`Content-Type` 必须为 `application/json`（可带 `; charset=…`），表单/查询串提交返回 415 `UNSUPPORTED_MEDIA_TYPE`；`type`/`reportReason`/`videoId`/`userId` 只从 JSON body 读取；日志与普通访问记录不含举报正文 |

导出中的支付流水保留已有的 `currencyCode` 与整数最小单位金额 `amountMinor`。旧记录缺项时不推断币种。

GET 状态接口按以下方式核对请求归属。

1. **账户仍存在**时携带本人令牌，服务端按 `userHash` 和 `requestId` 一起查找。分页导出后仍可查询前一页的回执，无匹配记录时返回 404。
2. **账户已删除**：令牌已失效，改用不可猜测的 `requestId` + 注册邮箱。服务端只存 `sha256(邮箱小写)` 作为持有证明：缺邮箱 401、邮箱不匹配 403、不泄露他人台账。

删除结果中 `status=completed` 时 `result.retentionPolicyVersion` 标识本次留存口径版本；`retention[]` 可供合规说明逐项引用。失败时 `status=failed` 且带错误信息，可凭 `requestId` 复查。

## 三、处理步骤

1. **核验身份**：确认请求来自账号本人（登录态令牌；删除后凭 `requestId` + 注册邮箱）。无法核验时不得披露任何状态或数据。
2. **确认范围**：向用户说明删除与留存的边界（个人内容删除；财务/订单/虚拟币流水依法去标识化留存 5 年）。
3. **执行**：调用对应接口；删除必须由用户明确确认（前端窗口确认 + 服务端 `confirm=true` 双确认）。
4. **回执**：把 `requestId` 与状态查询方式告知用户；导出快照仅通过本人会话返回，不写入公开位置、不进邮件正文。
5. **留痕**：客服记录请求时间、核验方式、`requestId` 与处理人；不得在工单中复制完整快照。

## 四、复跑命令（隔离环境）

```bash
# 启动隔离 API（示例端口/库均为本机隔离值）
PORT=18181 \
MONGO_URI=mongodb://127.0.0.1:27017/lumedrama_l44_drq \
JWT_SECRET=<test-secret> CLIENT_KEY=<test-key> ADMIN_KEY=<test-admin-key> \
node api/server.js

# 登录取得 token 后（变量仅存在于当前 shell，勿入库/入聊天）
CLIENT_KEY=<test-key>
TOKEN=<本人 token>

# 导出
curl -sS -X POST "http://127.0.0.1:18181/api/client/user/requestDataExport" \
  -H "key: $CLIENT_KEY" -H "Authorization: Bearer $TOKEN"

# 删除（必须 confirm）
curl -sS -X DELETE "http://127.0.0.1:18181/api/client/user/deleteUserAccount" \
  -H "key: $CLIENT_KEY" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"confirm":true}'

# 删除后查状态：requestId + 注册邮箱
curl -sS "http://127.0.0.1:18181/api/client/user/dataRequestStatus?requestId=<drq_…>&email=<注册邮箱>" \
  -H "key: $CLIENT_KEY"
```

自动化回归：`node --test api/test/data-requests.test.js api/test/extended-data-requests.test.js`。覆盖删除闭环、去标识化留存、两账户导出隔离、501+ 同时间戳稳定分页、缺 `createdAt` 历史记录分页（`m=1` 游标）、H5 举报 JSON 合约（含表单 415）、资料读取失败的主体保护、共享邮箱/缺联系方式延后处置、并发唯一认领、留存/媒体/完成状态检查点重试与删除后状态 fail-closed 分支。

历史台账回填（隔离库）：

```bash
MONGO_URI=mongodb://127.0.0.1:27017/lumedrama_l87_claim node api/scripts/sync-datarequest-claim.cjs --dry-run
MONGO_URI=mongodb://127.0.0.1:27017/lumedrama_l87_claim node api/scripts/sync-datarequest-claim.cjs
```

## 五、注意事项

- 删除为**物理删除**：个人内容集合与 User 文档不可恢复；执行前确认已完成必要备份与本人确认。
- 财务类只是**去标识化**而非删除：`user/userId` 置空后仍可审计交易事实，不得用其它字段反向指回个人。
- `DataRequest.userId` 保留 ObjectId 用于审计，但状态对外只经 `userHash` 与 `contactHash` 匹配；导出字段白名单不含密码与会话令牌。
- 若未来调整留存年限、清单或导出字段，必须同步更新 `DATA_INVENTORY` / `EXPORT_FIELD_ALLOWLIST` 与对应测试，并在证据中记录生效日期。
