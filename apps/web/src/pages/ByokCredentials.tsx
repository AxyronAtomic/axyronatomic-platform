import { FormEvent, useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import {
  BYOK_ERROR_MESSAGES,
  byokErrorMessage,
  formatCredentialTimestamp,
  newIdempotencyKey,
  providerName,
  type ByokCredential as Credential,
  type ByokErrorState as ErrorState,
  type ByokProvider as Provider,
} from "../lib/byok";

/**
 * BYOK credential management (Carrera 7 — frontend).
 *
 * The backend already exposes create/list/rotate/revoke/validate under
 * /api/model-engine. This screen only ever handles credential metadata: the
 * secret is sent once over HTTPS and never rendered back. When the feature
 * flags are off, the endpoints answer 503 and the UI explains the real state
 * instead of pretending the feature is available.
 */

export function ByokCredentials() {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<ErrorState | null>(null);

  const [providerId, setProviderId] = useState("");
  const [label, setLabel] = useState("");
  const [secret, setSecret] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<ErrorState | null>(null);
  const [notice, setNotice] = useState("");

  const [busyId, setBusyId] = useState("");
  const [rotatingId, setRotatingId] = useState("");
  const [rotateSecret, setRotateSecret] = useState("");
  const [rotateLabel, setRotateLabel] = useState("");
  const [actionError, setActionError] = useState<ErrorState | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [providerResult, credentialResult] = await Promise.all([
        api<{ providers?: Provider[] }>("/api/model-engine/providers", { auth: true }),
        api<{ credentials?: Credential[] }>("/api/model-engine/credentials?status=all", { auth: true }),
      ]);
      if (!providerResult.ok) {
        setProviders([]);
        setLoadError({ code: providerResult.error, requestId: providerResult.requestId });
        setCredentials([]);
        return;
      }
      const nextProviders = Array.isArray(providerResult.providers) ? providerResult.providers : [];
      setProviders(nextProviders);
      setProviderId((current) => (nextProviders.some((provider) => provider.id === current) ? current : nextProviders[0]?.id || ""));

      if (!credentialResult.ok) {
        setCredentials([]);
        setLoadError({ code: credentialResult.error, requestId: credentialResult.requestId });
        return;
      }
      setCredentials(Array.isArray(credentialResult.credentials) ? credentialResult.credentials : []);
    } catch (error) {
      setProviders([]);
      setCredentials([]);
      setLoadError({ message: error instanceof Error ? error.message : "No se pudo cargar el estado de BYOK." });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const activeCredentials = credentials.filter((credential) => credential.status === "active");
  const revokedCredentials = credentials.filter((credential) => credential.status === "revoked");
  const providersAvailable = providers.length > 0;

  async function createCredential(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const cleanLabel = label.trim();
    if (!providerId) { setFormError({ message: "Selecciona un proveedor autorizado." }); return; }
    if (!cleanLabel || cleanLabel.length > 80) { setFormError({ message: BYOK_ERROR_MESSAGES.invalid_credential_label }); return; }
    if (!secret || secret.length > 8192) { setFormError({ message: BYOK_ERROR_MESSAGES.invalid_credential_secret }); return; }

    setSubmitting(true);
    setFormError(null);
    setNotice("");
    try {
      const result = await api<{ credential?: Credential }>("/api/model-engine/credentials", {
        method: "POST",
        auth: true,
        headers: { "idempotency-key": newIdempotencyKey() },
        body: JSON.stringify({ providerId, label: cleanLabel, secret }),
      });
      if (!result.ok || !result.credential) {
        setFormError({ code: result.error, requestId: result.requestId });
        return;
      }
      setCredentials((current) => [result.credential as Credential, ...current]);
      setSecret("");
      setLabel("");
      setNotice("Credencial cifrada y registrada. La clave no se vuelve a mostrar.");
    } catch (error) {
      setFormError({ message: error instanceof Error ? error.message : "No se pudo registrar la credencial." });
    } finally {
      setSubmitting(false);
    }
  }

  async function rotateCredential(id: string) {
    if (busyId) return;
    if (!rotateSecret || rotateSecret.length > 8192) {
      setActionError({ message: BYOK_ERROR_MESSAGES.invalid_credential_secret });
      return;
    }
    setBusyId(id);
    setActionError(null);
    setNotice("");
    try {
      const body: Record<string, string> = { secret: rotateSecret };
      const cleanLabel = rotateLabel.trim();
      if (cleanLabel) body.label = cleanLabel;
      const result = await api<{ credential?: Credential }>(
        `/api/model-engine/credentials/${encodeURIComponent(id)}/rotate`,
        {
          method: "POST",
          auth: true,
          headers: { "idempotency-key": newIdempotencyKey() },
          body: JSON.stringify(body),
        },
      );
      if (!result.ok || !result.credential) {
        setActionError({ code: result.error, requestId: result.requestId });
        return;
      }
      const updated = result.credential;
      setCredentials((current) => current.map((credential) => (credential.id === id ? updated : credential)));
      setRotatingId("");
      setRotateSecret("");
      setRotateLabel("");
      setNotice("Clave rotada. La versión anterior queda descifrable solo para auditoría interna.");
    } catch (error) {
      setActionError({ message: error instanceof Error ? error.message : "No se pudo rotar la credencial." });
    } finally {
      setBusyId("");
    }
  }

  async function revokeCredential(id: string) {
    if (busyId) return;
    if (typeof window !== "undefined" && !window.confirm("¿Revocar esta credencial? La clave dejará de estar disponible para inferencia.")) return;
    setBusyId(id);
    setActionError(null);
    setNotice("");
    try {
      const result = await api<{ credential?: Credential }>(
        `/api/model-engine/credentials/${encodeURIComponent(id)}/revoke`,
        { method: "POST", auth: true },
      );
      if (!result.ok || !result.credential) {
        setActionError({ code: result.error, requestId: result.requestId });
        return;
      }
      const updated = result.credential;
      setCredentials((current) => current.map((credential) => (credential.id === id ? updated : credential)));
      setNotice("Credencial revocada. La clave cifrada se conserva solo como registro de auditoría.");
    } catch (error) {
      setActionError({ message: error instanceof Error ? error.message : "No se pudo revocar la credencial." });
    } finally {
      setBusyId("");
    }
  }

  async function validateCredential(id: string) {
    if (busyId) return;
    setBusyId(id);
    setActionError(null);
    setNotice("");
    try {
      const result = await api(`/api/model-engine/credentials/${encodeURIComponent(id)}/validate`, {
        method: "POST",
        auth: true,
      });
      if (!result.ok) {
        setActionError({ code: result.error, requestId: result.requestId });
        return;
      }
      setNotice("El proveedor confirmó la credencial.");
    } catch (error) {
      setActionError({ message: error instanceof Error ? error.message : "No se pudo validar la credencial." });
    } finally {
      setBusyId("");
    }
  }

  return (
    <section className="byok-screen">
      <style>{`
        .byok-screen{max-width:1120px;margin:0 auto;padding:26px 0 50px;color:var(--text)}
        .byok-hero{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;padding:26px 0 30px;border-bottom:1px solid var(--line)}
        .byok-hero h1{margin:0;font-size:clamp(2.1rem,4.6vw,3.4rem);letter-spacing:-.07em;line-height:1.04}
        .byok-hero p{max-width:640px;color:var(--muted);font-size:.85rem;line-height:1.8;margin:16px 0 0}
        .byok-chip{padding:9px 12px;border:1px solid rgba(140,232,255,.22);background:rgba(140,232,255,.05);color:#a8dce8;font:500 .56rem var(--mono);letter-spacing:.1em;white-space:nowrap}
        .byok-chip.is-off{border-color:rgba(201,165,106,.32);background:rgba(201,165,106,.06);color:#d8bc86}
        .byok-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(300px,.8fr);gap:18px;margin-top:22px;align-items:start}
        .byok-panel{min-width:0;border:1px solid var(--line);background:linear-gradient(145deg,rgba(17,25,38,.94),rgba(8,13,22,.97))}
        .byok-panel-head{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:16px 18px;border-bottom:1px solid var(--line);font:500 .55rem var(--mono);letter-spacing:.12em;color:#8fa2b8}
        .byok-panel-head b{color:var(--accent);font-weight:500}
        .byok-body{padding:18px}
        .byok-field{display:block;margin-bottom:14px}
        .byok-field span{display:block;margin:0 0 7px;color:#91a5ba;font:500 .55rem var(--mono);letter-spacing:.1em;text-transform:uppercase}
        .byok-field input,.byok-field select{display:block;width:100%;border:1px solid rgba(151,178,211,.2);border-radius:5px;background:#080f19;color:var(--text);padding:11px 12px;font: .8rem/1.6 "Manrope",sans-serif;outline:none}
        .byok-field input:focus,.byok-field select:focus{border-color:var(--accent);box-shadow:0 0 0 2px rgba(140,232,255,.18)}
        .byok-help{margin:7px 0 0;color:#74879c;font-size:.62rem;line-height:1.6}
        .byok-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:14px}
        .byok-primary{min-height:42px;padding:0 17px;border:1px solid var(--accent);border-radius:4px;background:var(--accent);color:#07111a;font-size:.72rem;font-weight:800;cursor:pointer}
        .byok-primary:disabled{opacity:.45;cursor:not-allowed}
        .byok-ghost{min-height:34px;padding:0 11px;border:1px solid rgba(151,178,211,.24);border-radius:4px;background:transparent;color:#b9c9dc;font:600 .62rem var(--mono);letter-spacing:.05em;cursor:pointer}
        .byok-ghost:disabled{opacity:.5;cursor:not-allowed}
        .byok-danger{border-color:rgba(214,119,119,.4);color:#e0a3a3}
        .byok-alert{margin:14px 0 0;padding:11px 13px;border:1px solid rgba(201,165,106,.3);background:rgba(201,165,106,.06);color:#e0c48f;font-size:.7rem;line-height:1.6}
        .byok-alert.is-ok{border-color:rgba(120,200,150,.32);background:rgba(120,200,150,.06);color:#a9d9b9}
        .byok-alert.is-error{border-color:rgba(214,119,119,.34);background:rgba(214,119,119,.065);color:#e6b1b1}
        .byok-list{list-style:none;margin:0;padding:0;display:grid;gap:10px}
        .byok-item{border:1px solid rgba(151,178,211,.16);background:rgba(255,255,255,.014);padding:14px}
        .byok-item-top{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
        .byok-item-top strong{display:block;font-size:.82rem;letter-spacing:-.01em}
        .byok-item-top small{display:block;margin-top:3px;color:#7e92a8;font: .58rem var(--mono);letter-spacing:.05em}
        .byok-badge{padding:4px 8px;border:1px solid rgba(120,200,150,.3);color:#a9d9b9;font:500 .52rem var(--mono);letter-spacing:.07em;white-space:nowrap}
        .byok-badge.is-revoked{border-color:rgba(214,119,119,.34);color:#d9a0a0}
        .byok-meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 14px;margin:11px 0 0;color:#8094aa;font-size:.6rem;line-height:1.55}
        .byok-meta b{color:#a9bacd;font-weight:600}
        .byok-item-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
        .byok-empty{margin:0;padding:18px;border:1px dashed rgba(151,178,211,.2);color:#7e92a8;font-size:.72rem;line-height:1.7}
        .byok-subhead{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:20px 0 9px}
        .byok-subhead h2{margin:0;font-size:.72rem;letter-spacing:.12em;color:#8fa2b8;font-weight:600;text-transform:uppercase}
        .byok-rotate{margin-top:12px;padding:12px;border:1px solid rgba(140,232,255,.18);background:rgba(140,232,255,.03)}
        .byok-note{margin:10px 0 0;color:#6f8399;font-size:.58rem;line-height:1.65}
        @media(max-width:860px){.byok-grid{grid-template-columns:1fr}.byok-hero{align-items:flex-start;flex-direction:column}.byok-chip{white-space:normal}.byok-meta{grid-template-columns:1fr}}
      `}</style>

      <div className="byok-hero">
        <div>
          <h1>Claves de proveedor</h1>
          <p>
            Conecta tu propia clave de proveedor para el motor de modelos. AXYRON solo guarda
            metadatos y el secreto cifrado con AES-256-GCM; la clave nunca se devuelve al navegador.
          </p>
        </div>
        <div className={`byok-chip${providersAvailable ? "" : " is-off"}`}>
          {loading ? "VERIFICANDO…" : providersAvailable ? `${providers.length} PROVEEDOR${providers.length === 1 ? "" : "ES"} AUTORIZADO${providers.length === 1 ? "" : "S"}` : "BYOK NO HABILITADO"}
        </div>
      </div>

      {loadError && <p className="byok-alert is-error" role="alert">{byokErrorMessage(loadError)}</p>}
      {notice && <p className="byok-alert is-ok" role="status">{notice}</p>}
      {actionError && <p className="byok-alert is-error" role="alert">{byokErrorMessage(actionError)}</p>}

      <div className="byok-grid">
        <div className="byok-panel">
          <div className="byok-panel-head"><span>CREDENCIALES</span><b>{activeCredentials.length} ACTIVA{activeCredentials.length === 1 ? "" : "S"}</b></div>
          <div className="byok-body">
            {loading && <p className="byok-empty">Cargando credenciales…</p>}
            {!loading && activeCredentials.length === 0 && (
              <p className="byok-empty">
                {providersAvailable
                  ? "Aún no hay credenciales activas. Registra una clave para este proveedor."
                  : "No hay proveedores BYOK autorizados en este entorno, así que no es posible registrar credenciales."}
              </p>
            )}
            {!loading && activeCredentials.length > 0 && (
              <ul className="byok-list">
                {activeCredentials.map((credential) => (
                  <li className="byok-item" key={credential.id}>
                    <div className="byok-item-top">
                      <div>
                        <strong>{credential.label}</strong>
                        <small>{providerName(providers, credential.providerId)} · {credential.providerId}</small>
                      </div>
                      <span className="byok-badge">ACTIVA</span>
                    </div>
                    <div className="byok-meta">
                      <span>Huella <b>{credential.fingerprint || "—"}</b></span>
                      <span>Versión de clave <b>{credential.keyVersion || "—"}</b></span>
                      <span>Creada <b>{formatCredentialTimestamp(credential.createdAt)}</b></span>
                      <span>Validada <b>{formatCredentialTimestamp(credential.lastValidatedAt)}</b></span>
                    </div>
                    {rotatingId === credential.id ? (
                      <div className="byok-rotate">
                        <label className="byok-field">
                          <span>Nueva clave</span>
                          <input
                            type="password"
                            autoComplete="new-password"
                            value={rotateSecret}
                            maxLength={8192}
                            onChange={(event) => setRotateSecret(event.target.value)}
                          />
                        </label>
                        <label className="byok-field">
                          <span>Nueva etiqueta (opcional)</span>
                          <input
                            type="text"
                            value={rotateLabel}
                            maxLength={80}
                            onChange={(event) => setRotateLabel(event.target.value)}
                          />
                        </label>
                        <div className="byok-actions">
                          <button className="byok-primary" type="button" disabled={busyId === credential.id} onClick={() => void rotateCredential(credential.id)}>
                            {busyId === credential.id ? "Rotando…" : "Guardar nueva clave"}
                          </button>
                          <button className="byok-ghost" type="button" disabled={busyId === credential.id} onClick={() => { setRotatingId(""); setRotateSecret(""); setRotateLabel(""); }}>
                            Cancelar
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="byok-item-actions">
                        <button className="byok-ghost" type="button" disabled={busyId === credential.id} onClick={() => { setRotatingId(credential.id); setRotateSecret(""); setRotateLabel(credential.label); setActionError(null); }}>
                          Rotar
                        </button>
                        <button className="byok-ghost" type="button" disabled={busyId === credential.id} onClick={() => void validateCredential(credential.id)}>
                          {busyId === credential.id ? "Verificando…" : "Validar"}
                        </button>
                        <button className="byok-ghost byok-danger" type="button" disabled={busyId === credential.id} onClick={() => void revokeCredential(credential.id)}>
                          Revocar
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {revokedCredentials.length > 0 && (
              <>
                <div className="byok-subhead"><h2>Revocadas</h2><span className="byok-note">{revokedCredentials.length}</span></div>
                <ul className="byok-list">
                  {revokedCredentials.map((credential) => (
                    <li className="byok-item" key={credential.id}>
                      <div className="byok-item-top">
                        <div>
                          <strong>{credential.label}</strong>
                          <small>{providerName(providers, credential.providerId)} · {credential.providerId}</small>
                        </div>
                        <span className="byok-badge is-revoked">REVOCADA</span>
                      </div>
                      <div className="byok-meta">
                        <span>Revocada <b>{formatCredentialTimestamp(credential.revokedAt)}</b></span>
                        <span>Huella <b>{credential.fingerprint || "—"}</b></span>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="byok-note">
              Revocar conserva el registro cifrado para auditoría, pero impide su uso. Rotar sustituye el
              secreto y mantiene la trazabilidad de la versión anterior.
            </p>
          </div>
        </div>

        <div className="byok-panel">
          <div className="byok-panel-head"><span>NUEVA CREDENCIAL</span><b>BYOK</b></div>
          <div className="byok-body">
            {!providersAvailable && !loading ? (
              <p className="byok-empty">
                El operador no ha autorizado proveedores BYOK. Cuando lo haga, podrás registrar la clave aquí.
              </p>
            ) : (
              <form onSubmit={createCredential}>
                <label className="byok-field">
                  <span>Proveedor</span>
                  <select value={providerId} onChange={(event) => setProviderId(event.target.value)} disabled={loading || submitting}>
                    {providers.length === 0 && <option value="">Sin proveedores autorizados</option>}
                    {providers.map((provider) => (
                      <option key={provider.id} value={provider.id}>{provider.displayName} · {provider.id}</option>
                    ))}
                  </select>
                </label>
                <label className="byok-field">
                  <span>Etiqueta</span>
                  <input
                    type="text"
                    value={label}
                    maxLength={80}
                    placeholder="Cuenta principal"
                    onChange={(event) => setLabel(event.target.value)}
                    disabled={loading || submitting}
                  />
                </label>
                <label className="byok-field">
                  <span>Clave del proveedor</span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={secret}
                    maxLength={8192}
                    placeholder="Se envía una sola vez"
                    onChange={(event) => setSecret(event.target.value)}
                    disabled={loading || submitting}
                  />
                </label>
                <p className="byok-help">
                  El secreto viaja por HTTPS, se cifra en el servidor y nunca se vuelve a mostrar.
                  Solo se conserva una huella corta para que puedas identificar la credencial.
                </p>
                {formError && <p className="byok-alert is-error" role="alert">{byokErrorMessage(formError)}</p>}
                <div className="byok-actions">
                  <button className="byok-primary" type="submit" disabled={loading || submitting || !providersAvailable}>
                    {submitting ? "Registrando…" : "Registrar credencial"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
