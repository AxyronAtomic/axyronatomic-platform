import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";

type Job = {
  id: string;
  status: string;
  provider?: string;
  reservedCredits?: number | string;
  reserved_credits?: number | string;
  consumedCredits?: number | string;
  consumed_credits?: number | string;
  error?: string | null;
  createdAt?: string | Date;
  created_at?: string | Date;
  result_json?: unknown;
  resultJson?: unknown;
};

type Message = { id: number; role: "user" | "system"; text: string };

const statusLabel: Record<string, string> = {
  queued: "En cola", pending: "Pendiente", running: "Procesando", processing: "Procesando",
  succeeded: "Completado", failed: "Fallido", canceled: "Cancelado", cancelled: "Cancelado",
};

function jobStatus(status: string) {
  const normalized = String(status || "unknown").toLowerCase();
  return statusLabel[normalized] || "Estado no disponible";
}

function formatDate(value?: string | Date) {
  if (!value) return "Fecha no disponible";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Fecha no disponible" : date.toLocaleString();
}

export function ChatPage() {
  const [conv, setConv] = useState("");
  const [text, setText] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [busy, setBusy] = useState(false);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [syncing, setSyncing] = useState("");
  const [canceling, setCanceling] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const loadJobs = useCallback(async () => {
    setLoadingJobs(true);
    try {
      const result = await api("/api/inference/jobs", { auth: true });
      if (!result.ok) throw new Error(result.error || "No se pudo consultar el historial");
      setJobs(Array.isArray(result.jobs) ? result.jobs : []);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo consultar el historial");
    } finally {
      setLoadingJobs(false);
    }
  }, []);

  useEffect(() => { void loadJobs(); }, [loadJobs]);

  async function ensureConversation() {
    if (conv) return conv;
    const result = await api("/api/chat/conversations", {
      method: "POST", body: JSON.stringify({ title: "Chat" }), auth: true,
    });
    if (!result.ok || !result.conversation?.id) throw new Error(result.error || "No se pudo iniciar la conversación");
    setConv(result.conversation.id);
    return result.conversation.id as string;
  }

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const prompt = text.trim();
    if (busy || !prompt) return;
    setBusy(true);
    setNotice("");
    setError("");
    setMessages(current => [...current, { id: Date.now(), role: "user", text: prompt }]);
    try {
      const conversationId = await ensureConversation();
      const result = await api(`/api/chat/conversations/${conversationId}/messages`, {
        method: "POST", body: JSON.stringify({ content: prompt, maxTokens: 512 }), auth: true,
      });
      if (!result.ok) {
        setMessages(current => [...current, { id: Date.now() + 1, role: "system", text: `Solicitud rechazada: ${result.error || "request_failed"}${result.balance !== undefined ? ` · saldo disponible: ${result.balance}` : ""}` }]);
        setText(prompt);
      } else if (result.inference === "submitted" && result.jobId) {
        setMessages(current => [...current, { id: Date.now() + 1, role: "system", text: `Solicitud recibida. Trabajo ${result.jobId} enviado al proveedor; el resultado todavía no está confirmado.` }]);
        setText("");
        setNotice("Solicitud enviada. Consulta el trabajo para comprobar si el proveedor ya entregó un resultado.");
        await loadJobs();
      } else {
        setMessages(current => [...current, { id: Date.now() + 1, role: "system", text: `Estado: ${result.inference || "sin resultado"}.${result.reason ? ` Motivo: ${result.reason}.` : ""} No se ha confirmado una respuesta utilizable.` }]);
        await loadJobs();
      }
    } catch (err) {
      setMessages(current => [...current, { id: Date.now() + 1, role: "system", text: err instanceof Error ? err.message : "Error al enviar la solicitud" }]);
      setText(prompt);
    } finally {
      setBusy(false);
    }
  }

  async function syncJob(id: string) {
    if (syncing) return;
    setSyncing(id);
    setError("");
    setNotice("");
    try {
      const result = await api(`/api/inference/jobs/${encodeURIComponent(id)}/sync`, { method: "POST", auth: true });
      if (!result.ok) throw new Error(result.error || "No se pudo consultar el proveedor");
      const detail = await api(`/api/inference/jobs/${encodeURIComponent(id)}`, { auth: true });
      const job = detail.ok ? detail.job : null;
      const state = job?.status || result.sync || "pendiente";
      const output = job?.result_json ?? job?.resultJson;
      const outputText = typeof output === "string" ? output : output ? JSON.stringify(output) : "";
      setMessages(current => [...current, {
        id: Date.now(), role: "system",
        text: state === "succeeded" && outputText
          ? `Resultado confirmado: ${outputText}`
          : state === "failed"
            ? `El proveedor informó un fallo. La reserva de créditos debe liberarse según el estado del trabajo. ${job?.error || ""}`
            : `El trabajo sigue en estado: ${jobStatus(state)}. No se mostrará una respuesta hasta que exista un resultado confirmado y utilizable.`,
      }]);
      setNotice(state === "succeeded" ? "Resultado confirmado por el servicio." : "Estado del trabajo actualizado.");
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al consultar el trabajo");
    } finally {
      setSyncing("");
    }
  }

  async function cancelJob(id: string) {
    if (canceling) return;
    setCanceling(id);
    setError("");
    try {
      const result = await api(`/api/inference/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", auth: true });
      if (!result.ok) throw new Error(result.error || "No se pudo cancelar el trabajo");
      setNotice("Solicitud de cancelación procesada. Actualizando el estado y la reserva.");
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cancelar el trabajo");
    } finally {
      setCanceling("");
    }
  }

  return <section className="chat-screen">
    <style>{`
      .chat-screen{max-width:1180px;margin:0 auto;padding:26px 0 50px;color:var(--text)}
      .chat-hero{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;padding:26px 0 30px;border-bottom:1px solid var(--line)}
      .chat-hero h1{margin:0;font-size:clamp(2.2rem,5vw,3.7rem);letter-spacing:-.075em;line-height:1.02}
      .chat-hero p{max-width:620px;color:var(--muted);font-size:.85rem;line-height:1.8;margin:16px 0 0}
      .chat-status{display:flex;align-items:center;gap:9px;padding:10px 13px;border:1px solid rgba(140,232,255,.2);background:rgba(140,232,255,.045);color:#a8dce8;font:500 .57rem var(--mono);letter-spacing:.1em;white-space:nowrap}
      .chat-status i{width:7px;height:7px;border-radius:50%;background:#71d8b6;box-shadow:0 0 12px #71d8b6}
      .chat-layout{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(270px,.8fr);gap:18px;margin-top:22px;align-items:start}
      .chat-workspace,.chat-jobs{min-width:0;border:1px solid var(--line);background:linear-gradient(145deg,rgba(17,25,38,.94),rgba(8,13,22,.97));box-shadow:0 22px 65px rgba(0,0,0,.16)}
      .chat-panel-head{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:17px 19px;border-bottom:1px solid var(--line);color:#8fa2b8;font:500 .55rem var(--mono);letter-spacing:.12em}
      .chat-panel-head b{color:var(--accent);font-weight:500}
      .chat-log{min-height:340px;max-height:520px;overflow:auto;padding:22px;display:flex;flex-direction:column;gap:13px}
      .chat-empty{min-height:290px;display:grid;align-content:center;justify-items:center;text-align:center;gap:11px;background:radial-gradient(ellipse at 50% 45%,rgba(65,151,196,.09),transparent 60%)}
      .chat-empty-mark{display:grid;place-items:center;width:58px;height:58px;margin-bottom:9px;border:1px solid rgba(140,232,255,.25);color:var(--accent);font-size:1.6rem;clip-path:polygon(50% 0,100% 28%,100% 72%,50% 100%,0 72%,0 28%);background:rgba(140,232,255,.055)}
      .chat-empty strong{font-size:1rem;letter-spacing:-.025em}
      .chat-empty span{color:var(--muted);font-size:.74rem;line-height:1.7}
      .chat-message{max-width:88%;padding:14px 16px;border:1px solid var(--line);background:rgba(255,255,255,.025);animation:rise-in .25s both}
      .chat-message.user{align-self:flex-end;border-color:rgba(140,232,255,.2);background:linear-gradient(135deg,rgba(39,107,139,.2),rgba(16,26,40,.8))}
      .chat-message>span{color:var(--accent);font:500 .52rem var(--mono);letter-spacing:.13em}
      .chat-message p{margin:8px 0 0;color:#d4dfed;font-size:.78rem;line-height:1.8;overflow-wrap:anywhere;white-space:pre-wrap}
      .chat-composer{padding:17px;border-top:1px solid var(--line);background:rgba(3,8,15,.48)}
      .chat-composer textarea{display:block;width:100%;min-height:104px;resize:vertical;border:1px solid rgba(151,178,211,.2);border-radius:5px;background:#080f19;color:var(--text);padding:14px;font: .8rem/1.7 "Manrope",sans-serif;outline:none;transition:border-color .2s,box-shadow .2s}
      .chat-composer textarea:focus{border-color:rgba(140,232,255,.65);box-shadow:0 0 0 3px rgba(140,232,255,.08)}
      .chat-composer-foot{display:flex;justify-content:space-between;align-items:center;gap:14px;margin-top:12px}
      .chat-composer-foot span{color:#71849a;font-size:.62rem;line-height:1.5}
      .chat-submit{min-height:43px;padding:0 17px;border:1px solid var(--accent);border-radius:4px;background:var(--accent);color:#07111a;font-size:.72rem;font-weight:800;transition:transform .2s,box-shadow .2s}
      .chat-submit:hover:not(:disabled){transform:translateY(-2px);box-shadow:0 8px 25px rgba(71,200,238,.18)}
      .chat-submit:disabled{opacity:.48;cursor:not-allowed}
      .chat-jobs-list{display:grid;gap:0}
      .chat-job{padding:15px 17px;border-bottom:1px solid rgba(163,190,222,.1)}
      .chat-job:last-child{border-bottom:0}
      .chat-job-top{display:flex;justify-content:space-between;align-items:center;gap:10px}
      .chat-job-top code{color:#a9c5d9;font: .57rem var(--mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .chat-job-status{padding:5px 7px;border:1px solid rgba(140,232,255,.18);color:#a8dce8;background:rgba(140,232,255,.045);font:500 .49rem var(--mono);white-space:nowrap}
      .chat-job-status.done{border-color:rgba(101,214,178,.22);color:#8ce2c8;background:rgba(89,208,174,.055)}
      .chat-job-status.bad{border-color:rgba(239,150,150,.22);color:#e8a7a7;background:rgba(239,120,120,.05)}
      .chat-job-meta{display:flex;justify-content:space-between;gap:10px;margin-top:9px;color:#74879c;font-size:.59rem}
      .chat-job-actions{display:flex;gap:8px;margin-top:12px}
      .chat-job-actions button,.chat-refresh{padding:8px 10px;border:1px solid rgba(140,232,255,.2);border-radius:4px;background:rgba(140,232,255,.045);color:#a9eaf7;font-size:.59rem;transition:background .2s,border-color .2s}
      .chat-job-actions button:hover:not(:disabled),.chat-refresh:hover{border-color:rgba(140,232,255,.5);background:rgba(140,232,255,.1)}
      .chat-job-actions button:disabled{opacity:.45;cursor:wait}
      .chat-notice,.chat-error{margin-top:14px;padding:12px 14px;border:1px solid rgba(140,232,255,.17);background:rgba(140,232,255,.04);color:#a9d9e7;font-size:.68rem;line-height:1.7}
      .chat-error{border-color:rgba(239,150,150,.22);background:rgba(239,120,120,.045);color:#e8b0b0}
      .chat-jobs-empty{padding:28px 18px;text-align:center;color:#8395aa;font-size:.7rem;line-height:1.8}
      @media(max-width:850px){.chat-layout{grid-template-columns:1fr}.chat-hero{align-items:flex-start;flex-direction:column}.chat-status{white-space:normal}}
      @media(max-width:560px){.chat-screen{padding-top:8px}.chat-hero{padding-top:20px}.chat-log{min-height:280px;padding:15px}.chat-message{max-width:96%}.chat-composer{padding:13px}.chat-composer-foot{align-items:stretch;flex-direction:column}.chat-submit{width:100%}.chat-panel-head{padding:14px}}
      @media(prefers-reduced-motion:reduce){.chat-message{animation:none}}
    `}</style>

    <header className="chat-hero">
      <div>
        <span className="eyebrow">AXYRON ATOMIC / INFERENCE ENGINE</span>
        <h1>Inference workspace<span style={{color:"var(--accent)"}}>.</span></h1>
        <p>Un espacio privado para enviar instrucciones, seguir trabajos y consultar resultados confirmados. No se generan respuestas ficticias.</p>
      </div>
      <div className="chat-status"><i /> SESIÓN AUTENTICADA</div>
    </header>

    <div className="chat-layout">
      <section className="chat-workspace" aria-label="Consola de inferencia">
        <div className="chat-panel-head"><span>01 / CONSOLE</span><b>SECURE CHANNEL</b></div>
        <div className="chat-log" aria-live="polite">
          {messages.length ? messages.map(message => <article className={`chat-message ${message.role === "user" ? "user" : "system"}`} key={message.id}>
            <span>{message.role === "user" ? "TU INSTRUCCIÓN" : "ESTADO DEL SISTEMA"}</span><p>{message.text}</p>
          </article>) : <div className="chat-empty">
            <div className="chat-empty-mark">◈</div>
            <strong>Prepara tu primera solicitud</strong>
            <span>Describe lo que necesitas. El sistema verificará el acceso y el saldo antes de procesarla.</span>
          </div>}
        </div>
        <form onSubmit={send} className="chat-composer">
          <textarea aria-label="Instrucción para inferencia" value={text} onChange={event => setText(event.target.value)} required rows={3} disabled={busy} maxLength={16000} placeholder="Escribe una instrucción clara y específica…" />
          <div className="chat-composer-foot"><span>{text.length.toLocaleString()} / 16.000 caracteres · Máximo 512 tokens de salida</span><button className="chat-submit" type="submit" disabled={busy || !text.trim()}>{busy ? "Enviando solicitud…" : "Enviar al motor ↗"}</button></div>
        </form>
      </section>

      <aside className="chat-jobs" aria-label="Historial de trabajos">
        <div className="chat-panel-head"><span>02 / JOB MONITOR</span><button className="chat-refresh" type="button" onClick={() => void loadJobs()} disabled={loadingJobs}>{loadingJobs ? "Actualizando…" : "↻ Actualizar"}</button></div>
        {loadingJobs && jobs.length === 0 ? <div className="chat-jobs-empty">Consultando trabajos de esta cuenta…</div>
          : jobs.length === 0 ? <div className="chat-jobs-empty">Todavía no hay trabajos registrados. Cuando envíes una solicitud, su estado aparecerá aquí.</div>
          : <div className="chat-jobs-list">{jobs.map(job => {
            const status = String(job.status || "unknown").toLowerCase();
            const terminal = ["succeeded","failed","canceled","cancelled"].includes(status);
            const badgeClass = status === "succeeded" ? "done" : ["failed","canceled","cancelled"].includes(status) ? "bad" : "";
            const reserved = job.reservedCredits ?? job.reserved_credits;
            const created = job.createdAt ?? job.created_at;
            return <article className="chat-job" key={job.id}>
              <div className="chat-job-top"><code title={job.id}>{job.id}</code><span className={`chat-job-status ${badgeClass}`}>{jobStatus(status)}</span></div>
              <div className="chat-job-meta"><span>{formatDate(created)}</span><span>{reserved ?? "—"} créditos reservados</span></div>
              {!terminal && <div className="chat-job-actions">
                <button type="button" onClick={() => void syncJob(job.id)} disabled={!!syncing || !!canceling}>{syncing === job.id ? "Consultando…" : "Consultar resultado"}</button>
                <button type="button" onClick={() => void cancelJob(job.id)} disabled={!!syncing || !!canceling}>{canceling === job.id ? "Cancelando…" : "Cancelar"}</button>
              </div>}
              {terminal && status === "succeeded" && <div className="chat-job-meta"><span>Resultado confirmado por el proveedor</span><span>{job.consumedCredits ?? job.consumed_credits ?? "—"} consumidos</span></div>}
              {terminal && status === "failed" && job.error && <div className="chat-job-meta"><span>{job.error}</span></div>}
            </article>;
          })}</div>}
      </aside>
    </div>
    {notice && <div className="chat-notice" role="status">{notice}</div>}
    {error && <div className="chat-error" role="alert">{error}</div>}
  </section>;
}
