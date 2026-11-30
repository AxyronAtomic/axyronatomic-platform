import { useEffect, useState } from "react";
import { APP_NAME } from "@axyron/shared";
import { Link } from "react-router-dom";
import { api } from "../lib/api";

const features = [
  { icon: "▦", title: "IA Avanzada", text: "Modelos y herramientas de IA para tus proyectos." },
  { icon: "ϟ", title: "Alto Rendimiento", text: "Una experiencia fluida para trabajar con tus proyectos." },
  { icon: "▥", title: "Escalable", text: "Adapta tu espacio a medida que evolucionan tus necesidades." },
  { icon: "♙", title: "Seguro", text: "Tu información y tu cuenta, protegidas." },
  { icon: "⬡", title: "Flexible", text: "Una experiencia flexible para diferentes proyectos." },
];

const steps = [
  { n: "1", icon: "♟", title: "Crea tu cuenta", text: "Regístrate en segundos" },
  { n: "2", icon: "⬡", title: "Explora y configura", text: "Descubre las herramientas disponibles" },
  { n: "3", icon: "🚀", title: "Escala tus proyectos", text: "Lleva tus ideas al siguiente nivel" },
];

const faqs = [
  ["¿Qué es AXYRON ATOMIC?", "Una plataforma para acceder a herramientas de IA y cómputo desde una experiencia unificada."],
  ["¿Cómo puedo crear una cuenta?", "Puedes registrarte con correo electrónico o utilizar Google o GitHub desde la pantalla de registro."],
  ["¿Cómo funcionan los créditos?", "Los créditos y condiciones aplicables se muestran en los planes publicados y en tu cuenta."],
  ["¿Dónde consulto mis créditos y facturación?", "Después de iniciar sesión, encontrarás la información disponible de tu cuenta y facturación en tu espacio personal."],
  ["¿Puedo acceder desde el móvil?", "Sí. La experiencia se adapta a pantallas pequeñas y dispositivos móviles."],
];

export function Home() {
  const [modelCount, setModelCount] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    const refreshModelCount = async () => {
      const result = await api<{ count?: number; models?: unknown[] }>("/api/public/models");
      const count = Number(result.count ?? (Array.isArray(result.models) ? result.models.length : NaN));
      if (active && result.ok && Number.isSafeInteger(count) && count >= 0) {
        setModelCount(count);
      }
    };
    void refreshModelCount();
    const interval = window.setInterval(() => { void refreshModelCount(); }, 60_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  return (
    <div className="home-redesign ref-home">
      <section className="ref-hero" aria-labelledby="ref-hero-title">
        <div className="ref-space-glow" aria-hidden="true" />
        <div className="ref-hero-copy">
          <p className="ref-pill">🚀 Plataforma de IA de próxima generación</p>
          <h1 id="ref-hero-title">Compute.<br /><span>Create. Scale.</span></h1>
          <p className="ref-lede">Una plataforma para acceder a herramientas de IA, gestionar tus proyectos y llevar tus ideas más lejos.</p>
          <div className="ref-actions">
            <Link className="ref-button ref-primary" to="/auth/register">Comenzar gratis <b>→</b></Link>
            <Link className="ref-button ref-secondary" to="/pricing"><b>▷</b> Ver planes</Link>
          </div>
          <div className="ref-proof">
            <div><b>ϟ</b><span><strong>Ágil</strong><small>Experiencia fluida</small></span></div>
            <div><b>⬡</b><span><strong>Protegido</strong><small>Cuenta segura</small></span></div>
            <div><b>◎</b><span><strong>Flexible</strong><small>Crece a tu ritmo</small></span></div>
          </div>
        </div>
        <div className="ref-chip-scene" aria-label="Procesador futurista AXYRON ATOMIC rodeado de órbitas luminosas">
          <img className="ref-chip-art" src="/atomic-chip.svg" alt="Procesador AXYRON ATOMIC con iluminación azul y violeta y anillos orbitales" />
        </div>
      </section>

      <section id="capacidades" className="ref-features" aria-label="Ventajas de la plataforma">
        {features.map((item) => <article className="ref-feature" key={item.title}>
          <span className="ref-feature-icon">{item.icon}</span><h2>{item.title}</h2><p>{item.text}</p>
        </article>)}
      </section>

      <section id="flujo" className="ref-workflow">
        <div className="ref-workflow-intro"><p className="ref-kicker">TU FLUJO DE TRABAJO</p><h2>En solo 3 pasos<br />empieza a crear</h2><p>Desde el registro hasta tus proyectos, sin complicaciones.</p><Link className="ref-outline-link" to="/auth/register">Ver cómo funciona →</Link></div>
        <div className="ref-steps">{steps.map((step, i) => <article className="ref-step" key={step.n}>
          <span className="ref-step-number">{step.n}</span><span className="ref-step-icon">{step.icon}</span><h3>{step.title}</h3><p>{step.text}</p>{i < 2 && <span className="ref-step-arrow">→</span>}
        </article>)}</div>
      </section>

      <section className="ref-infrastructure">
        <div className="ref-infra-copy"><p className="ref-kicker">INFRAESTRUCTURA PARA IA</p><h2>Potencia<br />sin límites</h2><p>Una base tecnológica diseñada para acompañar tus proyectos de IA y crecer con tus necesidades.</p>
          <ul><li>Experiencia unificada</li><li>Herramientas en evolución</li><li>Diseño adaptable</li><li>Información transparente</li></ul>
          <Link className="ref-outline-link" to="/pricing">Conocer más →</Link>
        </div>
        <div className="ref-server-scene"><img className="ref-server-art" src="/server-stack.svg" alt="Tres módulos de servidores apilados con circuitos e iluminación azul y violeta" /></div>
        <div className="ref-trust-card"><h3>Confianza y transparencia</h3><p>Información clara sobre la experiencia y los servicios disponibles.</p><div className="ref-trust-stats"><div><b>◎</b><strong>Claridad</strong><small>Información directa</small></div><div><b>ϟ</b><strong>Agilidad</strong><small>Flujo sencillo</small></div><div><b>⬡</b><strong>Protección</strong><small>Cuenta segura</small></div></div></div>
      </section>

      <section className="ref-model-count" aria-label="Cantidad de modelos disponibles">
        <div className="ref-model-count-copy">
          <p className="ref-kicker">CATÁLOGO DE IA</p>
          <h2>Modelos disponibles</h2>
          <p>Consulta cuántos modelos están activos en nuestro catálogo.</p>
        </div>
        <div className="ref-model-count-value" aria-live="polite" aria-atomic="true">
          <strong>{modelCount === null ? "—" : modelCount.toLocaleString("es-ES")}</strong>
          <span>{modelCount === null ? "Consultando catálogo" : modelCount === 1 ? "modelo activo" : "modelos activos"}</span>
          <small><i /> Actualización automática</small>
        </div>
      </section>

      <HomeExpansion />

      <section id="preguntas" className="ref-faq">
        <div className="ref-faq-heading"><p className="ref-kicker">PREGUNTAS FRECUENTES</p><h2>Resuelve tus dudas</h2><p>Encuentra respuestas sobre AXYRON ATOMIC.</p></div>
        <div className="ref-faq-list">{faqs.map(([q,a]) => <details key={q}><summary>{q}<b>＋</b></summary><p>{a}</p></details>)}</div>
      </section>

      <section className="ref-cta"><div className="ref-cta-mark"><img src="/logo.jpg" alt="" /></div><div><h2>¿Listo para llevar tus ideas al siguiente nivel?</h2><p>Únete hoy a AXYRON ATOMIC.</p></div><Link className="ref-button ref-primary" to="/auth/register">Crear cuenta gratis →</Link></section>

      <footer className="ref-footer"><Link to="/" className="ref-footer-brand"><img src="/logo.jpg" alt="" />{APP_NAME}</Link><div><Link to="/pricing">Planes</Link><Link to="/docs">Documentación</Link><Link to="/support">Soporte</Link></div><small>© {new Date().getFullYear()} AXYRON ATOMIC. Todos los derechos reservados.</small></footer>
    </div>
  );
}


function HomeExpansion() {
  const [plans, setPlans] = useState<any[]>([]);
  const [plansReady, setPlansReady] = useState(false);

  useEffect(() => {
    let active = true;
    api("/api/billing/public-plans")
      .then((result) => {
        if (!active) return;
        setPlans(Array.isArray(result?.plans) ? result.plans.filter((plan: any) => plan?.active !== false) : []);
        setPlansReady(Boolean(result?.ok));
      })
      .catch(() => {
        if (active) setPlansReady(false);
      });
    return () => { active = false; };
  }, []);

  const fallbackPlans = [
    ["Starter", "$19/mes", "$190/año"],
    ["Professional", "$49/mes", "$490/año"],
    ["Advanced", "$99/mes", "$990/año"],
    ["Business", "$299/mes", "$2,990/año"],
    ["Business Plus", "$699/mes", "$6,990/año"],
    ["Enterprise", "Personalizado", "Personalizado"],
  ];

  return (
    <section className="home-expansion" aria-label="Información ampliada de AXYRON ATOMIC">
      <div className="home-expansion-intro">
        <div>
          <p className="ref-kicker">TODO EN UN SOLO LUGAR</p>
          <h2>Más información antes de empezar</h2>
          <p>Conoce qué puedes hacer con AXYRON ATOMIC, cómo se conectan sus servicios y dónde continuar después de crear tu cuenta.</p>
        </div>
      </div>

      <div className="home-expansion-grid">
        <article className="home-info-card home-core-card">
          <span>PRODUCTO / CIBERSEGURIDAD</span>
          <h3>AXYRON-CYBER-CORE</h3>
          <p>El producto de ciberseguridad de AXYRON ATOMIC. Está diseñado para ejecutarse localmente en tu equipo; la plataforma conecta tu identidad y la gestión de licencias. No es un servicio de GPU cloud por uso.</p>
          <Link to="/auth/register">Crear cuenta para conectar Core →</Link>
        </article>
        <article className="home-info-card">
          <span>01 / IA E INFERENCIA</span>
          <h3>Elige cómo trabajar con IA</h3>
          <p>Accede al chat, selecciona modelos disponibles y ejecuta solicitudes de inferencia desde tu espacio autenticado.</p>
          <Link to="/app/chat">Abrir espacio de IA →</Link>
        </article>
        <article className="home-info-card">
          <span>02 / CRÉDITOS</span>
          <h3>Controla tu consumo</h3>
          <p>Consulta tu saldo, revisa el consumo y gestiona la compra de créditos desde tu cuenta.</p>
          <Link to="/app/credits">Ver créditos →</Link>
        </article>
        <article className="home-info-card">
          <span>03 / FACTURACIÓN</span>
          <h3>Planes y pagos</h3>
          <p>Consulta planes publicados, suscripciones, facturas y opciones de compra disponibles para tu cuenta.</p>
          <Link to="/app/billing">Ver facturación →</Link>
        </article>
        <article className="home-info-card">
          <span>04 / DESARROLLADORES</span>
          <h3>Construye con la plataforma</h3>
          <p>Consulta la documentación y las interfaces disponibles para integrar AXYRON ATOMIC en tus propios proyectos.</p>
          <Link to="/docs">Ver documentación →</Link>
        </article>
        <article className="home-info-card">
          <span>05 / SOPORTE</span>
          <h3>Ayuda cuando la necesites</h3>
          <p>Desde tu cuenta puedes abrir solicitudes, consultar su estado y continuar la conversación con soporte.</p>
          <Link to="/app/support">Abrir soporte →</Link>
        </article>
        <article className="home-info-card">
          <span>06 / CUENTA</span>
          <h3>Gestiona tu espacio</h3>
          <p>Después de registrarte podrás acceder a tu cuenta, sesiones y las funciones privadas habilitadas para tu usuario.</p>
          <Link to="/app/account">Gestionar cuenta →</Link>
        </article>
      </div>

      <div className="home-plans-preview">
        <div className="home-plans-heading">
          <div>
            <p className="ref-kicker">PLANES</p>
            <h2>Elige el nivel que necesitas</h2>
            <p>{plansReady && plans.length ? "Planes publicados actualmente en el catálogo comercial." : "Referencia de los niveles comerciales definidos para AXYRON ATOMIC."}</p>
          </div>
          <Link className="ref-outline-link" to="/pricing">Comparar planes →</Link>
        </div>
        <div className="home-plan-row">
          {(plans.length ? plans.slice(0, 6).map((plan: any) => [
            String(plan.name || plan.title || "Plan"),
            plan.interval && String(plan.interval).toLowerCase() === "year"
              ? "Anual"
              : Number.isFinite(Number(plan.priceCents ?? plan.price_cents))
                ? new Intl.NumberFormat("es-US", { style: "currency", currency: String(plan.currency || "USD"), maximumFractionDigits: 0 }).format(Number(plan.priceCents ?? plan.price_cents) / 100) + "/mes"
                : "Consultar",
            Number(plan.includedCredits ?? plan.included_credits ?? 0) > 0
              ? Number(plan.includedCredits ?? plan.included_credits).toLocaleString("es-US") + " créditos incluidos"
              : "Condiciones en el plan",
          ]) : fallbackPlans).map(([name, monthly, yearly]) => (
            <article className="home-plan-card" key={name}>
              <span>{name}</span>
              <strong>{monthly}</strong>
              <small>{yearly}</small>
            </article>
          ))}
        </div>
      </div>

      <div className="home-detail-band">
        <article>
          <span>FLUJO REAL</span>
          <h3>De la cuenta al resultado</h3>
          <p>Registro → selección de modelo → solicitud de inferencia → procesamiento → resultado → consumo de créditos.</p>
        </article>
        <article>
          <span>TRANSPARENCIA</span>
          <h3>Información antes de usar</h3>
          <p>La Home muestra el catálogo público y el acceso a planes; los datos privados de saldo, facturación y operaciones se consultan dentro de tu cuenta.</p>
        </article>
        <article>
          <span>SEGUIMIENTO</span>
          <h3>Soporte y operaciones</h3>
          <p>Si necesitas ayuda, puedes abrir una solicitud y seguir sus respuestas desde el área de soporte autenticada.</p>
        </article>
      </div>
    </section>
  );
}
