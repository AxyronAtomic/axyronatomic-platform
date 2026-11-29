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

    api("/api/billing/public-plans")
      .then((r) => {
        if (!active) return;
        if (r.ok) setPlans(Array.isArray(r.plans) ? r.plans : []);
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
        <p>Consulta los planes disponibles para utilizar las capacidades de AXYRON ATOMIC. Los precios y condiciones se muestran únicamente cuando un plan está publicado y activo.</p>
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
            <article className="pricing-card" key={p.id}>
              <div className="pricing-index">0{i + 1}</div>
              <h2>{p.name}</h2>
              <div className="pricing-price">
                {formatPrice(p.priceCents ?? p.price_cents, p.currency)} <small>{String(p.currency || "USD").toUpperCase()}/{planInterval(p.interval) === "year" ? "año" : "mes"}</small>
              </div>
              {planInterval(p.interval) === "year" && (
                <p className="pricing-credits">
                  Facturación anual por adelantado · equivalente a {formatPrice(Number(p.priceCents ?? p.price_cents) / 12, p.currency, 2)}/mes
                </p>
              )}
              <p className="pricing-credits">
                {Number(p.includedCredits ?? p.included_credits ?? 0) > 0
                  ? `${Number(p.includedCredits ?? p.included_credits).toLocaleString("es-US")} créditos incluidos`
                  : "Sin créditos incluidos"}
              </p>
              <Link className="pricing-cta" to="/billing">Elegir plan →</Link>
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
