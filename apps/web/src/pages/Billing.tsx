import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";

export function Billing() {
  const [data, setData] = useState<any>(null);
  const [plans, setPlans] = useState<any[]>([]);
  const [subscriptions, setSubscriptions] = useState<any[]>([]);
  const [pricing, setPricing] = useState<any>(null);
  const [credits, setCredits] = useState(100);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [lastPaymentUrl, setLastPaymentUrl] = useState("");
  const amountCents = useMemo(() => {
    const unit = Number(pricing?.unitPriceCents);
    return Number.isSafeInteger(unit) && unit > 0 && Number.isSafeInteger(credits) && credits > 0
      ? unit * credits
      : null;
  }, [pricing, credits]);

  async function load() {
    const [invoiceData, price, planData, subscriptionData] = await Promise.all([
      api("/api/billing/invoices", { auth: true }).catch(() => ({ ok: false })),
      api("/api/billing/pricing", { auth: true }).catch(() => ({ ok: false })),
      api("/api/billing/plans", { auth: true }).catch(() => ({ ok: false })),
      api("/api/billing/subscriptions", { auth: true }).catch(() => ({ ok: false })),
    ]);
    setData(invoiceData);
    setPricing(price);
    setPlans(Array.isArray(planData?.plans) ? planData.plans.filter((p: any) => p.active) : []);
    setSubscriptions(Array.isArray(subscriptionData?.subscriptions) ? subscriptionData.subscriptions : []);
  }

  useEffect(() => { void load(); }, []);

  async function intent() {
    if (busy || amountCents == null || !Number.isSafeInteger(amountCents) || amountCents > 10000000) return;
    setBusy(true);
    try {
      const result = await api("/api/billing/credits/purchase-intent", {
        method: "POST", auth: true, body: JSON.stringify({ credits }),
      });
      setMessage(result.ok ? `Factura creada: ${result.providerStatus || "pendiente"}` : (result.error || "No se pudo crear la factura."));
      setLastPaymentUrl(result.paymentUrl || "");
      await load();
    } finally { setBusy(false); }
  }

  async function checkout(planId: string) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await api("/api/billing/subscriptions/checkout", { method: "POST", auth: true, body: JSON.stringify({ planId }) });
      setMessage(result.ok ? `Factura de suscripción: ${result.providerStatus || "pendiente"}` : (result.error || "No se pudo iniciar la suscripción."));
      setLastPaymentUrl(result.paymentUrl || "");
      await load();
    } finally { setBusy(false); }
  }

  async function renew(subscriptionId: string) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await api(`/api/billing/subscriptions/${subscriptionId}/renew-intent`, { method: "POST", auth: true });
      setMessage(result.ok ? `Factura de renovación: ${result.providerStatus || "pendiente"}` : (result.error || "No se pudo iniciar la renovación."));
      setLastPaymentUrl(result.paymentUrl || "");
      await load();
    } finally { setBusy(false); }
  }

  async function cancel(subscriptionId: string) {
    if (busy || !window.confirm("¿Cancelar esta suscripción?")) return;
    setBusy(true);
    try {
      const result = await api(`/api/billing/subscriptions/${subscriptionId}/cancel`, { method: "POST", auth: true });
      setMessage(result.ok ? "Suscripción cancelada." : (result.error || "No se pudo cancelar."));
      await load();
    } finally { setBusy(false); }
  }

  return <section className="panel">
    <h2>Facturación</h2>
    <p className="muted">Los créditos y las suscripciones se activan únicamente después de confirmar el pago mediante el webhook merchant verificado de QvaPay. El retorno del navegador nunca acredita saldo.</p>

    <h3>Comprar créditos</h3>
    <div className="form">
      <label>Créditos<input type="number" min="1" max="100000" step="1" value={credits} onChange={e => setCredits(Number(e.target.value))} /></label>
      <label>Importe calculado (USD)<input type="text" readOnly value={amountCents == null ? "Precio no configurado" : (amountCents / 100).toFixed(2)} /></label>
      <button disabled={busy || amountCents == null || amountCents > 10000000} onClick={intent}>{busy ? "Procesando..." : "Crear factura QvaPay"}</button>
    </div>

    <h3>Planes</h3>
    {plans.length ? <div className="form">{plans.map(plan => <article key={plan.id}>
      <strong>{plan.name}</strong>
      <p>{(Number(plan.priceCents ?? plan.price_cents) / 100).toFixed(2)} {plan.currency || "USD"} · {plan.includedCredits ?? plan.included_credits} créditos / 30 días</p>
      <button disabled={busy} onClick={() => checkout(plan.id)}>Suscribirme</button>
    </article>)}</div> : <p className="muted">No hay planes activos publicados.</p>}

    <h3>Mis suscripciones</h3>
    {subscriptions.length ? <div className="form">{subscriptions.map(sub => <article key={sub.id}>
      <strong>{sub.planName || sub.plan_name || sub.planId || sub.plan_id}</strong>
      <p>Estado: {sub.status} · Fin del período: {new Date(sub.currentPeriodEnd || sub.current_period_end).toLocaleDateString()}</p>
      {["active", "past_due"].includes(sub.status) && <>
        <button disabled={busy} onClick={() => renew(sub.id)}>Crear factura de renovación</button>
        <button disabled={busy} onClick={() => cancel(sub.id)}>Cancelar suscripción</button>
      </>}
    </article>)}</div> : <p className="muted">Todavía no tienes suscripciones.</p>}

    {message && <p className="muted">{message} {lastPaymentUrl && /^https:\/\//i.test(lastPaymentUrl) && <a href={lastPaymentUrl} target="_blank" rel="noopener noreferrer">Abrir pago QvaPay</a>}</p>}
    <h3>Historial de facturas</h3>
    <pre>{JSON.stringify(data, null, 2)}</pre>
  </section>;
}
