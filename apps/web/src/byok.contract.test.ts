import test from "node:test";
import assert from "node:assert/strict";
import {
  BYOK_ERROR_MESSAGES,
  IDEMPOTENCY_KEY_PATTERN,
  byokErrorMessage,
  formatCredentialTimestamp,
  newIdempotencyKey,
  providerName,
} from "./lib/byok.ts";

test("every BYOK backend error code maps to readable copy without the raw code", () => {
  for (const [code, message] of Object.entries(BYOK_ERROR_MESSAGES)) {
    assert.ok(message.length > 20, `message too short for ${code}`);
    assert.ok(!message.includes(code), `message still exposes raw code ${code}`);
  }
});

test("BYOK error copy distinguishes the main failure families", () => {
  assert.notEqual(
    byokErrorMessage({ code: "model_engine_disabled" }),
    byokErrorMessage({ code: "byok_disabled" }),
  );
  assert.notEqual(
    byokErrorMessage({ code: "credential_already_exists_for_provider" }),
    byokErrorMessage({ code: "credential_validation_unavailable" }),
  );
});

test("BYOK unknown errors fall back with code and request id", () => {
  const fallback = byokErrorMessage({ code: "unexpected_byok_failure", requestId: "req-42" });
  assert.match(fallback, /unexpected_byok_failure/);
  assert.match(fallback, /req-42/);
  assert.equal(byokErrorMessage({ requestId: "req-only" }), "La operación no pudo completarse. Inténtalo de nuevo. Referencia: req-only.");
  assert.equal(byokErrorMessage(null), "");
  assert.equal(byokErrorMessage({ message: "Mensaje directo" }), "Mensaje directo");
});

test("generated idempotency keys satisfy the backend header contract", () => {
  const seen = new Set<string>();
  for (let index = 0; index < 50; index += 1) {
    const key = newIdempotencyKey();
    assert.ok(key.length >= 8 && key.length <= 128, `unexpected key length: ${key.length}`);
    assert.match(key, IDEMPOTENCY_KEY_PATTERN);
    assert.equal(seen.has(key), false, "idempotency keys must not repeat");
    seen.add(key);
  }
});

test("credential timestamps never invent a date", () => {
  assert.equal(formatCredentialTimestamp(null), "—");
  assert.equal(formatCredentialTimestamp(undefined), "—");
  assert.equal(formatCredentialTimestamp(Number.NaN), "—");
  assert.equal(formatCredentialTimestamp(Number.POSITIVE_INFINITY), "—");
  assert.notEqual(formatCredentialTimestamp(0), "—");
});

test("provider labels fall back to the validated identifier", () => {
  const providers = [{ id: "openai", displayName: "Open AI" }];
  assert.equal(providerName(providers, "openai"), "Open AI");
  assert.equal(providerName(providers, "unknown-provider"), "unknown-provider");
  assert.equal(providerName([], "solo-id"), "solo-id");
});
