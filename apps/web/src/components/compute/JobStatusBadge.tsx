import { jobStatusMeta } from "../../lib/compute";

type Props = {
  status?: string | null;
};

/** Insignia de estado del trabajo con etiqueta en español y tono semántico. */
export function JobStatusBadge({ status }: Props) {
  const meta = jobStatusMeta(status);
  return <span className={`cmp-badge cmp-badge-${meta.tone}`}>{meta.label}</span>;
}
