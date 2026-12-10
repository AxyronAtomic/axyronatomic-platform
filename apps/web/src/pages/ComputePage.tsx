import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { AsyncSection, type AsyncSectionState } from "../components/compute/AsyncSection";
import { ErrorNotice } from "../components/compute/ErrorNotice";
import { ModeSelector } from "../components/compute/ModeSelector";
import { QuotaMeter } from "../components/compute/QuotaMeter";
import {
  COMPUTE_MAX_PROMPT_LENGTH,
  canSubmit,
  computeModeAvailability,
  isUuid,
  type ComputeJob,
  type ComputeMode,
  type ComputeModel,
  type ComputeQuota,
} from "../lib/compute";

type ErrorState = { code?: string; message?: string; requestId?: string };

function newIdempotencyKey(): string {
  const cryptoApi = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  return `compute-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function ComputePage() {
  const navigate = useNavigate();

  const [models, setModels] = useState<ComputeModel[]>([]);
  const [catalogState, setCatalogState] = useState<AsyncSectionState>("loading");
  const [catalogError, setCatalogError] = useState<ErrorState>({});

  const [quota, setQuota] = useState<ComputeQuota | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(true);
  const [quotaError, setQuotaError] = useState<ErrorState | null>(null);

  const [mode, setMode] = useState<ComputeMode>("free");
  const [modelId, setModelId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<ErrorState | null>(null);
  const [created, setCreated] = useState<Pick<ComputeJob, "id" | "status"> | null>(null);

  const [searchId, setSearchId] = useState("");
  const [searchError, setSearchError] = useState("");

  const idempotency = useRef<{ signature: string; key: string } | null>(null);

  const loadCatalog = useCallback(async () => {
    setCatalogState("loading");
    setCatalogError({});
    try {
      const result = await api<{ models?: ComputeModel[] }>("/api/compute/models", { auth: true });
      if (!result.ok) {
        setModels([]);
        setCatalogError({ code: result.error, requestId: result.requestId });
        setCatalogState("error");
        return;
      }
      const rows = Array.isArray(result.models) ? result.models : [];
      setModels(rows);
      setModelId((current) => (rows.some((model) => model.id === current) ? current : rows[0]?.id || ""));
      setCatalogState(rows.length ? "ready" : "empty");
    } catch (error) {
      setModels([]);
      setCatalogError({ message: error instanceof Error ? error.message : "No se pudo cargar el catálogo." });
      setCatalogState("error");
    }
  }, []);

  const loadQuota = useCallback(async () => {
    setQuotaLoading(true);
    setQuotaError(null);
    try {
      const result = await api<{ quota?: ComputeQuota | null }>("/api/compute/jobs/quota", { auth: true });
      if (!result.ok) {
        setQuota(null);
        setQuotaError({ code: result.error, requestId: result.requestId });
        return;
      }
      setQuota(result.quota ?? null);
    } catch (error) {
      setQuota(null);
      setQuotaError({ message: error instanceof Error ? error.message : "No se pudo consultar la cuota." });
    } finally {
      setQuotaLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.all([loadCatalog(), loadQuota()]);
  }, [loadCatalog, loadQuota]);

  const availability = computeModeAvailability(quota);
  const gate = canSubmit({
    modelId,
    prompt,
    busy,
    quota,
    maxPromptLength: COMPUTE_MAX_PROMPT_LENGTH,
  });

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (busy) return;
    if (!gate.allowed) return;

    const trimmed = prompt.trim();
    const signature = `${modelId}\u0000${trimmed}`;
    if (!idempotency.current || idempotency.current.signature !== signature) {
      idempotency.current = { signature, key: newIdempotencyKey() };
    }

    setBusy(true);
    setSubmitError(null);
    setCreated(null);
    try {
      const result = await api<{ job?: ComputeJob }>("/api/compute/jobs", {
        method: "POST",
        auth: true,
        body: JSON.stringify({
          modelId,
          request: { prompt: trimmed },
          idempotencyKey: idempotency.current.key,
        }),
      });
      if (!result.ok || !result.job?.id) {
        setSubmitError({ code: result.error, requestId: result.requestId });
        return;
      }
      setCreated({ id: result.job.id, status: result.job.status });
      setPrompt("");
    } catch (error) {
      setSubmitError({ message: error instanceof Error ? error.message : "No se pudo crear el trabajo." });
    } finally {
      setBusy(false);
    }
  }

  function search(event: FormEvent) {
    event.preventDefault();
    const value = searchId.trim();
    if (!value) {
      setSearchError("Introduce el identificador de un trabajo.");
      return;
    }
    if (!isUuid(value)) {
      setSearchError("El identificador no es un UUID válido (8-4-4-4-12 caracteres hexadecimales).");
      return;
    }
    setSearchError("");
    navigate(`/app/compute/jobs/${value.toLowerCase()}`);
  }

  return (
    <section className="compute-screen">
      <style>{`
        .compute-screen{max-width:1180px;margin:0 auto;padding:26px 0 50px;color:var(--text)}
        .compute-hero{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;padding:26px 0 30px;border-bottom:1px solid var(--line)}
        .compute-hero h1{margin:0;font-size:clamp(2.2rem,5vw,3.7rem);letter-spacing:-.075em;line-height:1.02}
        .compute-hero p{max-width:620px;color:var(--muted);font-size:.85rem;line-height:1.8;margin:16px 0 0}
        .compute-hero-status{padding:10px 13px;border:1px solid rgba(140,232,255,.2);background:rgba(140,232,255,.045);color:#a8dce8;font:500 .57rem var(--mono);letter-spacing:.1em;white-space:nowrap}
        .compute-layout{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(280px,.85fr);gap:18px;margin-top:22px;align-items:start}
        .compute-panel{min-width:0;border:1px solid var(--line);background:linear-gradient(145deg,rgba(17,25,38,.94),rgba(8,13,22,.97));box-shadow:0 22px 65px rgba(0,0,0,.16)}
        .compute-panel-head{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:17px 19px;border-bottom:1px solid var(--line);color:#8fa2b8;font:500 .55rem var(--mono);letter-spacing:.12em}
        .compute-panel-head b{color:var(--accent);font-weight:500}
        .compute-body{padding:19px}
        .compute-field{display:block;margin-bottom:16px}
        .compute-field-label,.compute-body .cmp-field-label{display:block;margin:0 0 7px;color:#91a5ba;font:500 .55rem var(--mono);letter-spacing:.1em;text-transform:uppercase}
        .compute-select,.compute-textarea{display:block;width:100%;border:1px solid rgba(151,178,211,.2);border-radius:5px;background:#080f19;color:var(--text);padding:12px;font: .8rem/1.7 "Manrope",sans-serif;outline:none}
        .compute-select:focus,.compute-textarea:focus,.compute-search input:focus{border-color:var(--accent);box-shadow:0 0 0 2px rgba(140,232,255,.18)}
        .compute-textarea{min-height:132px;resize:vertical}
        .compute-help{margin-top:7px;color:#74879c;font-size:.62rem;line-height:1.6}
        .compute-foot{display:flex;justify-content:space-between;align-items:center;gap:14px;margin-top:6px}
        .compute-counter{color:#71849a;font: .58rem var(--mono);letter-spacing:.04em}
        .compute-submit{min-height:43px;padding:0 18px;border:1px solid var(--accent);border-radius:4px;background:var(--accent);color:#07111a;font-size:.72rem;font-weight:800;cursor:pointer}
        .compute-submit:disabled{opacity:.45;cursor:not-allowed}
        .compute-submit-reason{margin:10px 0 0;color:#c9a56a;font-size:.65rem;line-height:1.6}
        .cmp-modes{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:0 0 16px;padding:0;border:0}
        .cmp-modes legend{grid-column:1/-1;margin-bottom:7px}
        .cmp-mode{display:flex;gap:9px;padding:11px 12px;border:1px solid var(--line);background:rgba(255,255,255,.02);cursor:pointer}
        .cmp-mode.is-selected{border-color:rgba(140,232,255,.5);background:rgba(140,232,255,.06)}
        .cmp-mode.is-unavailable{cursor:not-allowed;opacity:.72}
        .cmp-mode input{margin-top:3px;accent-color:var(--accent)}
        .cmp-mode-body{display:flex;flex-direction:column;gap:3px;min-width:0}
        .cmp-mode-body strong{font-size:.7rem}
        .cmp-mode-hint{color:#8b9db1;font-size:.6rem;line-height:1.5}
        .cmp-mode-reason{color:#71849a;font-size:.56rem;line-height:1.5}
        .cmp-mode.is-unavailable .cmp-mode-reason{color:#b98f8f}
        .cmp-state{display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:16px;border:1px solid var(--line);color:#8b9db1;font-size:.68rem;line-height:1.7}
        .cmp-state-error{border-color:rgba(239,150,150,.24);color:#e8b0b0}
        .cmp-spinner{width:11px;height:11px;border:1px solid rgba(140,232,255,.3);border-top-color:var(--accent);border-radius:50%;animation:cmp-spin 1s linear infinite}
        @keyframes cmp-spin{to{transform:rotate(360deg)}}
        .cmp-state-body{flex:1;min-width:0}
        .cmp-button{min-height:32px;padding:0 12px;border:1px solid rgba(140,232,255,.25);border-radius:4px;background:rgba(140,232,255,.05);color:#a9eaf7;font-size:.6rem;cursor:pointer}
        .cmp-button:hover{border-color:var(--accent)}
        .cmp-notice{margin:12px 0;padding:12px 14px;border:1px solid rgba(140,232,255,.17);background:rgba(140,232,255,.04);color:#a9d9e7;font-size:.68rem;line-height:1.7}
        .cmp-notice p{margin:0}
        .cmp-notice-error{border-color:rgba(239,150,150,.22);color:#e8b0b0}
        .cmp-notice-code{color:#b9a2a2;font-size:.6rem;margin-top:6px}
        .cmp-notice-details{margin-top:8px;font-size:.6rem}
        .cmp-notice-details summary{cursor:pointer}
        .cmp-notice-details code{display:block;margin-top:6px;overflow-wrap:anywhere;color:#a9c5d9}
        .cmp-quota{padding:16px 18px}
        .cmp-quota-head{display:flex;justify-content:space-between;align-items:center;gap:10px;color:#8fa2b8;font:500 .55rem var(--mono);letter-spacing:.1em;text-transform:uppercase;margin-bottom:12px}
        .cmp-quota-meter{margin-bottom:12px}
        .cmp-quota-value{color:var(--text);font-size:.6rem}
        .cmp-quota-track{position:relative;height:6px;margin-top:7px;background:rgba(255,255,255,.06);border:1px solid rgba(151,178,211,.14);overflow:hidden}
        .cmp-quota-fill{position:absolute;inset:0 auto 0 0;background:linear-gradient(90deg,rgba(140,232,255,.5),var(--accent))}
        .cmp-quota.is-exhausted .cmp-quota-fill{background:linear-gradient(90deg,rgba(232,150,150,.5),#e8b0b0)}
        .cmp-quota-remaining{margin:6px 0 0;color:#74879c;font-size:.6rem}
        .cmp-quota-neutral{color:#8395aa;font-size:.66rem;line-height:1.7}
        .cmp-quota-neutral p{margin:0}
        .cmp-quota-neutral-text{margin:0;color:#8b9db1;font-size:.66rem;line-height:1.7}
        .cmp-quota-exhausted{margin:10px 0 0;color:#e8b0b0;font-size:.64rem;line-height:1.6}
        .cmp-badge{display:inline-flex;align-items:center;padding:4px 7px;border:1px solid rgba(140,232,255,.18);color:#a8dce8;font:500 .5rem var(--mono);letter-spacing:.08em;text-transform:uppercase;white-space:nowrap}
        .cmp-badge-success{border-color:rgba(140,230,180,.28);color:#9ee2b9}
        .cmp-badge-danger{border-color:rgba(239,150,150,.3);color:#e8b0b0}
        .cmp-badge-active{border-color:rgba(140,232,255,.4);color:#a9eaf7}
        .cmp-badge-info{border-color:rgba(190,200,240,.28);color:#c3cff0}
        .compute-created{margin:0 0 12px;padding:11px 13px;border:1px solid rgba(140,232,255,.24);background:rgba(140,232,255,.05);color:#a9eaf7;font-size:.68rem;line-height:1.7}
        .compute-created a{margin-left:8px}
        .compute-created code{color:#d4e8f2}
        .compute-empty{padding:22px 18px;color:#8395aa;font-size:.68rem;line-height:1.8}
        .compute-empty strong{display:block;margin-bottom:6px;color:#b9c9da;font-size:.72rem}
        .compute-search{display:flex;gap:8px;padding:0 18px 18px}
        .compute-search input{flex:1;min-width:0;border:1px solid rgba(151,178,211,.2);border-radius:4px;background:#080f19;color:var(--text);padding:9px 10px;font: .62rem var(--mono);outline:none}
        .compute-search button{min-height:34px;padding:0 12px;border:1px solid rgba(140,232,255,.25);border-radius:4px;background:rgba(140,232,255,.05);color:#a9eaf7;font-size:.6rem;cursor:pointer}
        .compute-search-error{margin:0 18px 12px;color:#e8b0b0;font-size:.62rem;line-height:1.6}
        @media(max-width:900px){.compute-layout{grid-template-columns:1fr}.compute-hero{align-items:flex-start;flex-direction:column}}
        @media(max-width:560px){.compute-screen{padding-top:8px}.compute-body{padding:14px}.cmp-modes{grid-template-columns:1fr}.compute-foot{align-items:stretch;flex-direction:column}.compute-submit{width:100%}.compute-panel-head{padding:14px}}
        @media(prefers-reduced-motion:reduce){.cmp-spinner{animation:none}}
      `}</style>

      <header className="compute-hero">
        <div>
          <span className="eyebrow">AXYRON ATOMIC / COMPUTE</span>
          <h1>Compute workspace<span style={{ color: "var(--accent)" }}>.</span></h1>
          <p>Selecciona un modelo aprobado, describe la instrucción y envía un trabajo al motor de cómputo. La cuota se verifica antes de reservar cualquier ejecución.</p>
        </div>
        <div className="compute-hero-status">PLAN GRATUITO · SESIÓN AUTENTICADA</div>
      </header>

      <div className="compute-layout">
        <section className="compute-panel" aria-label="Nueva ejecución">
          <div className="compute-panel-head">
            <span>01 / NUEVA EJECUCIÓN</span>
            <b>SECURE CHANNEL</b>
          </div>

          {created && (
            <div className="compute-created" role="status" aria-live="polite">
              Trabajo creado: <code>{created.id}</code>
              <Link to={`/app/compute/jobs/${created.id}`}>Ver estado ↗</Link>
            </div>
          )}

          <div className="compute-body">
            <AsyncSection
              state={catalogState}
              loadingLabel="Cargando catálogo de modelos…"
              onRetry={() => void loadCatalog()}
              error={
                <ErrorNotice
                  code={catalogError.code}
                  message={catalogError.message}
                  requestId={catalogError.requestId}
                />
              }
              empty="El catálogo no tiene modelos aprobados disponibles ahora mismo."
            >
              <form onSubmit={submit} noValidate>
                <label className="compute-field">
                  <span className="compute-field-label">Modelo</span>
                  <select
                    className="compute-select"
                    value={modelId}
                    onChange={(event) => setModelId(event.target.value)}
                    disabled={busy || models.length === 0}
                  >
                    {models.map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.name} {model.version ? `v${model.version}` : ""}
                      </option>
                    ))}
                  </select>
                  <span className="compute-help">
                    {(() => {
                      const selected = models.find((model) => model.id === modelId);
                      if (!selected) return "Selecciona un modelo del catálogo aprobado.";
                      const details = [
                        selected.license ? `Licencia: ${selected.license}` : null,
                        selected.contextLength ? `Contexto: ${selected.contextLength.toLocaleString("es-ES")} tokens` : null,
                        selected.minVramMb ? `VRAM mínima: ${selected.minVramMb.toLocaleString("es-ES")} MB` : null,
                        selected.runtime ? `Runtime: ${selected.runtime}` : null,
                      ].filter(Boolean);
                      return details.length ? details.join(" · ") : `ID: ${selected.id}`;
                    })()}
                  </span>
                </label>

                <ModeSelector
                  value={mode}
                  onChange={setMode}
                  availability={availability}
                  disabled={busy}
                />

                <label className="compute-field">
                  <span className="compute-field-label" id="compute-prompt-label">Instrucción</span>
                  <textarea
                    className="compute-textarea"
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value.slice(0, COMPUTE_MAX_PROMPT_LENGTH))}
                    maxLength={COMPUTE_MAX_PROMPT_LENGTH}
                    rows={5}
                    disabled={busy}
                    aria-labelledby="compute-prompt-label"
                    aria-describedby="compute-prompt-help"
                    placeholder="Describe con precisión la tarea que debe ejecutar el modelo…"
                  />
                  <span className="compute-help" id="compute-prompt-help">
                    Se envía como <code>request.prompt</code>. El motor puede rechazar solicitudes fuera de política.
                  </span>
                </label>

                <div className="compute-foot">
                  <span className="compute-counter">
                    {prompt.length.toLocaleString("es-ES")} / {COMPUTE_MAX_PROMPT_LENGTH.toLocaleString("es-ES")} caracteres
                  </span>
                  <button
                    type="submit"
                    className="compute-submit"
                    disabled={!gate.allowed}
                    aria-describedby={gate.reason ? "compute-submit-reason" : undefined}
                  >
                    {busy ? "Enviando trabajo…" : "Enviar trabajo ↗"}
                  </button>
                </div>
                {gate.reason && (
                  <p className="compute-submit-reason" id="compute-submit-reason" role="status">
                    {gate.reason}
                  </p>
                )}
              </form>
            </AsyncSection>

            {submitError && (
              <ErrorNotice
                code={submitError.code}
                message={submitError.message}
                requestId={submitError.requestId}
                onRetry={() => void submit(new Event("submit") as unknown as FormEvent)}
                retryLabel="Reintentar envío"
              />
            )}
          </div>
        </section>

        <aside className="compute-panel" aria-label="Estado de cuenta y ejecuciones">
          <div className="compute-panel-head">
            <span>02 / CUOTA</span>
            <button type="button" className="cmp-button" onClick={() => void loadQuota()} disabled={quotaLoading}>
              {quotaLoading ? "Consultando…" : "↻ Actualizar"}
            </button>
          </div>
          {quotaError ? (
            <ErrorNotice
              code={quotaError.code}
              message={quotaError.message}
              requestId={quotaError.requestId}
              onRetry={() => void loadQuota()}
            />
          ) : (
            <QuotaMeter quota={quota} loading={quotaLoading} />
          )}

          <div className="compute-panel-head">
            <span>03 / TUS EJECUCIONES</span>
          </div>
          <div className="compute-empty">
            <strong>El listado todavía no está disponible.</strong>
            La API todavía no expone un historial de ejecuciones de usuario. Puedes consultar un trabajo concreto con su identificador UUID.
          </div>
          <form className="compute-search" onSubmit={search} noValidate>
            <label htmlFor="compute-job-search" className="compute-field-label" style={{ position: "absolute", left: "-9999px" }}>
              Buscar trabajo por ID
            </label>
            <input
              id="compute-job-search"
              value={searchId}
              onChange={(event) => {
                setSearchId(event.target.value);
                if (searchError) setSearchError("");
              }}
              placeholder="Buscar trabajo por ID (UUID)"
              aria-label="Buscar trabajo por ID"
              aria-describedby={searchError ? "compute-search-error" : undefined}
              aria-invalid={searchError ? true : undefined}
              spellCheck={false}
              autoComplete="off"
            />
            <button type="submit">Buscar</button>
          </form>
          {searchError && (
            <p className="compute-search-error" id="compute-search-error" role="alert">
              {searchError}
            </p>
          )}
        </aside>
      </div>
    </section>
  );
}
