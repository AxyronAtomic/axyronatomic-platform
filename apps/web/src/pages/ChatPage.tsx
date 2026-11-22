import { useEffect, useState } from "react";
import { api } from "../lib/api";
export function ChatPage() {
  const [conv, setConv] = useState(""); const [text, setText] = useState(""); const [log, setLog] = useState<string[]>([]); const [busy, setBusy] = useState(false);
  async function ensure() {
    if (conv) return conv;
    const r = await api("/api/chat/conversations", { method: "POST", body: JSON.stringify({ title: "Chat" }), auth: true });
    if (!r.ok) throw new Error(r.error || "auth_required");
    setConv(r.conversation.id); return r.conversation.id;
  }
  async function send(e: React.FormEvent) {
    e.preventDefault(); if (busy) return;
    setBusy(true);
    try {
      const id = await ensure();
      setLog(l => [...l, `Tú: ${text}`]);
      const r = await api(`/api/chat/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ content: text, maxTokens: 512 }), auth: true });
      if (!r.ok) setLog(l => [...l, `Error: ${r.error || "request_failed"}${r.balance !== undefined ? ` (saldo ${r.balance})` : ""}`]);
      else if (r.inference === "submitted" && r.jobId) setLog(l => [...l, `Sistema: trabajo enviado (${r.jobId}). Resultado pendiente de confirmación del proveedor; sin simulación. Saldo: ${r.balance}`]);
      else setLog(l => [...l, `Sistema [${r.inference}${r.reason ? `:${r.reason}` : ""}]: ${r.messageId ? "respuesta registrada" : "sin resultado confirmado"}. ${r.reason ? `Motivo: ${r.reason}. ` : ""}Saldo: ${r.balance ?? "n/d"}`]);
      setText("");
    } catch (err: any) { setLog(l => [...l, `Error: ${err.message}`]); }
    finally { setBusy(false); }
  }
  return <section className="panel"><h2>Chat con AXYRON ATOMIC 2</h2><p className="muted">Acceso solo para usuarios autenticados con créditos. Modelo: AxyronAtomic-v1.0-APEX-AEE (artefacto autorizado pendiente). Inferencia real requiere endpoint GPU autorizado; <strong>no hay demo pública ni respuestas simuladas</strong>.</p><form onSubmit={send} className="form"><label htmlFor="chat-input">Mensaje</label><textarea id="chat-input" value={text} onChange={e=>setText(e.target.value)} required rows={4} disabled={busy}/><button type="submit" disabled={busy}>{busy?"Procesando...":"Enviar"}</button></form><div className="log" aria-live="polite">{log.map((l,i)=><div key={i}>{l}</div>)}</div></section>;
}
