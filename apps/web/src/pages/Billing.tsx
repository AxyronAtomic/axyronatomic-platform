import { useEffect, useState } from "react"; import { api } from "../lib/api";
export function Billing() {
  const [data, setData] = useState<any>(null);
  useEffect(()=>{ api("/api/billing/invoices",{auth:true}).then(setData).catch(()=>setData({ok:false})); },[]);
  async function intent(){ const r = await api("/api/billing/credits/purchase-intent",{method:"POST",auth:true}); alert(JSON.stringify(r)); }
  return <section className="panel"><h2>Facturación</h2><button onClick={intent}>Crear intención de compra (QvaPay pendiente)</button><pre>{JSON.stringify(data,null,2)}</pre></section>;
}
