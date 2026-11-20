import test from "node:test";
import assert from "node:assert/strict";
import { ownPropertyDescriptors } from "./own-descriptors.ts";

test("own descriptors never invoke accessors", () => {
  let calls = 0;
  const value = {};
  Object.defineProperty(value, "danger", {
    enumerable: true,
    configurable: true,
    get: () => { calls += 1; return "executed"; },
  });
  const descriptors = ownPropertyDescriptors(value);
  assert.equal(calls, 0);
  assert.equal(typeof descriptors.danger?.get, "function");
  assert.equal("value" in descriptors.danger!, false);
});

test("own descriptors skip symbol keys and keep __proto__ as plain data", () => {
  const value = { safe: 1 };
  Object.defineProperty(value, Symbol("hidden"), { enumerable: true, value: 2 });
  Object.defineProperty(value, "__proto__", {
    enumerable: true, configurable: true, writable: true, value: "data",
  });
  const descriptors = ownPropertyDescriptors(value);
  assert.deepEqual(Object.keys(descriptors), ["safe", "__proto__"]);
  assert.equal(Object.getPrototypeOf(descriptors), null);
  assert.equal(descriptors.__proto__?.value, "data");
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
});
