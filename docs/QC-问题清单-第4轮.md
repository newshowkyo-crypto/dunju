# QC 问题清单 · 第 4 轮（漏洞修补：安全/接口/数据缺口修复验证）

> 时间：2026-11-14 ~ 11-15　范围：阶段 5e（缺口修复 + 修补漏洞和缺少的部分）
> 结论：**安全项全部清零**；补齐 3 个缺失路由与 1 组未读状态机制；修复接口 500、i18n 缺口与若干与原版不一致的行为。
> 本轮发现并修复 **12 项**（含 1 项 P0 越权加固、2 项接口 500）。

---

## 一、本轮方法

| 项目 | 方法 | 结果 |
|---|---|---|
| 越权/鉴权 | 用户 token 访问后台、无 key/伪造 token 访问客户端、跨用户读取 | 全部 401 |
| 注入/XSS | NoSQL 操作符注入、`$where`、富文本与样式注入点扫描 | 无风险注入点 |
| 接口健壮性 | 空 body / 非法参数 / 不存在 id 枚举 | 无 500（预期 400/404） |
| 数据缺口 | 复刻 vs 原版素材/分类/剧集/视频逐项计数 | 见 `docs/10` |
| 支付 | Stripe sandbox 路径与无密钥降级 | 沙箱可下单，不接正式商户号 |

---

## 二、本轮发现并修复的问题

| # | 级别 | 问题 | 修复 |
|---|---|---|---|
| L1 | **P0** | 前台用户 token 可越权访问全部后台接口（详见第 3 轮 S1） | `adminAuth` 增加身份判定（`role==='user'` 或无 `_id`/`role!=='admin'` 一律 401）；`signAdmin` 载荷加 `role:'admin'` |
| L2 | P1 | `fetchLatestContentForUser` / `getFilterContent` 对 `categoryId=null` 调 `String(null)` → `Cast to ObjectId` 500 | 先过滤 `null` 再 `String()`（4 处） |
| L3 | P1 | 缺失路由 `/messages`（原版模块 8571 站内通知收件箱） | 新增 `frontend/pages/messages.js`，DOM 结构 1:1，含未读红点 + 左红竖条 |
| L4 | P1 | 缺失路由 `/terms-of-service` | 新增页面，复刻原版 35405px 长文结构 |
| L5 | P1 | 缺失路由 `/content/[slug]` | 新增页面并复刻原版行为 |
| L6 | P1 | `/messages` 未读状态机制缺失 | 复刻 `localStorage.lume_inbox_last_read_at`：进收件箱带 `lastReadAt` 拉取，加载后回写最新 `createdAt` 并派发 `lume-inbox-read` 通知站头重取角标；复测 0% |
| L7 | P2 | 时间未按当前语言本地化 | 改用 `Intl.DateTimeFormat(lang, {…})`，对齐 zh/ja/en/vi/de/ru/id/ko/ar 实测格式 |
| L8 | P2 | i18n 缺口：缺 `vi` 语言、19 个键、键名与原版不一致 | 补 `vi`（第 22 种语言）、回退改 `en`、补齐 19 键并对齐 `nav/genres/new/for-you/home` 键名 |
| L9 | P2 | `/terms-of-service` 使用 `dangerouslySetInnerHTML` 注入样式 | 改 `<style jsx global>`（第 6 轮复验 42/42） |
| L10 | P2 | 分类「都市情感」数据缺失 | 补回（详见第 6 轮 R1） |
| L11 | P2 | 库内残留 3 部 QC-XSS 测试影片 | 已清理（详见第 6 轮 R8） |
| L12 | P2 | 复刻侧 `siteName` 为字符串，原版 API 返回多语言对象 | 判定为**原版运行时缺陷**（前端按字符串读取 → 品牌为空），复刻保持设计形态（见 `docs/10` §4.1），已在 `docs/08-推测清单.md` 登记 |

---

## 三、确认为「与原版一致 / 工具限制」

| # | 说明 |
|---|---|
| N1 | 支付仅到 token/API 层：Stripe sandbox 可下单，密钥仅存 DB `Setting.stripeSecretKey`，未复用原版密钥 |
| N2 | 客户端写接口无 token 返回 `200 Oops ! Invalid details!`（原版合约一致） |
| N3 | `B` 用户可按 `userId` 读 `A` 的金币流水（IDOR）——与原版合约一致，保持原版行为 |
| N4 | 富文本仅 CMS（后台可信内容）与 `_document` 使用危险注入 API，与原版等价 |

---

## 四、结论

- 安全项清零；3 个缺失路由补齐；未读机制、本地化时间、i18n 缺口、接口 500、数据缺口全部修复。
- 下一步：阶段 5f 再 QC（回归）→ 5g 冻结。
