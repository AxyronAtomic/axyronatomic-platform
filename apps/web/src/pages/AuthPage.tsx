import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, API_BASE_URL } from "../lib/api";

function consumeCoreAuthReturn(): string | null {
  const value = localStorage.getItem("axyron_core_auth_return");
  if (!value) return null;
  localStorage.removeItem("axyron_core_auth_return");
  try {
    const url = new URL(value);
    if (url.origin === window.location.origin && url.pathname === "/core/authorize") return value;
  } catch {}
  return null;
}

export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [resetPassword, setResetPassword] = useState("");
  const [msg, setMsg] = useState("");
  const [verifyMsg, setVerifyMsg] = useState("");
  const [resetMsg, setResetMsg] = useState("");
  const [token, setToken] = useState("");
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [actionBusy, setActionBusy] = useState<"verify" | "reset-request" | "reset-confirm" | null>(null);
  const [oauthBusy, setOauthBusy] = useState<"google" | "github" | null>(null);
  const [submitting, setSubmitting] = useState(false);
  function startOAuth(provider: "google" | "github") {
    if (!isLogin && !termsAccepted) return;
    setOauthBusy(provider);
    const base = API_BASE_URL;
    const query = isLogin ? "mode=login" : "mode=register&terms=" + (termsAccepted ? "1" : "0");
    window.location.assign(base + "/api/auth/oauth/" + provider + "?" + query);
  }
  const isLogin = mode === "login";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setMsg("Procesando...");
    try {
      if (!isLogin) {
        const r = await api("/api/auth/register", { method: "POST", body: JSON.stringify({ email, password, acceptTerms: termsAccepted }) });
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
          window.location.assign(consumeCoreAuthReturn() || (window.location.hostname === "admin.axyronatomic.com" ? "/admin" : "/app/account"));
        } else setMsg(r.error === "invalid_credentials" ? "Credenciales inválidas." : r.error === "rate_limited" ? "Demasiados intentos. Intenta más tarde." : (r.error || "No se pudo iniciar sesión."));
      }
    } catch (err: any) { setMsg(err.message || "No se pudo completar la operación."); }
    finally { setSubmitting(false); }
  }

  async function resendVerification() {
    if (!email.trim()) { setVerifyMsg("Introduce tu correo electrónico en el formulario superior."); return; }
    setVerifyMsg("");
    setActionBusy("verify");
    try {
      const r = await api("/api/auth/email-verification/request", { method: "POST", body: JSON.stringify({ email: email.trim() }) });
      setVerifyMsg(import.meta.env.DEV && r.devToken ? `Token dev de verificación: ${r.devToken}` : (r.ok ? "Si el correo existe y no está verificado, recibirás un nuevo enlace." : (r.error || "No se pudo procesar la solicitud.")));
    } catch {
      setVerifyMsg("No se pudo conectar para solicitar la verificación. Inténtalo de nuevo.");
    } finally {
      setActionBusy(null);
    }
  }

  async function resetReq() {
    if (!email.trim()) { setResetMsg("Introduce tu correo electrónico en el formulario superior."); return; }
    setResetMsg("");
    setActionBusy("reset-request");
    try {
      const r = await api("/api/auth/password-reset/request", { method: "POST", body: JSON.stringify({ email: email.trim() }) });
      setResetMsg(import.meta.env.DEV && r.devToken ? `Token dev reset (solo DEV): ${r.devToken}` : (r.ok ? "Si el correo existe, recibirás instrucciones para restablecer la contraseña." : (r.error || "No se pudo procesar la solicitud.")));
    } catch {
      setResetMsg("No se pudo conectar para solicitar el restablecimiento. Inténtalo de nuevo.");
    } finally {
      setActionBusy(null);
    }
  }

  async function resetConfirm() {
    if (!token.trim()) { setResetMsg("Introduce el token de recuperación."); return; }
    if (resetPassword.length < 8) { setResetMsg("La nueva contraseña debe tener al menos 8 caracteres."); return; }
    setResetMsg("");
    setActionBusy("reset-confirm");
    try {
      const r = await api("/api/auth/password-reset/confirm", { method: "POST", body: JSON.stringify({ token: token.trim(), password: resetPassword }) });
      setResetMsg(r.ok ? "Contraseña actualizada." : (r.error || "No se pudo actualizar la contraseña."));
    } catch {
      setResetMsg("No se pudo conectar para actualizar la contraseña. Inténtalo de nuevo.");
    } finally {
      setActionBusy(null);
    }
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
      <div className="auth-social" aria-label="Acceso con proveedores externos">
        <button type="button" className="auth-social-button" onClick={() => startOAuth("google")} disabled={submitting || oauthBusy !== null || (!isLogin && !termsAccepted)}><span className="auth-social-mark google-mark">G</span> Continuar con Google</button>
        <button type="button" className="auth-social-button" onClick={() => startOAuth("github")} disabled={submitting || oauthBusy !== null || (!isLogin && !termsAccepted)}><span className="auth-social-mark github-mark">GH</span> Continuar con GitHub</button>
      </div>
      <div className="auth-divider"><span>O con tu correo electrónico</span></div>
      <form onSubmit={submit} className="form auth-form">
        <label>Correo electrónico<input value={email} onChange={e=>setEmail(e.target.value)} type="email" autoComplete="email" required /></label>
        <label>Contraseña<input value={password} onChange={e=>setPassword(e.target.value)} type="password" autoComplete={isLogin ? "current-password" : "new-password"} required minLength={8} /></label>
        {!isLogin && <label className="auth-terms"><input type="checkbox" checked={termsAccepted} onChange={e => setTermsAccepted(e.target.checked)} required /> <span>Acepto los términos y la política de privacidad.</span></label>}
        {!isLogin && <p className="auth-legal">El acceso al modelo no es público ni gratuito.</p>}
        <button className="admin-primary" type="submit" disabled={submitting || (!isLogin && !termsAccepted)}>{submitting ? "Procesando..." : isLogin ? "Entrar al sistema" : "Crear cuenta"}</button>
      </form>
      {isLogin && <div className="auth-tools">
        <details><summary>Verificar correo</summary><p className="muted">Usa el correo electrónico del formulario de acceso.</p><button onClick={resendVerification} type="button" disabled={actionBusy !== null}>{actionBusy === "verify" ? "Enviando..." : "Reenviar verificación"}</button>{verifyMsg && <p className="auth-message" role="status">{verifyMsg}</p>}</details>
        <details><summary>Recuperar contraseña</summary><div className="form"><p className="muted">Primero solicita el enlace usando el correo del formulario superior. Después introduce aquí el token recibido y una contraseña nueva.</p><button onClick={resetReq} type="button" disabled={actionBusy !== null}>{actionBusy === "reset-request" ? "Solicitando..." : "Solicitar reset"}</button><label>Token<input value={token} onChange={e=>setToken(e.target.value)} autoComplete="one-time-code" /></label><label>Nueva contraseña<input value={resetPassword} onChange={e=>setResetPassword(e.target.value)} type="password" autoComplete="new-password" minLength={8} /></label><button onClick={resetConfirm} type="button" disabled={actionBusy !== null}>{actionBusy === "reset-confirm" ? "Actualizando..." : "Confirmar reset"}</button>{resetMsg && <p className="auth-message" role="status">{resetMsg}</p>}</div></details>
      </div>}
      {msg && <div className="auth-message" role="status">{msg}</div>}
      <div className="auth-switch">{isLogin ? <>¿Aún no tienes una cuenta? <Link to="/auth/register">Crear cuenta</Link></> : <>¿Ya tienes una cuenta? <Link to="/auth/login">Iniciar sesión</Link></>}</div>
    </div>
  </section>;
}


export function OAuthCallbackPage() {
  const [message, setMessage] = useState("Verificando la autenticación...");
  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const token = params.get("token");
    const error = params.get("error");
    if (token) {
      localStorage.setItem("axyron_token", token);
      window.history.replaceState(null, "", window.location.pathname);
      window.location.replace(consumeCoreAuthReturn() || "/app/account");
      return;
    }
    const messages: Record<string, string> = {
      oauth_account_not_found: "No existe una cuenta con ese correo. Regístrate primero.",
      oauth_account_unavailable: "La cuenta está suspendida o no disponible.",
      oauth_account_unverified: "Ya existe una cuenta con ese correo sin verificar. Verifica tu correo o inicia sesión con tu contraseña antes de vincular el proveedor.",
      oauth_identity_conflict: "Esta identidad ya está vinculada a otra cuenta.",
      provider_email_not_verified: "El proveedor no confirmó un correo verificado.",
      oauth_cancelled: "Se canceló el inicio de sesión.",
      invalid_oauth_state: "La verificación de seguridad expiró. Inténtalo de nuevo.",
      expired_oauth_state: "La solicitud expiró. Inténtalo de nuevo."
    };
    setMessage(error ? (messages[error] || "No se pudo completar el acceso externo.") : "No se recibió una sesión válida.");
  }, []);
  return <section className="auth-screen"><div className="auth-card"><h2>Autenticación externa</h2><p className="auth-message" role="status">{message}</p><Link to="/auth/login">Volver al acceso</Link></div></section>;
}


function validCoreRedirectUri(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:"
      && !url.username && !url.password && !url.search && !url.hash
      && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      && url.pathname === "/callback"
      && !!url.port && Number(url.port) >= 1 && Number(url.port) <= 65535;
  } catch {
    return false;
  }
}

export function CoreAuthorizePage() {
  const [message, setMessage] = useState("");
  const [request, setRequest] = useState<{ redirectUri: string; state: string; codeChallenge: string } | null>(null);
  const [authorized, setAuthorized] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const redirectUri = params.get("redirect_uri") || "";
    const state = params.get("state") || "";
    const codeChallenge = params.get("code_challenge") || "";
    if (!validCoreRedirectUri(redirectUri) || !state || state.length > 256 || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) {
      setMessage("La solicitud de conexión no es válida. Vuelve a iniciarla desde AXYRON-CYBER-CORE.");
      return;
    }
    setRequest({ redirectUri, state, codeChallenge });
    const token = localStorage.getItem("axyron_token") || localStorage.getItem("axyron.token");
    setAuthenticated(!!token);
    if (!token) {
      localStorage.setItem("axyron_core_auth_return", window.location.href);
      setMessage("Inicia sesión para revisar y aprobar la conexión de AXYRON-CYBER-CORE.");
    }
  }, []);

  async function approveConnection() {
    if (!request || !authenticated || submitting || authorized) return;
    setSubmitting(true);
    setMessage("Procesando tu aprobación…");
    try {
      const result = await api("/api/core/oauth/authorize", {
        method: "POST",
        auth: true,
        body: JSON.stringify({ redirectUri: request.redirectUri, codeChallenge: request.codeChallenge }),
      });
      if (!result.ok || typeof result.code !== "string") {
        if (result.error === "unauthorized") {
          localStorage.removeItem("axyron_token");
          localStorage.removeItem("axyron.token");
          localStorage.setItem("axyron_core_auth_return", window.location.href);
          setAuthenticated(false);
          setMessage("Tu sesión expiró. Inicia sesión de nuevo para aprobar la conexión.");
        } else {
          setMessage("No se pudo completar la autorización. No se ha conectado el dispositivo.");
        }
        return;
      }
      const target = new URL(request.redirectUri);
      target.searchParams.set("code", result.code);
      target.searchParams.set("state", request.state);
      setAuthorized(true);
      window.location.replace(target.toString());
    } catch {
      setMessage("No se pudo completar la autorización. Inténtalo de nuevo.");
    } finally {
      setSubmitting(false);
    }
  }

  return <section className="auth-screen"><div className="auth-card">
    <span className="admin-kicker">AXYRON CORE / CONEXIÓN SEGURA</span>
    <h2>Conectar AXYRON-CYBER-CORE</h2>
    {request && authenticated && !authorized ? <>
      <p className="auth-message">AXYRON-CYBER-CORE solicita vincular este equipo con tu cuenta de AXYRON ATOMIC.</p>
      <ul>
        <li>Verificar tu suscripción y licencia de AXYRON-CYBER-CORE.</li>
        <li>Registrar y administrar la instalación de este dispositivo.</li>
      </ul>
      <p className="auth-message">La conexión solo continuará si pulsas «Autorizar conexión».</p>
      <button type="button" className="button button-primary" onClick={() => void approveConnection()} disabled={submitting}>
        {submitting ? "Autorizando…" : "Autorizar conexión"}
      </button>
      <p><Link to="/">No autorizar · Volver al sitio</Link></p>
    </> : <>
      <p className="auth-message" role="status">{message || (authorized ? "Autorización completada." : "Validando solicitud…")}</p>
      {!authenticated && request && <Link to="/auth/login">Iniciar sesión para continuar</Link>}
      {!request && <Link to="/">Volver al inicio</Link>}
    </>}
  </div></section>;
}