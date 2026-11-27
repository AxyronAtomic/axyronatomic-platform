import { useEffect, useState } from "react"; import { api } from "../lib/api";
export function Pricing() {
  const [plans, setPlans] = useState<any[]>([]);
  const [msg, setMsg] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(()=>{ api("/api/billing/public-plans").then(r=>{ if(r.ok) setPlans(r.plans||[]); else setMsg(r.error||"No se pudieron cargar planes."); }).catch(()=>setMsg("No se pudieron cargar planes.")).finally(()=>setLoading(false)); },[]);
  return <section className="panel"><h1>Planes y precios</h1><p className="muted">Créditos de servicio. No hay inferencia pública gratuita. Pagos confirmados por webhook QvaPay.</p>{loading&&<p className="muted" role="status">Cargando planes...</p>}{msg&&<p className="muted" role="alert">{msg}</p>}{!loading&&!msg&&plans.length===0&&<p className="muted">Aún no hay planes publicados.</p>}<div className="grid">{plans.map(p=><article key={p.id}><h3>{p.name}</h3><p>{(p.priceCents??p.price_cents)/100} {p.currency}/mes</p><p>{p.includedCredits??p.included_credits} créditos incluidos</p></article>)}</div></section>;
}
