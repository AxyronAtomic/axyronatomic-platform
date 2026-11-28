import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";

export function Billing() {
  const [data, setData] = useState<any>(null);
  const [plans, setPlans] = useState<any[]>([]);
  const [subs, setSubs] = useState<any[]>([]);
  const [pricing, setPricing] = useState<any>(null);
  const [credits, setCredits] = useState(100);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [last, setLast] = useState("");
  const [loadError, setLoadError] = useState(false);

  const amount = useMemo(() => {
    const unit = Number(pricing?.unitPriceCents);
    return Number.isSafeInteger(unit) && unit > 0 && Number.isSafeInteger(credits) && credits > 0
      ? unit * credits
      : null;
  }, [pricing, credits]);
  const currency = String(pricing?.currency || "USD");
  const validQuantity = Number.isSafeInteger(credits) && credits >= 1 && credits <= 100000;

  const load = useCallback(async () => {
    setLoadError(false);
    const [invoices, price, availablePlans, subscriptions] = await Promise.all([
      api("/api/billing/invoices", { auth: true }).catch(() => ({ ok: false })),
      api("/api/billing/pricing", { auth: true }).catch(() => ({ ok: false })),
      api("/api/billing/plans", { auth: true }).catch(() => ({ ok: false })),
      api("/api/billing/subscriptions", { auth: true }).catch(() => ({ ok: false })),
    ]);
    setData(invoices);
    setPricing(price?.ok ? price : null);
    setPlans(Array.isArray(availablePlans?.plans) ? availablePlans.plans.filter((plan: any) => plan.active) : []);
    setSubs(Array.isArray(subscriptions?.subscriptions) ? subscriptions.subscriptions : []);
    const failed = !invoices?.ok || !price?.ok || !availablePlans?.ok || !subscriptions?.ok;
    setLoadError(failed);
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function action(url: string, body?: any) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setLast("");
    try {
      const result = await api(url, {
        method: "POST",
        auth: true,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (result.ok) {
        setMessage(result.providerStatus
          ? "Solicitud creada. Estado del proveedor: " + result.providerStatus
          : "Operación enviada correctamente.");
        if (typeof result.paymentUrl === "string" && /^https:\/\//i.test(result.paymentUrl)) {
          setLast(result.paymentUrl);
        }
        await load();
      } else {
        setMessage(result.status === 0
          ? "No se pudo conectar con el servicio de facturación. Comprueba tu conexión e inténtalo de nuevo."
          : result.status === 401
            ? "Tu sesión ha caducado. Vuelve a iniciar sesión."
            : "No se pudo completar la operación. Revisa los datos e inténtalo de nuevo.");
      }
    } catch {
      setMessage("Se produjo un error de conexión. No podemos confirmar el resultado de la operación; revisa el estado antes de volver a intentarlo.");
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <section className="billing-screen"><div className="credits-state" role="status">Cargando información de facturación…</div></section>;

  return (
    <section className="billing-screen">
      <header className="billing-hero">
        <div>
          <span className="eyebrow">AXYRON ATOMIC / BILLING</span>
          <h1>Control financiero.</h1>
          <p>Compra créditos, gestiona planes y consulta tus operaciones. El saldo solo cambia después de la confirmación del proveedor.</p>
        </div>
      </header>

      {loadError && <div className="billing-load-warning" role="status">
        Algunos datos de facturación no están disponibles. Las acciones que dependan de esos datos permanecerán limitadas.
        <button type="button" onClick={() => { setLoading(true); void load(); }}>Actualizar información</button>
      </div>}

      <div className="billing-grid">
        <article className="billing-card">
          <span className="admin-kicker">CRÉDITOS</span>
          <h2>Comprar capacidad</h2>
          <label className="billing-field">Cantidad de créditos
            <input type="number" min="1" max="100000" step="1" inputMode="numeric" value={credits}
              onChange={event => setCredits(event.target.value === "" ? 0 : Number(event.target.value))} />
          </label>
          <p className="billing-hint">Introduce una cantidad entera entre 1 y 100.000 créditos.</p>
          <div className="billing-total"><span>Total estimado</span><strong>{amount == null ? "No configurado" : (amount / 100).toFixed(2) + " " + currency}</strong></div>
          <button className="admin-primary" disabled={busy || !validQuantity || amount == null || amount > 10000000}
            onClick={() => action("/api/billing/credits/purchase-intent", { credits })}>
            {busy ? "Procesando…" : "Crear factura QvaPay"}
          </button>
        </article>

        <article className="billing-card">
          <span className="admin-kicker">PLANES</span>
          <h2>Suscripciones</h2>
          {plans.length ? plans.map(plan => (
            <div className="billing-plan" key={plan.id}>
              <div><strong>{plan.name}</strong><span>{(Number(plan.priceCents ?? plan.price_cents) / 100).toFixed(2)} {plan.currency || "USD"} · {plan.includedCredits ?? plan.included_credits} créditos</span></div>
              <button disabled={busy} onClick={() => action("/api/billing/subscriptions/checkout", { planId: plan.id })}>Suscribirme</button>
            </div>
          )) : <p className="muted">No hay planes activos disponibles.</p>}
        </article>

        <article className="billing-card billing-wide">
          <span className="admin-kicker">SUSCRIPCIONES ACTIVAS</span>
          {subs.length ? subs.map(subscription => (
            <div className="billing-row" key={subscription.id}>
              <div><strong>{subscription.planName || subscription.plan_name || subscription.planId || subscription.plan_id}</strong>
                <span>{subscription.status} · {new Date(subscription.currentPeriodEnd || subscription.current_period_end).toLocaleDateString()}</span></div>
              <div>{["active", "past_due"].includes(subscription.status) && <>
                <button disabled={busy} onClick={() => action("/api/billing/subscriptions/" + subscription.id + "/renew-intent")}>Renovar</button>
                <button disabled={busy} onClick={async () => { if (window.confirm("¿Cancelar esta suscripción?")) await action("/api/billing/subscriptions/" + subscription.id + "/cancel"); }}>Cancelar</button>
              </>}</div>
            </div>
          )) : <p className="muted">Todavía no tienes suscripciones.</p>}
        </article>

        <article className="billing-card billing-wide">
          <span className="admin-kicker">OPERACIONES Y FACTURAS</span>
          {message && <p className="billing-message" role="status">{message} {last && <a href={last} target="_blank" rel="noopener noreferrer">Abrir pago seguro →</a>}</p>}
          <details className="billing-details"><summary>Ver respuesta técnica de facturación</summary><pre>{JSON.stringify(data, null, 2)}</pre></details>
        </article>
      </div>
    </section>
  );
}
