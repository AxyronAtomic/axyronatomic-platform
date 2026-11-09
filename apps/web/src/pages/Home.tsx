import { APP_BASE_URL, APP_NAME } from "@axyron/shared";
import { Link } from "react-router-dom";
export function Home() {
  return <>
    <header className="hero"><p className="eyebrow">SaaS comercial</p><h1>{APP_NAME}</h1><p>Acceso privado y de pago a AXYRON ATOMIC 2. Dominio oficial: <a href={APP_BASE_URL}>{APP_BASE_URL}</a></p></header>
    <section className="panel"><h2>Integración del modelo</h2><p><strong>Pendiente.</strong> No hay demo pública ni respuestas simuladas. La inferencia requiere autenticación, créditos y endpoint GPU autorizado (no configurado en este entorno).</p><p><Link to="/register">Crear cuenta</Link> · <Link to="/pricing">Ver planes</Link></p></section>
  </>;
}
