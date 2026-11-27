import { Link } from "react-router-dom";
export function SimplePage({ title, text }: { title: string; text: string }) {
  return <section className="panel"><h1>{title}</h1><p>{text}</p><p><Link to="/">Volver al inicio</Link></p></section>;
}
