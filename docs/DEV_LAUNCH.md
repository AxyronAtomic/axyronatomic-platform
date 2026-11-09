# Dev launch (local, no VPS/prod/DNS/payments)

## SQLite quick start (default)
```bash
npm ci
npm run dev:api   # port 8787, initState uses SQLite by default
npm run dev:web   # Vite web app
curl http://localhost:8787/api/health
curl http://localhost:8787/api/system/ready
```

## PostgreSQL local (isolated, optional)
```bash
docker compose -f docker-compose.dev.yml up -d
export DB_DRIVER=postgres
export DATABASE_URL=postgresql://axyron:axyron_dev@127.0.0.1:54329/axyron_atomic_dev
npm run dev:api
```
`initState()` fails explicitly if PostgreSQL is configured but unavailable (no silent SQLite fallback).

## Tests
```bash
npm run typecheck
npm run test
npm run build --workspaces --if-present
python3 -m unittest discover -s tests/model-native -p 'test_*.py'
```
PostgreSQL integration (`tests/integration/postgres.integration.test.ts`) requires `TEST_DATABASE_URL` to an isolated DB; CI provides it.
