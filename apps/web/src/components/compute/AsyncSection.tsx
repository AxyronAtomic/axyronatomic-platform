import type { ReactNode } from "react";

export type AsyncSectionState = "loading" | "error" | "empty" | "ready";

type Props = {
  state: AsyncSectionState;
  loadingLabel?: string;
  error?: ReactNode;
  empty?: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  children?: ReactNode;
};

/**
 * Envoltorio de estados asíncronos homogéneo para el portal Compute.
 * - loading: role="status" + aria-busy
 * - error: role="alert" + reintento opcional
 * - empty: role="status" con mensaje honesto
 * - ready: renderiza children sin wrapper adicional
 */
export function AsyncSection({
  state,
  loadingLabel = "Cargando…",
  error,
  empty,
  onRetry,
  retryLabel = "Reintentar",
  children,
}: Props) {
  if (state === "loading") {
    return (
      <div className="cmp-state cmp-state-loading" role="status" aria-busy="true" aria-live="polite">
        <span className="cmp-spinner" aria-hidden="true" />
        <span>{loadingLabel}</span>
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className="cmp-state cmp-state-error" role="alert">
        <div className="cmp-state-body">{error ?? "No se pudo cargar esta sección."}</div>
        {onRetry && (
          <button type="button" className="cmp-button cmp-button-quiet" onClick={onRetry}>
            {retryLabel}
          </button>
        )}
      </div>
    );
  }

  if (state === "empty") {
    return (
      <div className="cmp-state cmp-state-empty" role="status">
        {empty ?? "Todavía no hay datos disponibles."}
      </div>
    );
  }

  return <>{children}</>;
}
