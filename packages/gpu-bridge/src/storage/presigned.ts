import { createHmac, createHash } from "node:crypto";
import type { S3CompatibleConfig } from "./s3-compatible.ts";

const encode = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const hmac = (key: Buffer | string, value: string) => createHmac("sha256", key).update(value).digest();

/**
 * Create a short-lived, single-method S3 URL. The signature grants access only
 * to the supplied object key and HTTP method; credentials never enter the URL.
 */
export function createS3PresignedUrl(
  config: S3CompatibleConfig,
  input: { key: string; method: "GET" | "PUT"; expiresSeconds?: number; now?: Date },
): string {
  if (!config.endpoint || !config.bucket || !config.accessKeyId || !config.secretAccessKey) {
    throw new Error("s3_credentials_required");
  }
  if (!input.key || input.key.startsWith("/") || input.key.includes("\\") ||
      /[\x00-\x1f\x7f]/.test(input.key) ||
      input.key.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("invalid_object_key");
  }
  const expires = input.expiresSeconds ?? 300;
  if (!Number.isInteger(expires) || expires < 1 || expires > 604800) {
    throw new Error("s3_presign_expiry_invalid");
  }
  const endpoint = new URL(config.endpoint);
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error("s3_endpoint_must_not_contain_credentials_query_or_fragment");
  }
  if (endpoint.protocol !== "https:" && endpoint.hostname !== "localhost" && endpoint.hostname !== "127.0.0.1") {
    throw new Error("s3_https_required");
  }
  const bucket = config.bucket;
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes("..")) {
    throw new Error("s3_bucket_name_invalid");
  }
  const region = config.region || "us-east-1";
  if (!/^[a-z0-9-]{1,64}$/.test(region)) throw new Error("s3_region_invalid");
  const prefix = (config.prefix || "").replace(/^\/+|\/+$/g, "");
  if (prefix && (prefix.includes("\\") || /[\x00-\x1f\x7f]/.test(prefix) ||
      prefix.split("/").some(part => !part || part === "." || part === ".."))) {
    throw new Error("s3_prefix_invalid");
  }
  if (/[\r\n]/.test(config.accessKeyId) || /[\r\n]/.test(config.secretAccessKey) ||
      /[\r\n]/.test(config.sessionToken || "")) throw new Error("s3_credentials_invalid");

  const now = input.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const scope = `${date}/${region}/s3/aws4_request`;
  const virtualHost = config.forcePathStyle === false;
  if (virtualHost) endpoint.hostname = `${bucket}.${endpoint.hostname}`;
  const objectKey = [prefix, input.key].filter(Boolean).join("/");
  const path = [
    endpoint.pathname.replace(/\/$/, ""),
    virtualHost ? "" : `/${encode(bucket)}`,
    `/${objectKey.split("/").map(encode).join("/")}`,
  ].join("");
  endpoint.pathname = path || "/";
  const params: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${config.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": "host",
  };
  if (config.sessionToken) params["X-Amz-Security-Token"] = config.sessionToken;
  const canonicalQuery = Object.entries(params)
    .map(([k, v]) => [encode(k), encode(v)] as const)
    .sort(([ak, av], [bk, bv]) => ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0)
    .map(([k, v]) => `${k}=${v}`).join("&");
  const canonicalRequest = [
    input.method, endpoint.pathname, canonicalQuery, `host:${endpoint.host}\n`,
    "host", "UNSIGNED-PAYLOAD",
  ].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, hash(canonicalRequest)].join("\n");
  const kDate = hmac(`AWS4${config.secretAccessKey}`, date);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  endpoint.search = `${canonicalQuery}&X-Amz-Signature=${signature}`;
  return endpoint.toString();
}
