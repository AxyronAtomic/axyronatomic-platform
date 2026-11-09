import { useState } from "react";
import { api } from "../lib/api";
export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const [email, setEmail] = useState(""); const [password, setPassword] = useState(""); const [msg, setMsg] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setMsg("...");
    try {
      if (mode === "register") {
        const r = await api("/api/auth/register", { method: "POST", body: JSON.stringify({ email, password, acceptTerms: true }) });
        setMsg(r.ok ? "Registrado. Verificación de correo pendiente (dev token disponible en respuesta API de desarrollo)." : r.error);
      } else {
        const r = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
        if (r.ok) { localStorage.setItem("axyron_token", r.token); setMsg("Sesión iniciada (token guardado en navegador)."); }
        else setMsg(r.error);
      }
    } catch (err: any) { setMsg(err.message || "error"); }
  }
  return <section className="panel"><h2>{mode === "login" ? "Inicio de sesión" : "Registro"}</h2><form onSubmit={submit} className="form"><label>Email<input value={email} onChange={e=>setEmail(e.target.value)} type="email" required/></label><label>Contraseña<input value={password} onChange={e=>setPassword(e.target.value)} type="password" required minLength={8}/></label>{mode==="register"&&<p className="muted">Al registrarte aceptas términos y política de privacidad (documento pendiente de texto legal final).</p>}<button type="submit">{mode === "login" ? "Entrar" : "Crear cuenta"}</button></form>{msg&&<p className="muted">{msg}</p>}</section>;
}
