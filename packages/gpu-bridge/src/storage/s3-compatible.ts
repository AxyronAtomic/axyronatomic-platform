import type { ObjectStorageProvider, PartUpload } from "./contracts.ts";
/**
 * S3-compatible adapter skeleton — CONTRACT/PLACEHOLDER ONLY.
 * Status: NOT implemented integration, NO credentials, NO real calls, NOT validated against any provider.
 * Do not present as a working S3 integration. Real implementation requires authorized config,
 * provider-specific signing/SDK, least-privilege credentials/URLs, and integration tests.
 */
export interface S3CompatibleConfig { endpoint: string; bucket: string; region?: string; credentialsRef?: string; prefix?: string }
export class S3CompatibleObjectStorage implements ObjectStorageProvider {
  constructor(private cfg: S3CompatibleConfig) { void cfg; }
  private notConfigured(method: string): never { throw new Error(`s3_compatible_not_configured:${method}:no_credentials_no_real_calls`); }
  async put(): Promise<any> { this.notConfigured("put"); }
  async get(): Promise<any> { this.notConfigured("get"); }
  async head(): Promise<any> { this.notConfigured("head"); }
  async initMultipart(): Promise<any> { this.notConfigured("initMultipart"); }
  async putPart(_input: { uploadId: string; key: string; part: PartUpload }): Promise<any> { this.notConfigured("putPart"); }
  async completeMultipart(): Promise<any> { this.notConfigured("completeMultipart"); }
  async getManifest(): Promise<any> { this.notConfigured("getManifest"); }
}
