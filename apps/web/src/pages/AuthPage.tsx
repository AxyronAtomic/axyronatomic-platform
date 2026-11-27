import { useState } from "react";
import { api } from "../lib/api";
export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const [email, setEmail] = useState(""); const [password, setPassword] = useState(""); const [msg, setMsg] = useState(""); const [token, setToken] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setMsg("...");
    try {
      if (mode === "register") {
        const r = await api("/api/auth/register", { method: "POST", body: JSON.stringify({ email, password, acceptTerms: true }) });
        if (!r.ok) setMsg(r.error === "email_exists" ? "Ese correo ya está registrado." : (r.error || "No se pudo registrar."));
        else if (import.meta.env.DEV && r.emailVerification?.devToken) setMsg(`Registrado. Token dev (solo DEV): ${r.emailVerification.devToken}`);
        else if (r.emailVerification?.delivery === "sent") setMsg("Cuenta creada. Revisa tu correo para verificar la dirección.");
        else if (r.emailVerification?.delivery === "failed") setMsg("Cuenta creada, pero no se pudo enviar el correo. Contacta con soporte.");
        else setMsg("Cuenta creada. La verificación por correo puede requerir configuración del entorno.");
      } else {
        const r = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
        if (r.ok) { localStorage.setItem("axyron_token", r.token); setMsg("Sesión iniciada."); window.location.assign(window.location.hostname === "admin.axyronatomic.com" ? "/admin" : "/account"); } else setMsg(r.error === "invalid_credentials" ? "Credenciales inválidas." : r.error === "rate_limited" ? "Demasiados intentos. Intenta más tarde." : (r.error || "No se pudo iniciar sesión."));
      }
    } catch (err: any) { setMsg(err.message || "error"); }
  }
  async function resendVerification(){ const r = await api("/api/auth/email-verification/request", { method:"POST", body: JSON.stringify({ email })}); setMsg(import.meta.env.DEV && r.devToken ? `Token dev de verificación: ${r.devToken}` : (r.ok ? "Si el correo existe y no está verificado, recibirás un nuevo enlace." : (r.error || "No se pudo procesar la solicitud."))); }
  async function resetReq(){ const r = await api("/api/auth/password-reset/request", { method:"POST", body: JSON.stringify({ email })}); setMsg(import.meta.env.DEV && r.devToken ? `Token dev reset (solo DEV): ${r.devToken}` : (r.ok ? "Si el correo existe, recibirás instrucciones para restablecer la contraseña." : (r.error || "No se pudo procesar la solicitud."))); }
  async function resetConfirm(){ const r = await api("/api/auth/password-reset/confirm", { method:"POST", body: JSON.stringify({ token, password })}); setMsg(r.ok ? "Contraseña actualizada." : (r.error || "No se pudo actualizar la contraseña.")); }
  return <section className="panel"><h2>{mode === "login" ? "Inicio de sesión" : "Registro"}</h2><form onSubmit={submit} className="form"><label>Email<input value={email} onChange={e=>setEmail(e.target.value)} type="email" required/></label><label>Contraseña<input value={password} onChange={e=>setPassword(e.target.value)} type="password" required minLength={8}/></label>{mode==="register"&&<p className="muted">Aceptas términos y política de privacidad (textos finales sujetos a revisión legal). Sin acceso público gratuito al modelo.</p>}<button type="submit">{mode === "login" ? "Entrar" : "Crear cuenta"}</button></form>
  {mode==="login" && <div className="form" style={{marginTop:12}}><h3>Verificar correo</h3><button onClick={resendVerification} type="button">Reenviar verificación</button><h3>Recuperar contraseña</h3><button onClick={resetReq} type="button">Solicitar reset</button><label>Token<input value={token} onChange={e=>setToken(e.target.value)}/></label><button onClick={resetConfirm} type="button">Confirmar reset</button></div>}
  {msg&&<pre className="muted">{msg}</pre>}</section>;
}
