import { useEffect, useState } from "react"; import { api } from "../lib/api";
export function Pricing() {
  const [plans, setPlans] = useState<any[]>([]);
  const [msg, setMsg] = useState("");
  useEffect(()=>{ api("/api/billing/public-plans").then(r=>{ if(r.ok) setPlans(r.plans||[]); else setMsg(r.error||"No se pudieron cargar planes."); }).catch(()=>setMsg("No se pudieron cargar planes.")); },[]);
  return <section className="panel"><h2>Planes y precios</h2><p className="muted">Créditos de servicio. No hay inferencia pública gratuita. Pagos confirmados por webhook QvaPay.</p>{msg&&<p className="muted">{msg}</p>}<div className="grid">{plans.map(p=><article key={p.id}><h3>{p.name}</h3><p>{(p.priceCents??p.price_cents)/100} {p.currency}/mes</p><p>{p.includedCredits??p.included_credits} créditos incluidos</p></article>)}</div></section>;
}
