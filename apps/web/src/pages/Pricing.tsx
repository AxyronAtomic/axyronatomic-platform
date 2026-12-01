import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import "./Pricing.css";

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

export function Pricing() {
  const [plans, setPlans] = useState<any[]>([]);
  const [msg, setMsg] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setMsg("");

    api("/api/billing/public-catalog")
      .then((r) => {
        if (!active) return;
        if (r.ok) {
          const grouped = new Map<string, any>();
          (Array.isArray(r.plans) ? r.plans : []).forEach((plan: any) => {
            if (!plan || typeof plan.name !== "string") return;
            const key = plan.name.trim();
            const interval = planInterval(plan.interval);
            const entry = grouped.get(key) || { name: key, id: null, active: true, purchasable: false };
            entry[interval] = plan;
            if (!entry.id && plan.id) entry.id = plan.id;
            entry.active = entry.active && plan.active !== false;
            // Annual plans are currently published for price display but are not
            // purchasable until periodic annual credit allocation is implemented.
            // The monthly plan must therefore determine whether the card is
            // actionable instead of letting the unavailable annual row disable it.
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

  return (
    <section className="pricing-screen" aria-labelledby="pricing-title">
      <header className="pricing-hero">
        <span className="eyebrow">AXYRON ATOMIC / PLANES</span>
        <h1 id="pricing-title">Potencia bajo demanda.</h1>
        <p>Consulta los precios mensuales y anuales configurados para AXYRON ATOMIC. La etiqueta de disponibilidad indica si el plan está habilitado actualmente para contratar.</p>
      </header>

      {loading && (
        <div className="pricing-state" role="status" aria-live="polite">
          <span className="pricing-index">CATÁLOGO / CONSULTA</span>
          <h2>Consultando planes disponibles</h2>
          <p>Estamos comprobando el catálogo publicado. Esta consulta no activa compras ni modifica tu cuenta.</p>
        </div>
      )}

      {!loading && msg && (
        <div className="pricing-state" role="alert">
          <span className="pricing-index">CATÁLOGO / TEMPORALMENTE NO DISPONIBLE</span>
          <h2>No pudimos consultar los planes.</h2>
          <p>{msg} Puedes volver a intentarlo en unos momentos o continuar explorando la plataforma.</p>
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
            Volver a intentar
          </button>
          <Link className="pricing-cta" to="/">Volver al inicio →</Link>
        </div>
      )}

      {!loading && !msg && !plans.length && (
        <div className="pricing-state pricing-empty" aria-live="polite">
          <span className="pricing-index">AXYRON ATOMIC / CATÁLOGO PÚBLICO</span>
          <h2>Los planes están en preparación.</h2>
          <p>En este momento no hay planes activos publicados. Cuando el catálogo esté habilitado, aquí aparecerán sus precios, créditos incluidos y condiciones, directamente desde la información oficial de la plataforma.</p>
          <p className="pricing-empty-note">No necesitas realizar ningún pago ni introducir datos para consultar esta página.</p>
          <div className="pricing-empty-actions">
            <Link className="pricing-cta" to="/auth/register">Crear una cuenta →</Link>
            <Link className="pricing-cta" to="/">Explorar AXYRON ATOMIC ↗</Link>
          </div>
        </div>
      )}

      {!loading && !msg && plans.length > 0 && (
        <div className="pricing-grid" aria-label="Planes publicados">
          {plans.map((p, i) => (
            <article className="pricing-card" key={p.id || p.name}>
              <div className="pricing-index">0{i + 1}</div>
              <h2>{p.name}</h2>
              <div className="pricing-price">
                {p.month ? formatPrice(p.month.finalPriceCents ?? p.month.priceCents, p.month.currency) : "Precio mensual no configurado"}
                {p.month && <small>{String(p.month.currency || "USD").toUpperCase()}/mes</small>}
              </div>
              {p.month?.offer?.label && Number(p.month.normalPriceCents) > Number(p.month.finalPriceCents) && (
                <p className="pricing-credits">{p.month.offer.label} · antes {formatPrice(p.month.normalPriceCents, p.month.currency)}</p>
              )}
              <p className="pricing-credits">
                {p.year ? `Anual: ${formatPrice(p.year.finalPriceCents ?? p.year.priceCents, p.year.currency)} / año` : "Precio anual no configurado"}
              </p>
              <p className="pricing-credits">
                {Number(p.month?.includedCredits ?? p.month?.included_credits ?? 0) > 0
                  ? `${Number(p.month.includedCredits ?? p.month.included_credits).toLocaleString("es-US")} créditos incluidos`
                  : "Créditos incluidos aún no configurados"}
              </p>
              {p.purchasable
                ? <Link className="pricing-cta" to="/billing">Elegir plan →</Link>
                : <span className="pricing-cta" aria-disabled="true">Próximamente · no disponible para contratar</span>}
            </article>
          ))}
        </div>
      )}

      <footer className="pricing-footer">
        <Link to="/">← Volver al sitio</Link>
        <span>AXYRON ATOMIC · PLANES</span>
        <Link to="/auth/register">Crear cuenta ↗</Link>
      </footer>
    </section>
  );
}
