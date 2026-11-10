import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../lib/api";

export function AuthActionPage({ mode }: { mode: "verify" | "reset" }) {
  const [params] = useSearchParams();
  const token = params.get("token") || "";
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("Procesando...");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (mode !== "verify") return;
    if (!token) { setMessage("Falta el token de verificación."); return; }
    let active = true;
    api("/api/auth/verify-email", { method: "POST", body: JSON.stringify({ token }) })
      .then((result) => { if (active) setMessage(result.ok ? "Correo verificado correctamente. Ya puedes iniciar sesión." : "El enlace no es válido o ha caducado."); })
      .catch(() => { if (active) setMessage("No se pudo verificar el correo. Inténtalo de nuevo."); });
    return () => { active = false; };
  }, [mode, token]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!token) { setMessage("Falta el token de recuperación."); return; }
    setBusy(true);
    try {
      const result = await api("/api/auth/password-reset/confirm", {
        method: "POST",
        body: JSON.stringify({ token, password }),
      });
      setMessage(result.ok ? "Contraseña actualizada. Inicia sesión con tu nueva contraseña." : "El enlace no es válido o ha caducado.");
    } catch {
      setMessage("No se pudo actualizar la contraseña. Inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  if (mode === "verify") return <section className="panel"><h2>Verificación de correo</h2><p>{message}</p></section>;

  return <section className="panel">
    <h2>Restablecer contraseña</h2>
    <form onSubmit={submit} className="form">
      <label>Nueva contraseña<input type="password" value={password} onChange={event => setPassword(event.target.value)} minLength={8} maxLength={200} required /></label>
      <button type="submit" disabled={busy}>{busy ? "Guardando..." : "Actualizar contraseña"}</button>
    </form>
    {message && <p className="muted">{message}</p>}
  </section>;
}
