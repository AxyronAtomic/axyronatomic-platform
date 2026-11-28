import { useEffect, useState } from "react";
import { api } from "../lib/api";

export function Account() {
  const [me, setMe] = useState<any>(null);
  const [activity, setActivity] = useState<any[]>([]);
  const [displayName, setDisplayName] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api("/api/auth/me", { auth: true }).then(async (result) => {
      setMe(result); setDisplayName(result?.user?.displayName || "");
      if (result?.ok) {
        const history = await api("/api/auth/activity", { auth: true });
        setActivity(Array.isArray(history?.activity) ? history.activity : []);
      }
    }).catch(() => setMe({ ok: false, error: "network_error" })).finally(() => setLoading(false));
  }, []);

  async function saveProfile(event: React.FormEvent) {
    event.preventDefault();
    const result = await api("/api/auth/profile", { method: "PATCH", auth: true, body: JSON.stringify({ displayName }) });
    setMessage(result.ok ? "Perfil actualizado." : (result.error || "No se pudo actualizar el perfil."));
    if (result.ok) setMe((current: any) => ({ ...current, user: { ...current.user, displayName } }));
  }

  async function logout() {
    await api("/api/auth/logout", { method: "POST", auth: true }).catch(() => null);
    localStorage.removeItem("axyron_token");
    location.href = "/auth/login";
  }

  if (loading) return <section className="account-screen"><div className="account-loading">Cargando espacio privado…</div></section>;
  if (!me?.ok) return <section className="account-screen"><div className="account-empty"><span className="admin-kicker">ACCESS REQUIRED</span><h1>Tu espacio privado</h1><p>{me?.status === 401 ? "Inicia sesión para continuar." : "No se pudo cargar la cuenta."}</p><a className="account-link" href="/auth/login">Ir al inicio de sesión →</a></div></section>;

  const user = me.user || {};
  return <section className="account-screen">
    <header className="account-hero">
      <div><span className="eyebrow">AXYRON ATOMIC / ACCOUNT</span><h1>Tu espacio privado.</h1><p>Identidad, actividad y configuración de acceso en un único centro de control.</p></div>
      <button onClick={logout} className="account-logout">Cerrar sesión</button>
    </header>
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
          <label>Nombre visible<input value={displayName} onChange={event => setDisplayName(event.target.value)} maxLength={80} required /></label>
          <button className="admin-primary" type="submit">Guardar cambios</button>
        </form>
        {message && <p className="account-message">{message}</p>}
      </article>
      <article className="account-card account-wide">
        <div className="account-card-head"><div><span className="admin-kicker">ACTIVIDAD</span><h2>Actividad reciente</h2></div><span className="account-count">{activity.length} eventos</span></div>
        {activity.length ? <div className="activity-list">{activity.map((item, index) => <div className="activity-row" key={`${item.action}-${item.created_at || item.createdAt}-${index}`}><strong>{item.action}</strong><time>{new Date(item.created_at || item.createdAt).toLocaleString()}</time></div>)}</div> : <p className="muted">No hay actividad registrada.</p>}
      </article>
    </div>
  </section>;
}
