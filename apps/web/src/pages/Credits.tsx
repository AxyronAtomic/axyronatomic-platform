import { useEffect, useState } from "react"; import { api } from "../lib/api";
export function Credits() {
  const [data, setData] = useState<any>(null);
  useEffect(()=>{ api("/api/billing/credits",{auth:true}).then(setData).catch(()=>setData({ok:false})); },[]);
  return <section className="panel"><h2>Créditos</h2><p>Saldo disponible (ledger):</p><pre>{JSON.stringify(data,null,2)}</pre></section>;
}
