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
      setMe(result);
      setDisplayName(result?.user?.displayName || "");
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
    location.href = "/login";
  }
  return <section className="panel">
    <h2>Cuenta</h2>
    {loading ? <p className="muted">Cargando...</p> : me?.ok ? <>
      <pre>{JSON.stringify(me.user, null, 2)}</pre>
      <h3>Perfil</h3>
      <form className="form" onSubmit={saveProfile}>
        <label>Nombre visible<input value={displayName} onChange={event => setDisplayName(event.target.value)} maxLength={80} required /></label>
        <button type="submit">Guardar perfil</button>
      </form>
      {message && <p className="muted">{message}</p>}
      <h3>Actividad reciente</h3>
      {activity.length ? <ul>{activity.map((item, index) => <li key={`${item.action}-${item.created_at || item.createdAt}-${index}`}><strong>{item.action}</strong> · {new Date(item.created_at || item.createdAt).toLocaleString()}</li>)}</ul> : <p className="muted">No hay actividad registrada.</p>}
    </> : <p>{me?.status === 401 ? "Inicia sesión para ver tu cuenta." : "No se pudo cargar la cuenta."}</p>}
    <button onClick={logout}>Cerrar sesión</button>
  </section>;
}
