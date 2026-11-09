export async function api(path: string, opts: RequestInit & { auth?: boolean } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", ...(opts.headers as Record<string, string> | undefined) };
  if (opts.auth) {
    const t = localStorage.getItem("axyron_token");
    if (t) headers.authorization = `Bearer ${t}`;
  }
  const base = (import.meta as any).env?.VITE_API_BASE || "";
  const res = await fetch(base + path, { ...opts, headers });
  return res.json();
}
