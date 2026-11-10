import { useEffect, useState } from "react";
import { api } from "../lib/api";

export function Account() {
  const [me, setMe] = useState<any>(null);
  const [activity, setActivity] = useState<any[]>([]);
  useEffect(() => {
    api("/api/auth/me", { auth: true }).then(async (result) => {
      setMe(result);
      if (result?.ok) {
        const history = await api("/api/auth/activity", { auth: true });
        setActivity(Array.isArray(history?.activity) ? history.activity : []);
      }
    }).catch(() => setMe({ ok: false }));
  }, []);
  return <section className="panel">
    <h2>Cuenta</h2>
    {me?.ok ? <>
      <pre>{JSON.stringify(me.user, null, 2)}</pre>
      <h3>Actividad reciente</h3>
      {activity.length ? <ul>{activity.map((item, index) => <li key={`${item.action}-${item.created_at || item.createdAt}-${index}`}><strong>{item.action}</strong> · {new Date(item.created_at || item.createdAt).toLocaleString()}</li>)}</ul> : <p className="muted">No hay actividad registrada.</p>}
    </> : <p>Inicia sesión para ver tu cuenta.</p>}
    <button onClick={() => { localStorage.removeItem("axyron_token"); location.href = "/login"; }}>Cerrar sesión</button>
  </section>;
}
