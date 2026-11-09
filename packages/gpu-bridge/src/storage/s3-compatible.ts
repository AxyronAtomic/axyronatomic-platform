import type { ObjectStorageProvider, PartUpload } from "./contracts.ts";
/** S3-compatible adapter skeleton (NO credentials, NO real calls). Real SDK/API integration requires authorized config. */
export interface S3CompatibleConfig { endpoint: string; bucket: string; region?: string; credentialsRef?: string }
export class S3CompatibleObjectStorage implements ObjectStorageProvider {
  constructor(private cfg: S3CompatibleConfig) {}
  private notConfigured(): never { throw new Error("s3_compatible_not_configured_no_credentials"); }
  async put(): Promise<any> { this.notConfigured(); }
  async get(): Promise<any> { this.notConfigured(); }
  async head(): Promise<any> { this.notConfigured(); }
  async initMultipart(): Promise<any> { this.notConfigured(); }
  async putPart(_input: { uploadId: string; key: string; part: PartUpload }): Promise<any> { this.notConfigured(); }
  async completeMultipart(): Promise<any> { this.notConfigured(); }
  async getManifest(): Promise<any> { this.notConfigured(); }
}
