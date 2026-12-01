import { useState } from "react";
import { api } from "../lib/api";

type Props = { plans: any[]; offers: any[]; onRefresh: () => void };

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function money(cents: unknown, currency: unknown): string {
  return new Intl.NumberFormat("es-US", { style: "currency", currency: String(currency || "USD"), maximumFractionDigits: 2 }).format(num(cents) / 100);
}

function localInput(value: unknown): string {
  const d = new Date(value as any);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function planFeatures(raw: any): string {
  const value = raw?.features_json ?? raw?.featuresJson ?? raw?.features;
  if (Array.isArray(value)) return value.join("\n");
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.join("\n") : "";
    } catch {
      return value.split("\n").map((line) => line.trim()).filter(Boolean).join("\n");
    }
  }
  return "";
}

function promoFromDiscount(priceCents: number, discountType: string, discountValue: number): number {
  const price = Math.max(0, Math.round(priceCents));
  const value = Math.max(0, discountValue);
  if (discountType === "percent") return Math.max(0, Math.round(price * (100 - Math.min(100, value)) / 100));
  return Math.max(0, price - value);
}

function planPriceCents(plans: any[], planId: unknown): number {
  const plan = plans.find((item) => String(item.id) === String(planId));
  return num(plan?.price_cents ?? plan?.priceCents);
}

export function AdminCommercial({ plans, offers, onRefresh }: Props) {
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [planDraft, setPlanDraft] = useState<any>(null);
  const [offerDraft, setOfferDraft] = useState<any>(null);

  async function send(path: string, method: "POST" | "PATCH", body: unknown): Promise<boolean> {
    setBusy(true);
    setMsg("");
    try {
      const result = await api(path, { method, auth: true, body: JSON.stringify(body) });
      if (result?.ok === false) {
        setMsg(String(result.error || "error"));
        return false;
      }
      onRefresh();
      return true;
    } catch (error) {
      setMsg(String(error));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function startPlan(plan?: any) {
    setPlanDraft(plan ? {
      id: plan.id,
      name: String(plan.name ?? ""),
      description: String(plan.description ?? ""),
      priceCents: num(plan.price_cents ?? plan.priceCents),
      interval: String(plan.interval ?? "month"),
      includedCredits: num(plan.included_credits ?? plan.includedCredits),
      sortOrder: num(plan.sort_order ?? plan.sortOrder),
      productKey: String(plan.product_key ?? plan.productKey ?? ""),
      features: planFeatures(plan),
      active: plan.active === true || plan.active === 1,
      contractable: plan.contractable === true || plan.contractable === 1,
    } : {
      id: null, name: "", description: "", priceCents: 0, interval: "month",
      includedCredits: 0, sortOrder: 0, productKey: "", features: "",
      active: false, contractable: false,
    });
  }

  async function savePlan() {
    const d = planDraft;
    const body = {
      name: d.name,
      description: d.description || null,
      priceCents: num(d.priceCents),
      interval: d.interval,
      includedCredits: num(d.includedCredits),
      sortOrder: num(d.sortOrder),
      productKey: d.productKey || null,
      features: String(d.features).split("\n").map((line: string) => line.trim()).filter(Boolean),
      active: Boolean(d.active),
      contractable: Boolean(d.contractable),
    };
    const ok = await send(d.id ? `/api/admin/plans/${d.id}` : "/api/admin/plans", d.id ? "PATCH" : "POST", body);
    if (ok) {
      setPlanDraft(null);
      setMsg(d.id ? "Plan actualizado." : "Plan creado.");
    }
  }

  function startOffer(planId: string, offer?: any) {
    const now = Date.now();
    const price = planPriceCents(plans, planId);
    const promo = num(offer?.promo_price_cents ?? offer?.promoPriceCents);
    setOfferDraft(offer ? {
      id: offer.id,
      planId,
      label: String(offer.label ?? ""),
      discountType: String(offer.discount_type ?? offer.discountType ?? "fixed"),
      discountValue: num(offer.discount_value ?? offer.discountValue) || Math.max(0, price - promo),
      startsAt: localInput(offer.starts_at ?? offer.startsAt),
      endsAt: localInput(offer.ends_at ?? offer.endsAt),
      code: String(offer.code ?? ""),
      maxRedemptions: offer.max_redemptions ?? offer.maxRedemptions ?? "",
      active: offer.active === true || offer.active === 1,
    } : {
      id: null, planId, label: "", discountType: "fixed", discountValue: 0,
      startsAt: localInput(now), endsAt: localInput(now + 30 * 86400_000),
      code: "", maxRedemptions: "", active: true,
    });
  }

  async function saveOffer() {
    const d = offerDraft;
    const price = planPriceCents(plans, d.planId);
    const body = {
      planId: d.planId,
      label: d.label,
      promoPriceCents: promoFromDiscount(price, d.discountType, num(d.discountValue)),
      discountType: d.discountType,
      discountValue: num(d.discountValue),
      startsAt: new Date(d.startsAt).toISOString(),
      endsAt: new Date(d.endsAt).toISOString(),
      code: d.code ? d.code : null,
      maxRedemptions: d.maxRedemptions === "" ? null : num(d.maxRedemptions),
      active: Boolean(d.active),
    };
    const ok = d.id
      ? await send(`/api/admin/offers/${d.id}`, "PATCH", { ...body, planId: undefined })
      : await send("/api/admin/offers", "POST", body);
    if (ok) {
      setOfferDraft(null);
      setMsg(d.id ? "Oferta actualizada." : "Oferta creada.");
    }
  }

  async function toggleOffer(offer: any) {
    const active = !(offer.active === true || offer.active === 1);
    if (await send(`/api/admin/offers/${offer.id}`, "PATCH", { active })) setMsg(active ? "Oferta activada." : "Oferta desactivada.");
  }

  return (
    <div className="admin-commercial">
      <div className="admin-card-head">
        <div><span className="admin-kicker">01 · COMERCIAL</span><h2>Planes y ofertas</h2></div>
        <button className="admin-primary" type="button" onClick={() => startPlan()} disabled={busy}>Nuevo plan <span>↗</span></button>
      </div>
      <p className="muted">Precio, créditos y visibilidad son la única fuente de verdad; el checkout resuelve el importe en el backend. Publicado = <code>active</code>. Contratable = <code>contractable</code> (requiere publicado, créditos &gt; 0 y periodo mensual).</p>
      {msg && <p className="muted" role="status">{msg}</p>}

      {planDraft && (
        <div className="admin-form-grid">
          <label>Nombre<input value={planDraft.name} onChange={(e) => setPlanDraft({ ...planDraft, name: e.target.value })} /></label>
          <label>Precio (centavos)<input type="number" min={1} value={planDraft.priceCents} onChange={(e) => setPlanDraft({ ...planDraft, priceCents: Number(e.target.value) })} /></label>
          <label>Periodo<select value={planDraft.interval} onChange={(e) => setPlanDraft({ ...planDraft, interval: e.target.value })}><option value="month">Mensual</option><option value="year">Anual</option></select></label>
          <label>Créditos incluidos<input type="number" min={0} value={planDraft.includedCredits} onChange={(e) => setPlanDraft({ ...planDraft, includedCredits: Number(e.target.value) })} /></label>
          <label>Orden<input type="number" min={0} value={planDraft.sortOrder} onChange={(e) => setPlanDraft({ ...planDraft, sortOrder: Number(e.target.value) })} /></label>
          <label>Clave de producto<input value={planDraft.productKey} onChange={(e) => setPlanDraft({ ...planDraft, productKey: e.target.value })} placeholder="se deriva del nombre si se deja vacío" /></label>
          <label>Descripción<input value={planDraft.description} onChange={(e) => setPlanDraft({ ...planDraft, description: e.target.value })} /></label>
          <label>Características (una por línea)<textarea rows={4} value={planDraft.features} onChange={(e) => setPlanDraft({ ...planDraft, features: e.target.value })} /></label>
          <label><input type="checkbox" checked={planDraft.active} onChange={(e) => setPlanDraft({ ...planDraft, active: e.target.checked, contractable: e.target.checked ? planDraft.contractable : false })} /> Publicado</label>
          <label><input type="checkbox" checked={planDraft.contractable} disabled={!planDraft.active} onChange={(e) => setPlanDraft({ ...planDraft, contractable: e.target.checked })} /> Contratable</label>
          <div>
            <button className="admin-primary" type="button" onClick={() => void savePlan()} disabled={busy || !planDraft.name || num(planDraft.priceCents) <= 0}>Guardar plan</button>
            <button className="admin-secondary" type="button" onClick={() => setPlanDraft(null)} disabled={busy}>Cancelar</button>
          </div>
        </div>
      )}

      <div className="admin-list">
        {plans.length === 0 && <p className="muted">Sin planes en el catálogo.</p>}
        {plans.map((plan) => {
          const planOffers = offers.filter((offer) => String(offer.plan_id ?? offer.planId) === String(plan.id));
          return (
            <div className="admin-item" key={plan.id}>
              <div>
                <strong>{plan.name}</strong>
                <small>
                  {money(plan.price_cents ?? plan.priceCents, plan.currency)} / {String(plan.interval) === "year" ? "año" : "mes"} · {num(plan.included_credits ?? plan.includedCredits)} créditos ·{" "}
                  {plan.active ? "publicado" : "oculto"}{plan.contractable ? " · contratable" : ""}
                </small>
              </div>
              <div>
                <button className="admin-secondary" type="button" onClick={() => startPlan(plan)} disabled={busy}>Editar</button>
                <button className="admin-secondary" type="button" onClick={() => startOffer(String(plan.id))} disabled={busy}>Nueva oferta</button>
              </div>
              {planOffers.map((offer: any) => {
                const active = offer.active === true || offer.active === 1;
                return (
                  <div className="admin-item" key={offer.id}>
                    <div>
                      <small>
                        {active ? "●" : "○"} <strong>{offer.label}</strong> · {money(offer.promo_price_cents ?? offer.promoPriceCents, plan.currency)} (antes {money(offer.original_price_cents ?? offer.originalPriceCents, plan.currency)})
                        {" "}· {localInput(offer.starts_at ?? offer.startsAt)} → {localInput(offer.ends_at ?? offer.endsAt)}
                        {offer.code ? ` · código ${offer.code}` : ""}
                      </small>
                    </div>
                    <div>
                      <button className="admin-secondary" type="button" onClick={() => startOffer(String(plan.id), offer)} disabled={busy}>Editar</button>
                      <button className="admin-secondary" type="button" onClick={() => void toggleOffer(offer)} disabled={busy}>{active ? "Desactivar" : "Activar"}</button>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>

      {offerDraft && (
        <div className="admin-form-grid">
          <label>Plan<select value={offerDraft.planId} disabled={Boolean(offerDraft.id)} onChange={(e) => setOfferDraft({ ...offerDraft, planId: e.target.value })}>{plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}</select></label>
          <label>Etiqueta<input value={offerDraft.label} onChange={(e) => setOfferDraft({ ...offerDraft, label: e.target.value })} /></label>
          <label>Descuento<select value={offerDraft.discountType} onChange={(e) => setOfferDraft({ ...offerDraft, discountType: e.target.value })}><option value="fixed">Importe fijo (centavos)</option><option value="percent">Porcentaje (%)</option></select></label>
          <label>{offerDraft.discountType === "percent" ? "Valor (%)" : "Valor (centavos)"}<input type="number" min={1} max={offerDraft.discountType === "percent" ? 99 : undefined} value={offerDraft.discountValue} onChange={(e) => setOfferDraft({ ...offerDraft, discountValue: Number(e.target.value) })} /></label>
          <label>Precio final<output>{money(promoFromDiscount(planPriceCents(plans, offerDraft.planId), offerDraft.discountType, num(offerDraft.discountValue)), plans.find((p) => String(p.id) === String(offerDraft.planId))?.currency)}</output></label>
          <label>Inicio<input type="datetime-local" value={offerDraft.startsAt} onChange={(e) => setOfferDraft({ ...offerDraft, startsAt: e.target.value })} /></label>
          <label>Fin<input type="datetime-local" value={offerDraft.endsAt} onChange={(e) => setOfferDraft({ ...offerDraft, endsAt: e.target.value })} /></label>
          <label>Código (opcional)<input value={offerDraft.code} onChange={(e) => setOfferDraft({ ...offerDraft, code: e.target.value })} placeholder="sin código = se aplica sola" /></label>
          <label>Máx. canjes (opcional)<input type="number" min={1} value={offerDraft.maxRedemptions} onChange={(e) => setOfferDraft({ ...offerDraft, maxRedemptions: e.target.value })} /></label>
          <label><input type="checkbox" checked={offerDraft.active} onChange={(e) => setOfferDraft({ ...offerDraft, active: e.target.checked })} /> Activa</label>
          <div>
            <button className="admin-primary" type="button" onClick={() => void saveOffer()} disabled={busy || !offerDraft.label || !offerDraft.startsAt || !offerDraft.endsAt || (() => { const price = planPriceCents(plans, offerDraft.planId); const promo = promoFromDiscount(price, offerDraft.discountType, num(offerDraft.discountValue)); return promo <= 0 || promo >= price; })()}>Guardar oferta</button>
            <button className="admin-secondary" type="button" onClick={() => setOfferDraft(null)} disabled={busy}>Cancelar</button>
          </div>
        </div>
      )}
    </div>
  );
}
