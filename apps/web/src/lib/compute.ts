// Contratos y utilidades del portal Compute de usuario.
// Solo describe lo que la API real expone:
//   GET  /api/compute/models
//   GET  /api/compute/jobs/quota
//   POST /api/compute/jobs
//   GET  /api/compute/jobs/:id
// No hay listado, cancelación ni resultado separado todavía.

export const COMPUTE_MAX_PROMPT_LENGTH = 8000;

export type ComputeQuotaWindow = {
  kind: "daily" | "monthly";
  startMs: number;
  endMs: number;
  limit: number | null;
  used: number;
  reserved: number;
  remaining: number | null;
};

export type ComputeQuota = {
  enabled: boolean;
  policyConfigured: boolean;
  exhausted: boolean;
  exhaustedWindow: "daily" | "monthly" | null;
  daily: ComputeQuotaWindow | null;
  monthly: ComputeQuotaWindow | null;
};

export type ComputeModel = {
  id: string;
  name: string;
  version: string;
  license: string;
  licenseUrl?: string | null;
  licenseVerified?: boolean;
  artifactSha256?: string | null;
  sizeBytes?: number | null;
  contextLength?: number | null;
  minVramMb?: number | null;
  runtime?: string | null;
  capabilities?: string[];
  status?: string;
  approvedAtMs?: number | null;
};

export type ComputeJob = {
  id: string;
  userId?: string;
  modelId?: string;
  modelName?: string | null;
  modelVersion?: string | null;
  modelRuntime?: string | null;
  modelMinVramMb?: number | null;
  status: string;
  priority?: number;
  requestBytes?: number;
  attempts?: number;
  maxAttempts?: number;
  errorCode?: string | null;
  errorMessage?: string | null;
  resultBytes?: number | null;
  createdAtMs?: number;
  updatedAtMs?: number;
  leasedAtMs?: number | null;
  startedAtMs?: number | null;
  completedAtMs?: number | null;
};

export type ComputeJobEvent = {
  id: string;
  jobId?: string;
  actorUserId?: string | null;
  nodeId?: string | null;
  eventType: string;
  reason?: string | null;
  metadata?: Record<string, unknown>;
  createdAtMs?: number;
};

export type ComputeMode = "free" | "byok" | "premium";

export type ComputeModeAvailability = {
  enabled: boolean;
  reason: string | null;
};

// Misma forma que valida el backend (ruta compute-jobs-user.ts).
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value.trim());
}

const ERROR_MESSAGES: Record<string, string> = {
  // Plan y cuota
  compute_free_plan_required: "Tu cuenta no tiene un plan de Compute asignado. Solicita acceso antes de enviar trabajos.",
  compute_plan_not_supported: "Los planes de pago todavía no pueden enviar trabajos desde este portal. Usa el plan gratuito mientras habilitamos el resto.",
  compute_free_quota_exceeded: "Has agotado tu cuota gratuita de trabajos. Espera a la siguiente ventana o revisa tu plan.",
  compute_free_quota_disabled: "La cuota gratuita está desactivada en este entorno.",
  compute_free_quota_policy_unavailable: "La política de cuota gratuita no está configurada. Contacta con soporte.",
  compute_quota_unavailable: "No se pudo reservar cuota para este trabajo. Inténtalo de nuevo en unos minutos.",
  compute_quota_status_unavailable: "No se pudo consultar tu cuota en este momento.",
  compute_plan_unavailable: "No se pudo verificar tu plan de Compute.",
  // Catálogo y modelo
  compute_job_model_not_found: "El modelo seleccionado no existe en el catálogo.",
  compute_job_model_not_approved: "El modelo seleccionado no está aprobado todavía para ejecución.",
  compute_job_model_runtime_unavailable: "El modelo seleccionado no tiene un runtime disponible.",
  runtime_unavailable: "El runtime del modelo no está disponible.",
  compute_model_registry_disabled: "El catálogo de modelos está desactivado en este entorno.",
  compute_model_catalog_unavailable: "No se pudo cargar el catálogo de modelos.",
  // Trabajos
  compute_job_conflict: "Ya existe un trabajo para esta solicitud con una clave de idempotencia distinta. Reintenta la operación.",
  compute_job_not_found: "No existe un trabajo con ese identificador en tu cuenta.",
  compute_job_unavailable: "El servicio de trabajos no está disponible en este momento.",
  compute_jobs_disabled: "La ejecución de trabajos Compute está desactivada en este entorno.",
  compute_user_jobs_disabled: "El envío de trabajos de usuario está desactivado en este entorno.",
  // Validación
  compute_job_invalid_request: "La solicitud no es válida. Revisa la instrucción e inténtalo de nuevo.",
  invalid_job_request: "La solicitud no incluye un objeto request válido.",
  invalid_job_model_id: "El identificador de modelo no es válido.",
  invalid_job_payload: "El cuerpo de la solicitud no es válido.",
  invalid_job_idempotency_key: "La clave de idempotencia no es válida.",
  invalid_job_id: "El identificador del trabajo no es un UUID válido.",
  // Transporte
  network_error: "No se pudo contactar con el servidor. Comprueba tu conexión.",
};

export function computeErrorMessage(code?: string | null, requestId?: string | null): string {
  if (!code) return "La operación no pudo completarse. Inténtalo de nuevo.";
  const known = ERROR_MESSAGES[code];
  if (known) return known;
  const base = `La operación falló (${code}).`;
  return requestId ? `${base} Referencia: ${requestId}.` : base;
}

export function formatQuotaValue(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? value.toLocaleString("es-ES") : "—";
}

function formatQuotaWindow(window: ComputeQuotaWindow | null | undefined): string | null {
  if (!window) return null;
  if (window.limit == null) return `${formatQuotaValue(window.used)} usados · sin límite configurado`;
  const remaining = window.remaining ?? Math.max(0, window.limit - window.used - window.reserved);
  return `${formatQuotaValue(window.used)} de ${formatQuotaValue(window.limit)} · ${formatQuotaValue(remaining)} restantes`;
}

/**
 * Texto neutro y honesto del estado de cuota.
 * Devuelve cadenas legibles, nunca ceros inventados: si el backend no expone la
 * política, lo dice explícitamente.
 */
export function formatQuota(quota: ComputeQuota | null | undefined): string {
  if (!quota) return "Cuota no disponible.";
  if (!quota.enabled) return "La cuota gratuita no está activa para esta cuenta.";
  if (!quota.policyConfigured) return "Política de cuota no configurada; no se aplican límites.";
  const parts: string[] = [];
  const daily = formatQuotaWindow(quota.daily);
  const monthly = formatQuotaWindow(quota.monthly);
  if (daily) parts.push(`Hoy: ${daily}`);
  if (monthly) parts.push(`Mes: ${monthly}`);
  if (quota.exhausted) {
    const windowLabel = quota.exhaustedWindow === "monthly" ? "mensual" : "diaria";
    parts.unshift(`Cuota ${windowLabel} agotada.`);
  }
  return parts.length ? `${parts.join(" · ")}.` : "Sin datos de cuota para esta cuenta.";
}

export function computeModeAvailability(
  quota: ComputeQuota | null | undefined,
): Record<ComputeMode, ComputeModeAvailability> {
  let freeReason: string | null = null;
  if (!quota) freeReason = "Cuota no disponible; no se puede confirmar el plan gratuito.";
  else if (!quota.enabled) freeReason = "La cuota gratuita no está activa para esta cuenta.";
  else if (!quota.policyConfigured) freeReason = "La política de cuota gratuita no está configurada.";
  else if (quota.exhausted) {
    freeReason = quota.exhaustedWindow === "monthly"
      ? "Cuota mensual agotada."
      : "Cuota diaria agotada.";
  }
  return {
    free: { enabled: freeReason === null, reason: freeReason },
    byok: { enabled: false, reason: "Bring your own key todavía no está disponible desde el portal." },
    premium: { enabled: false, reason: "Ejecución Premium todavía no está habilitada para cuentas de usuario." },
  };
}

export function formatDuration(value?: number | null): string {
  if (value == null || !Number.isFinite(value) || value < 0) return "—";
  if (value < 1000) return `${Math.round(value)} ms`;
  const seconds = value / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds % 60)}s`;
}

export function formatTimestamp(value?: number | null): string {
  if (value == null || !Number.isFinite(value)) return "Fecha no disponible";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Fecha no disponible" : date.toLocaleString("es-ES");
}

export type SubmitGateInput = {
  modelId?: string | null;
  prompt?: string | null;
  busy?: boolean;
  quota?: ComputeQuota | null;
  maxPromptLength?: number;
};

export type SubmitGate = {
  allowed: boolean;
  reason: string | null;
};

export function canSubmit(input: SubmitGateInput): SubmitGate {
  const max = input.maxPromptLength ?? COMPUTE_MAX_PROMPT_LENGTH;
  if (input.busy) return { allowed: false, reason: "Hay un envío en curso." };
  if (!input.modelId) return { allowed: false, reason: "Selecciona un modelo del catálogo." };
  const prompt = (input.prompt || "").trim();
  if (!prompt) return { allowed: false, reason: "Escribe una instrucción antes de enviar." };
  if (prompt.length > max) return { allowed: false, reason: `La instrucción supera el máximo de ${max} caracteres.` };
  if (input.quota?.exhausted) {
    return {
      allowed: false,
      reason: input.quota.exhaustedWindow === "monthly"
        ? "Cuota mensual agotada; no puedes enviar más trabajos."
        : "Cuota diaria agotada; no puedes enviar más trabajos hoy.",
    };
  }
  return { allowed: true, reason: null };
}

// Estados no terminales reales del backend: queued, leased, running.
// "pending" se contempla por si el runtime lo introduce en el futuro.
const ACTIVE_JOB_STATUSES = new Set(["queued", "pending", "leased", "running"]);

export function isActiveJobStatus(status?: string | null): boolean {
  return ACTIVE_JOB_STATUSES.has(String(status || "").toLowerCase());
}

const JOB_STATUS_LABELS: Record<string, string> = {
  queued: "En cola",
  pending: "Pendiente",
  leased: "Asignado",
  running: "Ejecutando",
  succeeded: "Completado",
  failed: "Fallido",
  cancelled: "Cancelado",
  canceled: "Cancelado",
  expired: "Caducado",
  outcome_unknown: "Resultado incierto",
};

export type JobStatusTone = "neutral" | "info" | "active" | "success" | "danger";

export function jobStatusMeta(status?: string | null): { key: string; label: string; tone: JobStatusTone } {
  const key = String(status || "").toLowerCase();
  const tone: JobStatusTone =
    key === "succeeded" ? "success"
      : key === "failed" || key === "expired" || key === "outcome_unknown" ? "danger"
        : key === "running" || key === "leased" ? "active"
          : key === "queued" || key === "pending" ? "info"
            : "neutral";
  return { key, label: JOB_STATUS_LABELS[key] || "Estado no disponible", tone };
}

export function jobEventLabel(eventType?: string | null): string {
  const key = String(eventType || "").toLowerCase();
  const labels: Record<string, string> = {
    created: "Trabajo creado",
    enqueued: "En cola",
    leased: "Asignado a un nodo",
    running: "Ejecución iniciada",
    requeued: "Devuelto a la cola",
    expired: "Lease caducado",
    succeeded: "Completado",
    failed: "Fallido",
    cancelled: "Cancelado",
  };
  return labels[key] || key || "Evento sin tipo";
}
