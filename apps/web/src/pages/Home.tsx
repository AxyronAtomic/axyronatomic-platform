import { APP_NAME } from "@axyron/shared";
import { Link } from "react-router-dom";

const capabilities = [
  {
    number: "01",
    title: "Acceso controlado",
    description: "Registro e inicio de sesión para mantener las áreas privadas detrás de una cuenta.",
    tag: "IDENTIDAD",
  },
  {
    number: "02",
    title: "Créditos y consumo",
    description: "Consulta tu saldo y revisa el sistema de créditos antes de utilizar los servicios.",
    tag: "USO",
  },
  {
    number: "03",
    title: "Cuenta y facturación",
    description: "Gestiona la información de tu cuenta y consulta las opciones de planes disponibles.",
    tag: "GESTIÓN",
  },
];

export function Home() {
  return (
    <div className="home-page">
      <section className="hero hero-premium" aria-labelledby="hero-title">
        <div className="hero-copy">
          <p className="eyebrow"><span className="status-dot" /> PLATAFORMA PRIVADA · AXYRON ATOMIC 2</p>
          <h1 id="hero-title">La inteligencia<br /><span>empieza aquí.</span></h1>
          <p className="hero-lede">
            Un espacio privado para acceder a las herramientas de AXYRON ATOMIC,
            gestionar tu cuenta y mantener el control de tu consumo.
          </p>
          <div className="hero-actions">
            <Link className="button button-primary" to="/register">Crear cuenta <span aria-hidden="true">↗</span></Link>
            <Link className="button button-quiet" to="/pricing">Explorar planes <span aria-hidden="true">→</span></Link>
          </div>
          <div className="hero-footnote"><span className="footnote-line" /> Acceso mediante cuenta · Créditos visibles · Gestión centralizada</div>
        </div>
        <div className="hero-art" aria-label="Gráfico abstracto de órbitas y núcleo de energía" role="img">
          <div className="art-grid" />
          <div className="orbit orbit-one" />
          <div className="orbit orbit-two" />
          <div className="orbit orbit-three" />
          <div className="core-halo" />
          <div className="core"><img src="/logo.jpg" alt="Logo Axyron Atomic" className="core-logo" /></div>
          <span className="orbit-point point-one" />
          <span className="orbit-point point-two" />
          <span className="orbit-point point-three" />
          <div className="art-caption"><span>AX / 02</span><span>SYSTEM ONLINE</span></div>
        </div>
        <div className="hero-index"><span>01</span><span className="index-rule" /><span>PLATFORM</span></div>
      </section>

      <section className="intro-strip" aria-label="Principios de la plataforma">
        <p>DISEÑADO PARA UN ACCESO CLARO.</p>
        <p>CONSTRUIDO PARA CRECER.</p>
        <p>CONTROL EN TUS MANOS.</p>
      </section>

      <section className="capabilities-section" aria-labelledby="capabilities-title">
        <div className="section-heading">
          <div>
            <p className="eyebrow">EL ENTORNO AXYRON</p>
            <h2 id="capabilities-title">Todo bajo<br /><span>un mismo control.</span></h2>
          </div>
          <p className="section-description">
            Las herramientas de cuenta y gestión están organizadas para que sepas
            dónde entrar y qué puedes administrar.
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

      <section className="access-panel">
        <div>
          <p className="eyebrow">TU SIGUIENTE PASO</p>
          <h2>Entra en tu<br /><span>espacio de trabajo.</span></h2>
          <p>Accede a tu cuenta o revisa los planes antes de comenzar.</p>
        </div>
        <div className="access-actions">
          <Link className="button button-primary" to="/login">Iniciar sesión <span aria-hidden="true">↗</span></Link>
          <Link className="text-link" to="/pricing">Ver planes y precios <span aria-hidden="true">→</span></Link>
        </div>
        <div className="access-watermark" aria-hidden="true">AX</div>
      </section>

      <footer className="home-footer">
        <Link to="/" className="footer-brand"><img src="/logo.jpg" alt="" className="footer-brand-logo" />{APP_NAME}<span>®</span></Link>
        <span>PLATAFORMA OFICIAL</span>
        <Link to="/pricing">Planes</Link>
      </footer>
    </div>
  );
}
