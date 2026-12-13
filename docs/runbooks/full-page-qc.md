# 全页面 QC 手册

适用范围：27 个后台页面 + 37 个前台页面的逐页行为矩阵，覆盖 http/ssr/permission/locale/browser 与信息维度 loading/error/empty/formSaveReadback。

## 1. 运行

```bash
# 仓库根目录；使用真实三服务栈（api/admin/frontend）+ 隔离 Mongo + Playwright Chromium
node tests/qc/run-full-qc.cjs
echo $LASTEXITCODE     # 0 = ok=true；非 0 需读 qc-report.json
```

产物：`tests/qc/qc-report.json`、`tests/qc/route-page-map.json`、`tests/qc/page-api-map.json`、证据日志 `evidence/PRODUCT-GAP-G5-run.log` / `-exit.txt`。

## 2. 判定口径

- 页面 verdict：`passed / skipped / blocked / failed`；`ok=true` 才允许退出码 0。
- http：动态路由按样例参数访问；`/404` 等语义路由单独分类。
- ssr：文本直出端点或 SSR/RSC 标记存在。
- permission：受保护前台路由（`/account|/my-list|/rewards|/messages|/dashboard`）游客访问必须出现登录引导；先全量 HTML 登录信号扫描，空壳页再用 Playwright 游客态复核（guestGuardSignal）。
- locale：22 语言逐个渲染，含 ar-SA/ur-PK RTL。
- browser：桌面与移动视口（含 390×844），后台用 Bearer adminToken（合成 Admin 会话）。
- 信息维度：loading/error/empty/formSaveReadback；无数据时必须有空态而非伪造内容。
- a11y：图片 alt、按钮可访问名、输入与 label 关联（label[for] 必须命中真实 input id）。

## 3. 已知跳过

- `/account/vip`、`/messages`：页面按公开营销/错误态渲染，游客态未观察到登录引导，判定 skipped 并留档；需人工或登录态复核。
- 浏览器不可用时整体 skipped，不得标 passed。

## 4. 构建指纹

`admin/.lumedrama_e2e_build.json` 记录 `{env,buildId}`；harness 仅在 `.next/BUILD_ID` 存在且 buildId/env 一致时复用构建。修改 admin/frontend 源码后必须删除该 marker 强制重建，避免陈旧 `.next` 掩盖真实回归。

## 5. 回归要点

- 编辑页面源码后重跑整矩阵，禁止只跑单页。
- 前后台映射断链（unmappedPageApis）、死菜单、i18n 缺键任一非零即不通过。
- 证据保留原始日志与退出码，PARTIAL 不得写成 PASS。

参考：`docs/plans/2026-12-09-short-drama-loop/evidence/PRODUCT-GAP-G5.md`
