# 凭证中心 Runbook

适用：`admin/pages/credentials.js` + `/api/admin/credentials/*`。
目标：负责人只需分组填表、逐项测试、通过后启用；任何真实值都不进入日志、URL、截图或导出文件。

## 1. 首次部署前置

1. 在部署环境注入主密钥（至少 32 位随机值，禁止 `change-me`/`placeholder`）：

   ```bash
   openssl rand -base64 48   # 或等效随机源
   ```

   写入部署 secret / `.env`：`CREDENTIAL_MASTER_KEY=...`。compose 生产配置会以 `${CREDENTIAL_MASTER_KEY:?}` 强制注入；缺失时 API 拒绝启动。
2. 确认管理后台入口 Host 已配置 `ADMIN_ACCESS_HOSTS`；只有管理员会话可访问凭证接口。
3. 建议先填写站点与邮件组，再填支付/存储/监控；未测试通过的字段保持「草稿」，不会启用。

## 2. 分组填写与测试

后台「凭证中心」按十组展示：

| 组 | 关键字段 | 可用测试 |
| --- | --- | --- |
| 站点与 SEO | siteDomain / apiUrl / adminUrl / CORS / 默认地区语言 | 格式校验 |
| 邮件 | smtpHost/Port/User/Password、smtpFrom、Resend Key | SMTP TCP、Resend HTTP、发件格式 |
| 支付 | Stripe Secret/Publishable/Webhook、Razorpay、Flutterwave | Stripe HTTP；其它字段按格式/占位策略 |
| 对象存储与 CDN | S3 Bucket/Region/Endpoint/Keys、R2 Account、DO Space、CDN | Endpoint/CDN HTTP |
| FFmpeg 与 Worker | ffmpegPath、ffprobePath、Worker URL、共享卷 | 路径格式、Worker HTTP |
| 广告归因 UTM | AdMob App ID、广告位 JSON、归因 Webhook、UTM JSON | Webhook HTTP |
| 社交登录 | Google Client ID/Secret、Apple Client ID/Private Key | 密钥形态策略 |
| 通知客服 | FCM、OneSignal、Telegram Token、WhatsApp 号码 | Telegram HTTP |
| 监控告警备份 | 健康检查、告警 Webhook、日志端、备份 Bucket、监控令牌 | URL HTTP |
| VPS 与反代 | VPS 地址、SSH Host/Port/User、仓库、Compose 项目、反代主机 | SSH TCP、VPS HTTP |

操作语义：

- **保存草稿**：加密入库并版本 +1；覆盖已生效值会降级为草稿，必须重新测试。
- **测试连接**：真实探测（TCP/HTTP/格式）。结果写回「最近测试」并进入审计。
- **启用**：仅当最近一次测试为通过且密钥前缀/格式/占位策略通过。失败返回 409，字段保持草稿。
- **停用**：状态改为 disabled，保留密文与历史。
- **轮换**：输入新值 → 版本 +1 → 草稿 → 复测 → 启用。
- **历史 → 回滚到此版本**：恢复该历史快照为新版本（仍是草稿），必须复测后启用。
- **空值保护**：清空输入后点保存不会被误清空；必须显式清除才删除记录。

## 3. 导入与导出

- **导出脱敏配置**：下载 `lumedrama-credentials.sanitized.json`，只含目录、状态、版本、尾部掩码与测试结论；不含明文、密文、IV、Tag。可用于比对环境，不可用于恢复明文。
- **导入部署配置**：接受两种 JSON：
  ```json
  {"credentials":[{"provider":"smtp","key":"smtpHost","value":"..."}]}
  ```
  或 flat `{"smtp.smtpHost":"..."}`。空值会被忽略；每项逐条调用保存接口，未知字段被拒绝并汇总。导入结果一律为草稿，页面会提示逐项测试。

## 4. 应急

- 某渠道故障：先「停用」该字段，前端/运行期解析会显示未启用/失败关闭状态；修复后「轮换」并复测启用。
- 错误轮换：打开「历史」，选择上一版本「回滚到此版本」，复测后启用。
- 怀疑密钥泄露：立即轮换全部相关密钥，并检查审计流水（`/api/admin/credentials/audit`）中的查看与变更记录。
- 主密钥轮换：需要离线重加密流程；本轮未实现批量重加密前不得直接更换主密钥，否则历史密文不可解密。请在灾备方案中单独规划。

## 5. 安全边界

- 不把 `CREDENTIAL_MASTER_KEY`、JWT、MongoDB URI、管理员/客户端密钥填入普通 Setting 或代码库。
- 浏览器只接收掩码与元数据；接口与模型序列化均剔除密文包。
- 导入文件不得提交到仓库或粘贴到聊天；真实值只经本地文件或后台受控表单进入。
- 截图与分析事件不得包含字段值；导出文件仅含掩码。
