# 童话短剧系统 L93 收口与全量 Loop 交接

2026 年 12 月 11 日

**L93 已完成并记 done。** 独立复查退回后补齐全套夹具、部署身份和故障公开合同：测试进程自带固定合成 `JWT_SECRET` 且清理 `APP_DEPLOYMENT`，干净父进程直接运行即通过；邮件隔离判定同时检查 `NODE_ENV` 与 `APP_DEPLOYMENT`，生产、`public`、`public-staging`、`staging` 一律失败关闭为脱敏模式，未知部署身份启动拒绝，compose 生产/预发布分别注入公开身份；客户端与后台找回把凭证签发、outbox 落库与投递包在受控分支，正常/未知/非法/节流/封禁/停用及故障均返回同一中性 200 合同，日志只含 `stage` 与错误码。

## 本机复跑（干净环境）

| 验收 | 结果 |
| --- | --- |
| `Remove-Item Env:JWT_SECRET,Env:APP_DEPLOYMENT; node --test api/test/mail-isolation.test.js` | 8/8 pass，退出 0 |
| `node --test <mail-isolation + email-recovery/account-verification/email-link-flows/session-policy/email-concurrency-lifecycle/data-requests/env>` | 53/53 pass，退出 0 |
| `node --test "api/test/*.test.js"` | 430 tests：354 pass / 0 fail / 76 skipped（既有「需要隔离库」人工待办），退出 0 |

证据：[V93-closeout](evidence/V93-closeout.md) · [定向日志](evidence/V93-closeout-mail-isolation.log) · [关联日志](evidence/V93-closeout-targeted.log) · [全量日志](evidence/V93-closeout-api-full.log)。原交付见 [V93](evidence/V93.md)，复查退回记录见 [V93-independent](evidence/V93-independent.md)。

## 验收对照

- **V93-A 夹具**：默认命令不再依赖本机继承密钥；直接调用 `sendEmail()` 的用例显式设置并在 finally 恢复合成密钥，隔离判定用例同时清理/恢复 `APP_DEPLOYMENT`。
- **V93-B 公开部署配置**：`isInboxIsolationEnabled` 对生产与公开身份（含 `staging` 别名）失败关闭；显式 `MAIL_INBOX_ISOLATION=0` 优先关闭；本地批准条件仍可用。`env.validate` 拒绝未知身份，compose/staging/.env/README 同步标记。
- **V93-C 故障公开合同**：用进程内 app 装配前替换 mailer 导出覆盖「抛错」与「delivered=false」，两端找回回包均 `{status:true,message:'如果该邮箱存在，我们已发送重置指引'}`；日志不含邮箱、链接凭证或供应商原始错误。另补封禁用户、停用后台账号断言。

## 边界与脆弱性

- 故障合同测试未在生产代码引入开关，仅替换测试期模块导出并在结束恢复缓存与环境。
- `APP_DEPLOYMENT` 未设置时按本地处理；对外编排必须显式标记公开身份，仓库 compose 已标记。
- 真实 SMTP 供应商错误、公网代理与归档日志归 L82/L94/L95；历史 outbox 与三集合索引迁移归 L107，两项均为 L82 前置。

## 交接

完整套件含 **107 项**，62 项已完成、43 项待办、2 项受阻，合计 **45 项未完**。选择器下一项 **L87**（扩展数据请求的 501+ 导出、举报 JSON、删后核验与留存）。L94、L96、L98、L99、L100、L101、L103、L104、L105、L106、L107 可单独领取；L97 等 L96，L102 等 L100，L82 等 L94/L95/L106/L107 与真实通道，L88 等 L87 等浏览器和数据前置。L89 等 L104、L105 和真实 Docker runner；L49 与 L89 仍为受阻，L11/L54 由负责人推进。

本轮只做 L93 及其回归；未提交、未推送、未部署，未触碰生产库与真实 SMTP。

[完整任务清单](ALL-TASKS.md) · [全部 45 项余项](CONTINUE.md) · [闭环执行卡](L93-L87-LOOP.md)
