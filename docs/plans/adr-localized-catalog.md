# ADR：剧集 / 分类 / CMS 内容本地化与地区发布口径（L36）

- 状态：接受（Accepted）
- 日期：2026-12-10
- 相关任务：L36（支持剧集分类 CMS 和地区发布数据）；后续 L37（语言筛选与本地化搜索）、L38（字幕）、L40（地区落地页）、L41（CMS 净化）消费本决策。
- 关联：L23《市场定价与历史订单口径》、L33 语言地区路由（`frontend/lib/locale.js`）。

## 背景

审计（`docs/11-构建上线与海外运营审计报告.md` 第四节「剧库与搜索」）确认：

- 剧名、简介、分类是**单值字段**，模型无 `languageName` / `language`，但客户端 `getFilterContent` 却按这两个不存在的字段过滤语言；
- 后台内容录入没有任何本地化字段，无法「同一剧分语言录入」；
- CMS 内容页（`ContentPage`）只有单语 `title` / `description`；
- 播放授权已有发布窗口与地区清单（`api/services/playback-policy.js`），但剧集模型未显式声明发布时间、许可地区与撤下状态，列表与播放各走各的判断，无法共用一条地区规则。

直接给既有标量字段改成「按语言覆盖」会破坏旧片单读取与线上合约，因此需要**可回退的多语言存储 + 单一地区规则**。

## 决策

### 1. 存储：标量保留为默认语言，新增 `*Localized` Map

| 对象 | 新增字段 | 说明 |
| --- | --- | --- |
| MovieSeries | `nameLocalized` / `descriptionLocalized` / `thumbnailLocalized` / `bannerLocalized` | `Map<BCP47, String>` |
| MovieSeries | `aliasesLocalized` | `Map<BCP47, String[]>`，搜索别名（L37 索引） |
| MovieSeries | `publishAt: Date` | 发布时间；缺省回退 `releaseDate` |
| MovieSeries | `allowedRegions: [String]` | 许可地区（ISO 3166 两位小写）；空数组 = 不限地区 |
| MovieSeries | `takedownStatus: 'published' \| 'takedown'`、`takedownAt: Date` | 撤下状态，与 `isActive` 解耦（`isActive` 仍是运营开关） |
| Category | `nameLocalized: Map<BCP47, String>` | 分类名多语言 |
| ContentPage | `titleLocalized` / `descriptionLocalized` | CMS 标题与富文本多语言；`name`（slug）保持稳定不作为路由键本地化 |

既有标量字段（`name` / `description` / `thumbnail` / `banner` / `category.name` / `contentpage.title` / `contentpage.description`）**保留为默认语言（zh-CN）事实源**：后台保存时若当前 locale 为默认标签则同步写标量，保证旧片单、旧接口与第三方采集不失效。

### 2. 读取：单一回退链

`api/lib/localized.js` 是唯一口径，回退顺序固定且确定性：

1. 归一化后的请求标签（`es-MX`）；
2. **同主语言变体**（`zh-Hant` → 已录入的 `zh-CN`；`pt-BR`/`pt-PT` 同类）；
3. `en-US`；
4. 站点默认 `zh-CN`；
5. 标量兜底字段（迁移前的旧文档）。

任一环只取「非空字符串」，因此部分语种缺失不会显示空白。请求标签来源：`?locale=` 查询或 `x-locale` 头，经同一归一化（含旧别名 `zht` / `zh-TW` / `pt-PT` / `en-GB`），非法值回落默认标签而不是 500。

### 3. 地区与发布：与播放授权共用一条规则

新增 `api/services/region-policy.js` 作为唯一地区规则：

- `normalizeRegion` / `normalizeRegions`；
- `isRegionAllowed({ regions, region })`：清单为空视为不限；声明限制后必须给出所属区域，否则保守拒绝；
- `resolveCatalogRegionGate({ series, video, region })`：返回 `{ allowed, reason, regions }`。

`playback-policy.js` 的 `restrictedRegions` / 地区拦截改为复用该模块；`resolvePlayback`  additionally 先判 `takedownStatus==='takedown'`（新状态 `TAKEDOWN`），再用 `publishAt || publishStart || releaseDate` 判发布窗口。剧集 `allowedRegions` 与视频级 `regions` 并存时，**视频级覆盖剧集级**（与现状一致）。

### 4. 后台可预览

新增只读预览接口，直接复用同一回退链：

- `GET /api/admin/movieSeries/previewLocalized?movieWebseriesId=&locale=`
- `GET /api/admin/category/previewLocalized?categoryId=&locale=`

后台影片弹窗增加语言选择器与「预览」，录入各语言标题/简介/别名/封面，保存即写入 `*Localized`。预览结果标注命中来源（精确 / 同主语言 / 兜底），便于运营确认回退是否符合预期。

### 5. 迁移与回滚

新增独立脚本 `api/scripts/localize-catalog.js`（`--preview` / `--apply` / `--rollback` / `--status`），不并入 `migrate.js` 的资金迁移注册表——后者语义是资金一致性，混入内容形状回填会让 L04 的「恰好 N 个迁移」契约失真。脚本自身保证：

- **幂等**：只补缺失键，绝不覆盖运营已录入的本地化值；重复执行计数为 0；
- **可回退**：`--rollback` 仅移除本次写入的字段并恢复 `takedownStatus` 等派生值；
- **先预览后备份**：`--preview` 输出将写入的文档数与示例；正式执行前用 `npm run backup` 备份，并在隔离副本验证「重复执行 + 回滚 + 前滚」。

## 后果

- 旧客户端继续读到 `name` / `description` / `category` 等旧字段，行为不变；新增 `localized` 对象供 L37/L40 使用。
- 后台必须显式选择语言再录入；未录入语种按回退链显示，并在预览中可见。
- 撤下（`takedownStatus`）只影响播放授权与后续列表过滤，不物理删除内容；`isActive` 语义不变。
- 三端语言标签表（`api/lib/localized.js`、`frontend/lib/locale.js`、`admin/lib/locales.js`）由 `tests/config/localized-catalog.test.cjs` 做集合一致性校验，避免再次出现「筛选查不存在字段」。

## 被否决的方案

- **把标量字段直接改为按语言 key 的对象**：旧片单与既有接口立即失读，违背「旧片单可读取」。
- **每种语言复制一整行剧集文档**：关联、统计、订单与播放记录全部要按语言重写，成本与风险最高。
- **在展示层按浏览器语言即时机翻**：不可审校、不可授权追溯，违反素材验真要求。
- **把本地化回填塞进 `migrate.js`**：污染 L04 资金迁移的计数与幂等契约，回滚边界不清。
