import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";

export function Billing() {
  const [data, setData] = useState<any>(null);
  const [pricing, setPricing] = useState<any>(null);
  const [credits, setCredits] = useState(100);
  const [busy, setBusy] = useState(false);
  const amountCents = useMemo(() => {
    const unit = Number(pricing?.unitPriceCents);
    return Number.isSafeInteger(unit) && unit > 0 && Number.isSafeInteger(credits) && credits > 0
      ? unit * credits
      : null;
  }, [pricing, credits]);

  async function load() {
    const [invoices, price] = await Promise.all([
      api("/api/billing/invoices", { auth: true }).catch(() => ({ ok: false })),
      api("/api/billing/pricing", { auth: true }).catch(() => ({ ok: false })),
    ]);
    setData(invoices);
    setPricing(price);
  }

  useEffect(() => { void load(); }, []);

  async function intent() {
    if (busy || amountCents == null || !Number.isSafeInteger(amountCents) || amountCents > 10000000) return;
    setBusy(true);
    try {
      const result = await api("/api/billing/credits/purchase-intent", {
        method: "POST",
        auth: true,
        body: JSON.stringify({ credits }),
      });
      alert(JSON.stringify(result, null, 2));
      await load();
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel">
    <h2>Facturación</h2>
    <p className="muted">El precio se calcula en el servidor. Los créditos se acreditan únicamente después de verificar el pago y el webhook de QvaPay; nunca mediante el retorno del navegador.</p>
    <div className="form">
      <label>Créditos
        <input type="number" min="1" max="100000" step="1" value={credits} onChange={e => setCredits(Number(e.target.value))} />
      </label>
      <label>Importe calculado por el servidor (USD)
        <input type="text" readOnly value={amountCents == null ? "Precio no configurado" : (amountCents / 100).toFixed(2)} />
      </label>
      <button disabled={busy || amountCents == null || amountCents > 10000000} onClick={intent}>
        {busy ? "Procesando..." : "Crear factura QvaPay"}
      </button>
    </div>
    <pre>{JSON.stringify(data, null, 2)}</pre>
  </section>;
}
