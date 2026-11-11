import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeState, getAeeUnitOfWorkFactory, getDb, initState } from "./lib/state.ts";

test("concurrent API database initialization shares one runtime", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "axyron-api-init-"));
  const previous = {
    driver: process.env.DB_DRIVER,
    databasePath: process.env.DATABASE_PATH,
    databaseUrl: process.env.DATABASE_URL,
  };
  process.env.DB_DRIVER = "sqlite";
  process.env.DATABASE_PATH = path.join(directory, "state.sqlite");
  delete process.env.DATABASE_URL;

  try {
    const [first, second] = await Promise.all([initState(), initState()]);
    assert.equal(first, second);
    assert.equal(getDb(), first.db);
  } finally {
    await closeState();
    if (previous.driver === undefined) delete process.env.DB_DRIVER;
    else process.env.DB_DRIVER = previous.driver;
    if (previous.databasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous.databasePath;
    if (previous.databaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous.databaseUrl;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("API database shutdown blocks new access, drains AEE work, and permits clean reinitialization", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "axyron-api-state-"));
  const previous = {
    driver: process.env.DB_DRIVER,
    databasePath: process.env.DATABASE_PATH,
    databaseUrl: process.env.DATABASE_URL,
  };
  process.env.DB_DRIVER = "sqlite";
  process.env.DATABASE_PATH = path.join(directory, "state.sqlite");
  delete process.env.DATABASE_URL;

  let releaseWork!: () => void;
  const workGate = new Promise<void>((resolve) => { releaseWork = resolve; });
  let signalStarted!: () => void;
  const started = new Promise<void>((resolve) => { signalStarted = resolve; });

  try {
    await initState();
    const factory = getAeeUnitOfWorkFactory();
    const pending = factory.withTransaction(async () => {
      signalStarted();
      await workGate;
    });
    await started;

    const closing = closeState();
    assert.throws(() => getDb(), /database_runtime_closing/);
    assert.throws(() => getAeeUnitOfWorkFactory(), /database_runtime_closing/);

    releaseWork();
    await Promise.all([pending, closing]);

    const reopened = await initState();
    assert.equal(reopened.mode, "sqlite");
    assert.doesNotThrow(() => getDb());
  } finally {
    releaseWork();
    await closeState();
    if (previous.driver === undefined) delete process.env.DB_DRIVER;
    else process.env.DB_DRIVER = previous.driver;
    if (previous.databasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous.databasePath;
    if (previous.databaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous.databaseUrl;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
