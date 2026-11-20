/**
 * Stable, driver-neutral persistence error shape shared by adapters and
 * application services. Implementations must not expose SQL messages,
 * connection strings, or credentials.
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
 * Structural error contract. Adapters create their own Error instances that
 * satisfy this shape; the contracts package contains no runtime error class.
 * Preserve the original cause internally for diagnostics only.
 */
export interface AeePersistenceErrorShape extends Error {
  readonly code: AeePersistenceErrorCode;
  readonly operation: string;
  readonly entity?: string;
}
