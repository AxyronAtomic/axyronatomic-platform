import test from "node:test";
import assert from "node:assert/strict";
import { normalizeRuntimeUrl } from "./runtime-url.ts";

test("accepts HTTPS runtime URLs and removes a trailing slash", () => {
  assert.equal(normalizeRuntimeUrl("https://gpu.example.com/"), "https://gpu.example.com");
});

test("allows HTTP only for loopback development", () => {
  assert.equal(normalizeRuntimeUrl("http://127.0.0.1:8090"), "http://127.0.0.1:8090");
  assert.equal(normalizeRuntimeUrl("http://localhost:8090/"), "http://localhost:8090");
});

test("rejects non-loopback HTTP", () => {
  assert.throws(() => normalizeRuntimeUrl("http://runtime.internal"), /requires_https/);
});

test("rejects credentials, query strings and fragments", () => {
  for (const value of [
    "https://user:pass@gpu.example.com",
    "https://gpu.example.com?token=secret",
    "https://gpu.example.com#fragment",
  ]) assert.throws(() => normalizeRuntimeUrl(value));
});

test("rejects malformed URLs", () => {
  assert.throws(() => normalizeRuntimeUrl("not a URL"), /url_invalid/);
});
