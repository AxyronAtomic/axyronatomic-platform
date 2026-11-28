import { APP_NAME } from "@axyron/shared";
import { Link } from "react-router-dom";

const signals = [
  { value: "01", title: "Identidad", text: "Una cuenta para entrar, recuperar acceso y mantener tu espacio protegido." },
  { value: "02", title: "Consumo", text: "Créditos y facturación reunidos en el mismo recorrido de producto." },
  { value: "03", title: "Operación", text: "El área de usuario y la administración permanecen separadas por permisos." },
];

const workflow = [
  { step: "01", title: "Crea tu cuenta", detail: "Correo, Google o GitHub." },
  { step: "02", title: "Entra en tu espacio", detail: "Sesión protegida y navegación centralizada." },
  { step: "03", title: "Utiliza los servicios", detail: "Inferencia, créditos y actividad." },
  { step: "04", title: "Controla el consumo", detail: "Saldo y facturación desde tu cuenta." },
];

const environments = [
  { number: "01", title: "Web pública", text: "Información del producto, capacidades y planes publicados.", meta: "ACCESO PÚBLICO" },
  { number: "02", title: "Identidad y acceso", text: "Registro, inicio de sesión y recuperación de cuenta.", meta: "PROTEGIDO" },
  { number: "03", title: "Espacio de usuario", text: "Servicios, créditos, facturación y configuración.", meta: "AUTENTICADO" },
  { number: "04", title: "Control administrativo", text: "Operaciones administrativas con acceso restringido.", meta: "ACCESO RESTRINGIDO" },
];

const faqs = [
  ["¿Qué es AXYRON ATOMIC?", "Una plataforma de software orientada al acceso a herramientas de IA y cómputo. La web pública presenta el producto y el espacio privado reúne las funciones de cuenta disponibles."],
  ["¿Cómo puedo crear una cuenta?", "Puedes registrarte con correo electrónico o utilizar Google o GitHub desde la pantalla de registro."],
  ["¿Cómo funcionan los créditos?", "Los planes publicados muestran los créditos incluidos. El saldo se acredita después de que el sistema confirme el pago."],
  ["¿Dónde consulto mis créditos y facturación?", "Después de iniciar sesión, utiliza las secciones correspondientes dentro del espacio de usuario."],
  ["¿La consola de administración es pública?", "No. Está separada y requiere una cuenta con permisos administrativos."],
  ["¿Puedo acceder desde el móvil?", "La interfaz está preparada para pantallas pequeñas, aunque algunas tareas pueden resultar más cómodas en ordenador."],
];

export function Home() {
  return (
    <div className="home-redesign">
      <section className="atomic-hero" aria-labelledby="hero-title">
        <div className="atomic-hero-copy">
          <p className="eyebrow"><span className="status-dot" /> AXYRON ATOMIC · PLATAFORMA DE IA Y CÓMPUTO</p>
          <h1 id="hero-title">Calcula.<br /><em>Crea.</em><br />Escala.</h1>
          <p className="atomic-lede">Una plataforma para acceder a herramientas de IA, gestionar consumo y mantener cada operación en su lugar.</p>
          <div className="hero-actions">
            <Link className="button button-primary" to="/auth/register">Crear cuenta <span>↗</span></Link>
            <Link className="button button-quiet" to="/pricing">Ver planes <span>→</span></Link>
          </div>
          <div className="hero-meta"><span>01 / PLATAFORMA</span><span>IDENTIDAD · ESPACIO · CONTROL</span></div>
        </div>
        <div className="atomic-hero-visual" aria-hidden="true">
          <div className="visual-noise" />
          <div className="visual-ring ring-a" /><div className="visual-ring ring-b" /><div className="visual-ring ring-c" />
          <div className="visual-core"><img src="/logo.jpg" alt="" /></div>
          <div className="visual-node node-a" /><div className="visual-node node-b" /><div className="visual-node node-c" />
          <div className="visual-label label-a">AX / 01</div><div className="visual-label label-b">CÓMPUTO</div>
        </div>
      </section>

      <div className="atomic-signalbar">
        <span>DISEÑADA PARA EL CONTROL</span><span>PREPARADA PARA ESCALAR</span><span>CREADA PARA OPERAR</span>
      </div>

      <section id="producto" className="editorial-section challenge-section">
        <div className="editorial-kicker">EL PRODUCTO</div>
        <div className="editorial-title">
          <h2>Menos piezas.<br /><span>Más continuidad.</span></h2>
          <p>La experiencia no debería obligarte a saltar entre herramientas, credenciales y paneles para saber qué ocurre con tu cuenta.</p>
        </div>
        <div className="signal-grid">
          {signals.map((item) => (
            <article className="signal-card" key={item.value}>
              <span className="signal-number">{item.value}</span>
              <div><h3>{item.title}</h3><p>{item.text}</p></div>
              <span className="signal-arrow">↗</span>
            </article>
          ))}
        </div>
      </section>

      <section className="feature-stage">
        <div className="feature-stage-copy">
          <p className="eyebrow">01 · EXPERIENCIA DEL PRODUCTO</p>
          <h2>Todo lo que importa.<br /><span>En un solo recorrido.</span></h2>
          <p>Identidad, consumo y operación se presentan como partes de un mismo producto, no como herramientas aisladas.</p>
        </div>
        <div className="feature-orbit" aria-hidden="true">
          <div className="feature-orbit-line" />
          <div className="feature-orbit-core"><img src="/logo.jpg" alt="" /></div>
          <span className="orbit-tag tag-1">IDENTIDAD</span>
          <span className="orbit-tag tag-2">FACTURACIÓN</span>
          <span className="orbit-tag tag-3">INFERENCIA</span>
        </div>
      </section>

      <section className="platform-preview" aria-labelledby="platform-preview-title">
        <div className="platform-preview-head">
          <div>
            <p className="eyebrow">02 · VISTA DEL ESPACIO DE TRABAJO</p>
            <h2 id="platform-preview-title">Una operación.<br /><span>Un solo lugar.</span></h2>
          </div>
          <p>Una representación conceptual de cómo se organiza un espacio de usuario: navegación clara, estado de cuenta y actividad en una misma superficie. Los valores mostrados son ilustrativos, no datos reales.</p>
        </div>
        <div className="platform-window">
          <div className="platform-window-bar">
            <div className="window-brand"><img src="/logo.jpg" alt="" /> AXYRON ATOMIC <span>/ WORKSPACE</span></div>
            <div className="window-status"><i /> VISTA CONCEPTUAL · DATOS ILUSTRATIVOS</div>
          </div>
          <div className="platform-window-body">
            <aside>
              <span className="window-kicker">ESPACIO</span>
              <b>Resumen</b>
              <span>Servicios</span>
              <span>Consumo</span>
              <span>Facturación</span>
              <span>Configuración</span>
            </aside>
            <div className="platform-dashboard">
              <div className="dashboard-heading">
                <div><span>VISTA GENERAL / DEMO</span><h3>Resumen de actividad</h3></div>
                <span className="dashboard-date">ENTORNO ILUSTRATIVO</span>
              </div>
              <div className="dashboard-metrics">
                <article><span>CUENTA</span><strong>Protegida</strong><small>Acceso autenticado</small></article>
                <article><span>CONSUMO</span><strong>Seguimiento</strong><small>Actividad centralizada</small></article>
                <article><span>OPERACIÓN</span><strong>Organizada</strong><small>Servicios y cuenta</small></article>
              </div>
              <div className="dashboard-chart">
                <div className="chart-top"><span>ACTIVIDAD / REPRESENTACIÓN</span><span>DEMO</span></div>
                <div className="chart-lines" aria-hidden="true">{[30,48,39,65,54,76,63,88].map((height,index)=><i key={index} style={{height:height+"%"}} />)}</div>
                <div className="chart-baseline"><span>INICIO</span><span>SEGUIMIENTO</span><span>CONTROL</span></div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="infrastructure-section" aria-labelledby="infrastructure-title">
        <div className="infrastructure-heading">
          <div>
            <p className="eyebrow">05 · ECOSISTEMA DE COMPUTACIÓN</p>
            <h2 id="infrastructure-title">De los modelos<br /><span>a la operación.</span></h2>
          </div>
          <p>Una visión unificada de las piezas que forman un flujo moderno de IA: recursos de cómputo, preparación, ejecución y observabilidad. La disponibilidad de cada función se comunica desde el producto, sin prometer capacidades que no estén publicadas.</p>
        </div>
        <div className="infrastructure-grid">
          <article className="infrastructure-card infrastructure-card-featured">
            <span className="infrastructure-index">01 / COMPUTE</span>
            <div className="infrastructure-icon">⌁</div>
            <h3>Compute</h3>
            <p>Una capa para organizar el acceso a recursos de cómputo y cargas de trabajo.</p>
            <span className="infrastructure-tag">RECURSOS</span>
          </article>
          <article className="infrastructure-card">
            <span className="infrastructure-index">02 / TRAINING</span>
            <div className="infrastructure-icon">◈</div>
            <h3>Training</h3>
            <p>El ciclo de preparación y entrenamiento como parte del flujo de trabajo de IA.</p>
            <span className="infrastructure-tag">PROCESAMIENTO</span>
          </article>
          <article className="infrastructure-card">
            <span className="infrastructure-index">03 / MODELS</span>
            <div className="infrastructure-icon">◎</div>
            <h3>Modelos</h3>
            <p>Organización de modelos y puntos de acceso dentro del ecosistema.</p>
            <span className="infrastructure-tag">CATÁLOGO</span>
          </article>
          <article className="infrastructure-card">
            <span className="infrastructure-index">04 / DATA</span>
            <div className="infrastructure-icon">▤</div>
            <h3>Datasets</h3>
            <p>Una superficie clara para estructurar y localizar conjuntos de datos.</p>
            <span className="infrastructure-tag">DATOS</span>
          </article>
          <article className="infrastructure-card">
            <span className="infrastructure-index">05 / CHECKPOINTS</span>
            <div className="infrastructure-icon">⟲</div>
            <h3>Checkpoints</h3>
            <p>Referencias de estado para dar continuidad y trazabilidad a los procesos.</p>
            <span className="infrastructure-tag">ESTADO</span>
          </article>
          <article className="infrastructure-card">
            <span className="infrastructure-index">06 / MONITORING</span>
            <div className="infrastructure-icon">⌗</div>
            <h3>Monitoring</h3>
            <p>Visibilidad operativa para entender actividad, consumo y evolución.</p>
            <span className="infrastructure-tag">OBSERVABILIDAD</span>
          </article>
        </div>
        <div className="infrastructure-footnote"><span>AXYRON ATOMIC / PLATFORM LAYERS</span><span>CAPACIDADES SEGÚN DISPONIBILIDAD PUBLICADA</span></div>
      </section>

      <section id="como-funciona" className="workflow-redesign">
        <div className="editorial-kicker">02 · CÓMO FUNCIONA</div>
        <div className="workflow-intro">
          <h2>De acceso a<br /><span>control.</span></h2>
          <p>Un recorrido corto y reconocible para empezar, utilizar los servicios y mantener el seguimiento del consumo.</p>
        </div>
        <div className="workflow-rail">
          {workflow.map((item) => (
            <article key={item.step} className="workflow-node">
              <span>{item.step}</span>
              <div className="workflow-node-line" />
              <h3>{item.title}</h3>
              <p>{item.detail}</p>
            </article>
          ))}
        </div>
      </section>

      <section id="arquitectura" className="architecture-redesign">
        <div className="architecture-heading">
          <div><p className="eyebrow">03 · ARQUITECTURA DEL SISTEMA</p><h2>Cuatro áreas.<br /><span>Una plataforma.</span></h2></div>
          <p>La separación de entornos evita mezclar funciones públicas, identidad, usuario y administración.</p>
        </div>
        <div className="architecture-list">
          {environments.map((item) => (
            <article key={item.number} className="architecture-row">
              <span className="architecture-number">{item.number}</span>
              <h3>{item.title}</h3>
              <p>{item.text}</p>
              <span className="architecture-meta">{item.meta}</span>
              <span className="architecture-arrow">↗</span>
            </article>
          ))}
        </div>
      </section>

      <section className="trust-section">
        <div className="trust-copy">
          <p className="eyebrow">TRANSPARENCIA POR DEFECTO</p>
          <h2>Información real.<br /><span>Sin humo.</span></h2>
          <p>Los precios se obtienen de los planes publicados. El acceso administrativo permanece restringido. Las funciones que todavía no estén publicadas no se presentan como disponibles.</p>
          <Link className="text-link" to="/pricing">Consultar planes y precios →</Link>
        </div>
        <div className="trust-stats">
          <div><strong>01</strong><span>Cuenta protegida</span></div>
          <div><strong>02</strong><span>Consumo trazable</span></div>
          <div><strong>03</strong><span>Roles separados</span></div>
        </div>
      </section>

      <section id="preguntas" className="faq-redesign">
        <div className="editorial-kicker">04 · PREGUNTAS / SOPORTE</div>
        <div className="faq-heading"><h2>Preguntas<br /><span>frecuentes.</span></h2><p>Respuestas directas sobre cuenta, acceso, créditos y operación.</p></div>
        <div className="faq-redesign-list">
          {faqs.map(([q, a], i) => (
            <details key={q}>
              <summary><span>0{i + 1}</span><b>{q}</b><i>+</i></summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="final-cta">
        <div className="final-cta-glow" aria-hidden="true" />
        <div>
          <p className="eyebrow">EMPIEZA AHORA</p>
          <h2>Tu próximo paso<br /><span>empieza aquí.</span></h2>
          <p>Empieza con una cuenta o revisa primero los planes publicados.</p>
        </div>
        <div className="final-cta-actions">
          <Link className="button button-primary" to="/auth/register">Crear cuenta ↗</Link>
          <Link className="text-link" to="/auth/login">Ya tengo una cuenta →</Link>
        </div>
      </section>

      <footer className="redesign-footer"><div className="footer-links"><a href="#producto">Producto</a><a href="#como-funciona">Cómo funciona</a><a href="#arquitectura">Arquitectura</a><Link to="/pricing">Planes</Link></div>
        <Link to="/" className="footer-brand"><img src="/logo.jpg" alt="" />{APP_NAME}<span>®</span></Link>
        <span>PLATAFORMA DE IA Y CÓMPUTO</span>
        <Link to="/pricing">Planes</Link>
      </footer>
    </div>
  );
}
