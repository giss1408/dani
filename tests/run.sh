#!/usr/bin/env bash
# Backend tests in clean containers: a throwaway Postgres (own network, removed afterwards) and the platform kit.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; ID="dani-test-$$"
trap 'docker rm -f "$ID" >/dev/null 2>&1; docker network rm "$ID" >/dev/null 2>&1' EXIT
docker network create "$ID" >/dev/null
docker run -d --name "$ID" --network "$ID" -e POSTGRES_USER=dani -e POSTGRES_PASSWORD=dani -e POSTGRES_DB=dani_test postgres:17-alpine >/dev/null
for _ in $(seq 60); do docker exec "$ID" pg_isready -h 127.0.0.1 -U dani -d dani_test >/dev/null 2>&1 && break; sleep 0.5; done
docker run --rm --network "$ID" -e TEST_DATABASE_URL="postgresql+asyncpg://dani:dani@$ID:5432/dani_test" \
  -v "$ROOT/backend:/app:ro" -v "$ROOT/../regisse-platform/kit:/kit:ro" -w /tmp python:3.12-slim sh -c \
  'cp -r /kit /kitc && pip install -q -r /app/requirements.txt pytest "/kitc[sso,fastapi,observability]" 2>&1 | grep -v notice; cp -r /app /work && cd /work && python -m pytest -q &&
   DANI_ENV=test DANI_DATABASE_URL="postgresql+asyncpg://dani:dani@'"$ID"':5432/dani_test" sh -c "python -c \"import asyncio; from app.db import engine, Base; from app import models
async def main():
    async with engine.begin() as c: await c.run_sync(Base.metadata.drop_all)
asyncio.run(main())\" && alembic upgrade head && alembic downgrade base && alembic upgrade head" 2>&1 | tail -3'
