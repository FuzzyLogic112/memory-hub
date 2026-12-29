FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund --no-audit && mkdir /data && chown node:node /data
COPY *.mjs LICENSE ./
COPY panel ./panel
ENV HUB_BIND=0.0.0.0 HUB_DATA_DIR=/data PORT=8789
USER node
EXPOSE 8789
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","host.mjs"]
