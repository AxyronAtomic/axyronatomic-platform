export function isProductionEnvironment(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const appEnv = String(env.APP_ENV ?? "").trim().toLowerCase();
  const nodeEnv = String(env.NODE_ENV ?? "").trim().toLowerCase();
  return appEnv === "production" || nodeEnv === "production";
}

export function isTestEnvironment(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const appEnv = String(env.APP_ENV ?? "").trim().toLowerCase();
  const nodeEnv = String(env.NODE_ENV ?? "").trim().toLowerCase();
  return appEnv === "test" || nodeEnv === "test";
}

export function isTruthyFlag(value: string | undefined): boolean {
  return /^(1|true|yes)$/i.test(String(value ?? "").trim());
}
