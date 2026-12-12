/**
 * Shared helpers for the BYOK credential screen.
 *
 * Kept free of React so the behaviour can be unit-tested: stable error copy,
 * idempotency keys that satisfy the backend contract and honest formatting of
 * optional timestamps.
 */

export type ByokProvider = {
  id: string;
  displayName: string;
  integrationState?: string;
  supportedAccessModes?: string[];
};

export type ByokCredential = {
  id: string;
  providerId: string;
  label: string;
  status: "active" | "revoked";
  keyVersion?: string;
  fingerprint?: string | null;
  accountLabel?: string | null;
  lastValidatedAt?: number | null;
  createdAt?: number;
  updatedAt?: number;
  revokedAt?: number | null;
};

export type ByokErrorState = { code?: string; message?: string; requestId?: string };

/** Same pattern enforced by apps/api/src/routes/model-engine-credentials.ts. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

export const BYOK_ERROR_MESSAGES: Record<string, string> = {
  model_engine_disabled: "El motor de modelos está desactivado en este entorno.",
  byok_disabled: "BYOK está desactivado en este entorno.",
  provider_not_supported: "El proveedor seleccionado no está autorizado por el operador.",
  invalid_credential_provider_id: "El proveedor no es válido.",
  invalid_credential_label: "La etiqueta debe tener entre 1 y 80 caracteres.",
  invalid_credential_secret: "La clave debe tener entre 1 y 8192 caracteres.",
  invalid_credential_payload: "La solicitud de credencial no es válida.",
  invalid_credential_status: "El estado solicitado no es válido.",
  invalid_idempotency_key: "La solicitud no se pudo identificar. Recarga e inténtalo de nuevo.",
  credential_already_exists_for_provider: "Ya existe una credencial activa para ese proveedor.",
  idempotency_key_reused_with_different_request: "La solicitud entró en conflicto con otra anterior. Recarga e inténtalo de nuevo.",
  credential_revoked_replay: "Esa credencial ya fue revocada.",
  credential_not_available: "La credencial no está disponible en tu cuenta.",
  credential_validation_unavailable: "La validación con el proveedor todavía no está disponible.",
  credential_store_unavailable: "El almacén de credenciales no está disponible.",
  model_engine_credentials_key_not_configured: "El cifrado de credenciales no está configurado en el servidor.",
  model_engine_credentials_key_invalid: "La clave de cifrado del servidor no es válida.",
  credential_database_unavailable: "La base de datos de credenciales no está disponible.",
  rate_limited: "Demasiados intentos en poco tiempo. Espera unos minutos y vuelve a intentarlo.",
  network_error: "No se pudo contactar con el servidor. Comprueba tu conexión.",
};

/**
 * User-facing copy for a BYOK failure. Known codes map to stable Spanish text;
 * unknown codes keep the code only as a last-resort diagnostic and append the
 * request id when the API returned one.
 */
export function byokErrorMessage(state: ByokErrorState | null | undefined): string {
  if (!state) return "";
  if (state.message) return state.message;
  const code = state.code;
  const base = code
    ? (BYOK_ERROR_MESSAGES[code] || `La operación falló (${code}).`)
    : "La operación no pudo completarse. Inténtalo de nuevo.";
  return state.requestId ? `${base} Referencia: ${state.requestId}.` : base;
}

/** Cryptographically strong key when available; deterministic fallback shape otherwise. */
export function newIdempotencyKey(): string {
  const cryptoApi = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  return `byok-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function formatCredentialTimestamp(value?: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("es-ES");
}

export function providerName(providers: ByokProvider[], providerId: string): string {
  return providers.find((provider) => provider.id === providerId)?.displayName || providerId;
}
