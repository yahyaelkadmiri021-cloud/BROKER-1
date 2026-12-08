FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./package.json
COPY apps/api/package.json ./apps/api/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY apps/api ./apps/api
COPY packages/core ./packages/core
EXPOSE 3000
USER node
CMD ["node", "apps/api/src/server.js"]
