import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";

function formatPrice(cents: unknown, currency: unknown, fractionDigits = 0): string {
  const value = Number(cents);
  const code = String(currency || "USD").toUpperCase();
  if (!Number.isFinite(value) || value < 0 || !/^[A-Z]{3}$/.test(code)) return "Precio no disponible";
  try {
    return new Intl.NumberFormat("es-US", { style: "currency", currency: code, minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits }).format(value / 100);
  } catch {
    return "Precio no disponible";
  }
}

function planInterval(interval: unknown): "month" | "year" {
  return String(interval || "month").toLowerCase() === "year" ? "year" : "month";
}

type PlanRow = {
  id: string | null;
  name: string;
  active: boolean;
  purchasable: boolean;
  month?: any;
  year?: any;
};

export function Pricing() {
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [msg, setMsg] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [cycle, setCycle] = useState<"month" | "year">("month");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setMsg("");

    api("/api/billing/public-catalog")
      .then((r) => {
        if (!active) return;
        if (r.ok) {
          const grouped = new Map<string, PlanRow>();
          (Array.isArray(r.plans) ? r.plans : []).forEach((plan: any) => {
            if (!plan || typeof plan.name !== "string") return;
            const key = plan.name.trim();
            const interval = planInterval(plan.interval);
            const entry: PlanRow = grouped.get(key) ?? { name: key, id: null, active: true, purchasable: false };
            entry[interval] = plan;
            if (!entry.id && plan.id) entry.id = plan.id;
            entry.active = entry.active && plan.active !== false;
            // Annual plans are published for display but are not purchasable
            // until periodic annual credit allocation is implemented. The
            // monthly row decides whether the card is actionable.
            if (interval === "month") {
              entry.purchasable = plan.active !== false && plan.purchasable === true;
            }
            grouped.set(key, entry);
          });
          setPlans(Array.from(grouped.values()));
        }
        else setMsg(r.error || "No se pudieron cargar los planes.");
      })
      .catch(() => {
        if (active) setMsg("No se pudo conectar con el catálogo de planes.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [attempt]);

  const ordered = useMemo(() => {
    const featured = /professional|pro\b/i;
    return [...plans].sort((a, b) => {
      if (featured.test(a.name) && !featured.test(b.name)) return 1;
      if (featured.test(b.name) && !featured.test(a.name)) return -1;
      return 0;
    });
  }, [plans]);

  return (
    <div className="ax-page">
      <section className="ax-page-hero">
        <div className="ax-wrap">
          <p className="ax-eyebrow">Planes y precios</p>
          <h1 className="ax-h1">Precios claros.<br />Sin letra pequeña.</h1>
          <p className="ax-lede">Suscripciones mensuales y anuales con los créditos incluidos que indica cada plan. El consumo adicional se descuenta de tu saldo según las tarifas publicadas del modelo que uses.</p>
          <div className="ax-hero-actions">
            <div className="ax-cycle" role="group" aria-label="Periodo de facturación">
              <button type="button" data-active={cycle === "month"} onClick={() => setCycle("month")}>Mensual</button>
              <button type="button" data-active={cycle === "year"} onClick={() => setCycle("year")}>Anual</button>
            </div>
            <Link to="/auth/register" className="ax-btn ax-btn--ghost">Crear cuenta</Link>
          </div>
        </div>
      </section>

      <section className="ax-section">
        <div className="ax-wrap">
          {loading && (
            <div className="ax-state" role="status" aria-live="polite">
              <h2>Consultando el catálogo publicado</h2>
              <p>Estamos leyendo los planes disponibles directamente desde la API. Esta consulta no activa compras ni modifica tu cuenta.</p>
            </div>
          )}

          {!loading && msg && (
            <div className="ax-state" role="alert">
              <h2>No pudimos consultar los planes.</h2>
              <p>{msg} Puedes reintentarlo en unos momentos. La información de tu cuenta no se ve afectada.</p>
              <div className="ax-state-actions">
                <button type="button" className="ax-btn ax-btn--primary" onClick={() => setAttempt((value) => value + 1)}>Volver a intentar</button>
                <Link className="ax-btn ax-btn--ghost" to="/">Volver al inicio</Link>
              </div>
            </div>
          )}

          {!loading && !msg && !ordered.length && (
            <div className="ax-state">
              <h2>Los planes están en preparación.</h2>
              <p>Ahora mismo no hay planes activos publicados. Cuando el catálogo comercial esté habilitado, aquí aparecerán sus precios, créditos incluidos y condiciones, directamente desde la información oficial de la plataforma.</p>
              <div className="ax-state-actions">
                <Link className="ax-btn ax-btn--primary" to="/auth/register">Crear una cuenta</Link>
                <Link className="ax-btn ax-btn--ghost" to="/">Explorar la plataforma</Link>
              </div>
            </div>
          )}

          {!loading && !msg && ordered.length > 0 && (
            <>
              <div className="ax-pricing-grid">
                {ordered.map((plan) => {
                  const row = cycle === "year" && plan.year ? plan.year : plan.month;
                  const priceCents = row?.finalPriceCents ?? row?.priceCents ?? 0;
                  const normalCents = Number(row?.normalPriceCents ?? priceCents);
                  const hasOffer = normalCents > Number(priceCents);
                  const credits = Number(row?.includedCredits ?? row?.included_credits ?? 0);
                  const isFeatured = /professional|pro\b/i.test(plan.name);
                  return (
                    <article className={isFeatured ? "ax-plan ax-plan--featured" : "ax-plan"} key={plan.id || plan.name}>
                      {isFeatured && <span className="ax-plan-badge">Recomendado</span>}
                      <h3>{plan.name}</h3>
                      <div className="ax-plan-price">
                        <strong>{row ? formatPrice(priceCents, row.currency) : "—"}</strong>
                        <small>/{cycle === "year" ? "año" : "mes"}</small>
                      </div>
                      <ul>
                        <li>{credits > 0 ? `${credits.toLocaleString("es-US")} créditos incluidos` : "Créditos según consumo"}</li>
                        <li>Inferencia y cuenta web</li>
                        <li>Soporte desde la plataforma</li>
                      </ul>
                      {hasOffer && row?.offer?.label ? (
                        <p className="ax-plan-note">{row.offer.label} · antes {formatPrice(normalCents, row.currency)}</p>
                      ) : (
                        <p className="ax-plan-note">{plan.active ? "Plan publicado" : "No disponible"}</p>
                      )}
                      {plan.purchasable
                        ? <Link className="ax-btn ax-btn--primary" to="/app/billing">Elegir plan <span className="ax-arrow">→</span></Link>
                        : <span className="ax-btn ax-btn--ghost" aria-disabled="true">Próximamente</span>}
                    </article>
                  );
                })}
              </div>
              <p className="ax-pricing-footnote">Los precios mostrados son referencias publicadas por la plataforma. La contratación solo está disponible cuando el plan lo indica y se completa desde tu cuenta. Los créditos incluidos se aplican según las condiciones del plan; el consumo extra se descuenta del saldo.</p>
            </>
          )}
        </div>
      </section>

      <section className="ax-section">
        <div className="ax-wrap ax-split">
          <div>
            <p className="ax-eyebrow">Cómo funciona</p>
            <h2 className="ax-h2">Del plan al consumo, sin pasos ocultos.</h2>
            <p className="ax-lede">Contratas un plan, recibes los créditos que incluye y cada solicitud descuenta el coste real del modelo. Todo el historial queda visible en tu cuenta.</p>
            <div className="ax-hero-actions">
              <Link to="/docs#billing" className="ax-btn ax-btn--ghost">Leer sobre facturación</Link>
            </div>
          </div>
          <div className="ax-surface-list">
            <div className="ax-surface"><span className="ax-surface-index">01</span><span><h3>Elige un plan</h3><p>Suscripción mensual o anual con los créditos indicados.</p></span></div>
            <div className="ax-surface"><span className="ax-surface-index">02</span><span><h3>Usa la plataforma</h3><p>Inferencia y compute consumen créditos según el uso real.</p></span></div>
            <div className="ax-surface"><span className="ax-surface-index">03</span><span><h3>Revisa el detalle</h3><p>Saldo, movimientos y facturas en el área de facturación.</p></span></div>
          </div>
        </div>
      </section>
    </div>
  );
}
