import { useState } from "react";
import { api } from "../lib/api";
export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const [email, setEmail] = useState(""); const [password, setPassword] = useState(""); const [msg, setMsg] = useState(""); const [token, setToken] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setMsg("...");
    try {
      if (mode === "register") {
        const r = await api("/api/auth/register", { method: "POST", body: JSON.stringify({ email, password, acceptTerms: true }) });
        setMsg(r.ok ? `Registrado. Verificación email pendiente (delivery provider pendiente). Dev token: ${r.emailVerification?.devToken || "n/a"}` : r.error);
      } else {
        const r = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
        if (r.ok) { localStorage.setItem("axyron_token", r.token); setMsg("Sesión iniciada."); } else setMsg(r.error);
      }
    } catch (err: any) { setMsg(err.message || "error"); }
  }
  async function resetReq(){ const r = await api("/api/auth/password-reset/request", { method:"POST", body: JSON.stringify({ email })}); setMsg(JSON.stringify(r)); }
  async function resetConfirm(){ const r = await api("/api/auth/password-reset/confirm", { method:"POST", body: JSON.stringify({ token, password })}); setMsg(JSON.stringify(r)); }
  return <section className="panel"><h2>{mode === "login" ? "Inicio de sesión" : "Registro"}</h2><form onSubmit={submit} className="form"><label>Email<input value={email} onChange={e=>setEmail(e.target.value)} type="email" required/></label><label>Contraseña<input value={password} onChange={e=>setPassword(e.target.value)} type="password" required minLength={8}/></label>{mode==="register"&&<p className="muted">Aceptas términos y política de privacidad (textos finales pendientes). Sin acceso público gratuito al modelo.</p>}<button type="submit">{mode === "login" ? "Entrar" : "Crear cuenta"}</button></form>
  {mode==="login" && <div className="form" style={{marginTop:12}}><h3>Recuperar contraseña</h3><button onClick={resetReq} type="button">Solicitar reset</button><label>Token<input value={token} onChange={e=>setToken(e.target.value)}/></label><button onClick={resetConfirm} type="button">Confirmar reset</button></div>}
  {msg&&<pre className="muted">{msg}</pre>}</section>;
}
