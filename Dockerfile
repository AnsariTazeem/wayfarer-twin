# syntax=docker/dockerfile:1
FROM node:24-alpine AS frontend-build
WORKDIR /build
ARG PRODUCT_REVISION
RUN test -n "$PRODUCT_REVISION"
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./
COPY frontend/src/ ./src/
RUN npm run build

FROM python:3.12-slim AS runtime
WORKDIR /app
ARG PRODUCT_REVISION
LABEL org.opencontainers.image.revision="$PRODUCT_REVISION"
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATABASE_PATH=/data/wayfarer.db \
    STATIC_DIR=/app/static \
    ALLOWED_ORIGINS=""
COPY backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt \
    && groupadd --system --gid 10001 wayfarer \
    && useradd --system --uid 10001 --gid wayfarer --no-create-home wayfarer \
    && install -d -o wayfarer -g wayfarer /data \
    && install -o wayfarer -g wayfarer -m 0644 /dev/null /data/.volume-ready
COPY backend/app/ ./app/
COPY --from=frontend-build /build/dist/ ./static/

USER 10001:10001
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["python", "-c", "from urllib.request import urlopen; urlopen('http://127.0.0.1:8000/api/health', timeout=2).close()"]
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--timeout-graceful-shutdown", "20"]
