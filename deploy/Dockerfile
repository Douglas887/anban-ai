FROM docker.m.daocloud.io/library/node:22-bookworm-slim AS node

FROM docker.m.daocloud.io/library/python:3.12-slim-bookworm

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -sf ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx

ENV PYTHONUNBUFFERED=1 \
    PYTHONUTF8=1 \
    UV_LINK_MODE=copy \
    UV_DEFAULT_INDEX=https://mirrors.cloud.tencent.com/pypi/simple

RUN pip install --no-cache-dir -i https://mirrors.cloud.tencent.com/pypi/simple uv

WORKDIR /app
COPY backend/package.json backend/package-lock.json ./backend/
RUN cd backend && npm ci --legacy-peer-deps

COPY ai/pyproject.toml ai/uv.lock ./ai/
RUN cd ai \
 && uv export --frozen --no-dev --no-hashes --format requirements-txt -o /tmp/ai-requirements.txt \
 && python3 -m venv .venv \
 && .venv/bin/pip install --no-cache-dir -i https://mirrors.cloud.tencent.com/pypi/simple -r /tmp/ai-requirements.txt

COPY backend ./backend
COPY ai ./ai
COPY docs/api ./docs/api

RUN cd backend && DATABASE_URL=mysql://placeholder:placeholder@127.0.0.1:3306/anban npm run prisma:generate && npm run build

RUN mkdir -p /data/files && chmod 700 /data/files
WORKDIR /app/backend
CMD ["npm", "start"]
