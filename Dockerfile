FROM node:22-alpine
ENV NODE_ENV=production
ENV HOST=0.0.0.0
WORKDIR /app
COPY package.json ./package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY apps/api ./apps/api
COPY apps/web ./apps/web
COPY packages/core ./packages/core
EXPOSE 3000
USER node
CMD ["node", "apps/api/src/server.js"]
