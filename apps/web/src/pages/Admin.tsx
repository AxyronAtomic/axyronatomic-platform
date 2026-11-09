import { useEffect, useState } from "react"; import { api } from "../lib/api";
export function Admin() {
  const [data, setData] = useState<any>(null);
  useEffect(()=>{ api("/api/admin/summary",{auth:true}).then(setData).catch((e: unknown)=>setData({ok:false,error:String(e)})); },[]);
  return <section className="panel"><h2>Panel administrativo</h2><p className="muted">Acceso restringido a rol admin (backend). Sin acceso para usuarios normales.</p><pre>{JSON.stringify(data,null,2)}</pre></section>;
}
