import {
  formatQuota,
  formatQuotaValue,
  type ComputeQuota,
  type ComputeQuotaWindow,
} from "../../lib/compute";

type Props = {
  quota: ComputeQuota | null;
  loading?: boolean;
};

function windowLabel(window: ComputeQuotaWindow): string {
  return window.kind === "monthly" ? "Cuota mensual" : "Cuota diaria";
}

function Meter({ window }: { window: ComputeQuotaWindow }) {
  if (window.limit == null) return null;
  const consumed = Math.max(0, Math.min(window.used, window.limit));
  const percent = window.limit > 0 ? Math.round((consumed / window.limit) * 100) : 0;
  const label = `${windowLabel(window)}: ${formatQuotaValue(window.used)} de ${formatQuotaValue(window.limit)} trabajos usados`;
  return (
    <div className="cmp-quota-meter">
      <div className="cmp-quota-head">
        <span>{windowLabel(window)}</span>
        <span className="cmp-quota-value">
          {formatQuotaValue(window.used)} / {formatQuotaValue(window.limit)}
        </span>
      </div>
      <div
        className="cmp-quota-track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={window.limit}
        aria-valuenow={consumed}
        aria-valuetext={`${consumed} de ${window.limit} usados${window.remaining != null ? `, ${window.remaining} restantes` : ""}`}
      >
        <span className="cmp-quota-fill" style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} />
      </div>
      <p className="cmp-quota-remaining">
        {window.remaining != null
          ? `${formatQuotaValue(window.remaining)} restantes`
          : "Sin límite configurado"}
        {window.reserved > 0 ? ` · ${formatQuotaValue(window.reserved)} reservados` : ""}
      </p>
    </div>
  );
}

/** Mide la cuota real; si no hay límite explícito muestra texto neutro, no una barra inventada. */
export function QuotaMeter({ quota, loading = false }: Props) {
  if (loading) {
    return (
      <div className="cmp-quota cmp-quota-neutral" role="status" aria-busy="true">
        Consultando cuota…
      </div>
    );
  }

  if (!quota) {
    return (
      <div className="cmp-quota cmp-quota-neutral">
        <p>Cuota no disponible.</p>
      </div>
    );
  }

  const hasMeter = quota.enabled && quota.policyConfigured && Boolean(quota.daily?.limit != null || quota.monthly?.limit != null);

  return (
    <div className={`cmp-quota${quota.exhausted ? " is-exhausted" : ""}`}>
      <div className="cmp-quota-head">
        <span>Cuota de trabajos</span>
        <span className={`cmp-badge cmp-badge-${quota.exhausted ? "danger" : "success"}`}>
          {quota.exhausted ? "Agotada" : "Disponible"}
        </span>
      </div>
      {hasMeter ? (
        <>
          {quota.daily && <Meter window={quota.daily} />}
          {quota.monthly && <Meter window={quota.monthly} />}
        </>
      ) : (
        <p className="cmp-quota-neutral-text">{formatQuota(quota)}</p>
      )}
      {quota.exhausted && (
        <p className="cmp-quota-exhausted" role="status">
          {quota.exhaustedWindow === "monthly"
            ? "Cuota mensual agotada. El envío está bloqueado hasta la siguiente ventana."
            : "Cuota diaria agotada. El envío está bloqueado hasta la siguiente ventana."}
        </p>
      )}
    </div>
  );
}
