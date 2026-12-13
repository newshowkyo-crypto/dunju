# 童话短剧系统 L92 复查与全量 Loop 交接

2026 年 12 月 11 日

**L92 已收口并发签发、节流和账号状态更新，记 done。** 凭证绑定邮箱与 `credentialVersion`，服务层强制「当前版本才可用」；节流改单文档聚合管道 upsert；EmailToken/RateLimitEntry 交付 TTL 索引与幂等启用脚本；统一验证/重置失败恢复、bcrypt 72 字节边界、后台资料会话授权与普通改密口令校验。

## 本机复跑

| 验收 | 结果 |
| --- | --- |
| `node --test api/test/email-concurrency-lifecycle.test.js` | 8/8 pass，退出 0；连续 12 次独立重跑 0 失败 |
| `node --test api/test/email-recovery-policy.test.js api/test/account-verification.test.js api/test/email-link-flows.test.js api/test/session-policy.test.js` | 25/25 pass，退出 0 |
| `node --test "api/test/*.test.js"` | 421 tests：345 pass / 0 fail / 76 skipped（既有「需要隔离库」人工待办），退出 0 |
| `MONGO_URI=mongodb://127.0.0.1:27017/<一次性探针库> node api/scripts/sync-email-indexes.cjs` ×2 | 两次退出 0，changed=[]；EmailToken/RateLimitEntry 均有 `expiresAt_1, expireAfterSeconds=0`；探针库已删除 |
| `NODE_ENV=production` 无 `ALLOW_PRODUCTION_INDEX_SYNC=1` 运行该脚本 | 退出 78，不连库 |
| `pnpm --config.engine-strict=false --dir admin build` | 28/28 静态页，退出 0 |

测试期间发现并修复两处真实缺陷：`revokeTokens` 省略 purpose 时 `undefined` 进入 Mongo 查询导致漏撤销；consume/peek 未强制账号当前凭证版本，令并发签发后未被显式撤销的旧链接仍可用。原交付见 [V92](evidence/V92.md)。

## 验收对照

- 同账号同用途并发签发只有最终版本有效（6 路签发仅 1 个可用，HTTP 双连发只最新可重置）。
- 同窗并发按实际次数计数（10 路得 1..10，前 5 放行）；存在 TTL 索引与有界保留；滚动窗口过期重建。
- 封禁/停用不消费令牌且解除后可继续；删除、过期、写入失败均为稳定业务失败或精确恢复，无 5xx。
- 后台资料只按会话主体更新（忽略 adminId），普通改密走 updatePassword 验当前口令并撤销旧会话；改邮箱/改密自增版本并撤销旧凭证。
- 新口令 >72 字节拒绝、恰好 72 放行；存量超长口令登录兼容。

## 交接

完整套件含 **105 项**，61 项已完成、42 项待办、2 项受阻，合计 **44 项未完**。选择器下一项 **L93**；L96、L98、L99、L100、L101、L103、L104、L105 可单独领取。L97 等 L96，L102 等 L100。L89 等 L104、L105 和真实 Docker runner。L49 与 L89 仍为受阻；L11/L54 由负责人推进。

本轮只做 L92 及其回归；未提交、未推送、未部署，未触碰生产库与真实 SMTP。

[完整任务清单](ALL-TASKS.md) · [全部 44 项余项](CONTINUE.md) · [启动提示词](PROMPT.md)
