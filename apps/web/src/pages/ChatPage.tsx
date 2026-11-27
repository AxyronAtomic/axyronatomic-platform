import { useState } from "react";
import { api } from "../lib/api";

export function ChatPage() {
  const [conv, setConv] = useState("");
  const [text, setText] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function ensure() {
    if (conv) return conv;
    const r = await api("/api/chat/conversations", { method: "POST", body: JSON.stringify({ title: "Chat" }), auth: true });
    if (!r.ok) throw new Error(r.error || "auth_required");
    setConv(r.conversation.id); return r.conversation.id;
  }

  async function send(e: React.FormEvent) {
    e.preventDefault(); if (busy || !text.trim()) return;
    setBusy(true);
    try {
      const id = await ensure();
      const message = text.trim();
      setLog(l => [...l, `Tú: ${message}`]);
      const r = await api(`/api/chat/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ content: message, maxTokens: 512 }), auth: true });
      if (!r.ok) setLog(l => [...l, `Error: ${r.error || "request_failed"}${r.balance !== undefined ? ` · saldo ${r.balance}` : ""}`]);
      else if (r.inference === "submitted" && r.jobId) setLog(l => [...l, `Sistema: trabajo enviado (${r.jobId}). Resultado pendiente del proveedor; sin simulación. Saldo: ${r.balance}`]);
      else setLog(l => [...l, `Sistema [${r.inference}${r.reason ? `:${r.reason}` : ""}]: ${r.messageId ? "respuesta registrada" : "sin resultado confirmado"}. ${r.reason ? `Motivo: ${r.reason}. ` : ""}Saldo: ${r.balance ?? "n/d"}`]);
      setText("");
    } catch (err: any) { setLog(l => [...l, `Error: ${err.message}`]); }
    finally { setBusy(false); }
  }

  return <section className="chat-screen">
    <header className="chat-hero"><div><span className="eyebrow">AXYRON ATOMIC / INFERENCE</span><h1>Conversación privada.</h1><p>Canal autenticado para enviar solicitudes al motor autorizado. Las respuestas no se simulan.</p></div><div className="chat-status"><span /> READY / AUTHENTICATED</div></header>
    <div className="chat-shell">
      <div className="chat-meta"><span>MODEL / AxyronAtomic-v1.0-APEX-AEE</span><span>SECURE SESSION</span></div>
      <div className="chat-log" aria-live="polite">{log.length ? log.map((l,i)=><div className={l.startsWith("Tú:") ? "chat-message user" : "chat-message system"} key={i}><span>{l.startsWith("Tú:") ? "YOU" : "SYSTEM"}</span><p>{l.replace(/^(Tú:|Sistema[^:]*:|Error:)s*/, "")}</p></div>) : <div className="chat-empty"><strong>Listo para recibir una instrucción.</strong><span>Escribe un mensaje para iniciar la sesión.</span></div>}</div>
      <form onSubmit={send} className="chat-composer"><textarea aria-label="Mensaje" value={text} onChange={e=>setText(e.target.value)} required rows={3} disabled={busy} placeholder="Escribe tu instrucción…" /><button className="admin-primary" type="submit" disabled={busy}>{busy ? "Procesando…" : "Enviar solicitud →"}</button></form>
    </div>
  </section>;
}
