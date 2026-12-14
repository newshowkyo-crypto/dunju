# L06 前端 H5 镜像：多阶段构建，运行阶段不含 devDependencies，非 root 进程。
# 构建上下文为仓库根目录：docker build -f frontend/Dockerfile .
ARG NODE_IMAGE=node:24-bookworm-slim

# 构建阶段：安装含 devDependencies 的完整依赖并产出 .next
FROM ${NODE_IMAGE} AS build
ENV NODE_ENV=production
WORKDIR /app

# 依赖（显式含 devDependencies，供构建使用：tailwindcss/postcss 是构建期 PostCSS 插件）
COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN cd frontend && npm ci --include=dev

# 构建：next.config.js 需要仓库根的 scripts/public-env.cjs，故上下文为仓库根；
# NEXT_PUBLIC_* 会在构建期内联进浏览器包，因此按环境通过 build args 注入。
# SERVER_API_BASE 不内联，仅供容器内 SSR 在运行期读取（L104）。
ARG NEXT_PUBLIC_API_BASE
ARG NEXT_PUBLIC_H5_SAME_ORIGIN=0
ARG NEXT_PUBLIC_CLIENT_KEY
# L72：站点绝对根地址（SEO canonical/索引策略），构建期内联 + 运行期同源注入。
ARG NEXT_PUBLIC_SITE_URL
ENV NEXT_PUBLIC_API_BASE=${NEXT_PUBLIC_API_BASE}
ENV NEXT_PUBLIC_H5_SAME_ORIGIN=${NEXT_PUBLIC_H5_SAME_ORIGIN}
ENV NEXT_PUBLIC_CLIENT_KEY=${NEXT_PUBLIC_CLIENT_KEY}
ENV NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL}
COPY frontend ./frontend
COPY scripts ./scripts
RUN cd frontend && npm run build

# 运行期依赖（仅 dependencies）
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN cd frontend && npm ci --omit=dev

# 运行阶段：next start 启动时仍会加载 next.config.js，需 lib/locale.js（L104）。
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
USER node
COPY --chown=node:node --from=prod-deps /app/frontend/node_modules ./frontend/node_modules
COPY --chown=node:node --from=build /app/frontend/.next ./frontend/.next
COPY --chown=node:node frontend/package.json frontend/next.config.js ./frontend/
COPY --chown=node:node frontend/public ./frontend/public
COPY --chown=node:node frontend/lib ./frontend/lib
COPY --chown=node:node scripts ./scripts
WORKDIR /app/frontend
ENV PORT=83
EXPOSE 83
CMD ["npx", "next", "start", "-p", "83"]
