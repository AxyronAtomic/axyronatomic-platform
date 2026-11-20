import { createHash } from "node:crypto";

function normalize(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonical_json_non_finite_number");
    return value;
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => normalize(item, seen));
  if (typeof value === "object") {
    if (seen.has(value)) throw new Error("canonical_json_cycle");
    seen.add(value);
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const child = (value as Record<string, unknown>)[key];
      if (child !== undefined) result[key] = normalize(child, seen);
    }
    seen.delete(value);
    return result;
  }
  throw new Error("canonical_json_unsupported_value");
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalize(value, new WeakSet<object>()));
}

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function hashCanonical(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

export function isHex64(value: string): boolean {
  return /^[a-f0-9]{64}$/i.test(value);
}

export function isCommitSha(value: string): boolean {
  return /^[a-f0-9]{40}$|^[a-f0-9]{64}$/i.test(value);
}

export function requiredString(value: unknown, field: string, min = 1, max = 500): string {
  if (typeof value !== "string") throw new Error(`${field}_required`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) throw new Error(`${field}_invalid`);
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error(`${field}_contains_control_characters`);
  return trimmed;
}
