# SEO 索引可见性手册（L72）

覆盖 H5 站点索引开关、批准域名白名单、canonical/robots/hreflang 口径，以及预发布与本机环境的 noindex 策略。

## 1. 发布策略（唯一口径）

索引不是「公网即可索引」，而是由 `frontend/lib/site-meta.js` 的 `resolvePublishPolicy()` 统一决定，必须**同时**满足：

1. 显式配置 `NEXT_PUBLIC_SITE_URL`（构建期注入）；未配置而仅由请求头推导出的主机一律 `noindex`；
2. 该地址的主机名在 `SITE_INDEX_ALLOWLIST` 批准白名单内（运行期注入，逗号分隔，大小写不敏感）；
3. 通过本机 / 私网 / 协议校验（`127.0.0.1`、`localhost`、`10/8`、`192.168/16`、`172.16/12`、`*.local` 等永不索引）。

任一条件缺失、白名单为空或地址解析异常时，页面输出 `<meta name="robots" content="noindex,nofollow">`，`robots.txt` 输出 `Disallow: /` 且不声明 sitemap。

| 环境 | NEXT_PUBLIC_SITE_URL | SITE_INDEX_ALLOWLIST | 结果 |
| --- | --- | --- | --- |
| 本机开发 | `http://127.0.0.1:83` | 空 | noindex |
| 预发布 staging | `https://staging.example.com` | 空（或不包含该域名） | noindex |
| 正式 | `https://www.lumedrama.com` | `www.lumedrama.com,lumedrama.com` | index，canonical/robots 生效 |

## 2. 配置来源

- `NEXT_PUBLIC_SITE_URL`：浏览器包构建期内联，经 compose build args 注入（前端镜像）；服务端 SSR 也读取同一值。
- `SITE_INDEX_ALLOWLIST`：**服务端专用**（非 `NEXT_PUBLIC_`），运行期注入；修改后重启 frontend 容器即生效，无需重新构建。
- 反向代理信任：`TRUST_PROXY` 按实际跳数或 `loopback` 配置，严禁裸信 `true`；`UPLOAD_BASE`/`NEXT_PUBLIC_API_BASE` 生产必须 HTTPS 且非私网。

## 3. canonical 与 robots

- canonical 始终取 `resolveSiteUrl()` 的绝对地址（批准域名时即正式 canonical）；语言前缀遵循 next.config i18n（默认语言无前缀）。
- hreflang 覆盖全部受支持语言标签 + `x-default`，全部指向批准站点的绝对地址。
- `robots.txt`：可索引时 `Allow: /` 并声明 `Sitemap: <site>/sitemap.xml`；不可索引时 `Disallow: /`。
- 后台访问控制与 SEO 无关：`ADMIN_ACCESS_HOSTS` 只约束 `/api/admin/*`（含旧版 banner 直挂路径开关）。

## 4. 发布与回滚

```bash
# 发布：确认构建期注入正式域名，并在部署环境注入批准白名单
docker compose -f deploy/compose.yaml config      # 核对 NEXT_PUBLIC_SITE_URL 已传入 build args
# 运行环境注入 SITE_INDEX_ALLOWLIST=www.lumedrama.com,lumedrama.com

# 验证（本机/预发布应 noindex，正式域名才 index）
curl -s http://127.0.0.1:183/robots.txt          # 预期 Disallow: /
curl -s http://127.0.0.1:183/ | grep -o 'name="robots" content="[^"]*"'
```

回滚索引开关：把域名从 `SITE_INDEX_ALLOWLIST` 移除（或清空）并重启 frontend，即刻回到 noindex；无需回滚代码或数据。若正式域名解析到错误上游，先摘除白名单再排查，避免错误页面被抓取。

## 5. 异常清单（先 noindex 后排查）

- `NEXT_PUBLIC_SITE_URL` 缺失或拼写错误 → noindex（预期行为）；
- 白名单包含子域但站点地址是主域（或相反）→ noindex；
- 预发布域名误列入白名单 → 立即移除并复查历史抓取；
- 代理层篡改 Host/X-Forwarded-* → 以显式配置为准，推导值永不索引。
