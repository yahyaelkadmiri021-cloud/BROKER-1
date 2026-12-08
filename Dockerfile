FROM node:24-alpine
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV BROKER_DB_PATH=/app/data/broker.sqlite
WORKDIR /app
COPY package.json ./package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY apps/api ./apps/api
COPY apps/web ./apps/web
COPY packages/core ./packages/core
RUN mkdir -p /app/data && chown -R node:node /app/data
VOLUME ["/app/data"]
EXPOSE 3000
USER node
CMD ["node", "apps/api/src/server.js"]
