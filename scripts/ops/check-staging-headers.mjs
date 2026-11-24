#!/usr/bin/env node
/**
 * Read-only staging/preview probe for basic security/operability headers.
 * Usage: node scripts/ops/check-staging-headers.mjs https://staging.example.com
 * Do NOT run against unauthorized environments. No writes, no auth attempts, GET only.
 */
const base = process.argv[2];
if (!base) {
  console.error("Usage: node scripts/ops/check-staging-headers.mjs <https-base-url>");
  process.exit(2);
}
let origin;
try {
  origin = new URL(base);
  if (!["https:", "http:"].includes(origin.protocol)) throw new Error("bad protocol");
} catch {
  console.error("Invalid base URL");
  process.exit(2);
}

const checks = [];
function record(name, ok, detail) {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "WARN"} ${name}${detail ? ` - ${detail}` : ""}`);
}

async function probe(path) {
  const url = new URL(path, origin);
  const res = await fetch(url, {
    method: "GET",
    redirect: "manual",
    headers: { "x-request-id": "staging-probe-0001" },
    signal: AbortSignal.timeout(5000),
  });
  return { res, url: url.toString() };
}

(async () => {
  const targets = ["/api/health", "/api/system/live", "/api/system/ready", "/api/system/status"];
  for (const path of targets) {
    try {
      const { res, url } = await probe(path);
      record(`GET ${path} reachable`, res.status < 500, `${url} -> ${res.status}`);
      const rid = res.headers.get("x-request-id");
      record(`${path} x-request-id`, !!rid, rid || "missing");
      const xcto = res.headers.get("x-content-type-options");
      record(`${path} x-content-type-options`, (xcto || "").toLowerCase() === "nosniff", xcto || "missing");
      const xfo = res.headers.get("x-frame-options");
      record(`${path} x-frame-options`, !!xfo, xfo || "missing");
      const rp = res.headers.get("referrer-policy");
      record(`${path} referrer-policy`, !!rp, rp || "missing");
      const pp = res.headers.get("permissions-policy");
      record(`${path} permissions-policy`, !!pp, pp || "missing");
      const cc = (res.headers.get("cache-control") || "").toLowerCase();
      record(`${path} cache-control no-store`, cc.includes("no-store"), res.headers.get("cache-control") || "missing");
      const csp = (res.headers.get("content-security-policy") || "").toLowerCase();
      record(`${path} content-security-policy`, csp.includes("default-src 'none'"), res.headers.get("content-security-policy") || "missing");
      const xpcdp = (res.headers.get("x-permitted-cross-domain-policies") || "").toLowerCase();
      record(`${path} x-permitted-cross-domain-policies`, xpcdp === "none", res.headers.get("x-permitted-cross-domain-policies") || "missing");
      // Body shape sanity for health endpoints
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("json")) {
        const body = await res.clone().json().catch(() => null);
        record(`${path} json body`, body && typeof body === "object", body ? "ok" : "invalid");
      }
    } catch (e) {
      record(`GET ${path} reachable`, false, String(e));
    }
  }
  const failed = checks.filter(c => !c.ok).length;
  console.log(`\nSummary: ${checks.length - failed}/${checks.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
