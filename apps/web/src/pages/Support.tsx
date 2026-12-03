import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";

type RefundRequest = { invoiceId: string; status: string; requestReason?: string; decisionReason?: string|null; externalRefundReference?: string|null };
type Ticket = { id: string; subject: string; priority: "low"|"normal"|"high"|"urgent"; status: "open"|"pending"|"resolved"; refundStatus?: string|null; refundInvoiceId?: string|null; refundRequest?: RefundRequest|null; createdAt?: string|number; updatedAt?: string|number };
type Invoice = { id: string; status: string; kind?: string; amount_cents?: number|string; amountCents?: number|string; currency?: string; created_at?: string|number; createdAt?: string|number };
type Message = { id: string; ticketId: string; userId?: string; authorEmail?: string|null; body: string; createdAt?: string|number };

const label: Record<string,string> = { open:"Abierto", pending:"En espera", resolved:"Resuelto", low:"Baja", normal:"Normal", high:"Alta", urgent:"Urgente" };
const refundLabel: Record<string,string> = { pending:"Pendiente de revisión administrativa", approved:"Aprobada · pendiente de ejecución externa", rejected:"Rechazada", refund_pending_credit_review:"Devolución externa registrada · revisión de créditos", refunded:"Reembolso registrado" };
const date = (value?: string|number) => { if (!value) return "—"; const d = new Date(value); return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("es-ES"); };

export function Support() {
  const [tickets,setTickets] = useState<Ticket[]>([]);
  const [invoices,setInvoices] = useState<Invoice[]>([]);
  const [selected,setSelected] = useState<{ticket:Ticket;messages:Message[]}|null>(null);
  const [subject,setSubject] = useState(""); const [priority,setPriority] = useState<Ticket["priority"]>("normal");
  const [message,setMessage] = useState(""); const [reply,setReply] = useState("");
  const [requestRefund,setRequestRefund] = useState(false);
  const [refundInvoiceId,setRefundInvoiceId] = useState("");
  const [refundReason,setRefundReason] = useState("");
  const [loading,setLoading] = useState(true); const [busy,setBusy] = useState(false); const [error,setError] = useState("");
  const selectedIdRef = useRef<string | null>(null);
  const refreshInFlight = useRef(false);
  selectedIdRef.current = selected?.ticket.id ?? null;

  const loadTickets = useCallback(async () => {
    setError(""); const result = await api("/api/support/tickets",{auth:true});
    if (!result.ok) throw new Error(result.error || "No se pudieron cargar tus solicitudes.");
    setTickets(Array.isArray(result.tickets) ? result.tickets : []);
  },[]);
  const loadInvoices = useCallback(async () => {
    const result = await api("/api/billing/invoices",{auth:true});
    if (!result.ok) return;
    const paid = (Array.isArray(result.invoices) ? result.invoices : []).filter((invoice:Invoice)=>String(invoice.status).toLowerCase()==="paid");
    setInvoices(paid);
    setRefundInvoiceId(current=>current || paid[0]?.id || "");
  },[]);
  useEffect(() => {
    Promise.all([loadTickets(),loadInvoices()])
      .catch(e=>setError(e instanceof Error?e.message:"No se pudo cargar soporte."))
      .finally(()=>setLoading(false));
  },[loadTickets,loadInvoices]);

  async function openTicket(id:string) {
    try {
      const result = await api("/api/support/tickets/"+encodeURIComponent(id),{auth:true});
      if (!result.ok) { setError(result.error || "No se pudo abrir la solicitud."); return; }
      setSelected({ticket:result.ticket,messages:Array.isArray(result.messages)?result.messages:[]});
      setError("");
    } catch {
      setError("No se pudo abrir la solicitud. Comprueba tu conexión e inténtalo de nuevo.");
    }
  }

  useEffect(() => {
    const timer = window.setInterval(async () => {
      if (refreshInFlight.current || busy) return;
      refreshInFlight.current = true;
      try {
        const list = await api("/api/support/tickets",{auth:true});
        if (list?.ok && Array.isArray(list.tickets)) setTickets(list.tickets);
        const activeId = selectedIdRef.current;
        if (activeId) {
          const detail = await api("/api/support/tickets/"+encodeURIComponent(activeId),{auth:true});
          if (detail?.ok && detail.ticket?.id === activeId) {
            setSelected(current => current?.ticket.id === activeId
              ? { ticket: detail.ticket, messages: Array.isArray(detail.messages) ? detail.messages : [] }
              : current);
          } else if (detail?.status === 404) {
            setSelected(current => current?.ticket.id === activeId ? null : current);
          }
        }
      } catch {
        // Background refresh is best-effort; keep the current conversation visible.
      } finally {
        refreshInFlight.current = false;
      }
    }, 30000);
    return () => window.clearInterval(timer);
  }, [busy]);
  async function createTicket(event:FormEvent) {
    event.preventDefault(); if (busy) return; setBusy(true); setError("");
    try {
      if (requestRefund && (!refundInvoiceId || refundReason.trim().length < 10)) throw new Error("Selecciona una factura pagada e indica el motivo de la solicitud (mínimo 10 caracteres).");
      const result=await api("/api/support/tickets",{method:"POST",auth:true,body:JSON.stringify({
        subject:subject.trim(),message:message.trim(),priority,
        ...(requestRefund ? { refundRequest:{ invoiceId:refundInvoiceId, reason:refundReason.trim() } } : {})
      })});
      if (!result.ok) throw new Error(result.error || "No se pudo crear la solicitud.");
      setSubject(""); setMessage(""); setPriority("normal"); setRequestRefund(false); setRefundReason(""); await loadTickets(); if (result.ticket?.id) await openTicket(result.ticket.id);
    } catch(e) { setError(e instanceof Error?e.message:"No se pudo crear la solicitud."); } finally { setBusy(false); }
  }
  async function sendReply(event:FormEvent) {
    event.preventDefault(); if (!selected || busy || reply.trim().length<2) return; setBusy(true); setError("");
    try {
      const result=await api("/api/support/tickets/"+encodeURIComponent(selected.ticket.id)+"/replies",{method:"POST",auth:true,body:JSON.stringify({message:reply.trim()})});
      if (!result.ok) throw new Error(result.error || "No se pudo enviar la respuesta.");
      setReply(""); await openTicket(selected.ticket.id); await loadTickets();
    } catch(e) { setError(e instanceof Error?e.message:"No se pudo enviar la respuesta."); } finally { setBusy(false); }
  }
  if (loading) return <section className="support-screen"><div className="support-state" role="status">Cargando soporte…</div></section>;

  return <section className="support-screen">
    <header className="support-hero"><div><span className="eyebrow">AXYRON ATOMIC / SUPPORT</span><h1>Soporte directo.</h1><p>Abre una solicitud, consulta su estado y continúa la conversación desde tu cuenta.</p></div>
      <button type="button" onClick={()=>{setLoading(true);loadTickets().catch(e=>setError(e instanceof Error?e.message:"No se pudo actualizar soporte.")).finally(()=>setLoading(false));}} disabled={busy}>↻ Actualizar</button>
    </header>
    {error && <div className="support-error" role="alert">{error}</div>}
    <div className="support-grid">
      <article className="support-card"><span className="admin-kicker">NUEVA SOLICITUD</span><h2>¿En qué podemos ayudarte?</h2>
        <form className="form" onSubmit={createTicket}>
          <label>Asunto<input value={subject} onChange={e=>setSubject(e.target.value)} minLength={5} maxLength={160} required /></label>
          <label>Prioridad<select value={priority} onChange={e=>setPriority(e.target.value as Ticket["priority"])}><option value="low">Baja</option><option value="normal">Normal</option><option value="high">Alta</option><option value="urgent">Urgente</option></select></label>
          <label>Mensaje<textarea value={message} onChange={e=>setMessage(e.target.value)} minLength={10} maxLength={5000} required /></label>
          <label className="support-refund-toggle"><input type="checkbox" checked={requestRefund} onChange={e=>setRequestRefund(e.target.checked)} /> También quiero solicitar un reembolso</label>
          {requestRefund && <div className="support-refund-request">
            <p>Esto solo crea una solicitud para que el administrador la revise. No devuelve dinero ni modifica tus créditos.</p>
            <label>Factura pagada
              <select value={refundInvoiceId} onChange={e=>setRefundInvoiceId(e.target.value)} required>
                <option value="">Selecciona una factura</option>
                {invoices.map(invoice=><option key={invoice.id} value={invoice.id}>{String(invoice.kind||"Pago")} · {((Number(invoice.amount_cents??invoice.amountCents)||0)/100).toFixed(2)} {invoice.currency||"USD"} · {date(invoice.created_at??invoice.createdAt)}</option>)}
              </select>
            </label>
            <label>Motivo de la solicitud<textarea value={refundReason} onChange={e=>setRefundReason(e.target.value)} minLength={10} maxLength={2000} required placeholder="Explica por qué solicitas el reembolso…" /></label>
            {!invoices.length && <p role="status">No se encontraron facturas pagadas disponibles para solicitar un reembolso.</p>}
          </div>}
          <button type="submit" disabled={busy || (requestRefund && (!invoices.length || !refundInvoiceId || refundReason.trim().length<10))}>{busy?"Enviando…":"Crear solicitud"}</button>
        </form>
      </article>
      <article className="support-card"><span className="admin-kicker">MIS SOLICITUDES</span><h2>{tickets.length} {tickets.length===1?"solicitud":"solicitudes"}</h2>
        <div className="support-ticket-list">{tickets.length ? tickets.map(ticket=><button key={ticket.id} type="button" className={selected?.ticket.id===ticket.id?"support-ticket active":"support-ticket"} onClick={()=>void openTicket(ticket.id)}>
          <span><strong>{ticket.subject}</strong><small>{label[ticket.status]||ticket.status} · {label[ticket.priority]||ticket.priority}{ticket.refundStatus ? " · "+(refundLabel[ticket.refundStatus]||ticket.refundStatus) : ""}</small></span><time>{date(ticket.updatedAt)}</time>
        </button>) : <p className="muted">Todavía no tienes solicitudes de soporte.</p>}</div>
      </article>
      {selected && <article className="support-card support-conversation"><span className="admin-kicker">SOLICITUD · {selected.ticket.id}</span><h2>{selected.ticket.subject}</h2>
        <p className="support-meta">{label[selected.ticket.status]||selected.ticket.status} · {label[selected.ticket.priority]||selected.ticket.priority} · Actualizado {date(selected.ticket.updatedAt)}</p>
        {selected.ticket.refundRequest && <section className="support-refund-status" aria-live="polite">
          <strong>Solicitud de reembolso: {refundLabel[selected.ticket.refundRequest.status]||selected.ticket.refundRequest.status}</strong>
          <p>{selected.ticket.refundRequest.decisionReason || "El equipo de soporte revisará tu solicitud y comunicará la decisión en este ticket."}</p>
          {selected.ticket.refundRequest.externalRefundReference && <small>Referencia de devolución: {selected.ticket.refundRequest.externalRefundReference}</small>}
          <small>Factura: {selected.ticket.refundRequest.invoiceId}</small>
        </section>}
        <div className="support-messages">{selected.messages.map(item=><div key={item.id} className="support-message"><strong>{item.authorEmail||"Soporte"}</strong><p>{item.body}</p><time>{date(item.createdAt)}</time></div>)}</div>
        {selected.ticket.status!=="resolved" && <form className="form support-reply" onSubmit={sendReply}><label>Responder<textarea value={reply} onChange={e=>setReply(e.target.value)} minLength={2} maxLength={5000} required /></label><button type="submit" disabled={busy}>{busy?"Enviando…":"Enviar respuesta"}</button></form>}
      </article>}
    </div>
  </section>;
}
