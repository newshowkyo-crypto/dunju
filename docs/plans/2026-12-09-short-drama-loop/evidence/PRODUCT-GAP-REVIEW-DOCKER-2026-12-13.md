# 产品化缺口复核 · VirtualBox Docker VM

复核时间：2026-12-13（Asia/Shanghai）

## 现场结果

| 检查 | 结果 |
| --- | --- |
| `D:\VirtualBox\VBoxManage.exe --version` | `7.2.14r174565` |
| VM | `docker-ubuntu` |
| VM 配置 | `D:\VirtualBox\VMs\docker-ubuntu\docker-ubuntu.vbox` |
| VM 状态 | `running` |
| Docker API | `127.0.0.1:2375` TCP 可达 |
| Docker API `/version` | Engine `29.1.3`，API `1.52`，Linux amd64 |
| Docker API `/info` | 节点 `docker-vm`，8 CPU，约 11.7 GiB，容器 110，镜像 746 |
| SSH 转发 | `127.0.0.1:2222` TCP 可达 |
| Windows Docker CLI | 当前 shell PATH 未发现 `docker` 命令 |
| SSH 用户/密钥 | 尚未确认 |

## 结论

此前以 Windows 本机没有 Docker CLI 判定 Docker 缺失是不成立的。G6 必须继续使用
VirtualBox VM，优先通过 `DOCKER_HOST=tcp://127.0.0.1:2375` 的 Engine API 或 VM
内 Docker CLI 完成真实 config、build、up、health、Mongo 事务、restart、worker、
media 和 `down -v`。SSH 认证缺失只能作为取证限制，不能跳过 Docker API 能完成的验收。

本文件只记录环境复核，不表示 G6 已完成。G6 仍需生成原始构建、启动、事务、重启、
媒体、清理日志后才能在队列中标记 `completed`。
