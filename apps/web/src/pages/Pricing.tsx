import { useEffect, useState } from "react"; import { api } from "../lib/api";
export function Pricing() {
  const [data, setData] = useState<any>(null);
  useEffect(()=>{ api("/api/billing/plans",{auth:true}).then(setData).catch(()=>null); },[]);
  return <section className="panel"><h2>Planes y precios</h2><p>Catálogo admin-configurable. <strong>No se inventan precios</strong>. Modalidades: suscripción mensual (factura/renovación según capacidad oficial QvaPay verificada) y créditos adicionales. Sin acceso público gratuito al modelo.</p><pre>{JSON.stringify(data?.plans || [], null, 2)}</pre></section>;
}
