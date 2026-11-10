/** Provider-neutral secret access boundary for portable deployments. */
export interface SecretValue { value: string; version?: string }
export interface SecretProvider { get(name: string): Promise<SecretValue | undefined> }

/** Environment variables are intended for local development and CI. */
export class EnvironmentSecretProvider implements SecretProvider {
  constructor(private readonly env: Record<string, string | undefined> = process.env) {}
  async get(name: string): Promise<SecretValue | undefined> {
    const value = this.env[name];
    return value ? { value, version: "environment" } : undefined;
  }
}

/** Inject a cloud secret-manager adapter without coupling the API to a vendor SDK. */
export class SecretManager {
  constructor(private readonly provider: SecretProvider) {}
  async require(name: string): Promise<SecretValue> {
    this.assertName(name);
    const result = await this.provider.get(name);
    if (!result?.value) throw new Error(`required_secret_missing:${name}`);
    return result;
  }
  async optional(name: string): Promise<SecretValue | undefined> {
    this.assertName(name);
    const result = await this.provider.get(name);
    return result?.value ? result : undefined;
  }
  private assertName(name: string) {
    if (!/^[A-Z][A-Z0-9_]{1,127}$/.test(name)) throw new Error("invalid_secret_name");
  }
}

/** Redact exact configured secret values before emitting log messages. */
export function redactSecrets(input: string, values: readonly string[]): string {
  return values.reduce((output, secret) => secret ? output.split(secret).join("[REDACTED]") : output, input);
}
