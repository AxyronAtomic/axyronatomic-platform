import {
  formatTimestamp,
  jobEventLabel,
  type ComputeJobEvent,
} from "../../lib/compute";

type Props = {
  events: ComputeJobEvent[];
};

function eventDate(event: ComputeJobEvent): string {
  return formatTimestamp(event.createdAtMs);
}

function isoDate(event: ComputeJobEvent): string | undefined {
  if (event.createdAtMs == null || !Number.isFinite(event.createdAtMs)) return undefined;
  const date = new Date(event.createdAtMs);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Línea de tiempo cronológica de eventos del trabajo. */
export function JobTimeline({ events }: Props) {
  const ordered = [...events].sort((a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0));

  return (
    <ol className="cmp-timeline">
      {ordered.map((event) => (
        <li key={event.id} className="cmp-timeline-item">
          <span className="cmp-timeline-dot" aria-hidden="true" />
          <div className="cmp-timeline-body">
            <strong>{jobEventLabel(event.eventType)}</strong>
            <time dateTime={isoDate(event)}>{eventDate(event)}</time>
            {event.reason && <span className="cmp-timeline-reason">{event.reason}</span>}
          </div>
        </li>
      ))}
    </ol>
  );
}
