import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";

type Job = {
  id: string; status: string; provider?: string;
  modelName?: string; modelId?: string | null;
  estimatedCostCredits?: number | string;
  reservedCredits?: number | string; reserved_credits?: number | string;
  consumedCredits?: number | string; consumed_credits?: number | string;
  error?: string | null; lastProviderStatus?: string | null;
  workerAttempts?: number; workerSessionId?: string | null;
  queueMs?: number | null; queueWaitMs?: number | null;
  executionMs?: number | null; totalMs?: number | null;
  createdAt?: string | Date; created_at?: string | Date;
  result_json?: unknown; resultJson?: unknown;
};
type Message = { id: string | number; role: "user" | "system" | "assistant"; text: string };
type Conversation = { id: string; title?: string; createdAt?: string | Date; created_at?: string | Date };
type Model = { id: string; name: string; provider?: string | null; contextLength?: number | null; pricing?: Record<string, unknown> | null; capabilities?: Record<string, unknown>; automatic?: boolean };

const statusLabel: Record<string, string> = {
  queued: "En cola", pending: "Pendiente", running: "Procesando", processing: "Procesando",
  succeeded: "Completado", failed: "Fallido", canceled: "Cancelado", cancelled: "Cancelado",
};
function jobStatus(status: string) { return statusLabel[String(status || "unknown").toLowerCase()] || "Estado no disponible"; }
function formatDate(value?: string | Date) {
  if (!value) return "Fecha no disponible";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Fecha no disponible" : date.toLocaleString();
}
function formatDuration(value?: number | null) {
  if (value == null || !Number.isFinite(value) || value < 0) return null;
  if (value < 1000) return `${Math.round(value)} ms`;
  const seconds = value / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

export function ChatPage() {
  const [conv, setConv] = useState("");
  const [text, setText] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [loadingConversations, setLoadingConversations] = useState(true);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [modelId, setModelId] = useState("auto-model");
  const [modelsLoading, setModelsLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [syncing, setSyncing] = useState("");
  const [canceling, setCanceling] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [inferenceStatus, setInferenceStatus] = useState<"checking" | "ready" | "pending" | "disconnected" | "unavailable">("checking");
  const messageLoadSequence = useRef(0);
  const trackedInferenceJobs = useRef(new Set<string>());

  const loadModels = useCallback(async () => {
    setModelsLoading(true);
    try {
      const result = await api("/api/chat/models", { auth: true });
      if (!result.ok || !Array.isArray(result.models)) throw new Error(result.error || "No se pudo cargar el catálogo");
      setModels(result.models as Model[]);
      setModelId(current => result.models.some((m: Model) => m.id === current) ? current : "auto-model");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Catálogo de modelos no disponible");
      setModels([]);
    } finally { setModelsLoading(false); }
  }, []);

  const loadConversations = useCallback(async () => {
    setLoadingConversations(true);
    try {
      const result = await api("/api/chat/conversations", { auth: true });
      if (!result.ok) throw new Error(result.error || "No se pudieron consultar las conversaciones");
      const rows = Array.isArray(result.conversations) ? result.conversations as Conversation[] : [];
      setConversations(rows);
      if (!conv && rows[0]?.id) setConv(rows[0].id);
    } catch (err) { setError(err instanceof Error ? err.message : "No se pudieron consultar las conversaciones"); }
    finally { setLoadingConversations(false); }
  }, [conv]);

  const loadConversationMessages = useCallback(async (conversationId: string) => {
    const sequence = ++messageLoadSequence.current;
    try {
      const result = await api(`/api/chat/conversations/${encodeURIComponent(conversationId)}/messages`, { auth: true });
      if (sequence !== messageLoadSequence.current) return;
      if (!result.ok) throw new Error(result.error || "No se pudieron cargar los mensajes");
      setMessages((Array.isArray(result.messages) ? result.messages : []).map((message: any) => ({
        id: String(message.id),
        role: message.role === "user" ? "user" : message.role === "system" ? "system" : "assistant",
        text: String(message.content || "")
      })));
    } catch (err) {
      if (sequence !== messageLoadSequence.current) return;
      setError(err instanceof Error ? err.message : "No se pudieron cargar los mensajes");
    }
  }, []);

  const loadJobs = useCallback(async () => {
    setLoadingJobs(true);
    try {
      const result = await api("/api/inference/jobs", { auth: true });
      if (!result.ok) throw new Error(result.error || "No se pudo consultar el historial");
      setJobs(Array.isArray(result.jobs) ? result.jobs : []);
    } catch (err) { setError(err instanceof Error ? err.message : "No se pudo consultar el historial"); }
    finally { setLoadingJobs(false); }
  }, []);

  useEffect(() => { void loadModels(); void loadJobs(); void loadConversations(); }, [loadModels, loadJobs, loadConversations]);

  useEffect(() => { if (conv) void loadConversationMessages(conv); }, [conv, loadConversationMessages]);

  // Poll only while this account has active work. When a submitted worker job
  // reaches a terminal state, reload persisted conversation messages so the
  // confirmed assistant output replaces the temporary queued notice.
  useEffect(() => {
    const active = jobs.some(job => ["reserved", "queued", "running"].includes(String(job.status || "").toLowerCase()));
    if (!active && trackedInferenceJobs.current.size === 0) return;
    const timer = window.setInterval(() => { void loadJobs(); }, 5000);
    return () => window.clearInterval(timer);
  }, [jobs, loadJobs]);

  useEffect(() => {
    const terminal = jobs.filter(job =>
      trackedInferenceJobs.current.has(job.id) &&
      ["succeeded", "failed", "canceled", "cancelled"].includes(String(job.status || "").toLowerCase())
    );
    if (!terminal.length) return;
    terminal.forEach(job => trackedInferenceJobs.current.delete(job.id));
    if (conv) void loadConversationMessages(conv);
    setNotice(terminal.some(job => String(job.status).toLowerCase() === "succeeded")
      ? "Inferencia completada. El resultado confirmado ya está en la conversación."
      : "Un trabajo de inferencia terminó sin generar una respuesta utilizable. Revisa su estado.");
  }, [jobs, conv, loadConversationMessages]);

  const refreshInferenceStatus = useCallback(async () => {
    try {
      const result = await api("/api/inference/status");
      if (!result.ok) {
        setInferenceStatus("unavailable");
        return;
      }
      const state = result.inference?.state;
      setInferenceStatus(
        state === "ready" || (result.paidExecutionAuthorized === true && result.integration === "native_gpu_worker_wired")
          ? "ready"
          : state === "worker_disconnected"
            ? "disconnected"
            : "pending",
      );
    } catch {
      setInferenceStatus("unavailable");
    }
  }, []);

  useEffect(() => {
    void refreshInferenceStatus();
    const timer = window.setInterval(() => { void refreshInferenceStatus(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [refreshInferenceStatus]);

  async function newConversation() {
    try {
      const result = await api("/api/chat/conversations", { method: "POST", body: JSON.stringify({ title: "Nueva conversación" }), auth: true });
      if (!result.ok || !result.conversation?.id) throw new Error(result.error || "No se pudo crear la conversación");
      const next = result.conversation as Conversation;
      setConversations(current => [next, ...current]);
      setConv(next.id); setMessages([]); setNotice("Nueva conversación creada."); setError("");
    } catch (err) { setError(err instanceof Error ? err.message : "No se pudo crear la conversación"); }
  }


  async function ensureConversation() {
    if (conv) return conv;
    const result = await api("/api/chat/conversations", { method: "POST", body: JSON.stringify({ title: "Chat" }), auth: true });
    if (!result.ok || !result.conversation?.id) throw new Error(result.error || "No se pudo iniciar la conversación");
    setConv(result.conversation.id);
    return result.conversation.id as string;
  }

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const prompt = text.trim();
    if (busy || !prompt) return;
    setBusy(true); setNotice(""); setError("");
    setMessages(current => [...current, { id: Date.now(), role: "user", text: prompt }]);
    try {
      const conversationId = await ensureConversation();
      const result = await api(`/api/chat/conversations/${conversationId}/messages`, {
        method: "POST",
        body: JSON.stringify({ content: prompt, modelId, maxTokens: 256 }),
        auth: true,
      });
      if (!result.ok) {
        setMessages(current => [...current, { id: Date.now() + 1, role: "system", text: `Solicitud rechazada: ${result.error || "request_failed"}${result.balance !== undefined ? ` · saldo disponible: ${result.balance}` : ""}` }]);
        setText(prompt);
      } else if (result.inference === "completed") {
        setText("");
        setNotice("Resultado confirmado por el servicio.");
        await loadConversationMessages(conversationId);
        await loadJobs();
      } else if ((result.inference === "submitted" || result.inference === "queued") && result.jobId) {
        trackedInferenceJobs.current.add(String(result.jobId));
        const queued = result.inference === "queued";
        setMessages(current => [...current, { id: Date.now() + 1, role: "system", text: queued
          ? `Solicitud recibida. Trabajo ${result.jobId} quedó en cola del worker GPU autorizado; el resultado todavía no está confirmado.`
          : `Solicitud recibida. Trabajo ${result.jobId} enviado al motor; el resultado todavía no está confirmado.` }]);
        setText(""); setNotice(queued ? "Solicitud en cola. Consulta el trabajo para comprobar el resultado." : "Solicitud enviada. Consulta el trabajo para comprobar el resultado."); await loadJobs();
      } else if (result.inference === "not_configured") {
        setMessages(current => [...current, { id: Date.now() + 1, role: "system", text: "El servicio de inferencia está disponible, pero no hay un proveedor GPU compatible/configurado. No se generó una respuesta simulada." }]);
        await loadJobs();
      } else {
        setMessages(current => [...current, { id: Date.now() + 1, role: "system", text: `Estado: ${result.inference || "sin resultado"}.${result.reason ? ` Motivo: ${result.reason}.` : ""} No se ha confirmado una respuesta utilizable.` }]);
        await loadJobs();
      }
    } catch (err) {
      setMessages(current => [...current, { id: Date.now() + 1, role: "system", text: err instanceof Error ? err.message : "Error al enviar la solicitud" }]);
      setText(prompt);
    } finally { setBusy(false); }
  }

  async function syncJob(id: string) {
    if (syncing) return;
    setSyncing(id); setError(""); setNotice("");
    try {
      const result = await api(`/api/inference/jobs/${encodeURIComponent(id)}/sync`, { method: "POST", auth: true });
      if (!result.ok) throw new Error(result.error || "No se pudo consultar el estado del trabajo");
      const detail = await api(`/api/inference/jobs/${encodeURIComponent(id)}`, { auth: true });
      const job = detail.ok ? detail.job : null;
      const state = job?.status || result.sync || "pendiente";
      if (state === "succeeded") {
        if (conv) await loadConversationMessages(conv);
        setNotice("Resultado confirmado. La conversación se ha actualizado.");
      } else {
        setMessages(current => [...current, { id: Date.now(), role: "system", text:
          state === "failed" ? `El proveedor informó un fallo. ${job?.error || ""}`
          : `El trabajo sigue en estado: ${jobStatus(state)}. No se mostrará una respuesta hasta que exista un resultado confirmado.` }]);
        setNotice("Estado del trabajo actualizado.");
      }
      trackedInferenceJobs.current.delete(id);
      await loadJobs();
    } catch (err) { setError(err instanceof Error ? err.message : "Error al consultar el trabajo"); }
    finally { setSyncing(""); }
  }

  async function cancelJob(id: string) {
    if (canceling) return;
    setCanceling(id); setError("");
    try {
      const result = await api(`/api/inference/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", auth: true });
      if (!result.ok) throw new Error(result.error || "No se pudo cancelar el trabajo");
      setNotice("Solicitud de cancelación procesada. Actualizando el estado y la reserva."); await loadJobs();
    } catch (err) { setError(err instanceof Error ? err.message : "No se pudo cancelar el trabajo"); }
    finally { setCanceling(""); }
  }

  const selectedModel = models.find(model => model.id === modelId);
  return <section className="chat-screen">
    <style>{`
      .chat-screen{max-width:1180px;margin:0 auto;padding:26px 0 50px;color:var(--text)}
      .chat-hero{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;padding:26px 0 30px;border-bottom:1px solid var(--line)}
      .chat-hero h1{margin:0;font-size:clamp(2.2rem,5vw,3.7rem);letter-spacing:-.075em;line-height:1.02}
      .chat-hero p{max-width:620px;color:var(--muted);font-size:.85rem;line-height:1.8;margin:16px 0 0}
      .chat-status{padding:10px 13px;border:1px solid rgba(140,232,255,.2);background:rgba(140,232,255,.045);color:#a8dce8;font:500 .57rem var(--mono);letter-spacing:.1em}
      .chat-layout{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(270px,.8fr);gap:18px;margin-top:22px;align-items:start}
      .chat-workspace,.chat-jobs{min-width:0;border:1px solid var(--line);background:linear-gradient(145deg,rgba(17,25,38,.94),rgba(8,13,22,.97));box-shadow:0 22px 65px rgba(0,0,0,.16)}
      .chat-panel-head{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:17px 19px;border-bottom:1px solid var(--line);color:#8fa2b8;font:500 .55rem var(--mono);letter-spacing:.12em}
      .chat-panel-head b{color:var(--accent);font-weight:500}
      .chat-log{min-height:340px;max-height:520px;overflow:auto;padding:22px;display:flex;flex-direction:column;gap:13px}
      .chat-empty{min-height:290px;display:grid;align-content:center;justify-items:center;text-align:center;gap:11px}
      .chat-empty strong{font-size:1rem}.chat-empty span{color:var(--muted);font-size:.74rem;line-height:1.7}
      .chat-message{max-width:88%;padding:14px 16px;border:1px solid var(--line);background:rgba(255,255,255,.025)}
      .chat-message.user{align-self:flex-end;border-color:rgba(140,232,255,.2);background:rgba(39,107,139,.2)}
      .chat-message>span{color:var(--accent);font:500 .52rem var(--mono);letter-spacing:.13em}
      .chat-message p{margin:8px 0 0;color:#d4dfed;font-size:.78rem;line-height:1.8;overflow-wrap:anywhere;white-space:pre-wrap}
      .chat-composer{padding:17px;border-top:1px solid var(--line);background:rgba(3,8,15,.48)}
      .chat-composer textarea,.chat-model-select{display:block;width:100%;border:1px solid rgba(151,178,211,.2);border-radius:5px;background:#080f19;color:var(--text);padding:13px;font: .8rem/1.7 "Manrope",sans-serif;outline:none}
      .chat-composer textarea{min-height:104px;resize:vertical}
      .chat-model-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:end;margin-bottom:12px}
      .chat-model-field label{display:block;margin-bottom:6px;color:#91a5ba;font:500 .55rem var(--mono);letter-spacing:.1em}
      .chat-model-help{margin-top:6px;color:#7f93a9;font-size:.62rem}
      .chat-composer-foot{display:flex;justify-content:space-between;align-items:center;gap:14px;margin-top:12px}
      .chat-composer-foot span{color:#71849a;font-size:.62rem;line-height:1.5}
      .chat-submit{min-height:43px;padding:0 17px;border:1px solid var(--accent);border-radius:4px;background:var(--accent);color:#07111a;font-size:.72rem;font-weight:800}
      .chat-submit:disabled{opacity:.48;cursor:not-allowed}
      .chat-conversations{max-height:230px;overflow:auto;border-bottom:1px solid var(--line)}
      .chat-conversation{display:flex;width:100%;justify-content:space-between;gap:10px;padding:11px 14px;border:0;border-bottom:1px solid rgba(163,190,222,.08);background:transparent;color:var(--text);text-align:left;cursor:pointer}
      .chat-conversation:hover,.chat-conversation.active{background:rgba(140,232,255,.055)}
      .chat-conversation strong{font-size:.65rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.chat-conversation span{color:#71849a;font-size:.52rem;white-space:nowrap}
      .chat-jobs-list{display:grid}.chat-job{padding:15px 17px;border-bottom:1px solid rgba(163,190,222,.1)}
      .chat-job-top{display:flex;justify-content:space-between;align-items:center;gap:10px}
      .chat-job-top code{color:#a9c5d9;font: .57rem var(--mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .chat-job-status{padding:5px 7px;border:1px solid rgba(140,232,255,.18);color:#a8dce8;font:500 .49rem var(--mono);white-space:nowrap}
      .chat-job-meta{display:flex;justify-content:space-between;gap:10px;margin-top:9px;color:#74879c;font-size:.59rem}
      .chat-job-actions{display:flex;gap:8px;margin-top:12px}
      .chat-job-actions button,.chat-refresh{padding:8px 10px;border:1px solid rgba(140,232,255,.2);border-radius:4px;background:rgba(140,232,255,.045);color:#a9eaf7;font-size:.59rem}
      .chat-notice,.chat-error{margin-top:14px;padding:12px 14px;border:1px solid rgba(140,232,255,.17);background:rgba(140,232,255,.04);color:#a9d9e7;font-size:.68rem;line-height:1.7}
      .chat-error{border-color:rgba(239,150,150,.22);color:#e8b0b0}
      .chat-jobs-empty{padding:28px 18px;text-align:center;color:#8395aa;font-size:.7rem;line-height:1.8}
      @media(max-width:850px){.chat-layout{grid-template-columns:1fr}.chat-hero{align-items:flex-start;flex-direction:column}}
      @media(max-width:560px){.chat-screen{padding-top:8px}.chat-log{min-height:280px;padding:15px}.chat-message{max-width:96%}.chat-composer{padding:13px}.chat-composer-foot,.chat-model-row{align-items:stretch;grid-template-columns:1fr;flex-direction:column}.chat-submit{width:100%}.chat-panel-head{padding:14px}}
    `}</style>
    <header className="chat-hero">
      <div><span className="eyebrow">AXYRON ATOMIC / INFERENCE ENGINE</span>
        <h1>Inference workspace<span style={{color:"var(--accent)"}}>.</span></h1>
        <p>Selecciona el modelo que quieras utilizar, envía instrucciones y sigue los trabajos confirmados.</p>
      </div>
      <div className="chat-status">{inferenceStatus === "ready" ? "MOTOR GPU CONECTADO" : inferenceStatus === "disconnected" ? "WORKER GPU DESCONECTADO" : inferenceStatus === "pending" ? "MOTOR GPU NO CONFIGURADO" : inferenceStatus === "unavailable" ? "ESTADO DEL MOTOR NO DISPONIBLE" : "COMPROBANDO MOTOR GPU"} · SESIÓN AUTENTICADA</div>
    </header>
    <div className="chat-layout">
      <section className="chat-workspace" aria-label="Consola de inferencia">
        <div className="chat-panel-head"><span>01 / CONSOLE</span><b>SECURE CHANNEL</b></div>
        <div className="chat-log" aria-live="polite">
          {messages.length ? messages.map(message => <article className={`chat-message ${message.role}`} key={message.id}>
            <span>{message.role === "user" ? "TU INSTRUCCIÓN" : "ESTADO DEL SISTEMA"}</span><p>{message.text}</p>
          </article>) : <div className="chat-empty"><strong>Prepara tu primera solicitud</strong><span>El sistema verificará el acceso y el saldo antes de procesarla.</span></div>}
        </div>
        <form onSubmit={send} className="chat-composer">
          <div className="chat-model-row">
            <div className="chat-model-field"><label htmlFor="inference-model">MODELO DE INFERENCIA</label>
              <select id="inference-model" className="chat-model-select" value={modelId} onChange={event => setModelId(event.target.value)} disabled={modelsLoading || busy || models.length === 0}>
                {modelsLoading && <option value="auto-model">Cargando catálogo…</option>}
                {!modelsLoading && models.map(model => <option value={model.id} key={model.id}>{model.name}{model.automatic ? " (Automático)" : ""}</option>)}
              </select>
              <div className="chat-model-help">{modelsLoading ? "Consultando catálogo actualizado…" : selectedModel?.automatic ? "El sistema seleccionará automáticamente el modelo." : selectedModel ? `ID: ${selectedModel.id}${selectedModel.contextLength ? ` · Contexto: ${selectedModel.contextLength.toLocaleString()} tokens` : ""}` : "No hay modelos disponibles."}</div>
            </div>
            <button className="chat-refresh" type="button" onClick={() => void loadModels()} disabled={modelsLoading || busy}>↻ Modelos</button>
          </div>
          <textarea aria-label="Instrucción para inferencia" value={text} onChange={event => setText(event.target.value)} required rows={3} disabled={busy} maxLength={16000} placeholder="Escribe una instrucción clara y específica…" />
          <div className="chat-composer-foot"><span>{text.length.toLocaleString()} / 16.000 caracteres · Máximo 256 tokens de salida</span><button className="chat-submit" type="submit" disabled={busy || !text.trim() || modelsLoading || models.length === 0}>{busy ? "Enviando solicitud…" : "Enviar al motor ↗"}</button></div>
        </form>
      </section>
      <aside className="chat-jobs" aria-label="Historial de trabajos">
        <div className="chat-panel-head"><span>02 / CONVERSATIONS</span><button className="chat-refresh" type="button" onClick={() => void newConversation()}>＋ Nueva</button></div>
        <div className="chat-conversations">{loadingConversations ? <div className="chat-jobs-empty">Consultando conversaciones…</div> : conversations.length ? conversations.map(item => <button key={item.id} type="button" className={`chat-conversation ${conv === item.id ? "active" : ""}`} onClick={() => setConv(item.id)}><strong>{item.title || "Nueva conversación"}</strong><span>{formatDate(item.createdAt ?? item.created_at)}</span></button>) : <div className="chat-jobs-empty">Todavía no hay conversaciones.</div>}</div>
        <div className="chat-panel-head"><span>03 / JOB MONITOR</span><button className="chat-refresh" type="button" onClick={() => void loadJobs()} disabled={loadingJobs}>{loadingJobs ? "Actualizando…" : "↻ Actualizar"}</button></div>
        {loadingJobs && jobs.length === 0 ? <div className="chat-jobs-empty">Consultando trabajos de esta cuenta…</div>
          : jobs.length === 0 ? <div className="chat-jobs-empty">Todavía no hay trabajos registrados.</div>
          : <div className="chat-jobs-list">{jobs.map(job => {
            const status = String(job.status || "unknown").toLowerCase();
            const terminal = ["succeeded","failed","canceled","cancelled"].includes(status);
            const reserved = job.reservedCredits ?? job.reserved_credits;
            const consumed = job.consumedCredits ?? job.consumed_credits;
            const created = job.createdAt ?? job.created_at;
            const execution = formatDuration(job.executionMs);
            const wait = formatDuration(job.queueMs ?? job.queueWaitMs);
            const total = formatDuration(job.totalMs);
            const attempts = Number(job.workerAttempts ?? 0);
            return <article className="chat-job" key={job.id}>
              <div className="chat-job-top"><code title={job.id}>{job.id}</code><span className="chat-job-status">{jobStatus(status)}</span></div>
              <div className="chat-job-meta"><span>{job.modelName || "modelo automático"}</span><span>{job.provider || "proveedor n/d"}</span></div>
              <div className="chat-job-meta"><span>{formatDate(created)}</span><span>{reserved ?? "—"} créditos reservados</span></div>
              {(wait || execution || total) && <div className="chat-job-meta">
                <span>{wait ? `Espera: ${wait}` : terminal ? "Espera no registrada" : "En espera"}</span>
                <span>{execution ? `Ejecución: ${execution}` : total ? `Total: ${total}` : "Sin ejecución confirmada"}</span>
              </div>}
              {attempts > 1 && <div className="chat-job-meta"><span>Reintentos del worker: {attempts - 1}</span><span>{job.lastProviderStatus || ""}</span></div>}
              {!terminal && <div className="chat-job-actions">
                <button type="button" onClick={() => void syncJob(job.id)} disabled={!!syncing || !!canceling}>{syncing === job.id ? "Consultando…" : "Consultar resultado"}</button>
                {job.provider === "gpu.ai"
                  ? <span className="chat-job-meta">Cancelación bloqueada para proteger la reserva mientras el worker procesa.</span>
                  : <button type="button" onClick={() => void cancelJob(job.id)} disabled={!!syncing || !!canceling}>{canceling === job.id ? "Cancelando…" : "Cancelar"}</button>}
              </div>}
              {terminal && status === "succeeded" && <div className="chat-job-meta"><span>Resultado confirmado{total ? ` · ${total}` : ""}</span><span>{consumed ?? "—"} consumidos</span></div>}
              {terminal && status === "failed" && job.error && <div className="chat-job-meta"><span>{job.error}</span><span>{job.lastProviderStatus || "sin estado de proveedor"}</span></div>}
            </article>;
          })}</div>}
      </aside>
    </div>
    {notice && <div className="chat-notice" role="status">{notice}</div>}
    {error && <div className="chat-error" role="alert">{error}</div>}
  </section>;
}
