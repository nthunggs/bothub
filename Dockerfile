FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/package-lock.json ./web/
RUN npm ci && npm --prefix web ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S app && adduser -S app -G app
COPY --from=build --chown=app:app /app/package.json ./
COPY --from=build --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/dist ./dist
COPY --from=build --chown=app:app /app/web/dist ./web/dist
COPY --from=build --chown=app:app /app/db ./db
COPY --from=build --chown=app:app /app/kb ./kb
# eval và src chạy bằng tsx trong container (bộ chấm, phát lại sự kiện)
COPY --from=build --chown=app:app /app/eval ./eval
COPY --from=build --chown=app:app /app/src ./src
COPY --from=build --chown=app:app /app/tsconfig.json ./
# Thư mục ảnh, tệp nhân viên gửi (gắn volume có tên ở compose; volume mới nhận quyền app từ đây)
RUN mkdir -p /app/data/uploads && chown -R app:app /app/data
USER app
EXPOSE 3410
CMD ["node", "dist/server/index.js"]
