# ============================================================
# KnowledgePilot Dockerfile（多阶段构建）
# 构建：docker build -t knowledge-pilot .
# 运行：docker run -p 3000:3000 -v $(pwd)/data:/app/data knowledge-pilot
# ============================================================

# ---------- 构建阶段 ----------
FROM node:24-alpine AS builder

WORKDIR /app

# 先复制依赖清单，利用 Docker 层缓存
COPY package.json package-lock.json* ./
RUN npm ci

# 复制源码与配置并编译 TypeScript
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---------- 运行阶段 ----------
FROM node:24-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production

# 仅安装生产依赖
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

# 复制构建产物与前端静态资源
COPY --from=builder /app/dist ./dist
COPY public ./public
COPY sample-docs ./sample-docs

# 数据目录（挂载卷以持久化 SQLite 数据库）
RUN mkdir -p /app/data
VOLUME ["/app/data"]

EXPOSE 3000

# 健康检查
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "dist/index.js"]
