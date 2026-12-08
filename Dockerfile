FROM node:24-alpine
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --omit=dev
COPY server/server.js server/game-config.json ./
COPY client /app/client
USER node
EXPOSE 3000
CMD ["node", "server.js"]
