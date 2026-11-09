import { useState } from "react";
import { api } from "../lib/api";
export function ChatPage() {
  const [conv, setConv] = useState(""); const [text, setText] = useState(""); const [log, setLog] = useState<string[]>([]);
  async function ensure() {
    if (conv) return conv;
    const r = await api("/api/chat/conversations", { method: "POST", body: JSON.stringify({ title: "Chat" }), auth: true });
    if (!r.ok) throw new Error(r.error);
    setConv(r.conversation.id); return r.conversation.id;
  }
  async function send(e: React.FormEvent) {
    e.preventDefault();
    try {
      const id = await ensure();
      setLog(l=>[...l, `Tú: ${text}`]);
      const r = await api(`/api/chat/conversations/${id}/messages`, { method:"POST", body: JSON.stringify({ content: text }), auth: true });
      setLog(l=>[...l, r.ok ? `Sistema: ${r.inference} (sin respuesta simulada del modelo).` : `Error: ${r.error}`]);
      setText("");
    } catch (err:any) { setLog(l=>[...l, `Error: ${err.message}`]); }
  }
  return <section className="panel"><h2>Chat con AXYRON ATOMIC 2</h2><p className="muted">Requiere sesión y créditos. Inferencia privada <strong>pendiente</strong>; no se simulan respuestas.</p><form onSubmit={send} className="form"><textarea value={text} onChange={e=>setText(e.target.value)} required rows={4}/><button type="submit">Enviar</button></form><div className="log">{log.map((l,i)=><div key={i}>{l}</div>)}</div></section>;
}
