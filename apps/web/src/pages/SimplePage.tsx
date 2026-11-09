export function SimplePage({ title, text }: { title: string; text: string }) {
  return <section className="panel"><h2>{title}</h2><p>{text}</p><p className="muted">Textos legales/operativos finales pendientes de revisión autorizada.</p></section>;
}
