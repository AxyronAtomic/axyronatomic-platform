import { APP_BASE_URL, APP_NAME, PLATFORM_ROUTES } from "@axyron/shared";

export function App() {
  return (
    <main className="shell">
      <header className="hero">
        <p className="eyebrow">Plataforma SaaS comercial</p>
        <h1>{APP_NAME}</h1>
        <p>
          Acceso privado y de pago a AXYRON ATOMIC 2. Dominio oficial: {" "}
          <a href={APP_BASE_URL}>{APP_BASE_URL}</a>
        </p>
      </header>
      <section className="panel">
        <h2>Estado de integración</h2>
        <p>
          Inferencia privada <strong>pendiente de integración</strong>. No hay
          demo pública ni respuestas simuladas del modelo.
        </p>
      </section>
      <section className="panel">
        <h2>Rutas previstas</h2>
        <ul className="routes">
          {PLATFORM_ROUTES.map((route) => (
            <li key={route}>
              <code>{route}</code>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
