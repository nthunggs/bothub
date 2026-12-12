FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production WA_DATA_DIR=/data PORT=3420
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
# Phiên WhatsApp (mã hoá) và ảnh khách gửi nằm ở volume /data, không nằm trong ảnh
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3420
CMD ["node", "dist/index.js"]
