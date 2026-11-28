import { APP_NAME } from "@axyron/shared";
import { Link } from "react-router-dom";

const capabilities = [
  {
    number: "01",
    title: "Identidad y acceso",
    description: "Un punto de entrada protegido para registro, autenticación y recuperación de cuenta. Google y GitHub disponibles.",
    tag: "IDENTITY",
  },
  {
    number: "02",
    title: "Consumo transparente",
    description: "Consulta créditos, revisa el uso de tu cuenta y gestiona la información de facturación desde tu espacio privado.",
    tag: "BILLING",
  },
  {
    number: "03",
    title: "Entornos separados",
    description: "La experiencia pública, el espacio de usuario y la consola administrativa tienen funciones y accesos diferenciados.",
    tag: "CONTROL",
  },
];

const environments = [
  { number: "01", title: "Public website", description: "Conoce la plataforma, sus capacidades y los planes disponibles.", meta: "PUBLIC · OPEN ACCESS" },
  { number: "02", title: "Identity & access", description: "Gestiona el inicio de sesión, el registro y la recuperación segura.", meta: "IAM · PROTECTED" },
  { number: "03", title: "User workspace", description: "Accede a inferencia, créditos, facturación y configuración de cuenta.", meta: "USER · AUTHENTICATED" },
  { number: "04", title: "Admin control center", description: "Supervisa las operaciones y herramientas administrativas autorizadas.", meta: "ADMIN · ROLE-RESTRICTED" },
];

export function Home() {
  return (
    <div className="home-page">
      <section className="hero hero-premium" aria-labelledby="hero-title">
        <div className="hero-copy">
          <p className="eyebrow"><span className="status-dot" /> AI COMPUTE PLATFORM · AXYRON ATOMIC</p>
          <h1 id="hero-title">Compute.<br /><span>Create. Scale.</span></h1>
          <p className="hero-lede">
            Infraestructura y herramientas de IA reunidas en un entorno diseñado para ofrecer
            acceso claro, control operativo y una experiencia de producto coherente.
          </p>
          <div className="hero-actions">
            <Link className="button button-primary" to="/auth/register">Crear cuenta <span aria-hidden="true">↗</span></Link>
            <Link className="button button-quiet" to="/pricing">Explorar planes <span aria-hidden="true">→</span></Link>
          </div>
          <div className="hero-footnote"><span className="footnote-line" /> IDENTITY · USER WORKSPACE · ADMIN CONTROL</div>
        </div>
        <div className="hero-art" aria-label="Identidad visual abstracta de AXYRON ATOMIC" role="img">
          <div className="art-grid" />
          <div className="orbit orbit-one" />
          <div className="orbit orbit-two" />
          <div className="orbit orbit-three" />
          <div className="core-halo" />
          <div className="core"><img src="/logo.jpg" alt="" className="core-logo" /></div>
          <span className="orbit-point point-one" />
          <span className="orbit-point point-two" />
          <span className="orbit-point point-three" />
          <div className="art-caption"><span>AX / 02</span><span>COMPUTE PLATFORM</span></div>
        </div>
        <div className="hero-index"><span>01</span><span className="index-rule" /><span>PLATFORM</span></div>
      </section>

      <section className="intro-strip" aria-label="Principios de AXYRON ATOMIC">
        <p>ENGINEERED FOR CONTROL.</p>
        <p>BUILT TO SCALE.</p>
        <p>DESIGNED FOR OPERATIONS.</p>
      </section>

      <section className="capabilities-section" aria-labelledby="capabilities-title">
        <div className="section-heading">
          <div>
            <p className="eyebrow">THE PLATFORM</p>
            <h2 id="capabilities-title">Tecnología clara.<br /><span>Control real.</span></h2>
          </div>
          <p className="section-description">
            Una experiencia de producto organizada para que cada función tenga su lugar,
            con acceso protegido y separación entre operaciones de usuario y administración.
          </p>
        </div>
        <div className="capability-grid">
          {capabilities.map((item) => (
            <article className="capability-card" key={item.number}>
              <div className="card-topline"><span>{item.number}</span><span>{item.tag}</span></div>
              <div className="card-symbol" aria-hidden="true">{item.number === "01" ? "◎" : item.number === "02" ? "◈" : "⌘"}</div>
              <h3>{item.title}</h3>
              <p>{item.description}</p>
              <span className="card-bottom-rule" />
            </article>
          ))}
        </div>
      </section>

      <section className="capabilities-section environment-section" aria-labelledby="environment-title">
        <div className="section-heading">
          <div>
            <p className="eyebrow">SYSTEM ARCHITECTURE</p>
            <h2 id="environment-title">Cuatro entornos.<br /><span>Una plataforma.</span></h2>
          </div>
          <p className="section-description">
            Las áreas públicas, de identidad, de usuario y de administración se mantienen
            diferenciadas para evitar mezclar funciones y permisos.
          </p>
        </div>
        <div className="capability-grid">
          {environments.map((item) => (
            <article className="capability-card environment-card" key={item.number}>
              <div className="card-topline"><span>{item.number}</span><span>AXYRON / 0{item.number}</span></div>
              <h3>{item.title}</h3>
              <p>{item.description}</p>
              <span className="environment-meta">{item.meta}</span>
              <span className="card-bottom-rule" />
            </article>
          ))}
        </div>
      </section>

      <section className="access-panel">
        <div>
          <p className="eyebrow">GET STARTED</p>
          <h2>Tu próximo paso<br /><span>empieza aquí.</span></h2>
          <p>Crea tu cuenta para acceder al espacio de trabajo o consulta primero los planes.</p>
        </div>
        <div className="access-actions">
          <Link className="button button-primary" to="/auth/register">Crear cuenta <span aria-hidden="true">↗</span></Link>
          <Link className="text-link" to="/auth/login">Ya tengo una cuenta <span aria-hidden="true">→</span></Link>
          <Link className="text-link" to="/pricing">Ver planes y precios <span aria-hidden="true">→</span></Link>
        </div>
        <div className="access-watermark" aria-hidden="true">AX</div>
      </section>

      <footer className="home-footer">
        <Link to="/" className="footer-brand"><img src="/logo.jpg" alt="" className="footer-brand-logo" />{APP_NAME}<span>®</span></Link>
        <span>AI COMPUTE PLATFORM</span>
        <Link to="/pricing">Planes</Link>
      </footer>
    </div>
  );
}
