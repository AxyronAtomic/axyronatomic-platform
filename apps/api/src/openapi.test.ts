import test from "node:test";
import assert from "node:assert/strict";

// Keep this contract test self-contained: it only reads the served OpenAPI
// document and does not depend on auth, database or feature-flag state.
process.env.APP_ENV = "test";
process.env.EXPOSE_DEV_AUTH_TOKENS = "true";

const { app } = await import("./app.ts");

const MODEL_ENGINE_PATHS = [
  "/api/model-engine/providers",
  "/api/model-engine/credentials",
  "/api/model-engine/credentials/{id}/validate",
  "/api/model-engine/credentials/{id}/rotate",
  "/api/model-engine/credentials/{id}/revoke",
] as const;

const FORBIDDEN_CREDENTIAL_FIELDS = ["secret", "ciphertext", "nonce", "authTag"];

async function fetchOpenApi(): Promise<any> {
  const res = await app.request("/api/openapi.json");
  assert.equal(res.status, 200, "GET /api/openapi.json must return 200");
  return res.json();
}

test("openapi.json documents the five BYOK credential routes", async () => {
  const doc = await fetchOpenApi();
  assert.equal(doc.openapi, "3.1.0");
  for (const path of MODEL_ENGINE_PATHS) {
    const item = doc.paths?.[path];
    assert.ok(item, `missing documented path: ${path}`);
    const operations = Object.values(item) as any[];
    assert.ok(operations.length > 0, `path has no operations: ${path}`);
    for (const operation of operations) {
      assert.deepEqual(
        operation.security,
        [{ bearerAuth: [] }],
        `${path} operations must require bearer auth`,
      );
    }
  }
});

test("credential metadata schema never exposes secret material", async () => {
  const doc = await fetchOpenApi();
  const schema = doc.components?.schemas?.ModelEngineCredentialMetadata;
  assert.ok(schema, "ModelEngineCredentialMetadata schema is missing");
  const properties = Object.keys(schema.properties ?? {});
  for (const forbidden of FORBIDDEN_CREDENTIAL_FIELDS) {
    assert.ok(!properties.includes(forbidden), `credential schema must not expose '${forbidden}'`);
  }
  assert.equal(schema.additionalProperties, false, "credential schema must reject unknown fields");

  // The list and write responses are references, so the safe schema is what
  // clients actually receive. Verify the references resolve to that schema.
  const credentialList = doc.paths["/api/model-engine/credentials"].get;
  const items = credentialList.responses["200"].content["application/json"].schema.properties.credentials.items;
  assert.equal(items.$ref, "#/components/schemas/ModelEngineCredentialMetadata");
});
