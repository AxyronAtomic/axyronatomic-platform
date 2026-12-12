import { Link } from "react-router-dom";

const CHANNELS = [
  {
    title: "Cuenta y acceso",
    text: "Problemas para iniciar sesión, verificar el correo o recuperar la contraseña. Revisa primero el estado de tu sesión desde Mi cuenta.",
    cta: "Ir a mi cuenta",
    to: "/app/account",
  },
  {
    title: "Créditos y facturación",
    text: "Saldo, movimientos, planes, suscripciones y facturas. Toda la información económica vive en tu espacio autenticado.",
    cta: "Abrir facturación",
    to: "/app/billing",
  },
  {
    title: "Inferencia y Compute",
    text: "Estado de solicitudes, trabajos de cómputo y artefactos. Puedes seguir cada ejecución desde la plataforma.",
    cta: "Abrir Compute",
    to: "/app/compute",
  },
  {
    title: "AXYRON-CYBER-CORE",
    text: "El producto de ciberseguridad se ejecuta localmente. La plataforma gestiona identidad, suscripción y licencias asociadas.",
    cta: "Ver documentación",
    to: "/docs#core",
  },
];

export function PublicSupport() {
  return (
    <>
      <section className="ax-page-hero">
        <div className="ax-wrap">
          <p className="ax-eyebrow">Soporte</p>
          <h1 className="ax-h1">Estamos dentro<br />de tu cuenta.</h1>
          <p className="ax-lede">El soporte de AXYRON ATOMIC funciona desde tu sesión: abres una solicitud, adjuntas el contexto y sigues la conversación con el equipo. Así cada incidencia queda asociada a tu cuenta y a su historial.</p>
          <div className="ax-hero-actions">
            <Link to="/auth/login" className="ax-btn ax-btn--primary">Iniciar sesión</Link>
            <Link to="/docs" className="ax-btn ax-btn--ghost">Consultar documentación</Link>
          </div>
        </div>
      </section>

      <section className="ax-section">
        <div className="ax-wrap">
          <div className="ax-section-head">
            <div>
              <p className="ax-eyebrow">Canales</p>
              <h2 className="ax-h2">Elige el área de tu consulta.</h2>
              <p className="ax-lede">Cada área abre el espacio correcto de tu cuenta para que la solicitud llegue con el contexto necesario.</p>
            </div>
          </div>
          <div className="ax-support-grid">
            {CHANNELS.map((channel) => (
              <article className="ax-support-card" key={channel.title}>
                <h3>{channel.title}</h3>
                <p>{channel.text}</p>
                <Link to={channel.to} className="ax-btn ax-btn--ghost">{channel.cta} <span className="ax-arrow">→</span></Link>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="ax-section">
        <div className="ax-wrap ax-wrap--narrow">
          <p className="ax-eyebrow">Antes de escribir</p>
          <h2 className="ax-h2">Qué incluir en tu solicitud.</h2>
          <div className="ax-faq" style={{ marginTop: "26px" }}>
            <details>
              <summary>Identificación de la operación</summary>
              <p>Si el problema está relacionado con una solicitud de inferencia o un trabajo de compute, incluye el identificador de la ejecución. Lo encontrarás en el detalle de la operación.</p>
            </details>
            <details>
              <summary>Qué esperabas y qué ocurrió</summary>
              <p>Describe el resultado esperado y el obtenido. Evita adjuntar contraseñas, tokens de sesión o claves privadas: el equipo nunca los solicita por este canal.</p>
            </details>
            <details>
              <summary>Estado del servicio</summary>
              <p>Antes de abrir una incidencia de disponibilidad, consulta el estado del sistema. Si el servicio reporta una incidencia, la solicitud puede resolverse sin intervención adicional.</p>
              <p><a className="ax-link" href="https://api.axyronatomic.com/api/system/live" target="_blank" rel="noopener noreferrer">Consultar estado del sistema ↗</a></p>
            </details>
            <details>
              <summary>Tiempo de respuesta</summary>
              <p>Las solicitudes se atienden desde tu cuenta y puedes seguir su estado en el área de soporte. Si el servicio reporta una incidencia, la solicitud puede resolverse sin intervención adicional.</p>
            </details>
          </div>
          <div className="ax-hero-actions">
            <Link to="/app/support" className="ax-btn ax-btn--primary">Abrir el centro de soporte <span className="ax-arrow">→</span></Link>
          </div>
        </div>
      </section>
    </>
  );
}
