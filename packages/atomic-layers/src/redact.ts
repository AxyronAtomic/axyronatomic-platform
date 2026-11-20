import { createHash } from "node:crypto";

const SENSITIVE = ["password", "secret", "token", "api_key", "apikey", "authorization", "private_key"];

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = SENSITIVE.some(part => key.toLowerCase().includes(part)) ? "[REDACTED]" : redact(item);
    }
    return output;
  }
  if (typeof value === "string" && value.length > 512) {
    return `${value.slice(0, 64)}...[sha256:${createHash("sha256").update(value).digest("hex")}]`;
  }
  return value;
}

export function payloadDigest(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(redact(payload))).digest("hex");
}
