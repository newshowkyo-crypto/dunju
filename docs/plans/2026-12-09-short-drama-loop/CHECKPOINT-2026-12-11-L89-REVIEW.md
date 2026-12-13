# 童话短剧系统 L89 独立复查与全量 Loop 交接

2026 年 12 月 11 日

**L89 已交付冒烟脚本、配置契约测试和 CI 接线，仍为受阻。** 本机缺可用的 Docker CLI 和引擎，未产生真实镜像构建、启动和事务证据。复查还发现构建与运行配置、冒烟判定及隔离问题，分别加入 L104、L105。L89 需两项通过后再收取 runner 证据。

## 本机复跑

| 验收 | 结果 |
| --- | --- |
| `node --check tests/deploy/compose-smoke.cjs` | 退出 0 |
| `node tests/deploy/compose-smoke.cjs --check-only` | 26 项预检全过，退出 0 |
| `node --test "tests/config/*.test.cjs"` | 89/89，0 失败、0 跳过 |
| `node tests/deploy/compose-smoke.cjs` | 退出 78，返回 `code=blocked`。无可用 Docker 命令，回环守护进程端口无监听。 |

源码已确认 GitHub Actions 容器关卡调用冒烟脚本，发布门禁继续依赖容器关卡。未推送、未触发远端工作流。原交付见 [V89](evidence/V89.md)。

## L104 修通镜像与 staging 配置

| 发现 | 核对依据 |
| --- | --- |
| 构建上下文错位 | 默认以首个 Compose 文件所在目录 `deploy/` 解析 `context: .`，其中没有声明的 `api/Dockerfile`。CI 和本地冒烟均未另设项目目录。 [Docker Compose 文件合并规则](https://docs.docker.com/compose/how-tos/multiple-compose-files/merge/) |
| 前后台镜像阶段缺失 | 两份 Dockerfile 均引用 `COPY --from=build`，源码仅声明 `base`、`prod-deps`、`runtime`。H5 运行层还需核对 `next.config.js` 引用的本地 `lib/locale` 是否被复制。 [Dockerfile COPY 规则](https://docs.docker.com/reference/dockerfile/#copy---from) |
| 合成配置被 API 拒绝 | 将脚本自带配置交给实际生产模式校验函数，结果拒绝 `UPLOAD_BASE` 的 HTTP 和回环地址。还需核对 H5 SSR 的容器内 API 地址与浏览器 API 地址，以及两者构建期和运行期的有效值。 |
| 转码进程和卷缺接线 | 可选 worker 使用 API 镜像，Compose 没有覆盖默认 API 启动命令。staging 覆盖仅替换 API 的上传卷，未同步替换 worker 的卷。隔离配置要核对两个服务的实际挂载与真实转码。 |

## L105 让冒烟结论与实测一致

- **受控模拟已复现误报。** 在内存中替换 Docker 调用。当清理及资源查询都退出 1、没有返回资源列表时，脚本仍报清理成功、`ok=true`、退出 0。当显式请求的转码检查缺少 FFmpeg 时，`transcodeBlocked` 为真，但整体仍是 `passed`、退出 0。这两条是脚本逻辑复跑，未启动容器。
- **等待与验证缺口。** 首次服务启动、重启及 worker 的就绪等待未被主流程等待。所谓多文档事务实测代码只插入 1 条文档，未检验多文档提交与回滚。阻塞返回没有写出请求的 JSON 产物。Compose 最低版本只看主次版本，`!override` 要求 2.24.4。 [Compose 最低版本](https://docs.docker.com/desktop/features/vmm/performance-checks/compose-startup/)
- **隔离需要使用实际配置证明。** CLI 子进程继承环境，Compose 读取 shell 中的值优先于 `--env-file`，CI 同名变量也可能覆盖隔离值。应核对有效 Docker 端点、有效数据库所属、必需配置和日志脱敏。staging 端口未指定绑定地址，访问回环成功无法证明只在回环监听。 [Compose 插值优先级](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/) · [Docker 端口发布](https://docs.docker.com/engine/network/port-publishing/)

## 交接

完整套件含 **105 项**，60 项已完成、43 项待办、2 项受阻，合计 **45 项未完**。选择器下一项 **L92**，L104、L105 可独立领取。L49 和 L89 仍为受阻；已知的播放、转码、退款与归因余项都保留。L11/L54 仍可由负责人推进。

只修改 Loop 任务及证据摘要。未执行 Docker 构建、容器网络、事务、重启或清理，未提交或部署。

[完整任务清单](ALL-TASKS.md) · [全部 45 项余项](CONTINUE.md) · [启动提示词](PROMPT.md)
