import type { ComputeMode, ComputeModeAvailability } from "../../lib/compute";

type Props = {
  value: ComputeMode;
  onChange: (mode: ComputeMode) => void;
  availability: Record<ComputeMode, ComputeModeAvailability>;
  disabled?: boolean;
};

const MODES: Array<{ id: ComputeMode; label: string; hint: string }> = [
  { id: "free", label: "Free", hint: "Cuota gratuita incluida en tu plan actual." },
  { id: "byok", label: "BYOK", hint: "Usa tu propia clave de proveedor." },
  { id: "premium", label: "Premium", hint: "Prioridad y modelos de mayor capacidad." },
];

/** Selector de modo de ejecución con motivos visibles cuando un modo no está disponible. */
export function ModeSelector({ value, onChange, availability, disabled = false }: Props) {
  return (
    <fieldset className="cmp-modes" disabled={disabled}>
      <legend className="cmp-field-label">Modo de ejecución</legend>
      {MODES.map((mode) => {
        const state = availability[mode.id];
        const reasonId = `compute-mode-${mode.id}-reason`;
        return (
          <label
            key={mode.id}
            className={`cmp-mode${state.enabled ? "" : " is-unavailable"}${value === mode.id ? " is-selected" : ""}`}
          >
            <input
              type="radio"
              name="compute-mode"
              value={mode.id}
              checked={value === mode.id}
              disabled={!state.enabled || disabled}
              aria-describedby={reasonId}
              onChange={() => onChange(mode.id)}
            />
            <span className="cmp-mode-body">
              <strong>{mode.label}</strong>
              <span className="cmp-mode-hint">{mode.hint}</span>
              <span id={reasonId} className="cmp-mode-reason">
                {state.enabled ? "Disponible." : state.reason ?? "No disponible."}
              </span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
