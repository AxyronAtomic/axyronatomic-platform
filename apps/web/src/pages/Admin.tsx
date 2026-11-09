import { useEffect, useState } from "react"; import { api } from "../lib/api";
export function Admin() {
  const [data, setData] = useState<any>(null);
  const [planName, setPlanName] = useState("Starter"); const [price, setPrice] = useState(0); const [inc, setInc] = useState(100);
  async function load(){ setData(await api("/api/admin/summary",{auth:true}).catch((e: unknown)=>({ok:false,error:String(e)}))); }
  useEffect(()=>{ load(); },[]);
  async function createPlan(){ await api("/api/admin/plans",{method:"POST",auth:true,body:JSON.stringify({name:planName,priceCents:price,currency:"USD",includedCredits:inc,active:true})}); load(); }
  return <section className="panel"><h2>Panel administrativo</h2><p className="muted">Acceso restringido backend (rol admin). Gestiona usuarios/planes/suscripciones/créditos/facturas/jobs/costes/auditoría.</p>
    <div className="form"><h3>Crear plan</h3><label>Nombre<input value={planName} onChange={e=>setPlanName(e.target.value)}/></label><label>Precio centavos<input type="number" value={price} onChange={e=>setPrice(Number(e.target.value))}/></label><label>Créditos incluidos<input type="number" value={inc} onChange={e=>setInc(Number(e.target.value))}/></label><button onClick={createPlan}>Crear</button></div>
    <pre>{JSON.stringify(data,null,2)}</pre></section>;
}
