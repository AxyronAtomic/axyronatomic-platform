import { computeErrorMessage } from "../../lib/compute";

type Props = {
  code?: string | null;
  message?: string | null;
  requestId?: string | null;
  onRetry?: () => void;
  retryLabel?: string;
};

/** Aviso de error con mensaje legible por código y la referencia de la petición. */
export function ErrorNotice({ code, message, requestId, onRetry, retryLabel = "Reintentar" }: Props) {
  const text = message && !code ? message : computeErrorMessage(code, requestId);
  return (
    <div className="cmp-notice cmp-notice-error" role="alert">
      <p>{text}</p>
      {code && <p className="cmp-notice-code">Código: <code>{code}</code></p>}
      {requestId && (
        <details className="cmp-notice-details">
          <summary>Referencia de la petición</summary>
          <code>{requestId}</code>
        </details>
      )}
      {onRetry && (
        <button type="button" className="cmp-button cmp-button-quiet" onClick={onRetry}>
          {retryLabel}
        </button>
      )}
    </div>
  );
}
