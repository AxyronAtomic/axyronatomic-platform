# Integration tests (guarded)

- Run only with explicit, authorized, isolated environment/config. **Never** target production services, commit credentials, or perform paid operations.
- PostgreSQL integration tests require a dedicated test database URL (`TEST_DATABASE_URL` / `AXYRON_TEST_DATABASE_URL`) pointing to an isolated instance; suites are skipped or fail-closed in CI when required env is absent.
- Guarded runner: `scripts/run-postgres-integration-tests.mjs` creates temporary databases/roles per test file from `POSTGRES_TEST_ADMIN_URL` and drops them afterwards (unless `--keep`). It refuses unsafe/non-local/test-looking admin URLs by default.
  - Example (authorized isolated local/test Postgres): `POSTGRES_TEST_ADMIN_URL=postgresql://user:pass@127.0.0.1:54329/postgres node scripts/run-postgres-integration-tests.mjs [--only=all|db|api|gpu]`
- Current state: workspace unit/in-process tests run on SQLite/dev paths by default; real PostgreSQL/S3/provider integration remains pending authorized environment execution and evidence.
