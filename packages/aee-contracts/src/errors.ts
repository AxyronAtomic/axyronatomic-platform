/**
 * Stable, driver-neutral persistence errors exposed by AEE repository ports.
 * Adapters must not leak SQL messages, connection strings, or credentials.
 */
export type AeePersistenceErrorCode =
  | "not_found"
  | "conflict"
  | "validation"
  | "unavailable"
  | "transaction_failed";

export interface AeePersistenceErrorDetails {
  code: AeePersistenceErrorCode;
  operation: string;
  entity?: string;
}

/**
 * Error shape shared by adapters and application services.
 * The original cause is retained for internal diagnostics only.
 */
export class AeePersistenceError extends Error {
  readonly code: AeePersistenceErrorCode;
  readonly operation: string;
  readonly entity?: string;

  constructor(
    details: AeePersistenceErrorDetails,
    options?: { cause?: unknown },
  ) {
    super(`AEE persistence operation failed: ${details.code}`, options);
    this.name = "AeePersistenceError";
    this.code = details.code;
    this.operation = details.operation;
    this.entity = details.entity;
  }
}
