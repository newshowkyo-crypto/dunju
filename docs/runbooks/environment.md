# 环境与网络边界手册（L09）

面向部署与运维：集中说明 API 的网络/请求边界变量、开发与预发布差异、后台入口约束、HTTPS 与反向代理接线方式。所有跨环境差异由 `api/config/net.js` 统一解析，应用代码不各自读取散落的开关。

## 1. 变量总表（API）

| 变量 | 默认 | 适用与约束 |
| --- | --- | --- |
| `CORS_ALLOW_ORIGINS` | 开发/测试：本机 82/83 四个 origin；生产未配置即空 | 逗号分隔的完整 origin（`http://host:port` / `https://host`）。**禁止 `*`**。生产必须显式列出 H5 与后台来源，否则全部跨域浏览器调用被拒（失败关闭） |
| `TRUST_PROXY` | `false` | `loopback` / `uniquelocal` / `linklocal` / `0-32`。仅在 API 位于反向代理之后时按实际跳数配置；影响 `req.ip` 与限流分桶 |
| `BODY_LIMIT` | `50mb` | 语法 `数字(kb|mb)`，上限 64mb；JSON 与 urlencoded 共用 |
| `REQUEST_TIMEOUT_MS` | `30000` | 范围 1000–300000，映射到 Node `requestTimeout`/`bodyTimeout`（headersTimeout 取 +5s 且 ≤60s） |
| `RATE_LIMIT_WINDOW_MS` | `60000` | 固定窗口长度，范围 1000–3600000 |
| `RATE_LIMIT_MAX` | `300` | 全局每客户端每窗口请求数 |
| `AUTH_RATE_LIMIT_MAX` | `30` | 登录类接口（`/api/admin/admin/login`、`/api/admin/login`、`/api/client/user/loginOrSignUp`）每客户端每窗口次数；超限返回 429 JSON |
| `ADMIN_ACCESS_HOSTS` | 空 | 逗号分隔的 `hostname[:port]`。非空时仅这些 Host（含 `X-Forwarded-Host` 首个值）可访问 `/api/admin/*` 与已开启的旧 banner 路径；留空=不启用门禁（仅限开发/测试） |
| `ADMIN_LEGACY_BANNER_PATHS` | `false` | 精确 `true` 才挂载 `/banner`、`/admin/banner`；无第一方调用方，默认关闭以缩小后台面 |
| `FRONTEND_URL` | 空 | H5 站点源（L94）。验证邮件链接从此地址生成；缺失时发信失败关闭。生产/`public`/`public-staging` 必须为 HTTPS 公网地址 |
| `ADMIN_URL` | 空 | 后台站点源（L94）。后台找回链接从此地址生成；约束同 `FRONTEND_URL` |

其余变量（`MONGO_URI`/`JWT_SECRET`/`CLIENT_KEY`/`ADMIN_KEY`/`UPLOAD_BASE`/`NODE_ENV`/`PORT`/`JWT_EXPIRE`）见 `api/.env.example` 与 L02 约束。

## 2. 开发与预发布的正确姿势

- 开发（`NODE_ENV=development`/`test`）：CORS 默认放行 `http://127.0.0.1:82|83`、`http://localhost:82|83`；门禁与旧 banner 路径默认关闭/停用。测试库用 `*_smoke_*`/`*_l0x_*` 命名，禁止指向生产。
- 预发布/生产（`NODE_ENV=production`）：
  - 必须设置 `CORS_ALLOW_ORIGINS`，至少包含正式 H5 与后台 origin；未设置时接口对跨域浏览器调用一律拒绝，前端会表现为 CORS 失败——这是预期的失败关闭。
  - 建议设置 `ADMIN_ACCESS_HOSTS` 为后台网关域名，并让后台端口不直接暴露公网。
  - `UPLOAD_BASE` 必须 HTTPS 公网地址（L02 校验强制）。
- `FRONTEND_URL`/`ADMIN_URL` 必须显式配置为 HTTPS 公网地址；已配置 `SMTP_URL` 时同样强制 HTTPS。任一缺失或误用 HTTP/私网，api 启动即失败关闭；本地隔离测试可用 `http://127.0.0.1:<port>`。
- 验证命令（部署前）：
  ```bash
  curl -i -H 'Origin: https://h5.example.com' https://api.example.com/api/health
  # 期望：access-control-allow-origin 回显该 origin（不在白名单则无该头）
  curl -i -X POST https://api.example.com/api/admin/admin/login ...
  # 期望：Host 不在 ADMIN_ACCESS_HOSTS 时 403；白名单内才进入认证逻辑
  ```

## 3. HTTPS 与反向代理接线

- TLS 在网关/负载均衡终止；容器内 API 只跑 HTTP。必须设置 `TRUST_PROXY` 为网关到 API 的跳数（或 `loopback`），否则 `req.ip` 记录的始终是网关地址，限流会退化为单桶。
- 网关需透传 `X-Forwarded-For/Proto/Host`；`ADMIN_ACCESS_HOSTS` 优先依据 `X-Forwarded-Host` 判定入口。
- 后台入口路径由部署平台决定（例如 `https://admin.example.com` 反代到 admin 服务的 82）；compose 中 admin 服务默认不发布端口，仅容器网络可达。
- MongoDB 不发布端口（compose 中无 `ports`），仅 API 容器可访问；后台与数据库隔离，后台页面只能经 API 访问数据。

## 4. 公共信息与错误输出边界

- `/api/health` 只返回 `{status,message,time}`；`/api/ready` 只返回 `{status,message,time}`，均不含任何配置、版本内部细节或数据库信息。
- 生产环境未捕获错误统一返回 `Internal Server Error`，详细错误只写服务端日志；开发/测试保留原始消息以便定位。
- 限流响应带 `X-RateLimit-Limit`、`X-RateLimit-Remaining`，超限带 `Retry-After` 与 429 JSON `{status:false,message:'Too many requests'}`。

## 5. 与既有任务的关系

- L02 负责必填项与密钥边界；本手册只覆盖网络/请求层。
- L04/L05 的脚本不经 `loadEnv`，部署变量直接来自部署环境；网络边界变量同样可被脚本进程继承（如 `NODE_ENV`）。
- 后续 A04 相关任务（MFA、操作审计）在此边界之上叠加，不改变本手册定义的入口约束。

## 6. 首个管理员引导（L12）

生产/预发布空库**不允许**通过 HTTP 注册接口创建管理员（`/api/admin/admin/create` 一律 403，`/api/admin/login/fetchLoginOrNot` 也不再披露空库状态）。使用带外令牌在部署环境内引导：

```bash
NODE_ENV=production \
MONGO_URI=mongodb://127.0.0.1:27017/lumedrama \
ADMIN_BOOTSTRAP_TOKEN=<带外令牌> \
ADMIN_INITIAL_EMAIL=ops@example.com \
ADMIN_INITIAL_NAME=Ops Admin \
ADMIN_INITIAL_PASSWORD=<强口令> \
node scripts/bootstrap-admin.js --token <带外令牌>
# 或 npm run bootstrap-admin
```

- 口令策略：至少 12 位、含字母与数字、无空白（`api/lib/password-policy.js`）。
- 重复执行安全退出：已有管理员时不再创建、不覆盖既有账号。
- 演示账号（admin / 123456）只允许由 `scripts/seed.js` 在通过守卫的专用演示库创建；生产目标恒被拒绝。
- 本地开发可继续用后台注册页完成空库初始化（非生产环境）。
