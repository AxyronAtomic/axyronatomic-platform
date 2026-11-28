import { Link } from "react-router-dom";

export function SimplePage({ title, text }: { title: string; text: string }) {
  return (
    <section className="public-fallback" aria-labelledby="fallback-title">
      <div className="public-fallback-code">AX / 404</div>
      <div className="public-fallback-copy">
        <span className="eyebrow">AXYRON ATOMIC · NAVEGACIÓN</span>
        <h1 id="fallback-title">{title}</h1>
        <p>{text}</p>
        <div className="public-fallback-actions">
          <Link className="button button-primary" to="/">Volver al inicio ↗</Link>
          <Link className="text-link" to="/pricing">Ver planes →</Link>
        </div>
      </div>
    </section>
  );
}
