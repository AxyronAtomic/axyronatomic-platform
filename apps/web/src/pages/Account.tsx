import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";

export function Account() {
  const [me, setMe] = useState<any>(null);
  const [activity, setActivity] = useState<any[]>([]);
  const [sessions, setSessions] = useState<any[]>([]);
  const [revokingSession, setRevokingSession] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [license, setLicense] = useState<any>(null);
  const [coreBusy, setCoreBusy] = useState("");

  const loadAccount = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true); else setLoading(true);
    setError("");
    try {
      const [profile, history, sessionResult, licenseResult] = await Promise.all([
        api("/api/auth/me", { auth: true }),
        api("/api/auth/activity", { auth: true }),
        api("/api/auth/sessions", { auth: true }),
        api("/api/core/license", { auth: true }).catch(() => ({ ok: false })),
      ]);
      if (!profile?.ok) throw new Error(profile?.error || "No se pudo cargar la cuenta.");
      setMe(profile);
      setDisplayName(profile.user?.displayName || "");
      if (history?.ok) setActivity(Array.isArray(history.activity) ? history.activity : []);
      else setActivity([]);
      if (sessionResult?.ok) setSessions(Array.isArray(sessionResult.sessions) ? sessionResult.sessions : []);
      else setSessions([]);
      setLicense(licenseResult?.ok ? licenseResult : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cargar la cuenta.");
      if (!me?.ok) setMe({ ok: false, error: "account_load_failed" });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [me?.ok]);

  useEffect(() => { void loadAccount(); }, []);

  async function saveProfile(event: React.FormEvent) {
    event.preventDefault();
    const cleanName = displayName.trim();
    if (!cleanName || cleanName.length > 80 || saving) return;
    setSaving(true); setMessage(""); setError("");
    try {
      const result = await api("/api/auth/profile", { method: "PATCH", auth: true, body: JSON.stringify({ displayName: cleanName }) });
      if (!result?.ok) throw new Error(result?.error || "No se pudo actualizar el perfil.");
      const savedName = result.user?.displayName ?? result.user?.display_name ?? cleanName;
      setDisplayName(savedName);
      setMe((current: any) => ({ ...current, user: { ...current.user, displayName: savedName } }));
      setMessage("Perfil actualizado correctamente.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo actualizar el perfil.");
    } finally { setSaving(false); }
  }

  async function revokeSession(session: any) {
    if (!session?.id || revokingSession) return;
    setRevokingSession(session.id); setError(""); setMessage("");
    try {
      const result = await api("/api/auth/sessions/" + encodeURIComponent(session.id), { method: "DELETE", auth: true });
      if (!result?.ok) throw new Error(result?.error || "No se pudo cerrar la sesión.");
      if (result.current) {
        localStorage.removeItem("axyron_token"); localStorage.removeItem("axyron.token");
        location.href = "/auth/login";
        return;
      }
      const revokedAt = new Date().toISOString();
      setSessions(current => current.map(item => item.id === session.id ? { ...item, revoked_at: revokedAt, revokedAt } : item));
      setMessage("Sesión cerrada correctamente.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cerrar la sesión.");
    } finally { setRevokingSession(""); }
  }

  async function logoutAll() {
    if (!window.confirm("¿Cerrar todas las sesiones de esta cuenta?")) return;
    setCoreBusy("logout-all"); setError(""); setMessage("");
    try {
      const result = await api("/api/auth/logout-all", { method: "POST", auth: true });
      if (!result?.ok) throw new Error(result?.error || "No se pudieron cerrar las sesiones.");
      localStorage.removeItem("axyron_token"); localStorage.removeItem("axyron.token");
      location.href = "/auth/login";
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudieron cerrar las sesiones.");
    } finally { setCoreBusy(""); }
  }

  async function revokeCoreInstallation(id: string) {
    if (!window.confirm("¿Revocar esta instalación de AXYRON CORE?")) return;
    setCoreBusy("revoke:" + id); setError(""); setMessage("");
    try {
      const result = await api("/api/core/installations/" + encodeURIComponent(id), { method: "DELETE", auth: true });
      if (!result?.ok) throw new Error(result?.error || "No se pudo revocar la instalación.");
      const licenseResult = await api("/api/core/license", { auth: true });
      setLicense(licenseResult?.ok ? licenseResult : null);
      setMessage("Instalación revocada.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo revocar la instalación.");
    } finally { setCoreBusy(""); }
  }

  async function logout() {
    await api("/api/auth/logout", { method: "POST", auth: true }).catch(() => null);
    localStorage.removeItem("axyron_token"); localStorage.removeItem("axyron.token");
    location.href = "/auth/login";
  }

  if (loading) return <section className="account-screen"><div className="account-loading">Cargando espacio privado…</div></section>;
  if (!me?.ok) return <section className="account-screen">
    <div className="account-empty"><span className="admin-kicker">ACCESS REQUIRED</span><h1>Tu espacio privado</h1>
      <p>{error || "Inicia sesión para consultar la información de tu cuenta."}</p>
      <button type="button" className="account-link" onClick={() => void loadAccount()}>Reintentar ↻</button>
      <a className="account-link" href="/auth/login">Ir al inicio de sesión →</a>
    </div>
  </section>;

  const user = me.user || {};
  const accountStatus = String(user.status || "").toLowerCase();
  const accountStatusLabel = ({ active: "cuenta activa", suspended: "cuenta suspendida", blocked: "cuenta bloqueada" } as Record<string, string>)[accountStatus] || "estado no disponible";
  return <section className="account-screen">
    <style>{`
      .account-screen{position:relative}
      .account-hero{gap:24px}
      .account-hero-tools{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
      .account-refresh{padding:11px 14px;border:1px solid rgba(140,232,255,.22);border-radius:5px;background:rgba(140,232,255,.045);color:#a9eaf7;font-size:.65rem;transition:background .2s,border-color .2s,transform .2s}
      .account-refresh:hover:not(:disabled){background:rgba(140,232,255,.1);border-color:rgba(140,232,255,.5);transform:translateY(-1px)}
      .account-refresh:disabled{opacity:.5;cursor:wait}
      .account-message{color:#8ce2c8!important;font-size:.7rem;line-height:1.7}
      .account-error{margin:16px 0;padding:13px 15px;border:1px solid rgba(239,150,150,.25);background:rgba(239,120,120,.05);color:#e8b0b0;font-size:.7rem;line-height:1.7}
      .account-form-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
      .account-form-actions button:disabled{opacity:.55;cursor:wait}
      .account-activity-empty{padding:24px 0;color:#8193a8;font-size:.72rem;line-height:1.8}
      .account-activity-row{display:flex;justify-content:space-between;align-items:center;gap:16px}
      .account-activity-row time{color:#71849a;font-size:.62rem;text-align:right}
      .account-session-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 0;border-bottom:1px solid rgba(140,170,200,.1)}
      .account-session-meta{display:grid;gap:5px;min-width:0}.account-session-meta strong{font-size:.75rem;color:#dce8f4}.account-session-meta span{font-size:.62rem;color:#7f91a6}
      .account-session-state{font-size:.6rem;color:#8ce2c8}.account-session-revoke{border:1px solid rgba(240,140,140,.24);background:rgba(240,110,110,.05);color:#e7aaaa;padding:8px 10px;font-size:.62rem;cursor:pointer}.account-session-revoke:disabled{opacity:.5}
      @media(max-width:640px){.account-session-row{align-items:flex-start}.account-session-revoke{white-space:nowrap}}
            .account-user-id{display:grid;gap:7px;width:100%;margin:14px 0;padding:12px;border:1px solid rgba(148,163,184,.22);border-radius:12px;background:rgba(15,23,42,.28);text-align:left}
      .account-user-id span{font-size:10px;letter-spacing:.12em;font-weight:700;color:var(--muted,#94a3b8)}
      .account-user-id code{font-size:12px;overflow-wrap:anywhere;color:var(--text,#e2e8f0);user-select:all}
      .account-user-id button{justify-self:start;border:1px solid rgba(148,163,184,.28);border-radius:8px;padding:6px 10px;background:transparent;color:inherit;cursor:pointer}
      @media(max-width:640px){.account-hero-tools{width:100%}.account-hero-tools button{flex:1}.account-activity-row{align-items:flex-start;flex-direction:column;gap:5px}}
    `}</style>
    <header className="account-hero">
      <div><span className="eyebrow">AXYRON ATOMIC / ACCOUNT</span><h1>Tu espacio privado.</h1><p>Identidad, actividad y configuración de acceso en un único centro de control.</p></div>
      <div className="account-hero-tools">
        <button type="button" className="account-refresh" onClick={() => void loadAccount(true)} disabled={refreshing}>{refreshing ? "Actualizando…" : "↻ Actualizar cuenta"}</button>
        <button type="button" onClick={logoutAll} className="account-refresh" disabled={coreBusy === "logout-all"}>{coreBusy === "logout-all" ? "Cerrando…" : "Cerrar todas las sesiones"}</button>
        <button type="button" onClick={logout} className="account-logout">Cerrar sesión</button>
      </div>
    </header>
    {error && <div className="account-error" role="alert">{error}</div>}
    <div className="account-grid">
      <article className="account-card account-identity">
        <span className="admin-kicker">IDENTIDAD</span>
        <div className="account-avatar">{(user.displayName || user.email || "A").slice(0,1).toUpperCase()}</div>
        <h2>{user.displayName || "Usuario AXYRON"}</h2>
        <p>{user.email || "—"}</p>
        <div className="account-user-id">
          <span>UUID DE USUARIO</span>
          <code>{user.id || "ID no disponible"}</code>
          {user.id && <button type="button" onClick={() => {
            void navigator.clipboard.writeText(String(user.id)).then(() => setMessage("UUID copiado al portapapeles.")).catch(() => setError("No se pudo copiar el UUID; selecciónalo manualmente."));
          }}>Copiar UUID</button>}
        </div>
        <span className={"account-badge account-status-" + (["active", "suspended", "blocked"].includes(accountStatus) ? accountStatus : "unknown")} aria-label={"Estado de cuenta: " + accountStatusLabel}>{user.role || "user"} · {accountStatusLabel}</span>
      </article>
      <article className="account-card">
        <span className="admin-kicker">PERFIL</span>
        <h2>Información visible</h2>
        <form className="form" onSubmit={saveProfile}>
          <label>Nombre visible<input value={displayName} onChange={event => setDisplayName(event.target.value)} maxLength={80} minLength={1} required autoComplete="nickname" /></label>
          <div className="account-form-actions"><button className="admin-primary" type="submit" disabled={saving || !displayName.trim() || displayName.trim() === (user.displayName || "")}>{saving ? "Guardando…" : "Guardar cambios"}</button><span className="muted">{displayName.trim().length}/80</span></div>
        </form>
        {message && <p className="account-message" role="status">{message}</p>}
      </article>
      <article id="sessions" className="account-card account-wide">
        <div className="account-card-head"><div><span className="admin-kicker">SEGURIDAD</span><h2>Sesiones y dispositivos</h2></div><span className="account-count">{sessions.filter(item => !(item.revoked_at || item.revokedAt)).length} activas</span></div>
        <p className="muted">Revisa los accesos de tu cuenta y cierra cualquier sesión que no reconozcas. Por ahora mostramos fechas y estado; no inventamos datos de dispositivo o ubicación que el sistema no registra.</p>
        {sessions.length ? sessions.map((session, index) => {
          const created = session.created_at || session.createdAt;
          const date = created ? new Date(created) : null;
          const dateLabel = date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : "Fecha no disponible";
          const revoked = Boolean(session.revoked_at || session.revokedAt);
          return <div className="account-session-row" key={session.id || index}>
            <div className="account-session-meta"><strong>{session.current ? "Esta sesión" : "Sesión " + (index + 1)} · {revoked ? "Cerrada" : "Activa"}</strong><span>Inicio: {dateLabel}</span><span className="account-session-state">{session.current ? "DISPOSITIVO ACTUAL" : revoked ? "SESIÓN REVOCADA" : "ACCESO VIGENTE"}</span></div>
            {!revoked && <button type="button" className="account-session-revoke" onClick={() => void revokeSession(session)} disabled={Boolean(revokingSession)}>{revokingSession === session.id ? "Cerrando…" : "Cerrar sesión"}</button>}
          </div>;
        }) : <div className="account-activity-empty">No hay sesiones registradas.</div>}
      </article>
      <article id="core" className="account-card account-wide">
        <div className="account-card-head"><div><span className="admin-kicker">AXYRON-CYBER-CORE</span><h2>Licencia e instalaciones locales</h2></div><span className="account-count">{license?.installations?.length || 0} dispositivos</span></div>
        <p className="muted">AXYRON-CYBER-CORE se instala y ejecuta en tu propio equipo. Esta cuenta administra la suscripción y los dispositivos autorizados; el motor de ciberseguridad no se ejecuta dentro de la plataforma web.</p>
        <div className="activity-list">
          {license ? <>
            <div className="account-session-row"><div className="account-session-meta"><strong>Estado de la licencia: {license.status === "active" ? "Activa" : "No incluida / inactiva"}</strong><span>Plan: {license.planId || "Sin plan CORE habilitado"} · Vencimiento: {license.expiresAt ? new Date(license.expiresAt).toLocaleString() : "—"} · Límite de dispositivos: {license.maxDevices ?? "—"}</span></div></div>
            {license.status !== "active" && <div className="account-activity-empty">Tu suscripción actual no tiene habilitado el derecho de uso de Cyber Core. La licencia de Cyber Core es independiente de los créditos de inferencia de NanoGPT.</div>}
            {license.status === "active" && <div className="account-activity-empty">Para vincular un equipo, inicia la activación desde AXYRON-CYBER-CORE en ese dispositivo. El proceso abre el navegador, solicita tu autorización de AXYRON ATOMIC y registra el equipo mediante una conexión segura. No registres el navegador como si fuera el dispositivo local.</div>}
            {(license.installations || []).map((item: any) => <div className="account-session-row" key={item.id}><div className="account-session-meta"><strong>{item.device_name || item.deviceName || "Dispositivo"} · {item.platform || "—"}</strong><span>CORE {item.core_version || item.coreVersion || "—"} · Estado: {item.status || "—"} · Último contacto: {item.last_seen_at || item.lastSeenAt ? new Date(item.last_seen_at || item.lastSeenAt).toLocaleString() : "—"}</span></div><div className="account-form-actions">{item.status === "active" && <button type="button" className="account-session-revoke" disabled={coreBusy === "revoke:" + item.id} onClick={() => void revokeCoreInstallation(item.id)}>{coreBusy === "revoke:" + item.id ? "Revocando…" : "Revocar dispositivo"}</button>}</div></div>)}
          </> : <div className="account-activity-empty">No se pudo consultar el estado de la licencia. Actualiza tu cuenta para intentarlo de nuevo.</div>}
        </div>
        <div className="account-form-actions" style={{marginTop:16}}>
          <a className="account-link" href="https://github.com/AxyronAtomic/Axyron-Cyber-Core" target="_blank" rel="noreferrer">Repositorio de Cyber Core →</a>
          <a className="account-link" href="https://github.com/AxyronAtomic/Axyron-Cyber-Core/blob/main/docs/INSTALL.md" target="_blank" rel="noreferrer">Guía de instalación técnica →</a>
        </div>
        <p className="muted" style={{marginTop:12}}>La guía actual es una base de instalación para desarrollo. El instalador final firmado y la distribución confiable de la clave pública de licencias deben completarse antes de ofrecer activación comercial general.</p>
      </article>
      <article id="activity" className="account-card account-wide">
        <div className="account-card-head"><div><span className="admin-kicker">ACTIVIDAD</span><h2>Actividad reciente</h2></div><span className="account-count">{activity.length} eventos</span></div>
        {activity.length ? <div className="activity-list">{activity.map((item, index) => {
          const rawDate = item.created_at || item.createdAt;
          const date = rawDate ? new Date(rawDate) : null;
          const dateLabel = date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : "Fecha no disponible";
          return <div className="activity-row account-activity-row" key={`${item.action}-${rawDate || index}-${index}`}><strong>{item.action || "Evento de cuenta"}</strong><time>{dateLabel}</time></div>;
        })}</div> : <div className="account-activity-empty">No hay actividad registrada para esta cuenta.</div>}
      </article>
    </div>
  </section>;
}
