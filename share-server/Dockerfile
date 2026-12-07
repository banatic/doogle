# 두글 공유 편집 서버 이미지.
# 빌드 컨텍스트 = share-server/ . 웹 편집기는 미리 빌드한 rhwp-studio/dist 를 web/ 로 넣어 둔다
# (deploy/deploy.ps1 이 해 준다). web/ 이 비어 있으면 API 만 동작하고 / 는 404.

FROM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npx tsc -p tsconfig.json && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_DIR=/data \
    WEB_ROOT=/app/web
WORKDIR /app
COPY --from=build /src/package.json ./package.json
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/dist/src ./dist/src
COPY web ./web
# /data 만 쓰기 가능(컴포즈에서 read_only 루트 + 볼륨). node 사용자(uid 1000)로 실행.
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8787
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8787/api/health || exit 1
CMD ["node", "dist/src/index.js"]
