# OpenBursar for Docker. Multi-stage: build the client assets and the server bundle, then copy only
# dist/, public/ and migrations/ into a slim runtime. No native modules, so the same Dockerfile builds
# for linux/amd64 and linux/arm64. See docs/docker.md.
FROM node:24-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build && npm run build:server

FROM node:24-slim
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    OB_DB_PATH=/data/openbursar.db
WORKDIR /app
COPY --from=build /src/dist ./dist
COPY --from=build /src/public ./public
COPY --from=build /src/migrations ./migrations
# /data is the only writable path; the image's `node` user (uid 1000) must own it.
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/server.mjs"]
