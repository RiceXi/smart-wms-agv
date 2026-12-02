FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3033 \
    WMS_DB=/data/wms.sqlite

WORKDIR /app

RUN groupadd --system smartwms \
    && useradd --system --gid smartwms --home-dir /app smartwms \
    && mkdir -p /data \
    && chown -R smartwms:smartwms /app /data

COPY --chown=smartwms:smartwms package.json ./
COPY --chown=smartwms:smartwms openapi.json ./
COPY --chown=smartwms:smartwms src ./src
COPY --chown=smartwms:smartwms public ./public
COPY --chown=smartwms:smartwms scenarios ./scenarios

USER smartwms

EXPOSE 3033
VOLUME ["/data"]

HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:3033/ready').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]
