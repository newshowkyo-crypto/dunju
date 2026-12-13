# G5 全前后台逐页行为 QC 矩阵 — 证据

- 阶段：G5（产品化收口第 5 阶段）
- 日期：2026-12-13
- 命令：`node tests/qc/run-full-qc.cjs`
- 退出码：`EXIT=0`（`evidence/PRODUCT-GAP-G5-exit.txt`）
- 原始日志：`evidence/PRODUCT-GAP-G5-run.log`；错误流：`evidence/PRODUCT-GAP-G5-run.err.log`
- 机器可读报告：`tests/qc/qc-report.json`、`tests/qc/route-page-map.json`、`tests/qc/page-api-map.json`

## 1. 覆盖范围（静态扫描）

| 指标 | 数值 |
| --- | --- |
| API 挂载点 | 26 |
| API 端点（method+path 去重） | 245 |
| 后台页面 | 27 |
| 前台页面 | 37 |
| i18n 语言 | 22 |
| 未映射页面 API | 0 |
| 死菜单 | 0 |
| 孤儿后台页 | 0 |
| i18n 缺键 | 0 |

未进入主菜单的 5 个后台页 `/ViewShortVideo`、`/changePassword`、`/coinPlanHistory`、`/viewProfile`、`/viewProfileHistory` 均被其它源码引用（referenceCount 6–8），非孤儿。

## 2. 运行时逐页矩阵（27 后台 + 37 前台）

判定维度：HTTP、SSR、权限、locale/RTL、浏览器（desktop 1280×720 + mobile 390×844）；信息维度：loading/error/empty/formSaveReadback。

| 侧 | passed | skipped | blocked | failed |
| --- | ---: | ---: | ---: | ---: |
| 后台 | 27 | 0 | 0 | 0 |
| 前台 | 35 | 2 | 0 | 0 |
| 合计 | 62 | 2 | 0 | 0 |

信息维度汇总（单独统计，不计入页面行为判定）：

| 维度 | passed | skipped | failed |
| --- | ---: | ---: | ---: |
| loading | 17 | 20 | 0 |
| error | 18 | 19 | 0 |
| empty | 9 | 28 | 0 |
| formSaveReadback | 62 | 2 | 0 |

### 2.1 跳过项（如实列出）

- `/account/vip`：权限维度 skipped。游客可查看会员营销内容；源码仅在下单动作调用 `openLogin('/account/vip')`，页面本身不暴露账户数据，因此未强制跳转。`guestGuard={"loginSignal":false,"path":"/account/vip"}`。
- `/messages`：权限维度 skipped。游客访问触发收件箱接口 401，页面进入错误态（“消息加载失败”），未暴露私有数据；`guestGuard={"loginSignal":false,"path":"/messages"}`。

其余 9 个受保护前台路由（`/account`、`/account/delete`、`/account/history`、`/account/profile`、`/account/settings`、`/account/wallet`、`/dashboard`、`/my-list`、`/rewards`）均观察到登录引导信号（SSR 输出或客户端渲染后的登录模态）。

### 2.2 站点语言覆盖聚合

遍历 `frontend/lib/locale.getLocales()` 返回的真实可路由标签，共 22 个，全部 HTTP 200 且 `html lang` 匹配；`ar-SA`、`ur-PK` 正确输出 `dir="rtl"`，其余为 `ltr`。locale 总判定：passed。

## 3. 角色/权限矩阵（127.0.0.1 隔离库）

| 角色 | 结果 |
| --- | --- |
| guest | 首页 200；受保护接口 401 |
| normalUser | 注册/登录/资料 200，emailVerified=true |
| bannedUser | 登录 403 `ACCOUNT_BLOCKED` |
| unverifiedUser | 登录 200，emailVerified=false |
| noPermission | 无效 key 401 `INVALID_KEY` |

## 4. 浏览器代表路由矩阵

`/`、`/for-you`、`/login`、`/account` × desktop/tablet/mobile = 14 项，全部通过（无横向溢出、无未命名按钮/图片/输入）。

## 5. 本轮修复的真实缺陷

1. `admin/components/Input.js` 未把 `id` 透传到真实 `<input>`，导致 `label[for]` 全部失效（影响 changePassword、viewProfile 等）。已改为 `id={id || name}`，label 同步 `htmlFor={id || name}`。
2. `admin/pages/changePassword.js` 提交行固定 `width: 400` 造成 390px 视口横向溢出。改为 `width: 100%; maxWidth: 400`。
3. `admin/pages/setting.js` 信息提示 `IconButton` 无可访问名。补 `aria-label`/`title`。
4. `admin/pages/setting.js` 可选能力 tab 词典键不匹配（`t.setting.featureFlags` 不存在），导致 MultiButton 生成空标签按钮。TABS 改为 `{key,labelKey}` 映射到 `featureFlagsSetting`。
5. `admin/pages/credentials.js` 隐藏导入文件框无可访问名。补 `aria-label="导入部署配置"`。
6. `tests/qc/run-full-qc.cjs` 权限维度由“仅扫 SSR 前 6000 字符”升级为全量 HTML + 真实浏览器游客态观察（空壳页检测登录模态/登录引导），并把 a11y offender 明细写入报告。
7. 上一轮发现的陈旧 `.next` 构建问题已通过 harness 的 `BUILD_ID` + 内联 env 指纹校验拦截；重建后 `sitemap.xml` 恢复 200。

## 6. 限制与未冒充项

- loading/error/empty 为源码静态启发式，只作为发现项，不作为通过依据；未用关键词缺失伪造失败。
- 表单保存回读复用既有自动化回归（`ADMIN_FORM_EVIDENCE` 列出的测试文件），本矩阵不重复执行破坏性写入。
- 未接入真实 VPS/DNS/供应商账户；权限结论来自隔离 MongoDB、合成账号与 127.0.0.1 回环。
- 临时探针 `_probe-gate.cjs`/`_probe-pages.cjs`/`_probe-catalog.cjs` 已删除，未留在工程内。
