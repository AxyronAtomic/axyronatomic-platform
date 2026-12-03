import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";

export function Billing() {
  const [data, setData] = useState<any>(null);
  const [plans, setPlans] = useState<any[]>([]);
  const [subs, setSubs] = useState<any[]>([]);
  const [pricing, setPricing] = useState<any>(null);
  const [credits, setCredits] = useState(100);
  const [balance, setBalance] = useState<number | null>(null);
  const [ledgerEntries, setLedgerEntries] = useState<any[]>([]);
  const [ledgerUnavailable, setLedgerUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshingBilling, setRefreshingBilling] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [last, setLast] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [cryptoNetwork, setCryptoNetwork] = useState("tron");
  const [cryptoAsset, setCryptoAsset] = useState("USDT");
  const [cryptoMethods, setCryptoMethods] = useState<Array<{ network: string; asset: string; standard: string }>>([]);
  const [cryptoMethodsUnavailable, setCryptoMethodsUnavailable] = useState(false);
  const [cryptoMethodsReason, setCryptoMethodsReason] = useState("");
  const [cryptoIntent, setCryptoIntent] = useState<any>(null);
  const [cryptoTxHash, setCryptoTxHash] = useState("");
  const [cryptoBusy, setCryptoBusy] = useState(false);
  const [cryptoIntentKey, setCryptoIntentKey] = useState<string | null>(null);
  const [cryptoIntentFingerprint, setCryptoIntentFingerprint] = useState<string | null>(null);
  const [purchaseIntentKey, setPurchaseIntentKey] = useState<string | null>(null);
  const [walletIntentKeys, setWalletIntentKeys] = useState<Record<string, string>>({});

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
    const [invoices, price, availablePlans, subscriptions, creditsResult, ledgerResult, cryptoMethodsResult] = await Promise.all([
      api("/api/billing/invoices", { auth: true }).catch(() => ({ ok: false })),
      api("/api/billing/pricing", { auth: true }).catch(() => ({ ok: false })),
      api("/api/billing/plans", { auth: true }).catch(() => ({ ok: false })),
      api("/api/billing/subscriptions", { auth: true }).catch(() => ({ ok: false })),
      api("/api/billing/credits", { auth: true }).catch(() => ({ ok: false })),
      api("/api/billing/credits/ledger", { auth: true }).catch(() => ({ ok: false })),
      api("/api/billing/subscriptions/crypto-methods", { auth: true }).catch(() => ({ ok: false })),
    ]);
    setData(invoices);
    setPricing(price?.ok ? price : null);
    setPlans(Array.isArray(availablePlans?.plans) ? availablePlans.plans.filter((plan: any) => plan.active) : []);
    setSubs(Array.isArray(subscriptions?.subscriptions) ? subscriptions.subscriptions : []);
    setBalance(creditsResult?.ok && Number.isFinite(Number(creditsResult.balance)) ? Number(creditsResult.balance) : null);
    setLedgerEntries(Array.isArray(ledgerResult?.entries) ? ledgerResult.entries : []);
    setLedgerUnavailable(!ledgerResult?.ok);
    setCryptoMethods(Array.isArray(cryptoMethodsResult?.methods) ? cryptoMethodsResult.methods : []);
    setCryptoMethodsUnavailable(!cryptoMethodsResult?.ok);
    setCryptoMethodsReason(String(cryptoMethodsResult?.unavailableReason || ""));
    const failed = !invoices?.ok || !price?.ok || !availablePlans?.ok || !subscriptions?.ok || !creditsResult?.ok || !ledgerResult?.ok;
    setLoadError(failed);
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const refreshBillingState = useCallback(async () => {
    if (refreshingBilling) return;
    setRefreshingBilling(true);
    try {
      await load();
      setMessage("Estado de facturas, suscripciones y créditos actualizado desde el servidor.");
    } finally {
      setRefreshingBilling(false);
    }
  }, [load, refreshingBilling]);

  useEffect(() => {
    const payment = new URLSearchParams(window.location.search).get("payment");
    if (payment !== "success" && payment !== "cancel") return;

    // The redirect parameter is only a navigation signal. Never treat it as
    // proof of payment: the invoice status returned by the authenticated API
    // remains authoritative.
    setMessage(payment === "success"
      ? "Regreso de QvaPay detectado. Consultando el estado real de la factura…"
      : "El pago fue cancelado o no completado. Consultando el estado real de la factura…");

    const timer = window.setTimeout(() => { void load(); }, 300);
    window.history.replaceState({}, document.title, window.location.pathname + window.location.hash);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    if (!cryptoMethods.length) return;
    const current = cryptoMethods.some(
      method => method.network === cryptoNetwork && method.asset === cryptoAsset,
    );
    if (current) return;
    const first = cryptoMethods[0];
    setCryptoNetwork(first.network);
    setCryptoAsset(first.asset);
    setCryptoIntent(null);
    setCryptoIntentKey(null);
    setCryptoIntentFingerprint(null);
  }, [cryptoMethods, cryptoNetwork, cryptoAsset]);

  function newIdempotencyKey(prefix: string): string {
    const id = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : String(Date.now()) + "-" + Math.random().toString(36).slice(2);
    return prefix + "-" + id;
  }

  async function action(url: string, body?: any, headers?: Record<string, string>) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setLast("");
    try {
      const result = await api(url, {
        method: "POST",
        auth: true,
        ...(body ? { body: JSON.stringify(body) } : {}),
        ...(headers ? { headers } : {}),
      });
      if (result.ok) {
        setMessage(result.providerStatus
          ? "Solicitud creada. Estado del proveedor: " + result.providerStatus
          : "Operación enviada correctamente.");
        if (typeof result.paymentUrl === "string" && /^https:\/\//i.test(result.paymentUrl)) {
          setLast(result.paymentUrl);
        }
        await load();
        return result;
      } else {
        const billingErrors: Record<string, string> = {
          pending_subscription_invoice_exists: "Ya existe una factura de suscripción pendiente. Resuélvela o espera su cancelación antes de crear otra para evitar cobros duplicados.",
          insufficient_credits: "El saldo disponible no alcanza para comprar este plan. Añade créditos o elige otro método de pago.",
          plan_pricing_changed: "El precio o la configuración del plan cambió durante la compra. Actualiza la página y vuelve a intentarlo.",
          offer_no_longer_available: "La promoción cambió o agotó sus plazas antes de completar la compra. Hemos detenido el cobro; actualiza los planes y vuelve a intentarlo.",
          credit_pricing_not_configured: "El precio del crédito no está configurado en el servidor. El pago con saldo permanece deshabilitado.",
          subscription_renewal_invoice_pending: "No se puede cancelar todavía: hay una factura de renovación pendiente. Primero debe resolverse esa factura para evitar un pago sin aplicar.",
        };
        setMessage(result.status === 0
          ? "No se pudo conectar con el servicio de facturación. Comprueba tu conexión e inténtalo de nuevo."
          : result.status === 401
            ? "Tu sesión ha caducado. Vuelve a iniciar sesión."
            : billingErrors[String(result.error || "")] || "No se pudo completar la operación. Revisa los datos e inténtalo de nuevo.");
      }
    } catch {
      setMessage("Se produjo un error de conexión. No podemos confirmar el resultado de la operación; revisa el estado antes de volver a intentarlo.");
    } finally {
      setBusy(false);
    }
  }


  async function buyPlanWithWallet(planId: string) {
    if (busy) return;
    const plan = plans.find(item => String(item.id) === planId);
    const quote = plan ? {
      expectedOfferId: plan.offer?.id ?? null,
      expectedPriceCents: Number(plan.finalPriceCents ?? plan.priceCents),
    } : {};
    const key = walletIntentKeys[planId] || newIdempotencyKey("wallet-sub");
    setWalletIntentKeys(previous => ({ ...previous, [planId]: key }));
    const result = await action("/api/billing/subscriptions/wallet-checkout", { planId, ...quote }, { "Idempotency-Key": key });
    if (result?.ok) setWalletIntentKeys(previous => ({ ...previous, [planId]: "" }));
  }

  async function createCryptoIntent(planId: string, subscriptionId?: string) {
    if (cryptoBusy || busy) return;
    setCryptoBusy(true); setMessage(""); setCryptoIntent(null); setCryptoTxHash("");
    try {
      const quotePlan = subscriptionId ? undefined : plans.find(item => String(item.id) === String(planId));
      const quote = quotePlan ? {
        expectedOfferId: quotePlan.offer?.id ?? null,
        expectedPriceCents: Number(quotePlan.finalPriceCents ?? quotePlan.priceCents),
      } : {};
      const fingerprint = JSON.stringify({
        planId, subscriptionId: subscriptionId || null, network: cryptoNetwork, asset: cryptoAsset,
        expectedOfferId: quote.expectedOfferId ?? null, expectedPriceCents: quote.expectedPriceCents ?? null,
      });
      const key = cryptoIntentKey && cryptoIntentFingerprint === fingerprint
        ? cryptoIntentKey
        : newIdempotencyKey("crypto-sub-intent");
      setCryptoIntentKey(key);
      setCryptoIntentFingerprint(fingerprint);
      const result = await api("/api/billing/subscriptions/crypto-intent", {
        method: "POST", auth: true,
        headers: { "Idempotency-Key": key },
        body: JSON.stringify({ planId, network: cryptoNetwork, asset: cryptoAsset, ...quote, ...(subscriptionId ? { subscriptionId } : {}) }),
      });
      if (!result?.ok) throw new Error(result?.error || "No se pudo crear la factura cripto.");
      setCryptoIntent(result);
      // Keep the idempotency key while this invoice remains in the UI. Clearing
      // it immediately would allow a second click to create a duplicate crypto
      // invoice for the same plan/network/asset before the first one is settled.
      setMessage("Factura creada. Envía exactamente el importe indicado y la red seleccionada.");
    } catch (error) {
      const reason = error instanceof Error ? error.message : "";
      setMessage(reason === "offer_no_longer_available"
        ? "La promoción cambió o agotó sus plazas antes de completar la compra. No se creó la factura; actualiza los planes y vuelve a intentarlo."
        : reason || "No se pudo crear la factura cripto.");
    } finally { setCryptoBusy(false); }
  }

  function resumeCryptoInvoice(invoice: any) {
    let meta = invoice?.meta_json ?? invoice?.metaJson ?? {};
    if (typeof meta === "string") {
      try { meta = JSON.parse(meta); } catch { meta = {}; }
    }
    const cryptoMeta = meta && typeof meta === "object" ? (meta as any).crypto : null;
    if (!cryptoMeta || !cryptoMeta.walletAddress || !cryptoMeta.network || !cryptoMeta.asset) {
      setMessage("La factura no contiene los datos necesarios para recuperar el pago cripto. Contacta con soporte antes de enviar otra transferencia.");
      return;
    }
    setCryptoNetwork(String(cryptoMeta.network));
    setCryptoAsset(String(cryptoMeta.asset));
    setCryptoIntent({
      invoiceId: String(invoice.id), network: String(cryptoMeta.network),
      standard: String(cryptoMeta.standard || ""), amount: String(cryptoMeta.amount || ""),
      asset: String(cryptoMeta.asset), walletAddress: String(cryptoMeta.walletAddress),
      contract: String(cryptoMeta.contract || ""), confirmationsRequired: Number(cryptoMeta.confirmationsRequired || 0),
      expiresAt: cryptoMeta.expiresAt || null,
    });
    setCryptoTxHash(String(cryptoMeta.txHash || ""));
    setCryptoIntentKey(null);
    setCryptoIntentFingerprint(null);
    setMessage("Factura cripto recuperada. Si ya enviaste el pago, introduce el hash de esa misma transacción para consultar sus confirmaciones.");
  }

  async function verifyCryptoPayment() {
    if (!cryptoIntent?.invoiceId || !cryptoTxHash.trim() || cryptoBusy) return;
    setCryptoBusy(true); setMessage("");
    try {
      const result = await api("/api/billing/subscriptions/crypto-verify", {
        method: "POST", auth: true,
        body: JSON.stringify({ invoiceId: cryptoIntent.invoiceId, txHash: cryptoTxHash.trim() }),
      });
      if (!result?.ok) throw new Error(result?.error || result?.reason || "No se pudo verificar la transacción.");
      if (result.status === "confirmed") {
        setMessage("Pago confirmado. La suscripción está activa.");
        setCryptoIntent(null); setCryptoTxHash("");
        // This invoice is settled. Do not reuse its idempotency key for a
        // future subscription purchase with the same plan/network/asset.
        setCryptoIntentKey(null);
        setCryptoIntentFingerprint(null);
        await load();
      } else {
        setMessage("Transacción detectada. Confirmaciones: " + result.confirmations + "/" + result.required + ". Vuelve a verificar en unos minutos.");
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo verificar la transacción.");
    } finally { setCryptoBusy(false); }
  }

  if (loading) return <section className="billing-screen"><div className="credits-state" role="status">Cargando información de facturación…</div></section>;

  return (
    <section className="billing-screen">
      <header className="billing-hero">
        <div>
          <span className="eyebrow">AXYRON ATOMIC / BILLING</span>
          <h1>Control financiero.</h1>
          <p>Compra créditos, paga planes con tu saldo disponible o utiliza QvaPay y Trust Wallet. Cada operación se registra en el mismo libro de créditos.</p>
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
          <div className="billing-total"><span>Saldo disponible</span><strong>{balance == null ? "No disponible" : balance.toLocaleString()}</strong></div>
          <label className="billing-field">Cantidad de créditos
            <input type="number" min="1" max="100000" step="1" inputMode="numeric" value={credits}
              onChange={event => setCredits(event.target.value === "" ? 0 : Number(event.target.value))} />
          </label>
          <p className="billing-hint">Introduce una cantidad entera entre 1 y 100.000 créditos.</p>
          <div className="billing-total"><span>Total estimado</span><strong>{amount == null ? "No configurado" : (amount / 100).toFixed(2) + " " + currency}</strong></div>
          <button className="admin-primary" disabled={busy || !validQuantity || amount == null || amount > 10000000}
            onClick={() => {
              const key = purchaseIntentKey || newIdempotencyKey("credit-purchase");
              setPurchaseIntentKey(key);
              void action("/api/billing/credits/purchase-intent", { credits }, { "Idempotency-Key": key })
                .then((result) => { if (result?.ok) setPurchaseIntentKey(null); });
            }}>
            {busy ? "Procesando…" : "Crear factura QvaPay"}
          </button>
        </article>

        <article className="billing-card">
          <span className="admin-kicker">PLANES</span>
          <h2>Suscripciones</h2>
          <p className="billing-hint">Elige QvaPay o Trust Wallet. QvaPay abre el pago seguro; Trust Wallet requiere verificación directa en la blockchain. La suscripción solo se activa después de confirmar el pago en el servidor.</p>
          <div className="billing-crypto-selectors">
            <label className="billing-field">Red
              <select value={cryptoNetwork} onChange={event => {
                const nextNetwork = event.target.value;
                setCryptoNetwork(nextNetwork);
                if (nextNetwork === "tron" && cryptoAsset === "USDC") setCryptoAsset("USDT");
                setCryptoIntent(null);
                setCryptoIntentKey(null);
                setCryptoIntentFingerprint(null);
              }}>
                <option value="tron" disabled={!cryptoMethods.some(method => method.network === "tron")}>TRON · TRC20</option>
                <option value="ethereum" disabled={!cryptoMethods.some(method => method.network === "ethereum")}>Ethereum · ERC20</option>
                <option value="bsc" disabled={!cryptoMethods.some(method => method.network === "bsc")}>BNB Smart Chain · BEP20</option>
              </select>
            </label>
            <label className="billing-field">Moneda
              <select value={cryptoAsset} onChange={event => {
                setCryptoAsset(event.target.value);
                setCryptoIntent(null);
                setCryptoIntentKey(null);
                setCryptoIntentFingerprint(null);
              }}>
                {cryptoMethods.some(method => method.network === cryptoNetwork && method.asset === "USDT") && <option value="USDT">USDT</option>}
                {cryptoNetwork !== "tron" && cryptoMethods.some(method => method.network === cryptoNetwork && method.asset === "USDC") && <option value="USDC">USDC</option>}
              </select>
            </label>
          </div>
          {cryptoMethodsUnavailable && <p className="billing-hint">No se pudo consultar la configuración de Trust Wallet. El pago cripto permanece deshabilitado hasta confirmar la configuración real del servidor.</p>}
          {!cryptoMethodsUnavailable && !cryptoMethods.length && <p className="billing-hint">{cryptoMethodsReason === "crypto_settlement_requires_postgres" ? "Los pagos Trust Wallet requieren que el servidor use PostgreSQL para registrar y confirmar el pago. El checkout permanece deshabilitado en este entorno." : "Trust Wallet no está disponible actualmente porque no hay métodos de pago cripto configurados en el servidor."}</p>}
          {plans.length ? plans.map(plan => (
            <div className="billing-plan" key={plan.id}>
              <div>
                <strong>{plan.name}</strong>
                <span>{(Number(plan.finalPriceCents ?? plan.priceCents) / 100).toFixed(2)} {plan.currency || "USD"} / {String(plan.interval || "month").toLowerCase() === "year" ? "año" : "mes"} · {plan.includedCredits ?? plan.included_credits} créditos</span>
                {plan.offer?.label && Number(plan.normalPriceCents) > Number(plan.finalPriceCents) && (
                  <small className="billing-hint">{plan.offer.label} · antes {(Number(plan.normalPriceCents) / 100).toFixed(2)} {plan.currency || "USD"}</small>
                )}
              </div>
              <div className="billing-plan-actions">
                <button disabled={busy || cryptoBusy || String(plan.currency || "USD").toUpperCase() !== "USD" || balance == null || !Number.isSafeInteger(Number(pricing?.unitPriceCents)) || Number(pricing?.unitPriceCents) <= 0
                  || !Number.isSafeInteger(Number(plan.finalPriceCents ?? plan.priceCents)) || Number(plan.finalPriceCents ?? plan.priceCents) <= 0 || Math.ceil(Number(plan.finalPriceCents ?? plan.priceCents) / Number(pricing?.unitPriceCents)) > balance}
                  onClick={() => void buyPlanWithWallet(String(plan.id))}>
                  Pagar con saldo ({Number.isSafeInteger(Number(pricing?.unitPriceCents)) && Number(pricing?.unitPriceCents) > 0
                    ? Math.ceil(Number(plan.finalPriceCents ?? plan.priceCents) / Number(pricing.unitPriceCents)).toLocaleString() + " créditos"
                    : "precio no configurado"})
                </button>
                <button disabled={busy || cryptoBusy} onClick={() => action("/api/billing/subscriptions/checkout", {
                  planId: plan.id,
                  expectedOfferId: plan.offer?.id ?? null,
                  expectedPriceCents: Number(plan.finalPriceCents ?? plan.priceCents),
                })}>Pagar con QvaPay</button>
                <button disabled={cryptoBusy || busy || !cryptoMethods.some(method => method.network === cryptoNetwork && method.asset === cryptoAsset)} onClick={() => void createCryptoIntent(plan.id)}>{cryptoBusy ? "Creando…" : "Pagar con Trust Wallet"}</button>
              </div>
            </div>
          )) : <p className="muted">No hay planes activos disponibles.</p>}
          {cryptoIntent && <div className="billing-crypto-invoice" aria-live="polite">
            <h3>Factura de pago · {cryptoIntent.network?.toUpperCase()} / {cryptoIntent.standard}</h3>
            <p>Envía exactamente <strong>{cryptoIntent.amount} {cryptoIntent.asset}</strong> a esta dirección:</p>
            <code>{cryptoIntent.walletAddress}</code>
            <button type="button" onClick={() => { void navigator.clipboard?.writeText(String(cryptoIntent.walletAddress || "")); }}>Copiar dirección</button>
            <p>Contrato verificado: <code>{cryptoIntent.contract}</code></p>
            <p>Confirmaciones requeridas: {cryptoIntent.confirmationsRequired}. Vence: {cryptoIntent.expiresAt ? new Date(cryptoIntent.expiresAt).toLocaleString() : "—"}.</p>
            <label className="billing-field">Hash de la transacción
              <input value={cryptoTxHash} onChange={event => setCryptoTxHash(event.target.value.trim())} placeholder={cryptoIntent.network === "tron" ? "64 caracteres hexadecimales" : "0x…"} autoComplete="off" spellCheck={false} />
            </label>
            <button type="button" disabled={cryptoBusy || !cryptoTxHash.trim()} onClick={() => void verifyCryptoPayment()}>{cryptoBusy ? "Verificando…" : "Verificar pago en blockchain"}</button>
            <p className="billing-hint">No envíes otra transacción si el primer pago todavía está pendiente de confirmaciones.</p>
          </div>}
        </article>

        <article className="billing-card billing-wide">
          <span className="admin-kicker">SUSCRIPCIONES</span>
          {subs.length ? subs.map(subscription => (
            <div className="billing-row" key={subscription.id}>
              <div><strong>{subscription.planName || subscription.plan_name || subscription.planId || subscription.plan_id}</strong>
                <span>{({ active: "Activa", past_due: "Pago pendiente", canceled: "Cancelada", cancelled: "Cancelada", incomplete: "Incompleta", trialing: "Prueba" } as Record<string, string>)[String(subscription.status).toLowerCase()] || subscription.status || "Estado desconocido"} · {(() => { const end = subscription.currentPeriodEnd || subscription.current_period_end; return end && Number.isFinite(Date.parse(String(end))) ? new Date(end).toLocaleDateString() : "Fecha no disponible"; })()}</span></div>
              <div>{["active", "past_due"].includes(subscription.status) && String(subscription.planName || subscription.plan_name || "").toLowerCase() !== "free" && String(subscription.planId || subscription.plan_id || "") !== "00000000-0000-4000-8000-000000000011" && <>
                <button disabled={busy} onClick={() => action("/api/billing/subscriptions/" + subscription.id + "/renew-intent")}>Renovar con QvaPay</button>
                <button disabled={cryptoBusy || busy || !cryptoMethods.some(method => method.network === cryptoNetwork && method.asset === cryptoAsset)} onClick={() => void createCryptoIntent(String(subscription.planId || subscription.plan_id), String(subscription.id))}>Renovar con Trust Wallet</button>
                <button disabled={busy} onClick={async () => { if (window.confirm("¿Cancelar esta suscripción?")) await action("/api/billing/subscriptions/" + subscription.id + "/cancel"); }}>Cancelar</button>
              </>}</div>
            </div>
          )) : <p className="muted">Todavía no tienes suscripciones.</p>}
        </article>

        <article className="billing-card billing-wide">
          <span className="admin-kicker">MOVIMIENTOS DE CRÉDITOS</span>
          {ledgerUnavailable ? <p className="muted">No se pudo consultar el historial de movimientos. Actualiza la información para volver a intentarlo.</p> : ledgerEntries.length ? <div className="billing-ledger">
            {ledgerEntries.map((entry, index) => {
              const amount = Number(entry.amount);
              const type = String(entry.type || "").toLowerCase();
              const amountLabel = !Number.isFinite(amount) ? "—"
                : type === "reserve" ? "−" + Math.abs(amount).toLocaleString()
                : type === "consume" ? Math.abs(amount).toLocaleString() + " consumidos"
                : type === "purchase_plan" ? "−" + Math.abs(amount).toLocaleString()
                : amount > 0 ? "+" + amount.toLocaleString() : amount.toLocaleString();
              const balanceAfter = Number(entry.balance_after ?? entry.balanceAfter);
              const createdAt = entry.created_at ?? entry.createdAt;
              return <div className="billing-row" key={String(entry.id ?? index)}>
                <div><strong>{type === "consume" ? "Consumo de reserva" : type === "purchase_plan" ? "Compra de plan" : entry.type || entry.source || "Movimiento"}</strong><span>{entry.source || "—"} · {createdAt ? new Date(createdAt).toLocaleString() : "—"}</span></div>
                <div><strong>{amountLabel}</strong><span>Saldo: {Number.isFinite(balanceAfter) ? balanceAfter.toLocaleString() : "—"}</span></div>
              </div>;
            })}
          </div> : <p className="muted">No hay movimientos de créditos registrados.</p>}
        </article>

        <article className="billing-card billing-wide">
          <span className="admin-kicker">OPERACIONES Y FACTURAS</span>
          <button type="button" disabled={refreshingBilling} onClick={() => void refreshBillingState()}>
            {refreshingBilling ? "Actualizando estado…" : "Actualizar estado de pagos"}
          </button>
          {message && <p className="billing-message" role="status">{message} {last && <a href={last} target="_blank" rel="noopener noreferrer">Abrir pago seguro →</a>}</p>}
          {Array.isArray(data?.invoices) && data.invoices.length ? <div className="billing-ledger" aria-label="Facturas recientes">
            {data.invoices.map((invoice: any, index: number) => {
              const amountCents = Number(invoice.amount_cents ?? invoice.amountCents);
              const createdAt = invoice.created_at ?? invoice.createdAt;
              const invoiceId = String(invoice.id || "");
              const status = String(invoice.status || "unknown").toLowerCase();
              const rawMeta = invoice.meta_json ?? invoice.metaJson;
              let meta: any = {};
              try { meta = typeof rawMeta === "string" ? JSON.parse(rawMeta) : (rawMeta || {}); } catch { meta = {}; }
              let paymentUrl = "";
              try {
                const candidate = typeof meta.paymentUrl === "string" ? meta.paymentUrl : "";
                const url = new URL(candidate);
                if (url.protocol === "https:") paymentUrl = url.href;
              } catch {}
              const providerStatus = String(meta.providerStatus || "");
              const statusLabel = status === "paid" ? "Pagada" : status === "pending" ? "Pendiente" : status === "canceled" || status === "cancelled" ? "Cancelada" : status;
              const providerLabel = providerStatus && providerStatus !== status ? " · " + providerStatus : "";
              return <div className="billing-row" key={invoiceId || index}>
                <div><strong>{invoice.kind === "subscription" ? "Suscripción" : invoice.kind === "credits" ? "Compra de créditos" : invoice.kind || "Factura"}</strong>
                  <span>{createdAt && Number.isFinite(Date.parse(String(createdAt))) ? new Date(createdAt).toLocaleString() : "Fecha no disponible"} · {String(invoice.provider || "Proveedor no indicado")}{providerLabel}</span>
                  <span title={invoiceId}>{invoiceId ? "Factura " + invoiceId.slice(0, 8) : "ID no disponible"}</span></div>
                <div><strong>{Number.isSafeInteger(amountCents) ? new Intl.NumberFormat("es-US", { style: "currency", currency: String(invoice.currency || "USD") }).format(amountCents / 100) : "Importe no disponible"}</strong><span>{statusLabel}</span>
                  {paymentUrl && status === "pending" && <a className="billing-payment-link" href={paymentUrl} target="_blank" rel="noopener noreferrer">Abrir pago seguro →</a>}
                  {invoice.provider === "trust_wallet" && status === "pending" && <button type="button" onClick={() => resumeCryptoInvoice(invoice)}>Retomar verificación cripto</button>}
                </div>
              </div>;
            })}
          </div> : <p className="muted">No hay facturas registradas.</p>}
          <details className="billing-details"><summary>Ver respuesta técnica de facturación</summary><pre>{JSON.stringify(data, null, 2)}</pre></details>
        </article>
      </div>
    </section>
  );
}
