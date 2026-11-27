import { useState } from "react";
import { api } from "../lib/api";

export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState("");
  const [token, setToken] = useState("");
  const isLogin = mode === "login";

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setMsg("Procesando...");
    try {
      if (!isLogin) {
        const r = await api("/api/auth/register", { method: "POST", body: JSON.stringify({ email, password, acceptTerms: true }) });
        if (!r.ok) setMsg(r.error === "email_exists" ? "Ese correo ya está registrado." : (r.error || "No se pudo registrar."));
        else if (import.meta.env.DEV && r.emailVerification?.devToken) setMsg(`Registrado. Token dev (solo DEV): ${r.emailVerification.devToken}`);
        else if (r.emailVerification?.delivery === "sent") setMsg("Cuenta creada. Revisa tu correo para verificar la dirección.");
        else if (r.emailVerification?.delivery === "failed") setMsg("Cuenta creada, pero no se pudo enviar el correo. Contacta con soporte.");
        else setMsg("Cuenta creada. La verificación por correo puede requerir configuración del entorno.");
      } else {
        const r = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
        if (r.ok) {
          localStorage.setItem("axyron_token", r.token);
          setMsg("Sesión iniciada.");
          window.location.assign(window.location.hostname === "admin.axyronatomic.com" ? "/admin" : "/account");
        } else setMsg(r.error === "invalid_credentials" ? "Credenciales inválidas." : r.error === "rate_limited" ? "Demasiados intentos. Intenta más tarde." : (r.error || "No se pudo iniciar sesión."));
      }
    } catch (err: any) { setMsg(err.message || "No se pudo completar la operación."); }
  }

  async function resendVerification() {
    const r = await api("/api/auth/email-verification/request", { method: "POST", body: JSON.stringify({ email }) });
    setMsg(import.meta.env.DEV && r.devToken ? `Token dev de verificación: ${r.devToken}` : (r.ok ? "Si el correo existe y no está verificado, recibirás un nuevo enlace." : (r.error || "No se pudo procesar la solicitud.")));
  }

  async function resetReq() {
    const r = await api("/api/auth/password-reset/request", { method: "POST", body: JSON.stringify({ email }) });
    setMsg(import.meta.env.DEV && r.devToken ? `Token dev reset (solo DEV): ${r.devToken}` : (r.ok ? "Si el correo existe, recibirás instrucciones para restablecer la contraseña." : (r.error || "No se pudo procesar la solicitud.")));
  }

  async function resetConfirm() {
    const r = await api("/api/auth/password-reset/confirm", { method: "POST", body: JSON.stringify({ token, password }) });
    setMsg(r.ok ? "Contraseña actualizada." : (r.error || "No se pudo actualizar la contraseña."));
  }

  return <section className="auth-screen">
    <div className="auth-aside">
      <span className="eyebrow">AXYRON ATOMIC / ACCESS</span>
      <h1>{isLogin ? "Entra en el sistema." : "Construye tu acceso."}</h1>
      <p>{isLogin ? "Accede a tu espacio privado, créditos y capacidades de inferencia." : "Crea una cuenta para acceder a las capacidades privadas de AXYRON ATOMIC."}</p>
      <div className="auth-specs">
        <span>01 · ACCESO PRIVADO</span>
        <span>02 · CRÉDITOS Y USO</span>
        <span>03 · INFERENCIA AUTORIZADA</span>
      </div>
    </div>
    <div className="auth-card">
      <div className="auth-card-head">
        <div>
          <span className="admin-kicker">{isLogin ? "IDENTIDAD" : "NUEVA CUENTA"}</span>
          <h2>{isLogin ? "Inicio de sesión" : "Registro"}</h2>
        </div>
        <img src="/logo.jpg" alt="Logo Axyron Atomic" className="auth-logo" />
      </div>
      <form onSubmit={submit} className="form auth-form">
        <label>Correo electrónico<input value={email} onChange={e=>setEmail(e.target.value)} type="email" autoComplete="email" required /></label>
        <label>Contraseña<input value={password} onChange={e=>setPassword(e.target.value)} type="password" autoComplete={isLogin ? "current-password" : "new-password"} required minLength={8} /></label>
        {!isLogin && <p className="auth-legal">Al crear la cuenta aceptas los términos y la política de privacidad. El acceso al modelo no es público ni gratuito.</p>}
        <button className="admin-primary" type="submit">{isLogin ? "Entrar al sistema" : "Crear cuenta"}</button>
      </form>
      {isLogin && <div className="auth-tools">
        <details><summary>Verificar correo</summary><button onClick={resendVerification} type="button">Reenviar verificación</button></details>
        <details><summary>Recuperar contraseña</summary><div className="form"><button onClick={resetReq} type="button">Solicitar reset</button><label>Token<input value={token} onChange={e=>setToken(e.target.value)} /></label><label>Nueva contraseña<input value={password} onChange={e=>setPassword(e.target.value)} type="password" minLength={8} /></label><button onClick={resetConfirm} type="button">Confirmar reset</button></div></details>
      </div>}
      {msg && <div className="auth-message" role="status">{msg}</div>}
    </div>
  </section>;
}
