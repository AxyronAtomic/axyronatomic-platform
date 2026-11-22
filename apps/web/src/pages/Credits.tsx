import { useEffect, useState } from "react"; import { api } from "../lib/api";
export function Credits() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  useEffect(()=>{ api("/api/billing/credits",{auth:true}).then(setData).catch(()=>setData({ok:false,error:"network_error"})).finally(()=>setLoading(false)); },[]);
  return <section className="panel"><h2>Créditos</h2>{loading ? <p className="muted">Cargando...</p> : data?.ok ? <p>Saldo disponible: <strong>{data.balance}</strong></p> : <p className="muted">{data?.status===401?"Inicia sesión para ver tus créditos.":"No se pudieron cargar los créditos."}</p>}</section>;
}
