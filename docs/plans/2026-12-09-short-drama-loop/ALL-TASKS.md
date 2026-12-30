# 童话短剧系统全量 Loop 任务清单

2026 年 12 月 30 日复核，**107 项中 81 项已完成、26 项受阻、0 项待办**。L60 的文档证据保留，正式交接待 L54、L57 完成。

2026 年 12 月 13 日历史记录为 82 项已完成、25 项受阻、0 项待办。收口队列状态为 READY_FOR_CREDENTIALS、live=false。G0–G8 证据见 `evidence/PRODUCT-GAP-G*.md` 与 `evidence/PRODUCT-GAP-CLOSEOUT.md`。

[完整任务台账](tasks.json) · [进度与证据](progress.json) · [剩余事项与解锁动作](CONTINUE.md) · [G0 基线](evidence/PRODUCT-GAP-G0.md) · [G1 运行时投影](evidence/PRODUCT-GAP-G1.md) · [G5 全站 QC](evidence/PRODUCT-GAP-G5.md) · [G6 Docker VM](evidence/PRODUCT-GAP-G6.md) · [G7 VPS](evidence/PRODUCT-GAP-G7.md) · [G8 最终门禁](evidence/PRODUCT-GAP-G8.md)

| 任务 | 标题 | 状态 | 优先级与负责人 | 当前结果/领取条件 | 验收编号 |
| --- | --- | --- | --- | --- | --- |
| L01 | 建立三应用可重跑验收 | 已完成 | P0 · 工程 | 证据见进度台账 | [V01](evidence/V01.md) |
| L02 | 补齐环境配置与密钥边界 | 已完成 | P0 · 工程 | 证据见进度台账 | [V02](evidence/V02.md) |
| L03 | 拆分服务存活就绪与优雅关闭 | 已完成 | P0 · 工程 | 证据见进度台账 | [V03](evidence/V03.md) |
| L04 | 隔离初始化演示种子与数据库迁移 | 已完成 | P0 · 工程 | 证据见进度台账 | [V04](evidence/V04.md) |
| L05 | 交付可校验的媒体导入包 | 已完成 | P0 · 工程 | 证据见进度台账 | [V05](evidence/V05.md) |
| L06 | 建立可复现生产构建和 CI | 已完成 | P0 · 工程 | 证据见进度台账 | [V06](evidence/V06.md) |
| L07 | 升级两个 Next.js 应用与依赖 | 已完成 | P0 · 工程 | 证据见进度台账 | [V07](evidence/V07.md) |
| L08 | 升级 API 运行依赖 | 已完成 | P0 · 工程 | 证据见进度台账 | [V08](evidence/V08.md) |
| L09 | 建立安全的环境网络和请求边界 | 已完成 | P0 · 工程 | 证据见进度台账 | [V09](evidence/V09.md) |
| L10 | 为公开设置建立显式响应模型 | 已完成 | P0 · 工程 | 证据见进度台账 | [V10](evidence/V10.md) |
| L11 | 盘点既有配置并验证密钥轮换 | 已完成 | P0 · 负责人 | 证据见进度台账 | [V11](evidence/PRODUCT-GAP-G0.md) |
| L12 | 受控引导首个管理员 | 已完成 | P0 · 工程 | 证据见进度台账 | [V12](evidence/V12.md) |
| L13 | 分离管理与用户会话及授权 | 已完成 | P0 · 工程 | 证据见进度台账 | [V13](evidence/V13.md) |
| L14 | 限制个人资料和历史读取范围 | 已完成 | P0 · 工程 | 证据见进度台账 | [V14](evidence/V14.md) |
| L15 | 绑定用户写入和严格校验请求 | 已完成 | P0 · 工程 | 证据见进度台账 | [V15](evidence/V15.md) |
| L16 | 关闭未配置收款与模拟发货 | 已完成 | P0 · 工程 | 证据见进度台账 | [V16](evidence/V16.md) |
| L17 | 建立钱包流水与解锁事务 | 已完成 | P0 · 工程 | 证据见进度台账 | [V17](evidence/V17.md) |
| L18 | 让签到注册和邀请奖励由服务端决定 | 已完成 | P0 · 工程 | 证据见进度台账 | [V18](evidence/V18.md) |
| L19 | 关闭生产模拟广告奖励和解锁 | 已完成 | P0 · 工程 | 证据见进度台账 | [V19](evidence/V19.md) |
| L20 | 建立剧集和视频服务端权限判断 | 已完成 | P0 · 工程 | 证据见进度台账 | [V20](evidence/V20.md) |
| L21 | 收紧媒体上传与存储边界 | 已完成 | P0 · 工程 | 证据见进度台账 | [V21](evidence/V21.md) |
| L22 | 接通私有视频与拖动续播 | 已完成 | P0 · 工程 | 证据见进度台账 | [V22](evidence/V22.md) |
| L23 | 定义市场价格与历史订单数据 | 已完成 | P0 · 工程 | 证据见进度台账 | [V23](evidence/V23.md) |
| L24 | 联通后台地区定价和客户端显示 | 已完成 | P0 · 工程 | 证据见进度台账 | [V24](evidence/V24.md) |
| L25 | 写入订单再接测试支付网关 | 已完成 | P0 · 工程 | 证据见进度台账 | [V25](evidence/V25.md) |
| L26 | 只对有效支付结果幂等履约 | 已完成 | P0 · 工程 | 证据见进度台账 | [V26](evidence/V26.md) |
| L27 | 补齐退款拒付和财务对账 | 已完成 | P0 · 工程 | 证据见进度台账 | [V27](evidence/V27.md) |
| L28 | 明确 VIP 期限和一次性购买权益 | 已完成 | P0 · 工程 | 证据见进度台账 | [V28](evidence/V28.md) |
| L29 | 接通自动续订退订和宽限期 | 受阻 · 负责人决策 | P1 · 工程 | 受阻：owner-input：订阅/自动续订属可选能力且未获批准；计费规则、宽限期与失败重试策略需负责人书面确认。；解锁见 CONTINUE.md | V29 |
| L30 | 统一支付渠道显示及配置状态 | 已完成 | P0 · 工程 | 证据见进度台账 | [V30](evidence/V30.md) |
| L31 | 确认首发商户渠道税务和结算条件 | 受阻 · 负责人决策 | P0 · 负责人 | 受阻：owner-input：首发商户渠道的税务与结算条件、商户验证及账单退款规则必须由负责人提供并审核。；解锁见 CONTINUE.md | V31 |
| L32 | 按市场扩展经批准的支付渠道 | 受阻 · 负责人决策 | P1 · 工程 | 受阻：owner-input+supplier：额外支付渠道（Razorpay/Flutterwave 等）未获批准且无测试商户凭据；当前仅 Stripe 通道有完整适配器，其他渠道只有后台开关与供应商键位，未接线网关。；解锁见 CONTINUE.md | V32 |
| L33 | 标准化语言地区路由和 SSR | 已完成 | P0 · 工程 | 证据见进度台账 | [V33](evidence/V33.md) |
| L34 | 建立 22 个语言包键和变量校验 | 已完成 | P1 · 工程 | 证据见进度台账 | [V34](evidence/V34.md) |
| L35 | 本地化结算账户钱包及错误提示 | 已完成 | P0 · 工程 | 证据见进度台账 | [V35](evidence/V35.md) |
| L36 | 支持剧集分类 CMS 和地区发布数据 | 已完成 | P0 · 工程 | 证据见进度台账 | [V36](evidence/V36.md) |
| L37 | 修复语言筛选并支持本地化搜索 | 已完成 | P1 · 工程 | 证据见进度台账 | [V37](evidence/V37.md) |
| L38 | 修通字幕录入分发和播放器选择 | 已完成 | P0 · 工程 | 证据见进度台账 | [V38](evidence/V38.md) |
| L39 | 交付配音或多音轨语言版本 | 受阻 · 版权/市场批准 | P1 · 联合 | 受阻：copyright-or-market-approval：配音/多音轨版本需批准并交付音轨素材与母语验收；当前 dubbing feature flag 默认关闭，入口显示待批准。；解锁见 CONTINUE.md | V39 |
| L40 | 实现地区落地页和可抓取分享 | 已完成 | P0 · 工程 | 证据见进度台账 | [V40](evidence/V40.md) |
| L41 | 净化 CMS 和地区政策入口 | 已完成 | P0 · 工程 | 证据见进度台账 | [V41](evidence/V41.md) |
| L42 | 接通账号验证找回举报与客服处理 | 已完成 | P1 · 工程 | 证据见进度台账 | [V42](evidence/V42.md) |
| L43 | 按批准范围接通真实社交登录 | 受阻 · 负责人决策 | P1 · 工程 | 受阻：owner-input+supplier：社交登录未获批准；Google/Apple 开发者应用、回调与密钥未提供。；解锁见 CONTINUE.md | V43 |
| L44 | 实现账号删除导出与留存处理 | 已完成 | P0 · 工程 | 证据见进度台账 | [V44](evidence/V44.md) |
| L45 | 实现推广隐私同意与撤回 | 已完成 | P0 · 工程 | 证据见进度台账 | [V45](evidence/V45.md) |
| L46 | 打通广告归因转化和收入核对 | 已完成 | P1 · 工程 | 证据见进度台账 | [V46](evidence/V46.md) |
| L47 | 有条件启用可校验的广告奖励 | 受阻 · 负责人决策 | P1 · 联合 | 受阻：owner-input+supplier：广告奖励未获批准且无 AdMob 测试账号与预算；rewardedAds 默认关闭。；解锁见 CONTINUE.md | V47 |
| L48 | 确认站内消息推送和通知运营 | 受阻 · 负责人决策 | P1 · 联合 | 受阻：owner-input：站内消息运营与外部推送渠道范围未确认；notify 组键位已具备但未接线真实通道。；解锁见 CONTINUE.md | V48 |
| L49 | 接通对象存储转码队列和 CDN | 受阻 · 供应商凭证/账户 | P1 · 工程 | 受阻：supplier-credential-or-account：对象存储/CDN 适配器与转码 worker 链路工程已完成，但真实 S3/R2/Spaces 桶与 CDN 域名未获批准/未提供。；解锁见 CONTINUE.md | [V49](evidence/PRODUCT-GAP-G4.md) |
| L50 | 建立预发布部署日志监控和告警 | 已完成 | P0 · 工程 | 证据见进度台账 | [V50](evidence/V50.md) |
| L51 | 完成备份恢复与素材交接演练 | 已完成 | P0 · 联合 | 证据见进度台账 | [V51](evidence/V51.md) |
| L52 | 验证海外移动网和峰值容量 | 受阻 · 负责人决策 | P0 · 联合 | 受阻：vps-ssh+owner-input：海外移动网与峰值容量实测需要真实 VPS/目标地区链路与压测预算，本机回环无法代表。；解锁见 CONTINUE.md | V52 |
| L53 | 建立持续端到端回归矩阵 | 已完成 | P0 · 工程 | 证据见进度台账 | [V53](evidence/V53.md) |
| L54 | 确定首发市场范围与正式资源 | 受阻 · 负责人决策 | P0 · 负责人 | 受阻：owner-input：首发市场范围、预算指标、目标关卡与适用功能需书面确认。；解锁见 CONTINUE.md | V54 |
| L55 | 出具授权片单和地区发行证明 | 受阻 · 版权/市场批准 | P0 · 负责人 | 受阻：copyright-or-market-approval：需交付授权片单与地区发行证明，负责人核准后方可公开。；解锁见 CONTINUE.md | V55 |
| L56 | 验收母语内容条款与客服政策 | 受阻 · 负责人决策 | P0 · 联合 | 受阻：owner-input+copyright：母语内容条款、字幕逐集可播放抽检、数据用途/退款/年龄规则与客服可达性需负责人确认。；解锁见 CONTINUE.md | V56 |
| L57 | 验收公网免费 H5 | 受阻 · 负责人决策 | P0 · 联合 | 受阻：dns-acme+vps-ssh+owner-input：公网免费 H5 验收需正式域名、证书、VPS 部署与监控回滚证据。；解锁见 CONTINUE.md | V57 |
| L58 | 验收 H5 付费发布 | 受阻 · 负责人决策 | P0 · 联合 | 受阻：owner-input+supplier：H5 付费发布验收需真实商户、账单/退款/账本证据与负责人签署放行。；解锁见 CONTINUE.md | V58 |
| L59 | 验收海外投流与灰度扩量 | 受阻 · 负责人决策 | P0 · 联合 | 受阻：owner-input+supplier：海外投流与灰度扩量需预算、目标市场阈值与停投条件批准。；解锁见 CONTINUE.md | V59 |
| L60 | 整理交付版本和遗留排期 | 受阻 · 负责人决策 | P1 · 联合 | L54、L57 完成后按 L77 刷新候选快照与证据索引，确认排期 | [V60 文档进度](progress.json) |
| L61 | 盘点自有 Flutter 代码和商店权属 | 受阻 · 负责人决策 | P1 · 负责人 | 受阻：owner-input+nativeApps：原生独立交付需盘点自有 Flutter 代码与双商店权属，未获批准。；解锁见 CONTINUE.md | V61 |
| L62 | 接入双端原生构建及核心播放 | 受阻 · 负责人决策 | P1 · 联合 | 受阻：owner-input+nativeApps：双端原生构建与核心播放需真机与开发者账号。；解锁见 CONTINUE.md | V62 |
| L63 | 接入商店计费验证和原生推送 | 受阻 · 负责人决策 | P1 · 联合 | 受阻：owner-input+nativeApps+supplier：商店计费沙盒与原生推送需 Apple/Google 沙盒账号。；解锁见 CONTINUE.md | V63 |
| L64 | 完成双端商店测试与自有下载入口 | 受阻 · 负责人决策 | P1 · 联合 | 受阻：owner-input+nativeApps：双端测试分发与自有下载入口需商店账号与批准后才可提交。；解锁见 CONTINUE.md | V64 |
| L65 | 逐个补齐和验收其余已有语言包 | 受阻 · 版权/市场批准 | P1 · 联合 | 受阻：copyright-or-market-approval：22 个语言包需逐个母语审校与公开状态确认。；解锁见 CONTINUE.md | V65 |
| L66 | 逐市场复用海外上线关卡 | 受阻 · 负责人决策 | P1 · 联合 | 受阻：owner-input+copyright-or-market-approval：逐市场复用上线关卡需各市场权利/语言/币种/政策/商户测试与投流验证。；解锁见 CONTINUE.md | V66 |
| L67 | 收口剧集详情和推荐的私有状态 | 已完成 | P0 · 工程 | 证据见进度台账 | [V67](evidence/V67.md) |
| L68 | 统一地区授权与语言偏好的来源 | 已完成 | P0 · 工程 | 证据见进度台账 | [V68](evidence/V68.md) |
| L69 | 接通实际地区报价和最小单位扣款 | 已完成 | P0 · 工程 | 证据见进度台账 | [V69](evidence/V69.md) |
| L70 | 接通退款网关凭证与财务一致性 | 已完成 | P0 · 工程 | 证据见进度台账 | [V70](evidence/V70.md) |
| L71 | 接通预发布编排的事务拓扑和配置 | 已完成 | P0 · 工程 | 证据见进度台账 | [V71](evidence/V71.md) |
| L72 | 明确索引开关与代理域名配置 | 已完成 | P0 · 工程 | 证据见进度台账 | [V72](evidence/V72.md) |
| L73 | 补齐公开目录语言、集号与错误状态 | 已完成 | P0 · 工程 | 证据见进度台账 | [V73](evidence/V73.md) |
| L74 | 修复全量回归和关键跳过的误判 | 已完成 | P0 · 工程 | 证据见进度台账 | [V74](evidence/V74.md) |
| L75 | 规范测试删库守卫与证据归档 | 已完成 | P0 · 工程 | 证据见进度台账 | [V75](evidence/V75.md) |
| L76 | 实地验收预发布域名媒体告警与恢复 | 受阻 · 负责人决策 | P0 · 联合 | 受阻：dns-acme+vps-ssh+owner-input：预发布域名、媒体告警与恢复实地验收需公网域名/VPS 与 RTO/RPO 目标确认。；解锁见 CONTINUE.md | V76 |
| L77 | 建立可追溯交接快照和发布证据索引 | 已完成 | P0 · 工程 | 证据见进度台账 | [V77](evidence/V77.md) |
| L78 | 按首发市场验收隐私留存和同意规则 | 受阻 · 负责人决策 | P0 · 联合 | 受阻：owner-input：按首发市场验收隐私留存与同意规则需负责人确认政策依据。；解锁见 CONTINUE.md | V78 |
| L79 | 评估剩余上传和运行依赖维护版本 | 已完成 | P1 · 工程 | 证据见进度台账 | [V79](evidence/V79.md) |
| L80 | 修复邮箱令牌并发与找回隐私边界 | 已完成 | P0 · 工程 | 证据见进度台账 | [V80](evidence/V80.md) |
| L81 | 补齐 H5 与后台的邮件落地和恢复流程 | 已完成 | P0 · 工程 | 证据见进度台账 | [V81](evidence/V81.md) |
| L82 | 接入并验收批准的邮件通道 | 受阻 · 供应商凭证/账户 | P0 · 联合 | 受阻：supplier-credential-or-account：真实邮件通道（Resend API Key+已验证域或外部 SMTP）未提供，无法从真实邮箱验收投递。；解锁见 CONTINUE.md | [V82](evidence/PRODUCT-GAP-G2.md) |
| L83 | 修通浏览器归因载荷与同意撤回 | 已完成 | P0 · 工程 | 证据见进度台账 | [V83](evidence/V83.md) |
| L84 | 补齐归因收入缺失检查与补偿 | 已完成 | P0 · 工程 | 证据见进度台账 | [V84](evidence/V84.md) |
| L85 | 让转码队列可回收并接入媒体工作流 | 已完成 | P0 · 工程 | 证据见进度台账 | [V85](evidence/V85.md) |
| L86 | 实现本地转码分档到真实播放器的闭环 | 已完成 | P0 · 工程 | 证据见进度台账 | [V86](evidence/V86.md) |
| L87 | 更新新增业务数据的导出删除和留存清单 | 已完成 | P0 · 工程 | 证据见进度台账 | [V87](evidence/V87.md) |
| L88 | 把账号举报和归因的真实浏览器验收接入 CI | 已完成 | P0 · 工程 | 证据见进度台账 | [V88](evidence/V88-ci-browser-matrix.md) |
| L89 | 用 CI 实际验证 staging 编排启动和事务 | 已完成 | P0 · 工程 | 证据见进度台账 | [V89](evidence/PRODUCT-GAP-G6.md) |
| L90 | 用真实渠道测试环境闭合广告转化回传 | 受阻 · 负责人决策 | P0 · 联合 | 受阻：supplier-credential-or-account+owner-input：真实广告渠道测试预算与平台回执未提供；奖励广告未获批准。；解锁见 CONTINUE.md | V90 |
| L91 | 评估 Express 5 迁移并交付回归记录 | 已完成 | P1 · 工程 | 证据见进度台账 | [V91](evidence/V91-express5-migration.md) |
| L92 | 收口并发签发、节流和账号状态更新 | 已完成 | P0 · 工程 | 证据见进度台账 | [V92](evidence/V92.md) |
| L93 | 收紧邮件测试开关与公开找回数据边界 | 已完成 | P0 · 工程 | 证据见进度台账 | [V93](evidence/V93-closeout.md) |
| L94 | 接通邮件链接的独立站点地址与部署配置 | 已完成 | P0 · 工程 | 证据见进度台账 | [V94](evidence/V94-site-origins-email.md) |
| L95 | 在 HTTP 与日志层保护邮件凭证页 | 已完成 | P0 · 工程 | 证据见进度台账 | [V95](evidence/V95-credential-pages-http-logs.md) |
| L96 | 让撤回和账号切换中止归因补发 | 已完成 | P0 · 工程 | 证据见进度台账 | [V96](evidence/V96-attribution-lifecycle.md) |
| L97 | 同步归因启动与地区隐私选择 | 已完成 | P0 · 工程 | 证据见进度台账 | [V97](evidence/V97-attribution-consent-sync.md) |
| L98 | 让财务归因补偿可推进并按实收实退对账 | 已完成 | P0 · 工程 | 证据见进度台账 | [V98](evidence/V98-financial-attribution-compensation.md) |
| L99 | 修复同键并发退款预留与回归空跑 | 已完成 | P0 · 工程 | 证据见进度台账 | [V99](evidence/V99-refund-concurrency-reservation.md) |
| L100 | 拒绝失去租约的转码写回并恢复存量任务 | 已完成 | P0 · 工程 | 证据见进度台账 | [V100](evidence/V100-transcode-lease-lost-writeback.md) |
| L101 | 补齐媒体可靠入队和缺失任务恢复 | 已完成 | P0 · 工程 | 证据见进度台账 | [V101](evidence/V101-media-enqueue-recovery.md) |
| L102 | 让分档按版本发布并修复播放凭证查找 | 已完成 | P0 · 工程 | 证据见进度台账 | [V102](evidence/V102-transcode-publication.md) |
| L103 | 在档位凭证或媒体流失败时回退原始播放 | 已完成 | P0 · 工程 | 证据见进度台账 | [V103](evidence/V103-playback-fallback.md) |
| L104 | 修通三应用镜像构建与 staging 运行配置 | 已完成 | P0 · 工程 | 证据见进度台账 | [V104](evidence/V104-image-staging-runtime.md) |
| L105 | 修正 staging 冒烟判定和环境隔离 | 已完成 | P0 · 工程 | 证据见进度台账 | [V105](evidence/V105-smoke-verdict-isolation.md) |
| L106 | 让邮件凭证与账号变更按最终状态提交 | 已完成 | P0 · 工程 | 证据见进度台账 | [V106](evidence/V106-account-credential-commit.md) |
| L107 | 补齐邮件索引迁移与历史 outbox 处置 | 已完成 | P0 · 工程 | 证据见进度台账 | [V107](evidence/V107-email-index-outbox-disposition.md) |

> 受阻项均带 reason/next 解锁动作，类别限于：负责人决策、供应商凭证/账户、VPS/SSH、域名/证书、版权/市场批准。
