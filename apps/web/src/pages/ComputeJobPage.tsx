import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../lib/api";
import { AsyncSection, type AsyncSectionState } from "../components/compute/AsyncSection";
import { ErrorNotice } from "../components/compute/ErrorNotice";
import { JobStatusBadge } from "../components/compute/JobStatusBadge";
import { JobTimeline } from "../components/compute/JobTimeline";
import {
  formatDuration,
  formatTimestamp,
  isActiveJobStatus,
  isUuid,
  type ComputeJob,
  type ComputeJobEvent,
} from "../lib/compute";

type ErrorState = { code?: string; message?: string; requestId?: string };

const POLL_INTERVAL_MS = 4000;

export function ComputeJobPage() {
  const { id } = useParams<{ id: string }>();
  const validId = isUuid(id);
  const jobId = validId ? String(id).toLowerCase() : "";

  const [job, setJob] = useState<ComputeJob | null>(null);
  const [events, setEvents] = useState<ComputeJobEvent[]>([]);
  const [state, setState] = useState<AsyncSectionState>(validId ? "loading" : "error");
  const [error, setError] = useState<ErrorState>(
    validId ? {} : { message: "El identificador de la URL no es un UUID válido. No se ha consultado la API." },
  );
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    setJob(null);
    setEvents([]);
    if (!validId) {
      setState("error");
      setError({ message: "El identificador de la URL no es un UUID válido. No se ha consultado la API." });
      return;
    }
    setState("loading");
    setError({});
  }, [jobId, validId]);

  const load = useCallback(async (silent = false) => {
    if (!jobId) return;
    if (!silent) setState("loading");
    try {
      const result = await api<{ job?: ComputeJob; events?: ComputeJobEvent[] }>(
        `/api/compute/jobs/${encodeURIComponent(jobId)}`,
        { auth: true },
      );
      if (!mounted.current) return;
      if (!result.ok || !result.job) {
        setError({ code: result.error, requestId: result.requestId });
        if (!result.job) setJob(null);
        setState("error");
        return;
      }
      setJob(result.job);
      setEvents(Array.isArray(result.events) ? result.events : []);
      setError({});
      setState("ready");
    } catch (err) {
      if (!mounted.current) return;
      setError({ message: err instanceof Error ? err.message : "No se pudo consultar el trabajo." });
      setState("error");
    }
  }, [jobId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Polling solo mientras el trabajo está activo; los estados terminales no se consultan más.
  useEffect(() => {
    if (!job || !isActiveJobStatus(job.status)) return;
    const timer = window.setInterval(() => {
      void load(true);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [job?.status, load]);

  const status = job?.status ? job.status.toLowerCase() : "";
  const terminal = Boolean(job) && !isActiveJobStatus(status);

  return (
    <section className="compute-job-screen">
      <style>{`
        .compute-job-screen{max-width:1080px;margin:0 auto;padding:26px 0 50px;color:var(--text)}
        .compute-job-hero{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;padding:26px 0 26px;border-bottom:1px solid var(--line)}
        .compute-job-hero h1{margin:0;font-size:clamp(2rem,4.4vw,3.2rem);letter-spacing:-.06em;line-height:1.04}
        .compute-job-hero p{max-width:620px;color:var(--muted);font-size:.82rem;line-height:1.8;margin:12px 0 0}
        .compute-job-back{color:#8fa2b8;font:500 .56rem var(--mono);letter-spacing:.1em;text-decoration:none;white-space:nowrap}
        .compute-job-back:hover{color:var(--accent)}
        .compute-job-panel{margin-top:20px;border:1px solid var(--line);background:linear-gradient(145deg,rgba(17,25,38,.94),rgba(8,13,22,.97));box-shadow:0 22px 65px rgba(0,0,0,.16)}
        .compute-job-head{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;padding:17px 19px;border-bottom:1px solid var(--line);color:#8fa2b8;font:500 .55rem var(--mono);letter-spacing:.12em}
        .compute-job-head strong{color:var(--text);font:500 .66rem var(--mono);letter-spacing:.02em;overflow:hidden;text-overflow:ellipsis}
        .compute-job-body{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(250px,.8fr);gap:0}
        .compute-job-details{padding:18px 20px;border-right:1px solid var(--line)}
        .compute-job-facts{display:grid;grid-template-columns:auto 1fr;gap:7px 16px;margin:0;font-size:.68rem;line-height:1.6}
        .compute-job-facts dt{color:#7f93a9;font:500 .54rem var(--mono);letter-spacing:.08em;text-transform:uppercase}
        .compute-job-facts dd{margin:0;color:#cfdae7;overflow-wrap:anywhere}
        .compute-job-facts code{color:#a9c5d9;font: .62rem var(--mono)}
        .compute-job-result{margin-top:16px;padding:14px;border:1px solid rgba(140,232,255,.16);background:rgba(140,232,255,.035)}
        .compute-job-result h2{margin:0 0 8px;font-size:.72rem}
        .compute-job-result p{margin:0;color:#8b9db1;font-size:.66rem;line-height:1.7}
        .compute-job-timeline{padding:18px 20px}
        .compute-job-timeline h2{margin:0 0 12px;color:#8fa2b8;font:500 .55rem var(--mono);letter-spacing:.12em;text-transform:uppercase}
        .cmp-timeline{list-style:none;margin:0;padding:0;display:grid;gap:0}
        .cmp-timeline-item{position:relative;display:grid;grid-template-columns:14px 1fr;gap:10px;padding:0 0 16px}
        .cmp-timeline-item:last-child{padding-bottom:0}
        .cmp-timeline-dot{width:7px;height:7px;margin-top:5px;border-radius:50%;background:var(--accent);box-shadow:0 0 10px rgba(140,232,255,.4)}
        .cmp-timeline-item:not(:last-child)::after{content:"";position:absolute;left:3px;top:16px;bottom:0;width:1px;background:rgba(140,232,255,.18)}
        .cmp-timeline-body{display:flex;flex-direction:column;gap:3px;min-width:0}
        .cmp-timeline-body strong{color:#d4dfed;font-size:.68rem;font-weight:600}
        .cmp-timeline-body time{color:#74879c;font: .56rem var(--mono)}
        .cmp-timeline-reason{color:#a9b8c8;font-size:.6rem;overflow-wrap:anywhere}
        .cmp-badge{display:inline-flex;align-items:center;padding:4px 7px;border:1px solid rgba(140,232,255,.18);color:#a8dce8;font:500 .5rem var(--mono);letter-spacing:.08em;text-transform:uppercase;white-space:nowrap}
        .cmp-badge-success{border-color:rgba(140,230,180,.28);color:#9ee2b9}
        .cmp-badge-danger{border-color:rgba(239,150,150,.3);color:#e8b0b0}
        .cmp-badge-active{border-color:rgba(140,232,255,.4);color:#a9eaf7}
        .cmp-badge-info{border-color:rgba(190,200,240,.28);color:#c3cff0}
        .cmp-state{display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:16px;border:1px solid var(--line);color:#8b9db1;font-size:.68rem;line-height:1.7}
        .cmp-state-error{border-color:rgba(239,150,150,.24);color:#e8b0b0}
        .cmp-state-body{flex:1;min-width:0}
        .cmp-spinner{width:11px;height:11px;border:1px solid rgba(140,232,255,.3);border-top-color:var(--accent);border-radius:50%;animation:cmp-spin 1s linear infinite}
        @keyframes cmp-spin{to{transform:rotate(360deg)}}
        .cmp-button{min-height:32px;padding:0 12px;border:1px solid rgba(140,232,255,.25);border-radius:4px;background:rgba(140,232,255,.05);color:#a9eaf7;font-size:.6rem;cursor:pointer}
        .cmp-button:hover{border-color:var(--accent)}
        .cmp-notice{margin:16px 18px;padding:12px 14px;border:1px solid rgba(140,232,255,.17);background:rgba(140,232,255,.04);color:#a9d9e7;font-size:.68rem;line-height:1.7}
        .cmp-notice p{margin:0}
        .cmp-notice-error{border-color:rgba(239,150,150,.22);color:#e8b0b0}
        .cmp-notice-code{color:#b9a2a2;font-size:.6rem;margin-top:6px}
        .cmp-notice-details{margin-top:8px;font-size:.6rem}
        .cmp-notice-details summary{cursor:pointer}
        .cmp-notice-details code{display:block;margin-top:6px;overflow-wrap:anywhere;color:#a9c5d9}
        .compute-job-live{margin:14px 18px 0;color:#7f93a9;font: .56rem var(--mono);letter-spacing:.06em}
        @media(max-width:820px){.compute-job-body{grid-template-columns:1fr}.compute-job-details{border-right:0;border-bottom:1px solid var(--line)}}
        @media(prefers-reduced-motion:reduce){.cmp-spinner{animation:none}}
      `}</style>

      <header className="compute-job-hero">
        <div>
          <span className="eyebrow">AXYRON ATOMIC / COMPUTE · JOB</span>
          <h1>Trabajo de cómputo<span style={{ color: "var(--accent)" }}>.</span></h1>
          <p>Sigue el estado del trabajo, su cola y los eventos registrados por el motor. La ejecución se actualiza automáticamente mientras está activa.</p>
        </div>
        <Link to="/app/compute" className="compute-job-back">← VOLVER A COMPUTE</Link>
      </header>

      <div className="compute-job-panel">
        <div className="compute-job-head">
          <span>
            {validId ? <>JOB · <strong title={jobId}>{jobId}</strong></> : "IDENTIFICADOR NO VÁLIDO"}
          </span>
          {job && <JobStatusBadge status={job.status} />}
        </div>

        {state === "loading" && (
          <AsyncSection state="loading" loadingLabel="Consultando trabajo…" />
        )}

        {state === "error" && (
          <>
            <ErrorNotice
              code={error.code}
              message={error.message}
              requestId={error.requestId}
              onRetry={validId ? () => void load() : undefined}
              retryLabel="Reintentar consulta"
            />
            {!validId && <p className="compute-job-live">Corrige el identificador o vuelve al portal Compute para buscar otro trabajo.</p>}
          </>
        )}

        {state === "ready" && job && (
          <div className="compute-job-body">
            <div className="compute-job-details">
              <dl className="compute-job-facts">
                <dt>Estado</dt><dd>{status || "no disponible"}</dd>
                <dt>Modelo</dt><dd>{job.modelName || job.modelId || "no disponible"}</dd>
                {job.modelVersion && <><dt>Versión</dt><dd>{job.modelVersion}</dd></>}
                {job.modelRuntime && <><dt>Runtime</dt><dd><code>{job.modelRuntime}</code></dd></>}
                <dt>Creado</dt><dd>{formatTimestamp(job.createdAtMs)}</dd>
                <dt>Actualizado</dt><dd>{formatTimestamp(job.updatedAtMs)}</dd>
                {job.startedAtMs != null && <><dt>Inicio</dt><dd>{formatTimestamp(job.startedAtMs)}</dd></>}
                {job.completedAtMs != null && <><dt>Fin</dt><dd>{formatTimestamp(job.completedAtMs)}</dd></>}
                {job.startedAtMs != null && job.completedAtMs != null && (
                  <><dt>Duración</dt><dd>{formatDuration(job.completedAtMs - job.startedAtMs)}</dd></>
                )}
                <dt>Intentos</dt><dd>{job.attempts ?? 0} / {job.maxAttempts ?? 1}</dd>
                {job.errorCode && <><dt>Error</dt><dd><code>{job.errorCode}</code>{job.errorMessage ? ` · ${job.errorMessage}` : ""}</dd></>}
              </dl>

              <section className="compute-job-result" aria-label="Resultado del trabajo">
                <h2>Resultado</h2>
                {terminal && status === "succeeded" && job.resultBytes != null ? (
                  <p>
                    El motor registró un resultado de {job.resultBytes.toLocaleString("es-ES")} bytes.
                    La API actual no devuelve el contenido del resultado; esta vista no lo inventa.
                  </p>
                ) : terminal && status === "succeeded" ? (
                  <p>El trabajo terminó correctamente pero no hay resultado registrado.</p>
                ) : (
                  <p>Resultado no disponible en la respuesta actual.</p>
                )}
              </section>
            </div>

            <div className="compute-job-timeline">
              <h2>Eventos ({events.length})</h2>
              {events.length ? (
                <JobTimeline events={events} />
              ) : (
                <p className="cmp-timeline-reason">Todavía no hay eventos registrados para este trabajo.</p>
              )}
            </div>
          </div>
        )}

        {job && isActiveJobStatus(job.status) && (
          <p className="compute-job-live" role="status" aria-live="polite">
            Actualización automática cada 4 s · el sondeo se detiene al alcanzar un estado final.
          </p>
        )}
      </div>
    </section>
  );
}
