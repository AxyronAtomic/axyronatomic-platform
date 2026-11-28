import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";

export function Credits() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    else setLoading(true);
    try {
      const result = await api("/api/billing/credits", { auth: true });
      setData(result);
      if (result?.ok) setUpdatedAt(new Date());
    } catch {
      setData({ ok: false, error: "network_error" });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const rawBalance = data?.balance;
  const numericBalance = rawBalance === null || rawBalance === undefined || rawBalance === ""
    ? null
    : Number(rawBalance);
  const formattedBalance = numericBalance !== null && Number.isFinite(numericBalance)
    ? new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 }).format(numericBalance)
    : rawBalance == null ? "—" : String(rawBalance);

  if (loading) {
    return <section className="credits-screen"><div className="credits-state" role="status">Consultando tu saldo seguro…</div></section>;
  }

  if (!data?.ok) {
    return (
      <section className="credits-screen">
        <div className="credits-state credits-error" role="alert">
          <span className="eyebrow">AXYRON ATOMIC / CREDITS</span>
          <h1>Saldo privado.</h1>
          <p>{data?.status === 401 ? "Tu sesión no está activa. Inicia sesión para consultar tus créditos." : "No pudimos consultar el saldo. Tu balance no se ha modificado."}</p>
          <div className="credits-state-actions">
            {data?.status === 401
              ? <a href="/auth/login">Iniciar sesión →</a>
              : <button type="button" onClick={() => void load(true)} disabled={refreshing}>{refreshing ? "Reintentando…" : "Volver a intentar"}</button>}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="credits-screen">
      <header className="credits-hero">
        <div>
          <span className="eyebrow">AXYRON ATOMIC / CREDITS</span>
          <h1>Tu capacidad disponible.</h1>
          <p>Saldo utilizable para solicitudes de inferencia autorizadas. Los créditos se actualizan tras la confirmación de cada operación.</p>
        </div>
        <a className="credits-buy" href="/app/billing">Gestionar compras →</a>
      </header>

      <article className="credit-balance" aria-label="Saldo de créditos">
        <div className="credit-balance-head">
          <span>SALDO DISPONIBLE</span>
          <span className="credit-live"><i /> CUENTA</span>
        </div>
        <strong>{formattedBalance}</strong>
        <small>CRÉDITOS</small>
        <p>Este saldo refleja la información devuelta por tu cuenta autenticada.</p>
      </article>

      <div className="credits-toolbar">
        <span>{updatedAt ? `Última consulta: ${updatedAt.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}` : "Saldo consultado"}</span>
        <button type="button" onClick={() => void load(true)} disabled={refreshing}>
          {refreshing ? "Actualizando…" : "↻ Actualizar saldo"}
        </button>
      </div>

      <div className="credit-actions">
        <a href="/app/billing">Comprar o gestionar créditos <span>↗</span></a>
        <a href="/app/chat">Abrir inferencia privada <span>↗</span></a>
      </div>
    </section>
  );
}
