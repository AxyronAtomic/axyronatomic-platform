import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";

export function Account() {
  const [me, setMe] = useState<any>(null);
  const [activity, setActivity] = useState<any[]>([]);
  const [displayName, setDisplayName] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadAccount = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true); else setLoading(true);
    setError("");
    try {
      const [profile, history] = await Promise.all([
        api("/api/auth/me", { auth: true }),
        api("/api/auth/activity", { auth: true }),
      ]);
      if (!profile?.ok) throw new Error(profile?.error || "No se pudo cargar la cuenta.");
      setMe(profile);
      setDisplayName(profile.user?.displayName || "");
      if (history?.ok) setActivity(Array.isArray(history.activity) ? history.activity : []);
      else setActivity([]);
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

  async function logout() {
    await api("/api/auth/logout", { method: "POST", auth: true }).catch(() => null);
    localStorage.removeItem("axyron_token");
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
      @media(max-width:640px){.account-hero-tools{width:100%}.account-hero-tools button{flex:1}.account-activity-row{align-items:flex-start;flex-direction:column;gap:5px}}
    `}</style>
    <header className="account-hero">
      <div><span className="eyebrow">AXYRON ATOMIC / ACCOUNT</span><h1>Tu espacio privado.</h1><p>Identidad, actividad y configuración de acceso en un único centro de control.</p></div>
      <div className="account-hero-tools">
        <button type="button" className="account-refresh" onClick={() => void loadAccount(true)} disabled={refreshing}>{refreshing ? "Actualizando…" : "↻ Actualizar cuenta"}</button>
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
        <span className="account-badge">{user.role || "user"} · cuenta activa</span>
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
