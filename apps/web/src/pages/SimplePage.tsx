export function SimplePage({ title, text }: { title: string; text: string }) {
  return <section className="panel"><h2>{title}</h2><p>{text}</p><p className="muted">Contenido legal/operativo final requiere revisión/autorización antes de producción.</p></section>;
}
