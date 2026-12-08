import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { AdminCommercial } from "../components/AdminCommercial";

function asArray<T = any>(value: unknown): T[] {
  return Array.isArray(value) ? value : [];
}

function badge(readiness?: string) {
  const map: Record<string, string> = { simulated: "SIMULADO", prepared: "PREPARADO", connected: "CONECTADO", validated_real_session: "VALIDADO SESIÓN REAL" };
  return map[readiness || ""] || "SIMULADO";
}

function gpuJobBilling(job: any): { costUsd: number; runId: string | null } | null {
  const raw = job?.result_json ?? job?.resultJson;
  let result: any = raw;
  if (typeof raw === "string") {
    try { result = JSON.parse(raw); } catch { return null; }
  }
  const billing = result?.providerBilling;
  if (billing?.provider !== "gpu.ai" || billing.measured !== true ||
      typeof billing.totalCostUsd !== "number" || !Number.isFinite(billing.totalCostUsd) || billing.totalCostUsd < 0) return null;
  return { costUsd: billing.totalCostUsd, runId: typeof billing.runId === "string" ? billing.runId : null };
}

function formatAdminDate(value?: unknown): string {
  if (value == null) return "—";
  const date = new Date(value as any);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function formatAdminDuration(value?: unknown): string {
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

function connectionLabel(state?: string): string {
  return ({
    connected: "CONECTADO", stale: "HEARTBEAT VENCIDO", disconnected: "DESCONECTADO",
    revoked: "REVOCADO", prepared: "PREPARADO", none: "SIN WORKER", unknown: "DESCONOCIDO",
    worker_connected: "WORKER CONECTADO", worker_stale: "WORKER CON HEARTBEAT VENCIDO",
    worker_disconnected: "WORKER DESCONECTADO", no_worker: "SIN WORKER",
  } as Record<string, string>)[state || ""] || "DESCONOCIDO";
}

function gpuName(hardwareJson: unknown): string {
  if (!hardwareJson) return "n/d";
  try {
    const hardware = typeof hardwareJson === "string" ? JSON.parse(hardwareJson) : hardwareJson;
    if (hardware && typeof hardware === "object" && "gpuName" in hardware) {
      const name = (hardware as { gpuName?: unknown }).gpuName;
      return typeof name === "string" && name.trim() ? name : "n/d";
    }
  } catch {
    return "n/d";
  }
  return "n/d";
}

export function Admin() {
  const [data, setData] = useState<any>(null);
  const [bridge, setBridge] = useState<any>(null);
  const [computeSummary, setComputeSummary] = useState<any>(null);
  const [computeNodes, setComputeNodes] = useState<any[]>([]);
  const [computeModels, setComputeModels] = useState<any[]>([]);
  const [computeJobs, setComputeJobs] = useState<any[]>([]);
  const [aeeData, setAeeData] = useState<any>(null);
  const [aeeMemory, setAeeMemory] = useState<any>(null);
  const [aeeMemoryCursor, setAeeMemoryCursor] = useState<string | null>(null);
  const [aeeMemoryLoadingMore, setAeeMemoryLoadingMore] = useState(false);
  const [memFilterNamespace, setMemFilterNamespace] = useState("admin");
  const [memFilterKind, setMemFilterKind] = useState("note");
  const [memFilterPrefix, setMemFilterPrefix] = useState("");
  const [memFilterLoading, setMemFilterLoading] = useState(false);
  const [aeeBoundary, setAeeBoundary] = useState<any>(null);
  const [aeeEngine, setAeeEngine] = useState("atomic_core");
  const [aeeAction, setAeeAction] = useState("status_snapshot");
  const [aeeResult, setAeeResult] = useState<any>(null);
  const [memKey, setMemKey] = useState("core-note");
  const [memLookupKey, setMemLookupKey] = useState("core-note");
  const [memVersion, setMemVersion] = useState("1");
  const [memDetail, setMemDetail] = useState<any>(null);
  const [memHistoryLoading, setMemHistoryLoading] = useState(false);
  const [memIntegrity, setMemIntegrity] = useState<any>(null);
  const [memIntegrityLoading, setMemIntegrityLoading] = useState(false);
  const [phaseData, setPhaseData] = useState<any>({});
  const [phaseMsg, setPhaseMsg] = useState("");
  const [workerLabel, setWorkerLabel] = useState("gpuai-worker");
  const [workerProvider, setWorkerProvider] = useState("gpu.ai");
  const [expName, setExpName] = useState("axyron-native-exp");
  const [corpusId, setCorpusId] = useState("corpus-dev");
  const [expId, setExpId] = useState("");
  const [jobId, setJobId] = useState("");
  const [workerId, setWorkerId] = useState("");
  const [lastToken, setLastToken] = useState("");
  const [workerActionResult, setWorkerActionResult] = useState<any>(null);
  const [reconcileResult, setReconcileResult] = useState<any>(null);
  const [reconcilePage, setReconcilePage] = useState(1);
  const [gpuUsage, setGpuUsage] = useState<any>(null);
  const [gpuUsageLoading, setGpuUsageLoading] = useState(false);
  const [gpuUsageError, setGpuUsageError] = useState("");
  const [inferenceOverview, setInferenceOverview] = useState<any>(null);
  const [creditReconciliation, setCreditReconciliation] = useState<any>(null);
  const [railwayData, setRailwayData] = useState<any>(null);
  const [railwayLoading, setRailwayLoading] = useState(false);
  const [railwayAction, setRailwayAction] = useState<"describe" | "status">("describe");
  const [railwayError, setRailwayError] = useState("");
  const measuredGpuJobs = asArray<any>(data?.jobs).map(job => gpuJobBilling(job)).filter((value): value is { costUsd: number; runId: string | null } => value !== null);
  const measuredGpuCostUsd = measuredGpuJobs.reduce((sum, value) => sum + value.costUsd, 0);
  const apiOk = (v:any) => v && v.ok !== false;
  const statusLabel = (v:any) => v && v.ok !== false ? "OPERATIVO" : "REVISAR";
  const statusClass = (v:any) => v && v.ok !== false ? "ok" : "warn";
  const countOf = (v:any, keys:string[]) => { for (const k of keys) if (typeof v?.[k] === "number") return v[k]; return Array.isArray(v?.items) ? v.items.length : null; };

  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  function aeeMemoryQuery(cursor?: string | null) {
    const params = new URLSearchParams({ limit: "20" });
    if (memFilterNamespace.trim()) params.set("namespace", memFilterNamespace.trim());
    if (memFilterKind.trim()) params.set("kind", memFilterKind.trim());
    if (memFilterPrefix.trim()) params.set("keyPrefix", memFilterPrefix.trim());
    if (cursor) params.set("cursor", cursor);
    return params.toString();
  }
  async function searchAeeMemory() {
    setMemFilterLoading(true);
    try {
      const result = await api(`/api/aee/governance/memory?${aeeMemoryQuery()}`, { auth: true })
        .catch((e: unknown) => ({ ok: false, error: String(e) }));
      if (!result?.ok || !Array.isArray(result.items)) {
        setPhaseMsg(`No se pudo filtrar el historial de memoria: ${result?.error || "respuesta_invalida"}`);
        return;
      }
      setAeeMemory(result);
      setAeeMemoryCursor(result.nextCursor ?? null);
      setPhaseMsg(`Historial filtrado: ${result.items.length} registros en la primera página.`);
    } finally {
      setMemFilterLoading(false);
    }
  }
  async function load() {
    setRefreshing(true);
    try {
      const [summary, gpuBridge, aee, aeeHealth, aeeMetrics, aeeWorkers, inference, reconciliation, compute, computeNodeResult, computeModelResult, computeJobResult] = await Promise.all([
        api("/api/admin/summary", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })),
        api("/api/admin/gpu-bridge/summary", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })),
        api("/api/aee/summary", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })),
        api("/api/aee/orchestration/health", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })),
        api("/api/aee/orchestration/metrics", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })),
        api("/api/aee/orchestration/workers?limit=100", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })),
        api("/api/admin/inference/overview?limit=100", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })),
        api("/api/admin/credits/inference-reconciliation", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })),
        api("/api/admin/compute/summary", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })),
        api("/api/admin/compute/nodes", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })),
        api("/api/admin/compute/models", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })),
        api("/api/admin/compute/jobs?limit=50", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })),
      ]);
      setData(summary);
      setBridge(gpuBridge);
      setComputeSummary(compute);
      setComputeNodes(asArray(computeNodeResult?.nodes));
      setComputeModels(asArray(computeModelResult?.models));
      setComputeJobs(asArray(computeJobResult?.jobs));
      setInferenceOverview(inference);
      setCreditReconciliation(reconciliation);
      setAeeData(aee);
      setAeeBoundary({ health: aeeHealth, metrics: aeeMetrics, workers: aeeWorkers });
      const aeeMemoryResult = await api(`/api/aee/governance/memory?${aeeMemoryQuery()}`, { auth: true })
        .catch((e: unknown) => ({ ok: false, error: String(e) }));
      setAeeMemory(aeeMemoryResult);
      setAeeMemoryCursor(aeeMemoryResult?.ok ? aeeMemoryResult.nextCursor ?? null : null);
      setPhaseData({});
      setLastUpdated(new Date());
    } finally {
      setRefreshing(false);
    }
  }
  useEffect(() => { load(); }, []);
  async function loadMoreAeeMemory() {
    if (!aeeMemoryCursor || aeeMemoryLoadingMore) return;
    setAeeMemoryLoadingMore(true);
    try {
      const result = await api(
        `/api/aee/governance/memory?${aeeMemoryQuery(aeeMemoryCursor)}`,
        { auth: true },
      ).catch((e: unknown) => ({ ok: false, error: String(e) }));
      if (!result?.ok || !Array.isArray(result.items)) {
        setPhaseMsg(`No se pudo cargar la siguiente página de memoria: ${result?.error || "respuesta_invalida"}`);
        return;
      }
      setAeeMemory((current: any) => {
        const existing = asArray<any>(current?.items);
        const seen = new Set(existing.map((entry: any) => String(entry.id)));
        const additions = result.items.filter((entry: any) => !seen.has(String(entry.id)));
        return { ...result, items: [...existing, ...additions] };
      });
      setAeeMemoryCursor(result.nextCursor ?? null);
    } finally {
      setAeeMemoryLoadingMore(false);
    }
  }
  async function putAeeMemory() {
    const namespace = "admin";
    const kind = "note";
    const key = memKey.trim();
    if (!key) {
      setPhaseMsg("La clave de memoria es obligatoria.");
      return;
    }
    const payload = { text: key };
    const tags = ["admin"];
    const source = "admin-ui";
    const mutationPayload = { namespace, kind, key, payload, tags, source, expectedPreviousVersion: null };
    const authorizationNonce = crypto.randomUUID();
    const authorization = await api("/api/aee/governance/authorize", {
      method: "POST",
      auth: true,
      body: JSON.stringify({
        engine: "memory",
        action: "memory_write",
        resource: { type: "aee_memory", id: `${namespace}:${kind}:${key}` },
        payload: mutationPayload,
        nonce: authorizationNonce,
        idempotencyKey: crypto.randomUUID(),
      }),
    }).catch((e: unknown) => ({ ok: false, error: String(e) }));
    const requestId = authorization?.authorization?.requestId;
    if (!authorization?.ok || !requestId) {
      setPhaseMsg(`Autorización de memoria rechazada: ${authorization?.error || "unknown_error"}`);
      return;
    }
    const result = await api("/api/aee/governance/memory", {
      method: "POST",
      auth: true,
      body: JSON.stringify({
        ...mutationPayload,
        authorizationRequestId: requestId,
        authorizationNonce,
      }),
    }).catch((e: unknown) => ({ ok: false, error: String(e) }));
    if (result?.ok) {
      const refreshedMemory = await api(`/api/aee/governance/memory?${aeeMemoryQuery()}`, { auth: true })
        .catch((e: unknown) => ({ ok: false, error: String(e) }));
      if (refreshedMemory?.ok) {
        setAeeMemory(refreshedMemory);
        setAeeMemoryCursor(refreshedMemory.nextCursor ?? null);
      }
      setPhaseMsg(`Memoria persistente guardada · versión ${result.memory?.version ?? "?"}`);
    } else {
      setPhaseMsg(`No se pudo guardar la memoria: ${result?.error || "unknown_error"}`);
    }
  }
  async function loadAeeMemoryVersion() {
    const key = memLookupKey.trim();
    const version = Number(memVersion);
    if (!key || !Number.isSafeInteger(version) || version < 1) {
      setPhaseMsg("Indica una clave y una versión válida (entero mayor que cero).");
      return;
    }
    setMemHistoryLoading(true);
    try {
      const result = await api(`/api/aee/governance/memory/admin/note/${encodeURIComponent(key)}/versions/${version}`, { auth: true })
        .catch((e: unknown) => ({ ok: false, error: String(e) }));
      setMemDetail(result);
      setPhaseMsg(result?.ok ? `Versión ${result.memory?.version} recuperada del historial.` : `No se pudo recuperar esa versión: ${result?.error || "unknown_error"}`);
    } finally {
      setMemHistoryLoading(false);
    }
  }
  async function verifyAeeMemoryIntegrity() {
    const key = memLookupKey.trim();
    if (!key) {
      setPhaseMsg("Indica la clave de memoria que quieres verificar.");
      return;
    }
    setMemIntegrityLoading(true);
    try {
      const result = await api(`/api/aee/governance/memory/admin/note/${encodeURIComponent(key)}/integrity`, { auth: true })
        .catch((e: unknown) => ({ ok: false, error: String(e) }));
      setMemIntegrity(result);
      setPhaseMsg(result?.ok
        ? result.integrity?.status === "verified"
          ? "Integridad verificada: versiones, enlaces y hashes coinciden."
          : "La verificación encontró inconsistencias o no pudo completar toda la cadena."
        : `No se pudo verificar la memoria: ${result?.error || "unknown_error"}`);
    } finally {
      setMemIntegrityLoading(false);
    }
  }
  async function phasePost(_url:string, _body:any){ setPhaseMsg("Las mutaciones AEE requieren autorización gobernada; esta vista solo ejecuta acciones con contrato explícito."); }
  async function runAeeAction() {
    const authorizationNonce = crypto.randomUUID();
    const authorization = await api("/api/aee/governance/authorize", {
      method: "POST",
      auth: true,
      body: JSON.stringify({
        engine: aeeEngine,
        action: aeeAction,
        resource: { type: aeeEngine === "atomic_core" ? "aee_core" : `aee_${aeeEngine}`, id: "core" },
        payload: {},
        nonce: authorizationNonce,
        idempotencyKey: crypto.randomUUID(),
      }),
    });
    if (!authorization?.ok || !authorization?.authorization?.requestId) {
      setAeeResult(authorization);
      return;
    }
    const execution = await api("/api/aee/core/actions", {
      method: "POST",
      auth: true,
      body: JSON.stringify({
        engine: aeeEngine,
        action: aeeAction,
        payload: {},
        authorizationRequestId: authorization.authorization.requestId,
        authorizationNonce,
      }),
    });
    setAeeResult(execution);
    await load();
  }
  async function reconcilePageRun() { const r = await api("/api/admin/qvapay/reconcile-page", { method: "POST", auth: true, body: JSON.stringify({ page: reconcilePage, take: 50 }) }).catch((e: unknown) => ({ ok: false, error: String(e) })); setReconcileResult(r); if (r?.nextPage) setReconcilePage(r.nextPage); await load(); }
  async function loadGpuUsage() {
    setGpuUsageLoading(true);
    setGpuUsageError("");
    try {
      const result = await api("/api/admin/provider-usage/gpuai?days=30", { auth: true });
      setGpuUsage(result);
      if (result?.ok === false) setGpuUsageError(String(result.error || "provider_usage_unavailable"));
    } catch (error) {
      setGpuUsage(null);
      setGpuUsageError(String(error));
    } finally {
      setGpuUsageLoading(false);
    }
  }
  async function reconcileInvoice(invoiceId: string) { const r = await api(`/api/admin/invoices/${invoiceId}/reconcile`, { method: "POST", auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })); setReconcileResult(r); await load(); }
  async function loadRailway(action: "describe" | "status" = railwayAction) {
    setRailwayLoading(true);
    setRailwayError("");
    try {
      const result = await api("/api/admin/cloud/railway/query", {
        method: "POST",
        auth: true,
        body: JSON.stringify({ action, limit: 10 }),
      });
      if (!result?.ok) {
        setRailwayData(null);
        setRailwayError(String(result?.error || `railway_http_${result?.status ?? "unknown"}`));
        return;
      }
      setRailwayData(result);
    } catch (error) {
      setRailwayData(null);
      setRailwayError(error instanceof Error ? error.message : String(error));
    } finally {
      setRailwayLoading(false);
    }
  }
  async function createWorker() {
    setLastToken("");
    setWorkerActionResult(null);
    try {
      const r = await api("/api/admin/gpu-bridge/workers", { method: "POST", auth: true, body: JSON.stringify({ provider: workerProvider, label: workerLabel, capabilities: ["training", "checkpoint", "polling"] }) });
      setWorkerActionResult(r);
      if (r?.ok === false || !r?.id) {
        if (r?.ok !== false) setWorkerActionResult({ ok: false, error: "worker_id_missing_from_create_response" });
      } else {
        setWorkerId(r.id);
      }
      await load();
    } catch (error) {
      setWorkerActionResult({ ok: false, error: String(error) });
    }
  }
  async function registerWorker() {
    const selectedWorker = asArray(bridge?.workers).find((worker:any) => worker.id === workerId);
    if (!selectedWorker) {
      setLastToken("");
      setWorkerActionResult({ ok: false, error: "select_an_existing_worker_from_the_list" });
      return;
    }
    setLastToken("");
    setWorkerActionResult(null);
    try {
      const r = await api(`/api/admin/gpu-bridge/workers/${encodeURIComponent(selectedWorker.id)}/register`, { method: "POST", auth: true, body: JSON.stringify({ hardware: {}, capabilities: ["training"] }) });
      setWorkerActionResult(r);
      if (r?.workerTokenOnce) setLastToken(r.workerTokenOnce);
      await load();
    } catch (error) {
      setWorkerActionResult({ ok: false, error: String(error) });
    }
  }
  async function revokeWorker() {
    const selectedWorker = (bridge?.workers || []).find((worker:any) => worker.id === workerId);
    if (!selectedWorker) return;
    try {
      const r = await api(`/api/admin/gpu-bridge/workers/${encodeURIComponent(selectedWorker.id)}/revoke`, { method: "POST", auth: true });
      setWorkerActionResult(r);
      await load();
    } catch (error) {
      setWorkerActionResult({ ok: false, error: String(error) });
    }
  }
  async function createExperiment() {
    const modelConfig = { architecture: "transformer-decoder", init: "random", parameterCountTarget: "small-dev", tokenizer: { strategy: "train_new" }, corpus: { id: corpusId }, training: { objective: "causal_lm", maxSteps: 10, batchSize: 1, gradientAccumulation: 8, gradientCheckpointing: true, optimizer: "adamw", learningRate: 0.0002, scheduler: "cosine", checkpointEverySteps: 5, evaluationEverySteps: 5, precision: "bf16-or-fp16-validated-on-real-gpu" } };
    const r = await api("/api/admin/gpu-bridge/experiments", { method: "POST", auth: true, body: JSON.stringify({ name: expName, modelConfig, notes: "local/dev scaffold; no real training" }) });
    if (r?.id) setExpId(r.id); load();
  }
  async function queueJob() { if (!expId) return; const r = await api("/api/admin/gpu-bridge/jobs", { method: "POST", auth: true, body: JSON.stringify({ experimentId: expId }) }); if (r?.id) setJobId(r.id); load(); }
  async function authorizeJob() { if (!jobId || !workerId) return; await api(`/api/admin/gpu-bridge/jobs/${jobId}/authorize`, { method: "POST", auth: true, body: JSON.stringify({ workerSessionId: workerId, ttlMinutes: 120 }) }); load(); }

  return (
    <section className="admin-dashboard">
      <header className="admin-hero">
        <div>
          <p className="eyebrow"><span className="status-dot" /> CONTROL CENTER · PRODUCCIÓN</p>
          <h1>Panel administrativo</h1>
          <p>Centro de control para operación, facturación, GPU Bridge y evolución de AXYRON ATOMIC.</p>
        </div>
        <div className="admin-hero-tools">
          <div className={data && bridge && data.ok !== false && bridge.ok !== false ? "admin-live" : "admin-live admin-live-warn"}>
            <span className="admin-live-dot" />
            {!data || !bridge ? "VERIFICANDO SERVICIOS" : data.ok !== false && bridge.ok !== false ? "API + GPU BRIDGE OPERATIVOS" : "ESTADO PARCIAL · REVISAR"}
          </div>
          <button className="admin-secondary admin-refresh" type="button" onClick={load} disabled={refreshing}>
            {refreshing ? "Actualizando…" : "Actualizar estado ↻"}
          </button>
          <small className="admin-updated">{lastUpdated ? `Actualizado: ${lastUpdated.toLocaleTimeString()}` : "Esperando primera lectura"}</small>
        </div>
      </header>
      <nav className="admin-nav" aria-label="Navegación del centro de control">
        <a href="#overview">Resumen</a>
        <a href="#commercial">Comercial</a>
        <a href="#payments">Pagos</a>
        <a href="#gpu-costs">Costes GPU</a>
        <a href="#inference">Inferencia</a>
        <a href="#aee">AEE</a>
        <a href="#gpu-bridge">GPU Bridge</a>
        <a href="#compute">Compute</a>
        <a href="#railway">Railway Cloud</a>
        <a href="#diagnostics">Diagnóstico</a>
      </nav>
      <div id="overview" className="admin-metrics">
        <article><span>CUENTAS</span><strong>{data?.users?.length ?? data?.usersCount ?? "—"}</strong><small>usuarios registrados</small></article>
        <article><span>FACTURAS</span><strong>{data?.invoices?.length ?? data?.invoicesCount ?? "—"}</strong><small>registros disponibles</small></article>
        <article><span>WORKERS</span><strong>{bridge?.workers?.length ?? bridge?.workersCount ?? "—"}</strong><small>GPU Bridge</small></article>
        <article><span>AEE</span><strong>{aeeData?.core?.status ? "READY" : "—"}</strong><small>estado del núcleo</small></article>
      </div>
      <div className="admin-grid">
        <article id="commercial" className="admin-card admin-card-wide">
          <AdminCommercial plans={asArray(data?.plans)} offers={asArray(data?.offers)} onRefresh={load} />
        </article>

        <article id="payments" className="admin-card">
          <div className="admin-card-head"><div><span className="admin-kicker">02 · PAGOS</span><h2>QvaPay</h2></div><span className="admin-icon">₿</span></div>
          <p className="muted">Reconciliación idempotente de pagos pendientes.</p>
          <button onClick={reconcilePageRun}>Reconciliar página #{reconcilePage}</button>
          {asArray(data?.invoices).filter((invoice: any) => invoice.status === "pending" && invoice.provider === "qvapay" && (invoice.provider_invoice_id || invoice.providerInvoiceId)).slice(0, 3).map((invoice: any) => <div className="admin-item" key={invoice.id}>
            <div><strong>{invoice.id}</strong><small>{invoice.provider_invoice_id || invoice.providerInvoiceId} · {(Number(invoice.amount_cents ?? invoice.amountCents) / 100).toFixed(2)} {invoice.currency}</small></div>
            <button onClick={() => reconcileInvoice(invoice.id)}>Revisar</button>
          </div>)}
          {reconcileResult && <pre>{JSON.stringify(reconcileResult, null, 2)}</pre>}
        </article>

        <article id="gpu-costs" className="admin-card admin-card-wide">
          <div className="admin-card-head"><div><span className="admin-kicker">03 · COSTES Y METERING</span><h2>Consumo facturado de GPU.ai</h2></div><span className="admin-status">SOLO LECTURA</span></div>
          <p className="muted">Consulta el consumo facturado directamente por GPU.ai. Estos importes son el consumo agregado de la cuenta GPU.ai, no necesariamente solo AXYRON. Son costes del proveedor, no estimaciones de créditos. La lectura requiere la clave GPU.ai con permiso billing:read.</p>
          <button className="admin-primary" type="button" onClick={() => void loadGpuUsage()} disabled={gpuUsageLoading}>{gpuUsageLoading ? "Consultando proveedor…" : "Consultar últimos 30 días ↻"}</button>
          {gpuUsageError ? <pre className="admin-error">{gpuUsageError}</pre> : null}
          {gpuUsage?.ok ? <>
            <div className="admin-metrics">
              <article><span>COSTE GPU.AI · CUENTA</span><strong>{Number(gpuUsage.totals?.costUsd ?? 0).toFixed(2)} USD</strong><small>coste medido por proveedor</small></article>
              <article><span>TIEMPO GPU</span><strong>{Number(gpuUsage.totals?.gpuHours ?? 0).toFixed(4)} h</strong><small>GPU-hours facturadas</small></article>
              <article><span>BUCKETS</span><strong>{gpuUsage.totals?.buckets ?? 0}</strong><small>registros agregados</small></article>
              <article><span>COBERTURA</span><strong>{gpuUsage.complete ? "COMPLETA" : "PARCIAL"}</strong><small>{gpuUsage.pagesFetched ?? 0} páginas leídas</small></article>
            </div>
            <p className="muted">Periodo: {gpuUsage.period?.start ? new Date(gpuUsage.period.start).toLocaleString() : "—"} → {gpuUsage.period?.end ? new Date(gpuUsage.period.end).toLocaleString() : "—"}</p>
            <div className="admin-metrics">
              <article><span>INFERENCIAS MEDIDAS</span><strong>{measuredGpuJobs.length}</strong><small>muestra de los últimos 100 trabajos</small></article>
              <article><span>COSTE DE RUNS MEDIDO</span><strong>{measuredGpuCostUsd.toFixed(4)} USD</strong><small>generación + warmup; excluye arranque e inactividad facturada</small></article>
              <article><span>ATRIBUCIÓN</span><strong>{measuredGpuJobs.length > 0 ? "POR PETICIÓN" : "PENDIENTE"}</strong><small>coste por trabajo, no coste total de máquina</small></article>
            </div>
            <div className="admin-item"><div><strong>Coste por hora GPU</strong><small>Coste medio efectivo de la cuenta durante el periodo; no equivale al coste aislado de cada petición.</small></div><strong>{Number(gpuUsage.totals?.gpuHours) > 0 ? (Number(gpuUsage.totals.costUsd) / Number(gpuUsage.totals.gpuHours)).toFixed(4) + " USD/h" : "Sin horas facturadas"}</strong></div>
            <details><summary>Desglose diario por instancia</summary>
              <div className="admin-worker-list">{asArray(gpuUsage.rows).map((row:any, index:number) => <div key={row.bucket_start + ":" + (row.gpu_type || "unknown") + ":" + index}><strong>{row.instance_id || "Instancia no identificada"}</strong><span>{row.gpu_type || "GPU no identificada"} · {new Date(row.bucket_start).toLocaleDateString()}</span><small>{(Number(row.gpu_seconds) / 3600).toFixed(4)} h · {(Number(row.cost_cents) / 100).toFixed(2)} USD</small></div>)}</div>
            </details>
            <p className="muted">{gpuUsage.note}</p>
          </> : null}
        </article>

        <article id="inference" className="admin-card admin-card-wide">
          <div className="admin-card-head"><div><span className="admin-kicker">04 · INFERENCE OBSERVABILITY</span><h2>Ciclo de inferencia</h2></div><span className="admin-status">{inferenceOverview?.ok ? connectionLabel(inferenceOverview.inferenceState) : "SIN DATOS"}</span></div>
          <p className="muted">Estados persistidos, tiempos derivados de timestamps reales, worker por heartbeat y consumo por modelo. No se muestran prompts ni resultados completos.</p>
          <div className="admin-actions"><button onClick={load} disabled={refreshing}>{refreshing ? "Actualizando…" : "Actualizar inferencia ↻"}</button></div>
          {inferenceOverview?.ok ? <>
            <div className="admin-metrics">
              <article><span>ACTIVAS</span><strong>{inferenceOverview.summary?.active ?? 0}</strong><small>reservadas, en cola o ejecutando</small></article>
              <article><span>COMPLETADAS</span><strong>{inferenceOverview.summary?.completed ?? 0}</strong><small>resultado confirmado</small></article>
              <article><span>FALLIDAS</span><strong>{inferenceOverview.summary?.failed ?? 0}</strong><small>fallidas o canceladas</small></article>
              <article><span>WORKERS CONECTADOS</span><strong>{inferenceOverview.workers?.summary?.connected ?? 0}/{inferenceOverview.workers?.summary?.total ?? 0}</strong><small>heartbeat &lt; {inferenceOverview.heartbeatTimeoutMinutes} min</small></article>
            </div>
            <div className="admin-item"><div><strong>Estado del worker</strong><small>La conexión se deriva del último heartbeat persistido; un estado nominal activo con heartbeat vencido no se presenta como conectado.</small></div><strong>{connectionLabel(inferenceOverview.inferenceState)}</strong></div>
            <div className="admin-worker-list">{asArray(inferenceOverview.workers?.items).map((worker:any)=><div key={worker.id}><strong>{worker.label}</strong><span>{worker.provider} · {connectionLabel(worker.connection)}</span><small>último heartbeat: {formatAdminDate(worker.lastHeartbeatAt)} · {worker.readiness}</small></div>)}</div>
            <details><summary>Consumo por modelo</summary>
              <div className="admin-worker-list">{asArray(inferenceOverview.byModel).map((row:any)=><div key={row.model}><strong>{row.model}</strong><span>{row.jobs} trabajos · {row.failed} fallidos</span><small>{row.consumedCredits} créditos consumidos · {row.estimatedCredits} estimados</small></div>)}</div>
            </details>
            <details><summary>Errores recientes ({asArray(inferenceOverview.recentErrors).length})</summary>
              <div className="admin-worker-list">{asArray(inferenceOverview.recentErrors).map((job:any)=><div key={job.id}><strong>{job.id}</strong><span>{job.status} · {job.modelName} · {job.provider}</span><small>{job.error} · {job.lastProviderStatus || "sin estado"} · {formatAdminDate(job.updatedAt)}</small></div>)}</div>
            </details>
            <details><summary>Trabajos recientes ({asArray(inferenceOverview.jobs).length})</summary>
              <div className="admin-worker-list">{asArray(inferenceOverview.jobs).map((job:any)=><div key={job.id}><strong>{job.id}</strong><span>{job.status} · {job.modelName} · {job.provider} · {job.userEmail || job.userId}</span><small>espera {formatAdminDuration(job.queueMs ?? job.queueWaitMs)} · ejecución {formatAdminDuration(job.executionMs)} · estimado {job.estimatedCostCredits ?? "—"} · consumido {job.consumedCredits ?? 0} · liberado {job.reservedCredits != null && job.consumedCredits != null ? Math.max(0, job.reservedCredits - job.consumedCredits) : "—"} créditos · intentos {job.workerAttempts ?? 0} · worker {connectionLabel(job.workerConnection)}{job.billing?.providerCostUsd != null ? ` · coste proveedor $${job.billing.providerCostUsd}` : ""}</small></div>)}</div>
            </details>
            <details><summary>Conciliación de créditos · {creditReconciliation?.summary?.jobsWithIssues ?? "—"} incidencias</summary>
              {creditReconciliation?.ok ? <>
                <div className="admin-metrics">
                  <article><span>TRABAJOS</span><strong>{creditReconciliation.summary?.totalJobs ?? "—"}</strong><small>ciclo de inferencia</small></article>
                  <article><span>INCIDENCIAS</span><strong>{creditReconciliation.summary?.jobsWithIssues ?? "—"}</strong><small>requieren revisión</small></article>
                  <article><span>RESERVAS</span><strong>{creditReconciliation.summary?.reservationIssues ?? "—"}</strong><small>reserva ausente o distinta</small></article>
                  <article><span>LIQUIDACIONES</span><strong>{creditReconciliation.summary?.successfulSettlementIssues ?? "—"}</strong><small>consumo/liberación inconsistentes</small></article>
                  <article><span>COSTE PROVEEDOR</span><strong>{creditReconciliation.summary?.providerCostUsd != null ? `$${Number(creditReconciliation.summary.providerCostUsd).toFixed(2)}` : "—"}</strong><small>{creditReconciliation.summary?.providerMeasuredJobs ?? 0} jobs con coste real</small></article>
                </div>
                <div className="admin-worker-list">{asArray(creditReconciliation.issueSamples).map((issue:any)=><div key={issue.jobId}><strong>{issue.jobId}</strong><span>{issue.issue} · {issue.status}</span><small>reservado {issue.reservedCredits} · consumido {issue.consumedCredits ?? 0} · ledger reserva/consumo/liberación {issue.reserveCount}/{issue.consumeCount}/{issue.releaseCount}</small></div>)}</div>
                <p className="muted">Diagnóstico de solo lectura. No reconstruye el orden histórico ni modifica saldos.</p>
              </> : <p className="muted">No se pudo cargar la conciliación de créditos{creditReconciliation?.error ? `: ${creditReconciliation.error}` : "."}</p>}
            </details>
          </> : <p className="muted">No se pudo cargar la observabilidad de inferencia{inferenceOverview?.error ? `: ${inferenceOverview.error}` : "."}</p>}
        </article>

        <article id="aee" className="admin-card admin-card-wide">
          <div className="admin-card-head"><div><span className="admin-kicker">05 · AEE</span><h2>Autonomous Evolution Engine</h2></div><span className="admin-status">ATOMIC CORE</span></div>
          <p className="muted"><strong>FASE 1 · BASE LOCAL / NO VALIDADA EN SERVICIO REAL.</strong> Policy gates activos. Sin entrenamiento real, publicación real, créditos GPU reales ni cambios productivos.</p>
          <div className="admin-status-row"><span>Core</span><strong>{aeeData?.core?.mode || "n/d"} · {aeeData?.core?.status || "n/d"}</strong><span>{aeeData?.statusLabel || "cargando"}</span></div>
          <div className="admin-form-grid">
            <label>Motor<select value={aeeEngine} onChange={e => setAeeEngine(e.target.value)}>{(asArray(aeeData?.engines).length ? asArray(aeeData?.engines) : [{id:"atomic_core"}]).map((en:any)=><option key={en.id} value={en.id}>{en.id} ({en.status})</option>)}</select></label>
            <label>Acción<input value={aeeAction} onChange={e => setAeeAction(e.target.value)} placeholder="status_snapshot" /></label>
            <label>Memory key<input value={memKey} onChange={e => setMemKey(e.target.value)} /></label>
          </div>
          <div className="admin-actions"><button onClick={runAeeAction}>Coordinar acción</button><button onClick={putAeeMemory}>Guardar memoria</button></div>
          {aeeResult ? <pre>{JSON.stringify(aeeResult, null, 2)}</pre> : null}
          <div className="admin-engine-list">{asArray(aeeData?.engines).map((en:any)=><div key={en.id}><strong>{en.name}</strong><span>{en.status}</span><small>{en.notes}</small></div>)}</div>
          <details><summary>Orchestration AEE · health / metrics / workers</summary><pre>{JSON.stringify(aeeBoundary, null, 2)}</pre></details>
          <div className="admin-form-grid">
            <label>Clave de memoria a consultar<input value={memLookupKey} onChange={e => setMemLookupKey(e.target.value)} /></label>
            <label>Versión histórica<input type="number" min="1" max="1000000" value={memVersion} onChange={e => setMemVersion(e.target.value)} /></label>
          </div>
          <button type="button" onClick={() => void loadAeeMemoryVersion()} disabled={memHistoryLoading}>
            {memHistoryLoading ? "Consultando versión…" : "Consultar versión histórica"}
          </button>
          <button type="button" onClick={() => void verifyAeeMemoryIntegrity()} disabled={memIntegrityLoading}>
            {memIntegrityLoading ? "Verificando integridad…" : "Verificar cadena e hashes"}
          </button>
          {memIntegrity ? <details open><summary>Resultado de integridad de la memoria</summary><pre>{JSON.stringify(memIntegrity, null, 2)}</pre></details> : null}
          {memDetail ? <details open><summary>Resultado de la versión consultada</summary><pre>{JSON.stringify(memDetail, null, 2)}</pre></details> : null}
          <div className="admin-form-grid">
            <label>Namespace<input value={memFilterNamespace} onChange={e => setMemFilterNamespace(e.target.value)} placeholder="admin" /></label>
            <label>Tipo<input value={memFilterKind} onChange={e => setMemFilterKind(e.target.value)} placeholder="note" /></label>
            <label>Prefijo de clave<input value={memFilterPrefix} onChange={e => setMemFilterPrefix(e.target.value)} placeholder="core-" /></label>
          </div>
          <div className="admin-actions">
            <button type="button" onClick={() => void searchAeeMemory()} disabled={memFilterLoading}>
              {memFilterLoading ? "Filtrando historial…" : "Filtrar memoria"}
            </button>
            <button type="button" onClick={() => { setMemFilterNamespace(""); setMemFilterKind(""); setMemFilterPrefix(""); }}>
              Vaciar campos
            </button>
          </div>
          <details>
            <summary>Historial de memoria AEE · registros cargados ({asArray(aeeMemory?.items).length})</summary>
            <div className="admin-worker-list">
              {asArray<any>(aeeMemory?.items).map((entry:any) => (
                <div key={entry.id || `${entry.namespace}:${entry.kind}:${entry.key}:${entry.version}`}>
                  <strong>{entry.key} · v{entry.version}</strong>
                  <span>{entry.namespace} / {entry.kind} · {entry.source || "sin origen"}</span>
                  <small>{entry.createdAt ? new Date(entry.createdAt).toLocaleString() : "Fecha no disponible"} · {entry.contentHash || "sin hash"}</small>
                  <button type="button" onClick={() => { setMemLookupKey(String(entry.key)); setMemVersion(String(entry.version)); }}>
                    Seleccionar esta versión
                  </button>
                </div>
              ))}
              {asArray(aeeMemory?.items).length === 0 ? <p className="muted">No hay versiones de memoria en esta página.</p> : null}
            </div>
            {aeeMemoryCursor ? <button type="button" onClick={() => void loadMoreAeeMemory()} disabled={aeeMemoryLoadingMore}>
              {aeeMemoryLoadingMore ? "Cargando más memoria…" : "Cargar más registros"}
            </button> : <p className="muted">No hay más registros de memoria.</p>}
            <pre>{JSON.stringify(aeeMemory, null, 2)}</pre>
          </details>
          {phaseMsg?<pre>{phaseMsg}</pre>:null}
        </article>

        <article id="gpu-bridge" className="admin-card admin-card-wide">
          <div className="admin-card-head"><div><span className="admin-kicker">06 · INFRASTRUCTURE</span><h2>GPU Bridge</h2></div><span className="admin-status">CONTROL PLANE</span></div>
          <p className="muted"><strong>SIMULADO / PREPARADO LOCAL.</strong> Sin conexión real a GPU.ai autorizada/validada. Tokens expirables/revocables y autorización explícita por job.</p>
          <div className="admin-form-grid">
            <label>Worker label<input value={workerLabel} onChange={e => setWorkerLabel(e.target.value)} /></label>
            <label>Proveedor<select value={workerProvider} onChange={e => setWorkerProvider(e.target.value)}><option value="gpu.ai">GPU.ai</option></select></label>
            <label>Worker existente<select value={workerId} onChange={e => { setWorkerId(e.target.value); setLastToken(""); setWorkerActionResult(null); }}><option value="">Selecciona un worker creado</option>{asArray(bridge?.workers).map((worker:any) => <option key={worker.id} value={worker.id}>{worker.label} · {worker.status} · {worker.id}</option>)}</select></label>
          </div>
          <div className="admin-actions"><button onClick={createWorker}>Crear worker</button><button onClick={registerWorker} disabled={!workerId || !asArray(bridge?.workers).some((worker:any) => worker.id === workerId)}>Registrar + token</button><button onClick={revokeWorker} disabled={!workerId || !(bridge?.workers || []).some((worker:any) => worker.id === workerId)}>Revocar</button></div>
          {lastToken ? <div className="admin-secret"><strong>Token generado — copiar ahora:</strong><br /><code>{lastToken}</code></div> : null}
          {workerActionResult && workerActionResult.ok === false ? <pre className="admin-error">{JSON.stringify({ error: workerActionResult.error, requestId: workerActionResult.requestId }, null, 2)}</pre> : null}
          <div className="admin-form-grid">
            <label>Experimento<input value={expName} onChange={e => setExpName(e.target.value)} /></label>
            <label>Corpus ID<input value={corpusId} onChange={e => setCorpusId(e.target.value)} /></label>
            <label>Experiment ID<input value={expId} onChange={e => setExpId(e.target.value)} placeholder="id experimento" /></label>
          </div>
          <div className="admin-actions"><button onClick={createExperiment}>Crear experimento</button><button onClick={queueJob} disabled={!expId}>Encolar job</button></div>
          <div className="admin-form-grid">
            <label>Job ID<input value={jobId} onChange={e => setJobId(e.target.value)} placeholder="id job" /></label>
          </div>
          <button onClick={authorizeJob} disabled={!jobId || !workerId}>Autorizar job para worker</button>
          <div className="admin-worker-list">{asArray(bridge?.workers).map((w:any)=><div key={w.id}><strong>{w.label}</strong><span>{w.provider} · {w.status}</span><small>{badge(w.readiness)} · GPU {gpuName(w.hardwareJson)}</small></div>)}</div>
        </article>

        <article id="compute" className="admin-card admin-card-wide">
          <div className="admin-card-head"><div><span className="admin-kicker">07 · COMPUTE NETWORK</span><h2>Nodos, modelos y jobs</h2></div><span className="admin-status">{computeSummary?.ok ? (computeSummary.jobs?.jobsEnabled ? "JOBS HABILITADOS" : "FAIL-CLOSED") : "SIN DATOS"}</span></div>
          <p className="muted">Datos reales del Controller de Compute. La ejecución de modelos sigue deshabilitada hasta completar el runtime aislado; esta pantalla es solo lectura.</p>
          {computeSummary?.ok ? <>
            <div className="admin-metrics">
              <article><span>NODOS ONLINE</span><strong>{computeSummary.nodes?.online ?? 0}</strong><small>{computeSummary.nodes?.total ?? 0} nodos registrados</small></article>
              <article><span>MODELOS APROBADOS</span><strong>{computeSummary.models?.approved ?? 0}</strong><small>{computeSummary.models?.total ?? 0} en catálogo</small></article>
              <article><span>JOBS EN COLA</span><strong>{computeSummary.jobs?.queued ?? 0}</strong><small>{computeSummary.jobs?.total ?? 0} jobs registrados</small></article>
              <article><span>LEASES ACTIVOS</span><strong>{(computeSummary.jobs?.leased ?? 0) + (computeSummary.jobs?.running ?? 0)}</strong><small>{computeSummary.credentials?.active ?? 0} credenciales activas</small></article>
              <article><span>ARTEFACTOS VERIFICADOS</span><strong>{computeSummary.artifacts?.verified ?? 0}</strong><small>{computeSummary.artifacts?.total ?? 0} manifiestos · {computeSummary.artifacts?.artifactsEnabled ? "habilitado" : "fail-closed"}</small></article>
            </div>
            <p className="muted">Cuotas Free: {computeSummary.quota?.enabled ? "habilitadas" : "fail-closed"} · {computeSummary.quota?.reservations?.reserved ?? 0} reservas activas · {computeSummary.quota?.reservations?.settled ?? 0} liquidadas · {computeSummary.quota?.reservations?.released ?? 0} liberadas.</p>
            <p className="muted">Compute Credits: {computeSummary.credits?.enabled ? "habilitados" : "fail-closed"} · {computeSummary.credits?.rewards?.credited?.count ?? 0} recompensas acreditadas · saldo total {computeSummary.credits?.accounts?.totalBalance ?? 0} · {computeSummary.credits?.ledger?.reward?.count ?? 0} asientos de recompensa.</p>
            <details open>
              <summary>Nodos ({computeNodes.length})</summary>
              {computeNodes.length ? <div className="admin-worker-list">{computeNodes.map((node:any) => <div key={node.id}><strong>{node.ownerEmail || node.id}</strong><span>{node.status} · {node.online ? "ONLINE" : "OFFLINE"}</span><small>{node.capabilities ? `${node.capabilities.runtimes?.join(", ") || "sin runtime"} · ${node.capabilities.vramTotalMb ?? 0} MB VRAM` : "sin capacidades reportadas"} · heartbeat {formatAdminDate(node.lastHeartbeatAtMs)}</small></div>)}</div> : <p className="muted">No hay nodos registrados.</p>}
            </details>
            <details>
              <summary>Modelos ({computeModels.length})</summary>
              {computeModels.length ? <div className="admin-worker-list">{computeModels.map((model:any) => <div key={model.id}><strong>{model.name} · {model.version}</strong><span>{model.status} · {model.runtime || "runtime no definido"}</span><small>licencia {model.licenseVerified ? "verificada" : "pendiente"} · VRAM mínima {model.minVramMb ?? "—"} MB · {model.id}</small></div>)}</div> : <p className="muted">El catálogo está vacío.</p>}
            </details>
            <details>
              <summary>Jobs ({computeJobs.length})</summary>
              {computeJobs.length ? <div className="admin-worker-list">{computeJobs.map((job:any) => <div key={job.id}><strong>{job.modelName || job.modelId} · {job.status}</strong><span>{job.attempts}/{job.maxAttempts} intentos · {job.assignedNodeId ? `nodo ${String(job.assignedNodeId).slice(0, 8)}` : "sin nodo"}</span><small>{job.errorCode ? `${job.errorCode}: ${job.errorMessage || "sin detalle"}` : "sin error"} · {formatAdminDate(job.createdAtMs)} · {job.id}</small></div>)}</div> : <p className="muted">No hay jobs registrados.</p>}
            </details>
          </> : <pre className="admin-error">{JSON.stringify({ error: computeSummary?.error || "compute_summary_unavailable", requestId: computeSummary?.requestId }, null, 2)}</pre>}
        </article>

        <article id="railway" className="admin-card admin-card-wide">
          <div className="admin-card-head"><div><span className="admin-kicker">08 · CLOUD INFRASTRUCTURE</span><h2>Railway Cloud</h2></div><span className="admin-status">SOLO LECTURA</span></div>
          <p className="muted">Consulta el proyecto Railway, sus servicios, entornos y despliegues mediante la API del backend. La credencial permanece en el servidor. Esta pantalla no ejecuta despliegues ni modifica recursos.</p>
          <div className="admin-actions">
            <label>Consulta<select value={railwayAction} onChange={event => setRailwayAction(event.target.value as "describe" | "status")}><option value="describe">Proyecto, servicios y entornos</option><option value="status">Estado de despliegues</option></select></label>
            <button className="admin-primary" type="button" onClick={() => void loadRailway()} disabled={railwayLoading}>{railwayLoading ? "Consultando Railway…" : "Consultar Railway ↻"}</button>
          </div>
          {railwayError ? <pre className="admin-error" role="alert">{railwayError}</pre> : null}
          {railwayData?.ok ? <>
            <div className="admin-status-row"><span>Proveedor</span><strong>{railwayData.provider || "railway"}</strong><span>Proyecto</span><strong>{railwayData.project?.name || railwayData.scope?.projectId || "—"}</strong></div>
            <div className="admin-metrics">
              <article><span>SERVICIOS</span><strong>{asArray(railwayData.services).length}</strong><small>servicios del proyecto</small></article>
              <article><span>ENTORNOS</span><strong>{asArray(railwayData.environments).length}</strong><small>entornos visibles</small></article>
              <article><span>DESPLIEGUES</span><strong>{asArray(railwayData.deployments).length}</strong><small>registros consultados</small></article>
              <article><span>ALCANCE</span><strong>{railwayData.readOnly ? "LECTURA" : "—"}</strong><small>{railwayData.scope?.environmentId || "entorno no especificado"}</small></article>
            </div>
            {asArray(railwayData.services).length ? <div className="admin-worker-list">{asArray(railwayData.services).map((service:any) => <div key={service.id}><strong>{service.name || service.id}</strong><span>{service.icon || "Servicio Railway"}</span><small>{service.id}</small></div>)}</div> : null}
            {asArray(railwayData.environments).length ? <div className="admin-worker-list">{asArray(railwayData.environments).map((environment:any) => <div key={environment.id}><strong>{environment.name || environment.id}</strong><span>Entorno</span><small>{environment.id}</small></div>)}</div> : null}
            {asArray(railwayData.deployments).length ? <div className="admin-worker-list">{asArray(railwayData.deployments).map((deployment:any) => <div key={deployment.id}><strong>{deployment.status || "Estado no informado"}</strong><span>{formatAdminDate(deployment.createdAt)}</span><small>{deployment.id}</small></div>)}</div> : null}
            <details><summary>Respuesta técnica de Railway</summary><pre>{JSON.stringify(railwayData, null, 2)}</pre></details>
          </> : !railwayError ? <p className="muted">Pulsa «Consultar Railway» para solicitar datos reales al backend.</p> : null}
        </article>
      </div>
      <section id="diagnostics" className="admin-diagnostics">
        <div className="admin-diagnostics-head">
          <div>
            <span className="admin-kicker">09 · OBSERVABILITY</span>
            <h2>Diagnóstico técnico</h2>
            <p>Vista operativa del estado de la plataforma. Los datos sensibles y respuestas completas quedan ocultos hasta abrir el detalle.</p>
          </div>
          <button className="admin-secondary" onClick={load}>Actualizar diagnóstico ↻</button>
        </div>
        <div className="diagnostic-grid">
          <article className="diagnostic-card">
            <div className="diagnostic-card-top"><span>API · CORE</span><strong className={statusClass(data)}><i />{statusLabel(data)}</strong></div>
            <div className="diagnostic-value">{countOf(data, ["usersCount","users"] ) ?? "—"}</div>
            <small>cuentas registradas</small>
            <div className="diagnostic-meta"><span>Facturación</span><b>{countOf(data, ["invoicesCount","invoices"]) ?? "—"} registros</b></div>
          </article>
          <article className="diagnostic-card">
            <div className="diagnostic-card-top"><span>GPU BRIDGE</span><strong className={statusClass(bridge)}><i />{statusLabel(bridge)}</strong></div>
            <div className="diagnostic-value">{countOf(bridge, ["workersCount","workers"]) ?? "—"}</div>
            <small>workers registrados</small>
            <div className="diagnostic-meta"><span>Proveedor</span><b>GPU.ai</b></div>
          </article>
          <article className="diagnostic-card">
            <div className="diagnostic-card-top"><span>COMPUTE</span><strong className={statusClass(computeSummary)}><i />{statusLabel(computeSummary)}</strong></div>
            <div className="diagnostic-value">{computeSummary?.nodes?.online ?? "—"}</div>
            <small>nodos online</small>
            <div className="diagnostic-meta"><span>Jobs</span><b>{computeSummary?.jobs?.total ?? 0} registrados</b></div>
          </article>
          <article className="diagnostic-card">
            <div className="diagnostic-card-top"><span>AEE · CORE</span><strong className={statusClass(aeeData?.core)}><i />{aeeData?.core?.status ? String(aeeData.core.status).toUpperCase() : "REVISAR"}</strong></div>
            <div className="diagnostic-value">{aeeData?.core?.mode || "—"}</div>
            <small>modo de ejecución</small>
            <div className="diagnostic-meta"><span>Estado global</span><b>{aeeData?.statusLabel || "No disponible"}</b></div>
          </article>
          <article className="diagnostic-card">
            <div className="diagnostic-card-top"><span>GOBERNANZA</span><strong className="ok"><i />ACTIVA</strong></div>
            <div className="diagnostic-value">POLICY</div>
            <small>controles de autorización</small>
            <div className="diagnostic-meta"><span>Acciones AEE</span><b>Requieren autorización</b></div>
          </article>
        </div>
        <div className="diagnostic-statusbar">
          <span><i className="ok" /> API {statusLabel(data)}</span>
          <span><i className={statusClass(bridge)} /> GPU Bridge {statusLabel(bridge)}</span>
          <span><i className={statusClass(computeSummary)} /> Compute {statusLabel(computeSummary)}</span>
          <span><i className={statusClass(aeeData?.core)} /> AEE {aeeData?.core?.status || "NO DISPONIBLE"}</span>
          <span><i className="ok" /> SEGURIDAD DE TOKENS CONTROLADA</span>
        </div>
        <details className="diagnostic-details">
          <summary><span>Datos técnicos completos</span><small>API · GPU Bridge · Compute · AEE</small></summary>
          <div className="diagnostic-json">
            <div><h3>API / resumen administrativo</h3><pre>{JSON.stringify(data, null, 2)}</pre></div>
            <div><h3>GPU Bridge / control plane</h3><pre>{JSON.stringify(bridge, null, 2)}</pre></div>
            <div><h3>Compute / resumen, nodos, modelos y jobs</h3><pre>{JSON.stringify({ summary: computeSummary, nodes: computeNodes, models: computeModels, jobs: computeJobs }, null, 2)}</pre></div>
            <div><h3>AEE / estado del núcleo</h3><pre>{JSON.stringify(aeeData, null, 2)}</pre></div>
          </div>
        </details>
      </section>
    </section>
    );
  }
