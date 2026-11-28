import { APP_NAME } from "@axyron/shared";
import { Link } from "react-router-dom";

const painPoints = [
  {
    number: "01",
    title: "Costes difíciles de seguir",
    problem: "Cuando el consumo queda repartido entre herramientas, es complicado saber qué estás utilizando y cuánto saldo te queda.",
    response: "Consulta tus créditos y la información de facturación desde un mismo espacio.",
  },
  {
    number: "02",
    title: "Demasiados puntos de acceso",
    problem: "Cambiar entre paneles, credenciales y servicios hace que las tareas cotidianas pierdan continuidad.",
    response: "Un acceso de cuenta y un espacio de usuario con navegación centralizada.",
  },
  {
    number: "03",
    title: "Poca claridad operativa",
    problem: "Sin una separación clara, las funciones de usuario y administración se mezclan y generan confusión.",
    response: "Entornos diferenciados, con rutas protegidas y controles de acceso por rol.",
  },
];

const capabilities = [
  { number: "01", title: "Identidad y acceso", description: "Registro, autenticación y recuperación de cuenta con acceso mediante Google y GitHub.", tag: "IDENTITY" },
  { number: "02", title: "Consumo transparente", description: "Consulta tus créditos, revisa el uso de tu cuenta y gestiona la información de facturación.", tag: "BILLING" },
  { number: "03", title: "Entornos separados", description: "La web pública, el espacio de usuario y la consola administrativa tienen funciones y accesos diferenciados.", tag: "CONTROL" },
];

const environments = [
  { number: "01", title: "Public website", description: "Conoce la plataforma, sus capacidades y los planes publicados.", meta: "PUBLIC · OPEN ACCESS" },
  { number: "02", title: "Identity & access", description: "Gestiona el inicio de sesión, el registro y la recuperación segura.", meta: "IAM · PROTECTED" },
  { number: "03", title: "User workspace", description: "Accede a inferencia, créditos, facturación y configuración de cuenta.", meta: "USER · AUTHENTICATED" },
  { number: "04", title: "Admin control center", description: "Supervisa las operaciones y herramientas administrativas autorizadas.", meta: "ADMIN · ROLE-RESTRICTED" },
];

const workflow = [
  { step: "01", title: "Crea tu cuenta", detail: "Regístrate con correo o utiliza Google o GitHub.", width: "30%" },
  { step: "02", title: "Accede a tu espacio", detail: "Entra en la plataforma con tu sesión protegida.", width: "52%" },
  { step: "03", title: "Utiliza los servicios", detail: "Accede a inferencia y consulta tu saldo y actividad disponible.", width: "74%" },
  { step: "04", title: "Controla tu consumo", detail: "Revisa créditos y facturación desde tu cuenta.", width: "100%" },
];

const comparison = [
  { area: "Acceso y cuenta", detail: "Registro, inicio de sesión, recuperación y proveedores OAuth", status: "Disponible" },
  { area: "Inferencia", detail: "Interfaz de inferencia autenticada", status: "Disponible" },
  { area: "Créditos", detail: "Consulta del saldo y créditos de la cuenta", status: "Disponible" },
  { area: "Facturación", detail: "Consulta de planes publicados y área de facturación", status: "Disponible" },
  { area: "Administración", detail: "Consola separada con acceso restringido por rol", status: "Restringido" },
];

const faqs = [
  { q: "¿Qué es AXYRON ATOMIC?", a: "Es una plataforma de software orientada al acceso a herramientas de IA y cómputo. La web pública presenta el servicio; el espacio privado reúne las funciones de cuenta disponibles." },
  { q: "¿Cómo puedo crear una cuenta?", a: "Puedes registrarte con tu correo electrónico o utilizar los botones de Google y GitHub en la pantalla de registro. La disponibilidad del acceso depende de completar correctamente el proceso de autenticación." },
  { q: "¿Cómo funcionan los créditos?", a: "Los planes publicados muestran los créditos incluidos. El saldo se acredita únicamente después de que el sistema confirme el pago. Consulta los detalles vigentes en la página de planes." },
  { q: "¿Dónde puedo consultar mis créditos y facturación?", a: "Después de iniciar sesión, utiliza las secciones Créditos y Facturación del espacio de usuario." },
  { q: "¿La consola de administración es pública?", a: "No. La consola administrativa está separada y requiere una cuenta con permisos de administrador. Una cuenta de usuario normal no obtiene acceso administrativo." },
  { q: "¿Puedo acceder desde el móvil?", a: "La interfaz incorpora navegación adaptable para pantallas pequeñas. Algunas tareas pueden resultar más cómodas desde un ordenador." },
  { q: "¿Dónde consulto los precios actuales?", a: "En Planes y precios. La página obtiene los planes publicados; si no hay planes activos, lo indicará en lugar de mostrar importes inventados." },
];

export function Home() {
  return (
    <div className="home-page">
      <section className="hero hero-premium" aria-labelledby="hero-title">
        <div className="hero-copy">
          <p className="eyebrow"><span className="status-dot" /> AI COMPUTE PLATFORM · AXYRON ATOMIC</p>
          <h1 id="hero-title">Compute.<br /><span>Create. Scale.</span></h1>
          <p className="hero-lede">
            Accede a herramientas de IA y gestiona tu experiencia desde un entorno
            diseñado para ofrecer claridad, control de consumo y acceso organizado.
          </p>
          <div className="hero-actions">
            <Link className="button button-primary" to="/auth/register">Crear cuenta <span aria-hidden="true">↗</span></Link>
            <Link className="button button-quiet" to="/pricing">Explorar planes <span aria-hidden="true">→</span></Link>
          </div>
          <div className="hero-footnote"><span className="footnote-line" /> IDENTITY · USER WORKSPACE · ADMIN CONTROL</div>
        </div>
        <div className="hero-art" aria-label="Identidad visual abstracta de AXYRON ATOMIC" role="img">
          <div className="art-grid" /><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="orbit orbit-three" />
          <div className="core-halo" /><div className="core"><img src="/logo.jpg" alt="" className="core-logo" /></div>
          <span className="orbit-point point-one" /><span className="orbit-point point-two" /><span className="orbit-point point-three" />
          <div className="art-caption"><span>AX / 02</span><span>COMPUTE PLATFORM</span></div>
        </div>
        <div className="hero-index"><span>01</span><span className="index-rule" /><span>PLATFORM</span></div>
      </section>

      <section className="intro-strip" aria-label="Principios de AXYRON ATOMIC">
        <p>ENGINEERED FOR CONTROL.</p><p>BUILT TO SCALE.</p><p>DESIGNED FOR OPERATIONS.</p>
      </section>

      <section className="pain-section" aria-labelledby="pain-title">
        <div className="section-heading">
          <div><p className="eyebrow">THE CHALLENGE</p><h2 id="pain-title">Menos fricción.<br /><span>Más control.</span></h2></div>
          <p className="section-description">Los flujos de trabajo de IA pueden volverse difíciles de gestionar. AXYRON organiza las funciones disponibles en un solo recorrido de producto.</p>
        </div>
        <div className="pain-grid">
          {painPoints.map((item) => (
            <article className="pain-card" key={item.number}>
              <div className="card-topline"><span>{item.number}</span><span>PROBLEM / RESPONSE</span></div>
              <h3>{item.title}</h3>
              <p className="pain-problem">{item.problem}</p>
              <div className="pain-response"><span>AXYRON APPROACH</span><p>{item.response}</p></div>
            </article>
          ))}
        </div>
      </section>

      <section className="capabilities-section" aria-labelledby="capabilities-title">
        <div className="section-heading">
          <div><p className="eyebrow">THE PLATFORM</p><h2 id="capabilities-title">Tecnología clara.<br /><span>Control real.</span></h2></div>
          <p className="section-description">Una experiencia de producto organizada para que cada función tenga su lugar, con acceso protegido y separación entre operaciones de usuario y administración.</p>
        </div>
        <div className="capability-grid">
          {capabilities.map((item) => (
            <article className="capability-card" key={item.number}>
              <div className="card-topline"><span>{item.number}</span><span>{item.tag}</span></div>
              <div className="card-symbol" aria-hidden="true">{item.number === "01" ? "◎" : item.number === "02" ? "◈" : "⌘"}</div>
              <h3>{item.title}</h3><p>{item.description}</p><span className="card-bottom-rule" />
            </article>
          ))}
        </div>
      </section>

      <section className="workflow-section" aria-labelledby="workflow-title">
        <div className="section-heading">
          <div><p className="eyebrow">HOW IT WORKS</p><h2 id="workflow-title">De acceso a<br /><span>control.</span></h2></div>
          <p className="section-description">Un recorrido sencillo para empezar y mantener el seguimiento de tu cuenta.</p>
        </div>
        <div className="workflow-layout">
          <div className="workflow-chart" role="img" aria-label="Diagrama del recorrido: crear cuenta, acceder, utilizar servicios y controlar el consumo">
            <div className="workflow-chart-head"><span>USER JOURNEY</span><span>4 STEPS</span></div>
            {workflow.map((item) => (
              <div className="workflow-row" key={item.step}>
                <span className="workflow-step">{item.step}</span>
                <div className="workflow-bar-wrap"><div className="workflow-bar" style={{ width: item.width }} /><div className="workflow-label"><b>{item.title}</b><span>{item.detail}</span></div></div>
              </div>
            ))}
            <div className="workflow-axis"><span>START</span><span>ACCOUNT CONTROL</span></div>
          </div>
          <aside className="workflow-note"><span className="eyebrow">DESIGNED AROUND YOUR WORKFLOW</span><h3>Información en su sitio.</h3><p>La cuenta, la inferencia, los créditos y la facturación tienen espacios identificables. Sin presentar métricas ficticias ni prometer capacidades que no estén publicadas.</p><Link className="text-link" to="/auth/register">Comenzar ahora <span aria-hidden="true">→</span></Link></aside>
        </div>
      </section>

      <section className="comparison-section" aria-labelledby="comparison-title">
        <div className="section-heading">
          <div><p className="eyebrow">PLATFORM OVERVIEW</p><h2 id="comparison-title">Qué puedes<br /><span>gestionar.</span></h2></div>
          <p className="section-description">Un resumen transparente de las áreas disponibles y del tipo de acceso que requieren.</p>
        </div>
        <div className="feature-table-wrap">
          <table className="feature-table">
            <thead><tr><th>ÁREA</th><th>QUÉ INCLUYE</th><th>ACCESO</th></tr></thead>
            <tbody>{comparison.map((item) => <tr key={item.area}><th scope="row">{item.area}</th><td>{item.detail}</td><td><span className={item.status === "Disponible" ? "table-status" : "table-status restricted"}>{item.status}</span></td></tr>)}</tbody>
          </table>
        </div>
        <p className="table-footnote">Las funciones y los planes pueden cambiar. Consulta la información publicada en tu cuenta antes de realizar una compra.</p>
      </section>

      <section className="capabilities-section environment-section" aria-labelledby="environment-title">
        <div className="section-heading">
          <div><p className="eyebrow">SYSTEM ARCHITECTURE</p><h2 id="environment-title">Cuatro entornos.<br /><span>Una plataforma.</span></h2></div>
          <p className="section-description">Las áreas públicas, de identidad, de usuario y de administración se mantienen diferenciadas para evitar mezclar funciones y permisos.</p>
        </div>
        <div className="capability-grid">
          {environments.map((item) => (
            <article className="capability-card environment-card" key={item.number}>
              <div className="card-topline"><span>{item.number}</span><span>AXYRON / 0{item.number}</span></div>
              <h3>{item.title}</h3><p>{item.description}</p><span className="environment-meta">{item.meta}</span><span className="card-bottom-rule" />
            </article>
          ))}
        </div>
      </section>

      <section className="faq-section" aria-labelledby="faq-title">
        <div className="section-heading">
          <div><p className="eyebrow">FAQ / SUPPORT</p><h2 id="faq-title">Preguntas<br /><span>frecuentes.</span></h2></div>
          <p className="section-description">Respuestas directas sobre cuentas, créditos, facturación y acceso a la plataforma.</p>
        </div>
        <div className="faq-list">
          {faqs.map((item, index) => (
            <details className="faq-item" key={item.q}>
              <summary><span className="faq-number">0{index + 1}</span><span>{item.q}</span><span className="faq-toggle" aria-hidden="true">+</span></summary>
              <p>{item.a}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="access-panel">
        <div><p className="eyebrow">GET STARTED</p><h2>Tu próximo paso<br /><span>empieza aquí.</span></h2><p>Crea tu cuenta para acceder al espacio de trabajo o consulta primero los planes publicados.</p></div>
        <div className="access-actions">
          <Link className="button button-primary" to="/auth/register">Crear cuenta <span aria-hidden="true">↗</span></Link>
          <Link className="text-link" to="/auth/login">Ya tengo una cuenta <span aria-hidden="true">→</span></Link>
          <Link className="text-link" to="/pricing">Ver planes y precios <span aria-hidden="true">→</span></Link>
        </div>
        <div className="access-watermark" aria-hidden="true">AX</div>
      </section>

      <footer className="home-footer">
        <Link to="/" className="footer-brand"><img src="/logo.jpg" alt="" className="footer-brand-logo" />{APP_NAME}<span>®</span></Link>
        <span>AI COMPUTE PLATFORM</span><Link to="/pricing">Planes</Link>
      </footer>
    </div>
  );
}
