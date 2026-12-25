FROM node:22-bookworm-slim
WORKDIR /app
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
ENV HOST=0.0.0.0 PORT=8787 ARTIFACT_DIR=/shared NODE_ENV=production
EXPOSE 8787
CMD ["node", "src/index.js"]
