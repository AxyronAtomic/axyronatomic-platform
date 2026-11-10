# Local development launch

This guide is for an isolated development environment only. It does not deploy to the VPS, configure DNS, enable live payments, or authorize paid GPU execution.

## SQLite (default)

```bash
npm ci
npm run dev:api
npm run dev:web
```

The API development server defaults to local SQLite. Check:

```bash
curl http://localhost:8787/api/health
curl http://localhost:8787/api/system/ready
```

## Isolated local PostgreSQL

```bash
docker compose -f docker-compose.dev.yml up -d
export DB_DRIVER=postgres
export DATABASE_URL=postgresql://axyron:axyron_dev@127.0.0.1:54329/axyron_atomic_dev
npm run dev:api
```

This database and its volume are development-only. Never point this configuration at a production database.

## Checks

```bash
npm ci
npm run typecheck
npm run test
npm run build
```

PostgreSQL integration tests require an isolated `TEST_DATABASE_URL`. Do not use production credentials or production data.
