import { Link } from "react-router-dom";
import "./Docs.css";

const sections = [
  { id: "inicio", number: "01", title: "Primeros pasos", description: "Crea una cuenta, verifica tu correo y accede al entorno privado. Las funciones de cuenta, chat, créditos y facturación se muestran dentro de una sesión autenticada." },
  { id: "identidad", number: "02", title: "Cuenta y seguridad", description: "La API ofrece registro, inicio y cierre de sesión, consulta de identidad, sesiones, actividad, verificación de correo y recuperación de contraseña. Las operaciones privadas requieren el token de acceso." },
  { id: "modelos", number: "03", title: "Catálogo de modelos", description: "El catálogo público expone metadatos de visualización y precios publicados. El catálogo privado de chat incluye la opción de selección automática y requiere autenticación." },
  { id: "chat", number: "04", title: "Chat e inferencia", description: "Las conversaciones se guardan en tu cuenta. Enviar un mensaje puede crear un trabajo de inferencia; la disponibilidad real depende de que el runtime y el worker autorizados estén configurados. La plataforma no sustituye resultados reales por respuestas simuladas." },
  { id: "billing", number: "05", title: "Créditos y facturación", description: "Consulta saldo, movimientos, planes y facturas desde el área privada. Crear una intención de compra no acredita créditos: el abono ocurre únicamente después de confirmar el pago mediante el mecanismo de verificación del proveedor." },
  { id: "core", number: "06", title: "AXYRON-CYBER-CORE", description: "AXYRON-CYBER-CORE es un producto de ciberseguridad independiente que se ejecuta localmente. La plataforma AXYRON ATOMIC gestiona identidad, suscripción y licencias; no es un servicio GPU para usuarios." },
  { id: "soporte", number: "07", title: "Soporte", description: "Abre un ticket desde tu sesión para consultar un problema. Puedes revisar tus tickets y responder desde el espacio privado de soporte." },
];

const endpointGroups = [
  { title: "Públicos", rows: [
    ["GET", "/api/health", "Estado básico del servicio."],
    ["GET", "/api/public/models", "Metadatos públicos y precios de modelos."],
    ["GET", "/api/billing/public-catalog", "Catálogo público de planes comerciales."],
    ["GET", "/api/inference/status", "Estado de preparación de la inferencia; no ejecuta modelos."],
    ["GET", "/api/openapi.json", "Especificación OpenAPI ligera publicada por la API."],
    ["POST", "/api/auth/register", "Crear una cuenta."],
    ["POST", "/api/auth/login", "Iniciar sesión."],
  ]},
  { title: "Autenticación requerida", rows: [
    ["GET", "/api/auth/me", "Identidad de la cuenta autenticada."],
    ["GET", "/api/chat/models", "Catálogo de modelos para chat; puede responder 503 si el proveedor no está disponible."],
    ["GET", "/api/chat/conversations", "Listar conversaciones propias."],
    ["POST", "/api/chat/conversations", "Crear una conversación; título opcional."],
    ["GET", "/api/chat/conversations/{id}/messages", "Consultar mensajes de una conversación propia."],
    ["POST", "/api/chat/conversations/{id}/messages", "Enviar mensaje con content y opciones de modelo."],
    ["GET", "/api/billing/credits", "Consultar saldo de créditos."],
    ["GET", "/api/billing/credits/ledger", "Consultar los últimos movimientos de créditos."],
    ["GET", "/api/billing/invoices", "Consultar facturas propias."],
    ["GET", "/api/support/tickets", "Listar tickets propios."],
    ["POST", "/api/support/tickets", "Crear ticket con subject, message y priority opcional."],
    ["GET", "/api/support/tickets/{id}", "Consultar ticket y mensajes públicos propios."],
    ["POST", "/api/support/tickets/{id}/replies", "Responder a un ticket propio."],
  ]},
];

export function Docs() {
  return (
    <section className="docs-screen" aria-labelledby="docs-title">
      <header className="docs-hero">
        <span className="eyebrow">AXYRON ATOMIC / CENTRO TÉCNICO</span>
        <p className="docs-version">DOCUMENTACIÓN DE PRODUCTO · API VIGENTE EN CÓDIGO</p>
        <h1 id="docs-title">Todo conectado.<br /><span>Todo bajo control.</span></h1>
        <p className="docs-lead">Guía para comenzar a utilizar AXYRON ATOMIC, entender sus servicios y consultar la API disponible sin confundir una ruta implementada con una integración externa ya operativa.</p>
        <div className="docs-hero-actions">
          <Link to="/auth/register" className="docs-primary">Crear cuenta <span>→</span></Link>
          <a href="https://api.axyronatomic.com/api/openapi.json" target="_blank" rel="noreferrer" className="docs-secondary">Ver especificación OpenAPI ↗</a>
        </div>
        <div className="docs-facts">
          <div><strong>01</strong><span>Identidad y acceso</span></div>
          <div><strong>02</strong><span>Plataforma IA</span></div>
          <div><strong>03</strong><span>Seguridad local</span></div>
        </div>
      </header>

      <div className="docs-layout">
        <aside className="docs-index" aria-label="Índice de documentación">
          <span className="docs-index-label">CONTENIDO</span>
          {sections.map((section) => <a key={section.id} href={"#" + section.id}><span>{section.number}</span>{section.title}</a>)}
          <a href="#api"><span>08</span>Referencia API</a>
        </aside>

        <div className="docs-content">
          {sections.map((section) => (
            <article className="docs-section" id={section.id} key={section.id}>
              <span className="docs-section-number">{section.number} / GUÍA</span>
              <h2>{section.title}</h2>
              <p>{section.description}</p>
              {section.id === "inicio" && <div className="docs-inline-links"><Link to="/auth/register">Crear cuenta ↗</Link><Link to="/pricing">Consultar planes ↗</Link></div>}
              {section.id === "chat" && <div className="docs-note"><b>Importante</b><span>Una conversación guardada o un trabajo en cola no confirma que el modelo haya generado una respuesta. Consulta el estado real del servicio antes de asumir disponibilidad.</span></div>}
              {section.id === "billing" && <div className="docs-note"><b>Seguridad de pagos</b><span>No compartas contraseñas, tokens ni claves privadas. No envíes un pago basándote únicamente en una redirección del navegador.</span></div>}
              {section.id === "core" && <div className="docs-inline-links"><Link to="/auth/register">Gestionar cuenta ↗</Link><a href="https://github.com/AxyronAtomic/Axyron-Cyber-Core" target="_blank" rel="noreferrer">Repositorio de AXYRON-CYBER-CORE ↗</a></div>}
              {section.id === "soporte" && <div className="docs-inline-links"><Link to="/auth/login">Acceder al soporte ↗</Link></div>}
            </article>
          ))}

          <article className="docs-section docs-api-section" id="api">
            <span className="docs-section-number">08 / REFERENCIA</span>
            <h2>Referencia de API</h2>
            <p>Base de API de producción: <code>https://api.axyronatomic.com</code>. Las rutas privadas requieren <code>Authorization: Bearer &lt;token&gt;</code>. Los métodos y contratos completos publicados deben consultarse en OpenAPI. El estado de inferencia es una consulta informativa: no inicia un trabajo ni garantiza que el runtime esté listo.</p>
            {endpointGroups.map((group) => (
              <div className="docs-endpoint-group" key={group.title}>
                <h3>{group.title}</h3>
                {group.rows.map(([method, path, description]) => (
                  <div className="docs-endpoint" key={method + path}>
                    <span className={method === "POST" ? "docs-method post" : "docs-method"}>{method}</span>
                    <code>{path}</code>
                    <p>{description}</p>
                  </div>
                ))}
              </div>
            ))}
            <div className="docs-note"><b>Contrato y disponibilidad</b><span>Para crear un ticket, envía JSON con subject (5–160 caracteres), message (10–5000 caracteres) y priority opcional (low, normal, high o urgent). Para enviar un mensaje al chat, el cuerpo requiere content y admite modelId, maxTokens y temperature opcionales. La especificación ligera puede no describir todos los esquemas de petición y respuesta. La existencia de un endpoint no garantiza que correo, pagos, proveedor de inferencia o runtime externo estén configurados en producción.</span></div>
            <a className="docs-openapi-link" href="https://api.axyronatomic.com/api/openapi.json" target="_blank" rel="noreferrer">Abrir OpenAPI JSON ↗</a>
          </article>
        </div>
      </div>

      <footer className="docs-footer"><Link to="/">← Volver al sitio</Link><span>AXYRON ATOMIC · DOCUMENTACIÓN</span><Link to="/app/support">Centro de soporte ↗</Link></footer>
    </section>
  );
}
