# 依赖维护手册（L79）

面向 `api/` 运行依赖的升级、审计与回退口径。初版复核日期：**2026-12-10**；L91 于 **2026-12-12** 完成 Express 5 迁移评估（见 [express5-evaluation](express5-evaluation.md) / V91）。下一次复核触发条件见文末。

## 1. 审计方法

```bash
cd api
# 官方 registry 元数据（内网镜像可能缺少 audit 端点，必须显式指定官方源）
npm view multer dist-tags time --json --registry=https://registry.npmjs.org
npm audit --registry=https://registry.npmjs.org        # 有公告时 EXIT=0 仅表示查询成功，看正文
```

- 镜像源（如 npmmirror）`npm audit` 可能返回 “audit endpoint does not implement this method”；以官方 registry 结果为准。
- 决定升级后：`npm install <pkg>@<range> --registry=https://registry.npmjs.org`，随后跑 §3 验证，再提交（本 Loop 未授权提交时保持工作区未提交）。
- 传递依赖公告优先用 lockfile `overrides` 固定到已修复版本；dev-only 公告不改变运行行为，但需在文档留痕。

## 2. 本轮（V79）审计与决定

| 包 | 升级前 | 升级后 | 依据 / 结论 |
| --- | --- | --- | --- |
| multer | ^1.4.5-lts.2（锁内 1.4.5-lts.2） | **^2.5.0** | 1.4.5-lts.x 为 lts 线最后维护版（2025-03），2.x 为现行主版本（2.5.0，2026-10）；API（diskStorage/limits/fileFilter/.single/.any/MulterError）在 2.x 兼容，上传契约由 `api/test/deps-upgrade.test.js` 覆盖 |
| bcryptjs | ^2.4.3（2017 年版本） | **^3.0.3** | 3.x 保留 CJS require 导出与 `$2a$/$2b$/$2y` 哈希校验；实测 2.4.3 生成的 `$2a$` 旧哈希可被 3.0.3 通过校验（V79-bcrypt-compat.log），存量用户登录不受影响 |
| express | ^4.22.3（锁内 4.22.3） | **^5.3.0**（L91） | 4.22.x 曾为官方 latest-4 维护线；L91 在隔离副本验证路由/中间件/上传/原始 Webhook 兼容后迁移：两版全量回归同为 510/428/0/82，230 条路由字面量注册无差异。详见 [express5-evaluation](express5-evaluation.md) |
| nodemon（dev） | 3.1.14 | 保持 + minimatch override | 已是最新；其传递依赖 minimatch 命中 GHSA-g3hv…（<=11.0.7），用 `overrides: {"minimatch": "^11.0.12"}` 修掉；nodemon CLI 冒烟可用 |

审计结果：升级前 `found 2 vulnerabilities (moderate, dev-only)`；升级+override 后 **`found 0 vulnerabilities`**。L91 迁移 Express 到 5.3.0 后复跑官方源审计仍为 **0 vulnerabilities**。

## 3. 升级后必跑验证

```bash
cd api
node --test test/deps-upgrade.test.js        # Multer 文件字段/拒绝码/磁盘存储契约
node --test test/dependency-policy.test.js    # L79 版本政策防回退
npm test                                      # 全量（含认证、支付、上传集成）
npm run test:selfboot                         # 自举套件矩阵（默认已覆盖当前 Node 24，旧版另跑）
npx nodemon --version                         # override 后 dev 工具可用性冒烟
```

自动化守卫：`api/test/dependency-policy.test.js` 锁定 multer≥2、bcryptjs≥3、express=5（L91 由 4 调整，先 RED 后 GREEN）、engines 下限、minimatch override 与锁文件主版本一致——任何无意回退都会在 CI 直接失败。

## 4. 回退口径

任一验证失败即回退：`git checkout -- api/package.json api/package-lock.json && npm ci`（本地可逆），并在 progress.json 记录回退原因；不得用“已发布过该版本”替代本轮实跑证据。

## 5. 复核触发条件

- 官方 registry 出现 multer/express/bcryptjs 新公告或新版本（含 Express 后续大版本评估）；
- 每季度例行复核（下次最迟 2027-03-10）；
- Node 主版本升级导致 engines 边界变化时；
- 线上出现路由/中间件/错误处理相关回归时（Express 5 async rejection 行为已变化，见 L91 评估 §6）。
