import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";

export function Pricing() {
  const [plans, setPlans] = useState<any[]>([]);
  const [msg, setMsg] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api("/api/billing/public-plans")
      .then((r) => {
        if (r.ok) setPlans(r.plans || []);
        else setMsg(r.error || "No se pudieron cargar planes.");
      })
      .catch(() => setMsg("No se pudieron cargar planes."))
      .finally(() => setLoading(false));
  }, []);

  return (
    <section className="pricing-screen" aria-labelledby="pricing-title">
      <header className="pricing-hero">
        <span className="eyebrow">AXYRON ATOMIC / PRICING</span>
        <h1 id="pricing-title">Potencia bajo demanda.</h1>
        <p>Planes de créditos para utilizar las capacidades privadas de AXYRON ATOMIC. El saldo se acredita únicamente tras confirmar el pago.</p>
      </header>

      {loading && <div className="pricing-state" role="status">Cargando planes…</div>}
      {msg && <div className="pricing-state" role="alert">{msg}</div>}
      {!loading && !msg && !plans.length && <div className="pricing-state">Aún no hay planes publicados.</div>}

      {!loading && !msg && plans.length > 0 && (
        <div className="pricing-grid" aria-label="Planes publicados">
          {plans.map((p, i) => (
            <article className="pricing-card" key={p.id}>
              <div className="pricing-index">0{i + 1}</div>
              <h2>{p.name}</h2>
              <div className="pricing-price">
                {((p.priceCents ?? p.price_cents) / 100).toFixed(2)} <small>{p.currency}/mes</small>
              </div>
              <p className="pricing-credits">{p.includedCredits ?? p.included_credits} créditos incluidos</p>
              <Link className="pricing-cta" to="/billing">Elegir plan →</Link>
            </article>
          ))}
        </div>
      )}

      <footer className="pricing-footer">
        <Link to="/">← Volver al sitio</Link>
        <span>AXYRON ATOMIC · PRICING</span>
        <Link to="/auth/register">Crear cuenta ↗</Link>
      </footer>
    </section>
  );
}
