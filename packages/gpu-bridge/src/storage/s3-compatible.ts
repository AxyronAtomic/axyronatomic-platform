import { createHash, createHmac } from "node:crypto";
import type { ObjectStorageProvider, PartUpload } from "./contracts.ts";
import type { ObjectPut } from "./objects.ts";

export interface S3CompatibleConfig {
  endpoint: string;
  bucket: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  forcePathStyle?: boolean;
  prefix?: string;
  requestTimeoutMs?: number;
}

type S3Request = {
  method: string;
  key?: string;
  query?: Record<string, string>;
  body?: Uint8Array | string;
  contentType?: string;
  extraHeaders?: Record<string, string>;
};

const sha256 = (value: Uint8Array | string) =>
  createHash("sha256").update(value).digest("hex");
const hmac = (key: Buffer | string, value: string, encoding?: "hex" | "base64") => {
  const digest = createHmac("sha256", key).update(value);
  return encoding ? digest.digest(encoding) : digest.digest();
};
const encode = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const encodePath = (value: string) => value.split("/").map(encode).join("/");
const xmlEscape = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const xmlUnescape = (value: string) =>
  value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, code: string) => {
    if (code[0] === "#") {
      const hex = code[1]?.toLowerCase() === "x";
      const point = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isInteger(point) && point >= 0 && point <= 0x10ffff
        ? String.fromCodePoint(point)
        : entity;
    }
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[code.toLowerCase()] ?? entity;
  });
const xmlValue = (xml: string, tag: string) => {
  const value = new RegExp("<" + tag + ">([\\s\\S]*?)</" + tag + ">").exec(xml)?.[1];
  return value === undefined ? null : xmlUnescape(value.trim());
};

/**
 * S3-compatible ObjectStorageProvider using AWS Signature Version 4.
 * Credentials are injected at runtime; this class never reads .env or logs secrets.
 * Defaults to path-style addressing for MinIO and other S3-compatible endpoints.
 */
export class S3CompatibleObjectStorage implements ObjectStorageProvider {
  private readonly endpoint: URL;
  private readonly region: string;
  private readonly prefix: string;
  private readonly timeoutMs: number;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;

  constructor(private readonly cfg: S3CompatibleConfig) {
    if (!cfg.endpoint || !cfg.bucket) throw new Error("s3_endpoint_and_bucket_required");
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(cfg.bucket) || cfg.bucket.includes("..")) {
      throw new Error("s3_bucket_name_invalid");
    }
    if (!cfg.accessKeyId || !cfg.secretAccessKey) throw new Error("s3_credentials_required");
    this.endpoint = new URL(cfg.endpoint);
    if (this.endpoint.username || this.endpoint.password || this.endpoint.search || this.endpoint.hash) {
      throw new Error("s3_endpoint_must_not_contain_credentials_query_or_fragment");
    }
    if (this.endpoint.protocol !== "https:" && this.endpoint.hostname !== "localhost" && this.endpoint.hostname !== "127.0.0.1") {
      throw new Error("s3_https_required");
    }
    this.region = cfg.region || "us-east-1";
    if (!/^[a-z0-9-]{1,64}$/.test(this.region)) throw new Error("s3_region_invalid");
    if (/[\r\n]/.test(cfg.accessKeyId) || /[\r\n]/.test(cfg.secretAccessKey) || /[\r\n]/.test(cfg.sessionToken || "")) {
      throw new Error("s3_credentials_invalid");
    }
    this.prefix = (cfg.prefix || "").replace(/^\/+|\/+$/g, "");
    if (this.prefix && (this.prefix.includes("\\") || /[\x00-\x1f\x7f]/.test(this.prefix) || this.prefix.split("/").some(part => part === "." || part === ".." || part === ""))) {
      throw new Error("s3_prefix_invalid");
    }
    this.timeoutMs = cfg.requestTimeoutMs ?? 30_000;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs < 100 || this.timeoutMs > 300_000) {
      throw new Error("s3_request_timeout_invalid");
    }
    this.accessKeyId = cfg.accessKeyId;
    this.secretAccessKey = cfg.secretAccessKey;
  }

  private objectKey(key: string) {
    if (
      !key ||
      key.startsWith("/") ||
      key.includes("\0") ||
      key.includes("\\") ||
      /[\x00-\x1f\x7f]/.test(key) ||
      key.split("/").some(part => part === "." || part === ".." || part === "")
    ) {
      throw new Error("invalid_object_key");
    }
    return [this.prefix, key].filter(Boolean).join("/");
  }

  private async request(input: S3Request): Promise<{ response: Response; bytes: Uint8Array }> {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const date = amzDate.slice(0, 8);
    const payload = input.body ?? new Uint8Array();
    const payloadHash = sha256(payload);
    const url = new URL(this.endpoint.toString());
    const basePath = url.pathname.replace(/\/$/, "");
    const virtualHost = this.cfg.forcePathStyle === false;
    if (virtualHost) url.hostname = `${this.cfg.bucket}.${url.hostname}`;
    const bucketPath = virtualHost ? "" : `/${encode(this.cfg.bucket)}`;
    const keyPath = input.key ? `/${encodePath(input.key)}` : "";
    url.pathname = `${basePath}${bucketPath}${keyPath}` || "/";
    const query = { ...(input.query || {}) };
    url.search = Object.entries(query)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${encode(k)}=${encode(v)}`)
      .join("&");

    const headers: Record<string, string> = {
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      ...(input.contentType ? { "content-type": input.contentType } : {}),
      ...(this.cfg.sessionToken ? { "x-amz-security-token": this.cfg.sessionToken } : {}),
    };
    for (const [name, value] of Object.entries(input.extraHeaders || {})) {
      headers[name.toLowerCase()] = value.trim();
    }
    const signedNames = [...Object.keys(headers), "host"].sort();
    const canonicalHeaders = signedNames.map(name => `${name}:${(name === "host" ? url.host : headers[name]).replace(/\s+/g, " ").trim()}\n`).join("");
    const canonicalQuery = url.search.length > 1
      ? url.search.slice(1).split("&").sort().join("&")
      : "";
    const canonicalRequest = [
      input.method.toUpperCase(),
      url.pathname.split("/").map((part, i) => i === 0 ? "" : encode(decodeURIComponent(part))).join("/"),
      canonicalQuery,
      canonicalHeaders,
      signedNames.join(";"),
      payloadHash,
    ].join("\n");
    const scope = `${date}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      scope,
      sha256(canonicalRequest),
    ].join("\n");
    const kDate = hmac(`AWS4${this.secretAccessKey}`, date);
    const kRegion = hmac(kDate, this.region);
    const kService = hmac(kRegion, "s3");
    const kSigning = hmac(kService, "aws4_request");
    const signature = hmac(kSigning, stringToSign, "hex") as string;
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${scope}, SignedHeaders=${signedNames.join(";")}, Signature=${signature}`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(url, {
        method: input.method,
        headers,
        body: payload.length ? Buffer.from(payload) : undefined,
        signal: controller.signal,
        redirect: "error",
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!response.ok) {
        const detail = new TextDecoder().decode(bytes).slice(0, 1200);
        throw new Error(`s3_request_failed:${response.status}:${detail || response.statusText}`);
      }
      return { response, bytes };
    } finally {
      clearTimeout(timeout);
    }
  }

  async put(input: ObjectPut) {
    const digest = sha256(input.bytes);
    if (input.sha256 && input.sha256 !== digest) throw new Error("object_sha_mismatch");
    const meta = { ...(input.meta || {}), sha256: digest };
    const extraHeaders: Record<string, string> = {};
    for (const [name, value] of Object.entries(meta)) {
      if (!/^[a-z0-9-]+$/i.test(name) || /[\r\n]/.test(value)) throw new Error("invalid_object_metadata");
      extraHeaders[`x-amz-meta-${name.toLowerCase()}`] = value;
    }
    await this.request({
      method: "PUT",
      key: this.objectKey(input.key),
      body: input.bytes,
      contentType: input.contentType || "application/octet-stream",
      extraHeaders,
    });
    return { key: input.key, sha256: digest, bytes: input.bytes.byteLength };
  }

  async get(key: string) {
    try {
      const result = await this.request({ method: "GET", key: this.objectKey(key) });
      return result.bytes;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("s3_request_failed:404:")) return null;
      throw error;
    }
  }

  async head(key: string) {
    try {
      const { response } = await this.request({ method: "HEAD", key: this.objectKey(key) });
      const metadata: Record<string, string> = {};
      response.headers.forEach((value, name) => metadata[name.toLowerCase()] = value);
      return {
        key,
        sha256: metadata["x-amz-meta-sha256"],
        bytes: Number(metadata["content-length"] || 0),
      };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("s3_request_failed:404:")) return null;
      throw error;
    }
  }

  async initMultipart(key: string, meta: Record<string, string> = {}) {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(meta)) {
      if (!/^[a-z0-9-]+$/i.test(name) || /[\r\n]/.test(value)) throw new Error("invalid_object_metadata");
      headers[`x-amz-meta-${name.toLowerCase()}`] = value;
    }
    const { bytes } = await this.request({
      method: "POST",
      key: this.objectKey(key),
      query: { uploads: "" },
      extraHeaders: { ...headers, "x-amz-checksum-algorithm": "SHA256" },
    });
    const uploadId = xmlValue(new TextDecoder().decode(bytes), "UploadId");
    if (!uploadId) throw new Error("s3_multipart_upload_id_missing");
    return { uploadId, key };
  }

  async abortMultipart(input: { uploadId: string; key: string }) {
    await this.request({
      method: "DELETE",
      key: this.objectKey(input.key),
      query: { uploadId: input.uploadId },
    });
  }

  async putPart(input: { uploadId: string; key: string; part: PartUpload }) {
    if (!Number.isInteger(input.part.partNumber) || input.part.partNumber < 1 || input.part.partNumber > 10000) {
      throw new Error("invalid_multipart_part_number");
    }
    const digest = sha256(input.part.bytes);
    if (digest !== input.part.sha256) throw new Error("part_sha_mismatch");
    await this.request({
      method: "PUT",
      key: this.objectKey(input.key),
      query: { partNumber: String(input.part.partNumber), uploadId: input.uploadId },
      body: input.part.bytes,
      extraHeaders: { "x-amz-checksum-sha256": Buffer.from(digest, "hex").toString("base64") },
    });
    return { partNumber: input.part.partNumber, sha256: digest, bytes: input.part.bytes.byteLength };
  }

  async completeMultipart(input: {
    uploadId: string;
    key: string;
    parts: Array<{ partNumber: number; sha256: string }>;
  }) {
    const ordered = [...input.parts].sort((a, b) => a.partNumber - b.partNumber);
    if (!ordered.length || new Set(ordered.map(p => p.partNumber)).size !== ordered.length) {
      throw new Error("invalid_multipart_parts");
    }
    const remoteParts: Array<{ partNumber: number; etag: string | null; checksum: string | null }> = [];
    let partNumberMarker: string | undefined;
    const seenMarkers = new Set<string>();
    for (;;) {
      const listed = await this.request({
        method: "GET",
        key: this.objectKey(input.key),
        query: { uploadId: input.uploadId, ...(partNumberMarker ? { "part-number-marker": partNumberMarker } : {}) },
      });
      const xml = new TextDecoder().decode(listed.bytes);
      const pageParts = [...xml.matchAll(/<Part>([\s\S]*?)<\/Part>/g)].map(match => {
        const rawPartNumber = xmlValue(match[1], "PartNumber");
        const partNumber = rawPartNumber && /^\d+$/.test(rawPartNumber) ? Number(rawPartNumber) : NaN;
        if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000) {
          throw new Error("s3_multipart_remote_part_number_invalid");
        }
        return {
          partNumber,
          etag: xmlValue(match[1], "ETag"),
          checksum: xmlValue(match[1], "ChecksumSHA256"),
        };
      });
      remoteParts.push(...pageParts);
      if (xmlValue(xml, "IsTruncated") !== "true") break;
      const nextMarker = xmlValue(xml, "NextPartNumberMarker");
      if (!nextMarker || !/^\d+$/.test(nextMarker) || seenMarkers.has(nextMarker)) {
        throw new Error("s3_multipart_listing_pagination_invalid");
      }
      seenMarkers.add(nextMarker);
      partNumberMarker = nextMarker;
    }
    if (remoteParts.length !== ordered.length ||
        new Set(remoteParts.map(part => part.partNumber)).size !== remoteParts.length) {
      throw new Error("s3_multipart_remote_parts_mismatch");
    }
    const completeParts = ordered.map(part => {
      const remote = remoteParts.find(candidate => candidate.partNumber === part.partNumber);
      if (!remote?.etag) throw new Error(`s3_multipart_part_missing:${part.partNumber}`);
      if (!remote.checksum) throw new Error(`s3_multipart_part_checksum_missing:${part.partNumber}`);
      if (Buffer.from(remote.checksum, "base64").toString("hex") !== part.sha256) {
        throw new Error(`s3_multipart_part_checksum_mismatch:${part.partNumber}`);
      }
      return { partNumber: part.partNumber, etag: remote.etag };
    });
    const body = `<CompleteMultipartUpload>${completeParts.map(part =>
      `<Part><PartNumber>${part.partNumber}</PartNumber><ETag>${xmlEscape(part.etag)}</ETag></Part>`
    ).join("")}</CompleteMultipartUpload>`;
    const completion = await this.request({
      method: "POST",
      key: this.objectKey(input.key),
      query: { uploadId: input.uploadId },
      body,
      contentType: "application/xml",
    });
    // S3 may report a multipart completion failure in an XML Error body
    // while still returning HTTP 200. Never treat that response as success.
    const completionXml = new TextDecoder().decode(completion.bytes);
    if (/<Error(?:\s|>)/.test(completionXml)) {
      const code = xmlValue(completionXml, "Code") || "unknown";
      throw new Error(`s3_multipart_completion_error:${code}`);
    }
    const head = await this.head(input.key);
    if (!head) throw new Error("s3_completed_object_missing");
    let bytes = head.bytes ?? 0;
    // Never trust provider metadata as the integrity source of truth. Multipart
    // completion can succeed while stale/corrupt user metadata is exposed by
    // an S3-compatible implementation. Always hash the committed bytes.
    const objectBytes = await this.get(input.key);
    if (!objectBytes) throw new Error("s3_completed_object_unreadable");
    if (bytes && bytes !== objectBytes.byteLength) throw new Error("s3_completed_object_size_mismatch");
    bytes = objectBytes.byteLength;
    const digest = sha256(objectBytes);
    if (head.sha256 && head.sha256 !== digest) throw new Error("s3_completed_object_metadata_hash_mismatch");
    const manifestKey = `${input.key}.manifest.json`;
    const manifest = {
      key: input.key,
      sha256: digest,
      bytes,
      parts: ordered,
      completedAt: new Date().toISOString(),
    };
    await this.put({
      key: manifestKey,
      bytes: new TextEncoder().encode(JSON.stringify(manifest)),
      contentType: "application/json",
    });
    return { key: input.key, sha256: digest, bytes, manifestKey };
  }

  async getManifest(manifestKey: string) {
    const bytes = await this.get(manifestKey);
    if (!bytes) return null;
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
      throw new Error("s3_manifest_invalid_json");
    }
  }
}

