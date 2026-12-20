FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY call.cjs relay.cjs engine.cjs intent.cjs server.cjs ./
USER node
ENV HOST=0.0.0.0
EXPOSE 3000
CMD ["node","server.cjs"]
