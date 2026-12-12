import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";

type PublicModel = {
  id: string;
  name: string;
  contextLength?: number | null;
  pricing?: {
    inputPerMillion?: number | null;
    outputPerMillion?: number | null;
    currency?: string | null;
  } | null;
};

type Plan = {
  id?: string;
  name?: string;
  interval?: string;
  currency?: string;
  finalPriceCents?: number;
  priceCents?: number;
  normalPriceCents?: number;
  includedCredits?: number;
  active?: boolean;
  purchasable?: boolean;
  published?: boolean;
  offer?: { label?: string } | null;
};

const CAPABILITIES = [
  {
    index: "01 / INFERENCIA",
    title: "Catálogo de modelos, sin sorpresas",
    text: "Selecciona un modelo habilitado, envía la solicitud y consulta el consumo resultante. Los límites y precios publicados son los que se aplican en tu cuenta.",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3v4M12 17v4M3 12h4M17 12h4" />
        <rect x="6.5" y="6.5" width="11" height="11" rx="2.5" />
        <circle cx="12" cy="12" r="2.4" />
      </svg>
    ),
  },
  {
    index: "02 / COMPUTE",
    title: "Ejecuciones aisladas y trazables",
    text: "Envía trabajos de cómputo, sigue su estado y revisa los artefactos generados. Cada ejecución conserva su ciclo de vida y su registro operativo.",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 2.6 20.2 7v10L12 21.4 3.8 17V7z" />
        <path d="M12 12 20.2 7M12 12 3.8 7M12 12v9.4" />
      </svg>
    ),
  },
  {
    index: "03 / OPERACIÓN",
    title: "Identidad, créditos y facturas",
    text: "Sesiones, permisos, saldo de créditos, movimientos y facturas en un mismo entorno. Sin hojas de cálculo ni conciliaciones manuales.",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 2.5 4.5 5.6v6c0 4.8 3.2 8.8 7.5 10 4.3-1.2 7.5-5.2 7.5-10v-6z" />
        <path d="m8.8 11.8 2.2 2.2 4.2-4.4" />
      </svg>
    ),
  },
];

const SURFACES = [
  { index: "01", title: "Inferencia", text: "Conversaciones, modelos y consumo por solicitud.", to: "/app/chat" },
  { index: "02", title: "Compute", text: "Trabajos de cómputo con cuotas y estado en tiempo real.", to: "/app/compute" },
  { index: "03", title: "Créditos y facturación", text: "Saldo, movimientos, planes y facturas emitidas.", to: "/app/billing" },
  { index: "04", title: "AXYRON-CYBER-CORE", text: "Producto de ciberseguridad local con licencia gestionada.", to: "/docs#core" },
];

const FAQS: Array<[string, string]> = [
  ["¿Qué incluye AXYRON ATOMIC?", "Una cuenta única para trabajar con modelos de IA, ejecutar trabajos de cómputo y gestionar créditos, suscripciones, facturas y soporte desde la misma plataforma."],
  ["¿Necesito configurar algo para empezar?", "No. Crea tu cuenta, verifica el correo y accede al espacio privado. Los modelos disponibles y los límites aplicables se muestran dentro de la plataforma."],
  ["¿Cómo se calcula el consumo?", "El consumo depende del modelo, de los tokens de entrada y salida y de las tarifas publicadas. Cada movimiento queda registrado en tu cuenta y puedes consultar el detalle en créditos."],
  ["¿Qué es AXYRON-CYBER-CORE?", "Un producto de ciberseguridad independiente que se ejecuta en tu propio equipo. AXYRON ATOMIC gestiona la identidad, la suscripción y las licencias; no es un servicio de GPU por uso."],
  ["¿Puedo usar la plataforma desde el móvil?", "Sí. La interfaz se adapta a pantallas pequeñas y la sesión está protegida con los mismos controles de acceso que en escritorio."],
  ["¿Dónde consulto el estado del servicio?", "En el enlace de estado del sistema, disponible en el pie de página. La información de disponibilidad se consulta en tiempo real."],
];

function formatMoney(cents: unknown, currency: unknown): string {
  const value = Number(cents);
  const code = String(currency || "USD").toUpperCase();
  if (!Number.isFinite(value) || value < 0 || !/^[A-Z]{3}$/.test(code)) return "Consultar";
  try {
    return new Intl.NumberFormat("es-US", { style: "currency", currency: code, maximumFractionDigits: 0 }).format(value / 100);
  } catch {
    return "Consultar";
  }
}

function formatContext(value: unknown): string {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) return "—";
  if (n >= 1000) return `${(n / 1000).toLocaleString("es-US", { maximumFractionDigits: 1 })}K`;
  return String(n);
}

function formatRate(value: unknown): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return `$${n.toLocaleString("es-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function Home() {
  const [models, setModels] = useState<PublicModel[] | null>(null);
  const [modelsError, setModelsError] = useState(false);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [serviceOk, setServiceOk] = useState<boolean | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    const load = async () => {
      const result = await api<{ count?: number; models?: PublicModel[] }>("/api/public/models");
      if (!active) return;
      if (result.ok && Array.isArray(result.models)) {
        setModels(result.models);
        setModelsError(false);
      } else {
        setModels([]);
        setModelsError(true);
      }
    };
    void load();
    const timer = window.setInterval(load, 60_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [attempt]);

  useEffect(() => {
    let active = true;
    api("/api/billing/public-catalog")
      .then((result) => {
        if (!active) return;
        setPlans(Array.isArray(result?.plans) ? result.plans.filter((plan: Plan) => plan?.published !== false) : []);
      })
      .catch(() => { if (active) setPlans([]); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        const result = await api("/api/health");
        if (active) setServiceOk(Boolean(result.ok));
      } catch {
        if (active) setServiceOk(false);
      }
    };
    void check();
    const timer = window.setInterval(check, 60_000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  const retryModels = useCallback(() => setAttempt((value) => value + 1), []);

  const planPreview = useMemo(() => {
    const byName = new Map<string, Plan>();
    for (const plan of plans) {
      if (!plan?.name) continue;
      const key = plan.name.trim();
      const current = byName.get(key);
      const currentIsMonth = String(current?.interval || "").toLowerCase() === "month";
      const isMonth = String(plan.interval || "").toLowerCase() === "month";
      if (!current || (isMonth && !currentIsMonth)) byName.set(key, plan);
    }
    return Array.from(byName.values()).slice(0, 3);
  }, [plans]);

  const catalog = (models ?? []).slice(0, 6);

  return (
    <>
      <section className="ax-hero" aria-labelledby="hero-title">
        <div className="ax-wrap ax-hero-inner">
          <div className="ax-hero-copy">
            <p className="ax-hero-pill"><i /> Plataforma de IA en producción</p>
            <h1 className="ax-h1" id="hero-title">Infraestructura de IA para operaciones que <span>no pueden fallar.</span></h1>
            <p className="ax-lede">Inferencia con modelos publicados, trabajos de cómputo aislados y control real de créditos y facturación. Una cuenta, un entorno y un registro de cada operación.</p>
            <div className="ax-hero-actions">
              <Link to="/auth/register" className="ax-btn ax-btn--primary">Crear cuenta gratis <span className="ax-arrow">→</span></Link>
              <Link to="/pricing" className="ax-btn ax-btn--ghost">Ver planes y precios</Link>
            </div>
            <ul className="ax-hero-facts">
              <li>Identidad y sesiones protegidas</li>
              <li>Créditos con ledger auditable</li>
              <li>Compute con trabajos y artefactos</li>
            </ul>
          </div>

          <aside className="ax-console" aria-label="Estado de la plataforma">
            <div className="ax-console-head">
              <div className="ax-console-title"><span className="ax-console-mark">◈</span><b>CONTROL PLANE</b></div>
              <span className={serviceOk === false ? "ax-live ax-live--down" : "ax-live"}><i />{serviceOk === null ? "COMPROBANDO" : serviceOk ? "OPERATIVO" : "DEGRADADO"}</span>
            </div>
            <div className="ax-console-metrics">
              <div className="ax-metric">
                <small>Modelos activos</small>
                <strong>{models === null ? "—" : models.length.toLocaleString("es-ES")}</strong>
                <span>{modelsError ? "Catálogo no disponible" : "Catálogo público"}</span>
              </div>
              <div className="ax-metric">
                <small>Planes publicados</small>
                <strong>{plans.length ? plans.length.toLocaleString("es-ES") : "—"}</strong>
                <span>Precios vigentes</span>
              </div>
            </div>
            <div className="ax-console-rows">
              <div className="ax-console-row"><span><i className="ax-dot ax-dot--ok" /> Identidad</span><em>OAUTH 2.0</em></div>
              <div className="ax-console-row"><span><i className="ax-dot ax-dot--ok" /> Inferencia</span><em>CATÁLOGO</em></div>
              <div className="ax-console-row"><span><i className="ax-dot" /> Compute</span><em>WORKERS</em></div>
              <div className="ax-console-row"><span><i className="ax-dot" /> Facturación</span><em>CRÉDITOS</em></div>
            </div>
          </aside>
        </div>
      </section>

      <section className="ax-section" id="producto" aria-label="Capacidades">
        <div className="ax-wrap">
          <div className="ax-section-head">
            <div>
              <p className="ax-eyebrow">Qué resuelve</p>
              <h2 className="ax-h2">Menos integraciones sueltas.<br />Más control operativo.</h2>
              <p className="ax-lede">La plataforma reúne las piezas que normalmente se reparten entre cinco proveedores: acceso a modelos, ejecución, identidad, consumo y facturación.</p>
            </div>
            <Link to="/docs" className="ax-btn ax-btn--quiet">Leer documentación <span className="ax-arrow">→</span></Link>
          </div>
          <div className="ax-grid-3">
            {CAPABILITIES.map((item) => (
              <article className="ax-cap" key={item.title}>
                {item.icon}
                <h3 className="ax-h3">{item.title}</h3>
                <p>{item.text}</p>
                <span className="ax-cap-index">{item.index}</span>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="ax-section" aria-labelledby="platform-title">
        <div className="ax-wrap ax-split">
          <div>
            <p className="ax-eyebrow">La plataforma</p>
            <h2 className="ax-h2" id="platform-title">Todo lo que ocurre después del login.</h2>
            <p className="ax-lede">Cada superficie tiene un propósito concreto y comparte la misma identidad, el mismo saldo y el mismo historial. Lo que ves en el panel es lo que se ejecuta en el backend.</p>
            <div className="ax-hero-actions">
              <Link to="/auth/register" className="ax-btn ax-btn--primary">Abrir mi cuenta <span className="ax-arrow">→</span></Link>
              <Link to="/docs" className="ax-btn ax-btn--ghost">Ver la guía</Link>
            </div>
          </div>
          <div className="ax-surface-list">
            {SURFACES.map((surface) => (
              <Link to={surface.to} className="ax-surface" key={surface.title}>
                <span className="ax-surface-index">{surface.index}</span>
                <span><h3>{surface.title}</h3><p>{surface.text}</p></span>
                <span className="ax-surface-well" aria-hidden="true">→</span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="ax-section" id="modelos" aria-labelledby="catalog-title">
        <div className="ax-wrap">
          <div className="ax-section-head">
            <div>
              <p className="ax-eyebrow">Catálogo público</p>
              <h2 className="ax-h2" id="catalog-title">Modelos disponibles ahora.</h2>
              <p className="ax-lede">Metadatos y tarifas de referencia publicadas directamente por la plataforma. El acceso a la ejecución requiere una sesión autenticada.</p>
            </div>
            <span className="ax-mono ax-muted" aria-live="polite">{models === null ? "CONSULTANDO…" : `${models.length} MODELOS`}</span>
          </div>

          {modelsError ? (
            <div className="ax-table-state" role="status">
              <span>El catálogo no está disponible en este momento. La plataforma sigue operativa.</span>
              <button type="button" className="ax-btn ax-btn--ghost" onClick={retryModels}>Reintentar</button>
            </div>
          ) : (
            <div className="ax-table-wrap">
              <table className="ax-table">
                <thead>
                  <tr><th scope="col">Modelo</th><th scope="col">Contexto</th><th scope="col">Entrada / 1M</th><th scope="col">Salida / 1M</th></tr>
                </thead>
                <tbody>
                  {catalog.length ? catalog.map((model) => (
                    <tr key={model.id}>
                      <td>{model.name || model.id}</td>
                      <td>{formatContext(model.contextLength)} tokens</td>
                      <td className="ax-num">{model.pricing ? formatRate(model.pricing.inputPerMillion) : "—"}</td>
                      <td className="ax-num">{model.pricing ? formatRate(model.pricing.outputPerMillion) : "—"}</td>
                    </tr>
                  )) : (
                    <tr><td colSpan={4} className="ax-empty">{models === null ? "Cargando catálogo…" : "Todavía no hay modelos publicados."}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <section className="ax-section" id="planes" aria-labelledby="plans-title">
        <div className="ax-wrap">
          <div className="ax-section-head">
            <div>
              <p className="ax-eyebrow">Planes</p>
              <h2 className="ax-h2" id="plans-title">Elige el nivel que necesitas.</h2>
              <p className="ax-lede">Suscripciones mensuales y anuales con créditos incluidos cuando el plan lo indica. La contratación se realiza desde tu cuenta y queda reflejada en la facturación.</p>
            </div>
            <Link to="/pricing" className="ax-btn ax-btn--ghost">Comparar planes <span className="ax-arrow">→</span></Link>
          </div>
          {planPreview.length ? (
            <div className="ax-plans">
              {planPreview.map((plan, index) => {
                const price = plan.finalPriceCents ?? plan.priceCents ?? 0;
                const normal = plan.normalPriceCents ?? price;
                const hasOffer = normal > price;
                return (
                  <article className={index === 1 ? "ax-plan ax-plan--featured" : "ax-plan"} key={plan.id || plan.name}>
                    {index === 1 && <span className="ax-plan-badge">Más elegido</span>}
                    <h3>{plan.name}</h3>
                    <div className="ax-plan-price">
                      <strong>{formatMoney(price, plan.currency)}</strong>
                      <small>/mes</small>
                    </div>
                    <ul>
                      <li>{Number(plan.includedCredits || 0) > 0 ? `${Number(plan.includedCredits).toLocaleString("es-US")} créditos incluidos` : "Créditos según consumo"}</li>
                      <li>Acceso web y móvil</li>
                      <li>Soporte desde la cuenta</li>
                    </ul>
                    {hasOffer && plan.offer?.label ? <p className="ax-plan-note">{plan.offer.label} · antes {formatMoney(normal, plan.currency)}</p> : null}
                    <Link to="/pricing" className="ax-btn ax-btn--ghost">Ver condiciones</Link>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="ax-state">
              <h2>Catálogo comercial en preparación</h2>
              <p>Los planes publicados aparecerán aquí automáticamente. Puedes crear tu cuenta y consultar las condiciones dentro de la plataforma.</p>
              <div className="ax-state-actions">
                <Link to="/pricing" className="ax-btn ax-btn--ghost">Abrir precios</Link>
                <Link to="/auth/register" className="ax-btn ax-btn--primary">Crear cuenta</Link>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="ax-section" id="preguntas" aria-labelledby="faq-title">
        <div className="ax-wrap ax-wrap--narrow">
          <p className="ax-eyebrow">Preguntas frecuentes</p>
          <h2 className="ax-h2" id="faq-title">Antes de empezar.</h2>
          <div className="ax-faq" style={{ marginTop: "28px" }}>
            {FAQS.map(([question, answer]) => (
              <details key={question}>
                <summary>{question}</summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="ax-section" aria-label="Empezar">
        <div className="ax-wrap">
          <div className="ax-cta">
            <div>
              <h2 className="ax-h2">Crea tu cuenta y abre el entorno.</h2>
              <p>Sin tarjeta para registrarte. Consulta el catálogo, los planes y el estado del servicio antes de contratar.</p>
            </div>
            <Link to="/auth/register" className="ax-btn ax-btn--primary">Empezar ahora <span className="ax-arrow">→</span></Link>
          </div>
        </div>
      </section>
    </>
  );
}
