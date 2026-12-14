# L06 管理后台镜像：多阶段构建，运行阶段不含 devDependencies，非 root 进程。
# 构建上下文为仓库根目录：docker build -f admin/Dockerfile .
ARG NODE_IMAGE=node:24-bookworm-slim

# 构建阶段：安装含 devDependencies 的完整依赖并产出 .next
FROM ${NODE_IMAGE} AS build
ENV NODE_ENV=production
WORKDIR /app

# 依赖（含 devDependencies，供构建使用）
COPY admin/package.json admin/package-lock.json ./admin/
RUN cd admin && npm ci

# 构建：next.config.js 需要仓库根的 scripts/public-env.cjs 与 frontend/lib/locale.js，
# 故上下文为仓库根；NEXT_PUBLIC_* 会在构建期内联进浏览器包，按环境通过 build args 注入。
ARG NEXT_PUBLIC_API_BASE
ARG NEXT_PUBLIC_ADMIN_KEY
ARG NEXT_PUBLIC_ADMIN_SAME_ORIGIN=0
ENV NEXT_PUBLIC_API_BASE=${NEXT_PUBLIC_API_BASE}
ENV NEXT_PUBLIC_ADMIN_KEY=${NEXT_PUBLIC_ADMIN_KEY}
ENV NEXT_PUBLIC_ADMIN_SAME_ORIGIN=${NEXT_PUBLIC_ADMIN_SAME_ORIGIN}
COPY admin ./admin
COPY scripts ./scripts
COPY frontend/lib ./frontend/lib
RUN cd admin && npm run build

# 运行期依赖（仅 dependencies）
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
COPY admin/package.json admin/package-lock.json ./admin/
RUN cd admin && npm ci --omit=dev

# 运行阶段：next start 启动时仍会加载 next.config.js，
# 因此必须复制其运行期依赖 scripts/ 与 frontend/lib/（L104）。
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
USER node
COPY --chown=node:node --from=prod-deps /app/admin/node_modules ./admin/node_modules
COPY --chown=node:node --from=build /app/admin/.next ./admin/.next
COPY --chown=node:node admin/package.json admin/next.config.js ./admin/
COPY --chown=node:node admin/public ./admin/public
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node frontend/lib ./frontend/lib
WORKDIR /app/admin
ENV PORT=82
EXPOSE 82
CMD ["npx", "next", "start", "-p", "82"]
