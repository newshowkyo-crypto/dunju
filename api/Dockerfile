# L06 生产镜像：固定 Node 24 运行时、非 root 进程、仅运行期依赖。
# 构建上下文为仓库根目录：docker build -f api/Dockerfile .
ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE} AS base
ENV NODE_ENV=production

# L104：转码 profile 与 api 共用镜像，worker 需要容器内可用的 ffmpeg/ffprobe。
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 运行期依赖（不含 devDependencies）
COPY api/package.json api/package-lock.json ./
RUN npm ci --omit=dev

# 应用代码（scripts/ 含迁移与导入脚本，随镜像交付）
COPY api ./api
RUN mkdir -p /app/api/uploads/LumeDrama/admin \
    && chown -R node:node /app/api

USER node
WORKDIR /app/api
ENV PORT=81
EXPOSE 81
CMD ["node", "server.js"]
