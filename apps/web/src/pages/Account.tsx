import { useEffect, useState } from "react"; import { api } from "../lib/api";
export function Account() {
  const [me, setMe] = useState<any>(null);
  useEffect(()=>{ api("/api/auth/me",{auth:true}).then(setMe).catch(()=>setMe({ok:false})); },[]);
  return <section className="panel"><h2>Cuenta</h2>{me?.ok ? <pre>{JSON.stringify(me.user,null,2)}</pre> : <p>Inicia sesión para ver tu cuenta.</p>}<button onClick={()=>{localStorage.removeItem("axyron_token"); location.href="/login";}}>Cerrar sesión</button></section>;
}
