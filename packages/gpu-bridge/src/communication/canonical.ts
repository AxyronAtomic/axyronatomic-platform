export class CanonicalizationError extends Error { constructor(m: string){ super(m); this.name = "CanonicalizationError"; } }

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

/** Deterministic JSON canonicalization. Rejects non-representable/invalid values (undefined, functions, symbols, bigint, non-finite numbers, non-plain objects, cycles). */
export function canonicalize(value: unknown, seen = new WeakSet<object>()): string {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "string" || t === "boolean") return JSON.stringify(value);
  if (t === "number") {
    if (!Number.isFinite(value as number)) throw new CanonicalizationError("non_finite_number");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (t === "undefined") throw new CanonicalizationError("undefined_not_json_representable");
  if (t === "bigint" || t === "function" || t === "symbol") throw new CanonicalizationError(`${t}_not_json_representable`);
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new CanonicalizationError("cycle_not_allowed");
    seen.add(value);
    const out = `[${value.map(v => canonicalize(v, seen)).join(",")}]`;
    seen.delete(value);
    return out;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) throw new CanonicalizationError("cycle_not_allowed");
    seen.add(value);
    const keys = Object.keys(value).sort();
    const out = `{${keys.map(k => `${JSON.stringify(k)}:${canonicalize(value[k], seen)}`).join(",")}}`;
    seen.delete(value);
    return out;
  }
  // Date, Map, Set, class instances etc. are not plain JSON objects for protocol payload identity.
  throw new CanonicalizationError("non_plain_object_not_json_representable");
}
