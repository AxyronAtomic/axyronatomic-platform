import { useEffect, useState } from "react"; import { api } from "../lib/api";
export function Billing() {
  const [data, setData] = useState<any>(null);
  const [credits, setCredits] = useState(100); const [amount, setAmount] = useState(1000);
  async function load(){ setData(await api("/api/billing/invoices",{auth:true}).catch(()=>({ok:false}))); }
  useEffect(()=>{ load(); },[]);
  async function intent(){
    const r = await api("/api/billing/credits/purchase-intent",{method:"POST",auth:true, body: JSON.stringify({ credits, amountCents: amount, currency:"USD" })});
    alert(JSON.stringify(r,null,2)); load();
  }
  return <section className="panel"><h2>Facturación</h2><p className="muted">QvaPay: créditos se acreditan solo tras verificación de pago/webhook; nunca por redirect del navegador. Puede requerir credenciales app-id/app-secret y contrato webhook oficial verificado.</p>
    <div className="form"><label>Créditos<input type="number" value={credits} onChange={e=>setCredits(Number(e.target.value))}/></label><label>Monto (centavos USD)<input type="number" value={amount} onChange={e=>setAmount(Number(e.target.value))}/></label><button onClick={intent}>Crear intención/factura QvaPay</button></div>
    <pre>{JSON.stringify(data,null,2)}</pre></section>;
}
