// @ts-nocheck
import "./styles.css";
const $ = document.getElementById("app");
const BASE = (import.meta.env && import.meta.env.VITE_API_BASE) || "";
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const TK = "axyron.token";
const tok = () => { try { return localStorage.getItem(TK); } catch { return null; } };
const setTok = t => { try { t ? localStorage.setItem(TK, t) : localStorage.removeItem(TK); } catch {} };
let me = null, flash = "", extra = "", selectedModelId = "auto-model";
const payBox = r => { const u = /^https:\/\//i.test(r.paymentUrl || "") ? r.paymentUrl : ""; return `<div class="card"><b>Orden creada</b><p>${esc(r.message || "")}</p>${u ? `<a class="btn p" href="${esc(u)}" target="_blank" rel="noopener noreferrer">Ir a pagar</a>` : `<p class="st wn">Estado del proveedor: ${esc(r.providerStatus)}</p>`}</div>`; };

async function api(p, o = {}) {
  const h = { "Content-Type": "application/json", ...(o.headers || {}) };
  const t = tok(); if (t) h.Authorization = "Bearer " + t;
  let r;
  try { r = await fetch(BASE + "/api" + p, { method: o.method || "GET", headers: h, body: o.body ? JSON.stringify(o.body) : undefined }); }
  catch { return { ok: false, error: "network_error" }; }
  let j = {}; try { j = await r.json(); } catch {}
  if (r.status === 401 && t && !p.startsWith("/auth/login")) { setTok(null); me = null; }
  return r.ok && j.ok !== false ? j : { ok: false, error: j.error || "http_" + r.status, status: r.status };
}

const err = e => `<p class="st er" role="alert">Error: ${esc(e)}</p>`;
const val = v => esc(v !== null && typeof v === "object" ? JSON.stringify(v) : v);
const kv = o => `<table>${Object.entries(o || {}).filter(([k]) => !/hash|secret|token/i.test(k)).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${val(v)}</td></tr>`).join("")}</table>`;
const tbl = (rows, extra) => {
  if (!rows || !rows.length) return '<p class="mu">Sin registros.</p>';
  const ks = [...new Set(rows.flatMap(r => Object.keys(r)))].filter(k => !/hash|secret|token/i.test(k)).slice(0, 8);
  return `<div class="ov"><table><tr>${ks.map(k => `<th>${esc(k)}</th>`).join("")}${extra ? "<th></th>" : ""}</tr>${rows.map(r => `<tr>${ks.map(k => `<td>${val(r[k])}</td>`).join("")}${extra ? `<td>${extra(r)}</td>` : ""}</tr>`).join("")}</table></div>`;
};
const card = (t, b) => `<div class="card"><b>${esc(t)}</b><div>${b}</div></div>`;
const res = (r, f) => r.ok ? f(r) : err(r.error);

const UN = [["#/app", "Inicio"], ["#/app/jobs", "Trabajos"], ["#/app/chat", "Chat"], ["#/app/billing", "Facturación"], ["#/app/account", "Cuenta"]];
const AN = [["#/admin", "Resumen"], ["#/admin/users", "Usuarios"], ["#/admin/billing", "Facturas"], ["#/admin/audit", "Auditoría"], ["#/admin/system", "Sistema"], ["#/admin/gpu-bridge", "GPU Bridge"]];
const isStaff = () => me && me.role !== "user";
const top = () => `<header class="bar"><a class="brand" href="#/"><img src="/logo.jpg" alt="">AXYRON ATOMIC</a><span class="sp"></span><button class="btn" data-act="theme">Tema</button>${me ? `${isStaff() ? '<a class="btn" href="#/admin">Admin</a>' : ""}<a class="btn" href="#/app">Mi panel</a><button class="btn" data-act="logout">Salir</button>` : '<a class="btn" href="#/login">Iniciar sesión</a><a class="btn p" href="#/register">Crear cuenta</a>'}</header>`;
const shell = (items, cur, body) => top() + `<div class="shell"><aside class="side">${items.map(([h, l]) => `<a href="${h}" class="${h === cur ? "on" : ""}">${l}</a>`).join("")}</aside><main>${flash ? `<p class="st ok">${esc(flash)}</p>` : ""}${extra}${body}</main></div><nav class="tabs">${items.map(([h, l]) => `<a href="${h}" class="${h === cur ? "on" : ""}">${l}</a>`).join("")}</nav>`;
const authForm = reg => top() + `<form data-form="${reg ? "register" : "login"}"><h2>${reg ? "Crear cuenta" : "Iniciar sesión"}</h2><input name="email" type="email" placeholder="Correo" required autocomplete="username"><input name="password" type="password" placeholder="Contraseña (mín. 8)" minlength="${reg ? 8 : 1}" required autocomplete="${reg ? "new-password" : "current-password"}">${reg ? '<label><input name="terms" type="checkbox" required> Acepto los términos</label>' : ""}<button class="btn p">${reg ? "Registrarme" : "Entrar"}</button><p id="fm" class="mu">${flash ? esc(flash) : ""}</p></form>`;

const V = {
  "/": async () => {
    const [h, s] = await Promise.all([api("/health"), api("/inference/status")]);
    return top() + `<section class="hero"><div><h1>El poder de la IA <span class="g">a tu alcance</span></h1><p class="mu">Entrena, ejecuta y escala modelos de IA con infraestructura de nivel empresarial.</p><p><a class="btn p" href="#/register">Comenzar ahora</a> <a class="btn" href="#/login">Iniciar sesión</a></p><p><span class="st ${h.ok ? "ok" : "er"}">API ${h.ok ? "en línea" : "no disponible"}</span> ${s.ok ? `<span class="st wn">Inferencia: ${esc(s.integration)}</span>` : ""}</p></div><img src="/logo.jpg" alt="Logo de Axyron Atomic"></section>`;
  },
  "/login": () => authForm(false), "/register": () => authForm(true),
  "/app": async () => {
    const [c, j, s] = await Promise.all([api("/billing/credits"), api("/inference/jobs"), api("/inference/status")]);
    return shell(UN, "#/app", `<h2>Mi panel</h2><p class="mu">${esc(me.email)}</p><div class="two">${card("Créditos", res(c, kv))}${card("Estado de inferencia", res(s, x => `<p>${esc(x.message)}</p>${kv({ integración: x.integration, streaming: x.streaming })}`))}</div><h3>Trabajos recientes</h3>${res(j, x => tbl(x.jobs.slice(0, 5)))}`);
  },
  "/app/jobs": async () => { const j = await api("/inference/jobs"); return shell(UN, "#/app/jobs", `<h2>Trabajos</h2>${res(j, x => tbl(x.jobs, r => `<button class="btn" data-act="jsync" data-id="${esc(r.id)}">Sincronizar</button> <button class="btn" data-act="jcancel" data-id="${esc(r.id)}">Cancelar</button>`))}`); },
  "/app/billing": async () => {
    const [p, c, pr, sb, iv] = await Promise.all([api("/billing/plans"), api("/billing/credits"), api("/billing/pricing"), api("/billing/subscriptions"), api("/billing/invoices")]);
    const live = x => x.status === "active" || x.status === "past_due";
    return shell(UN, "#/app/billing", `<h2>Facturación</h2><p class="mu">Los créditos y suscripciones solo se activan tras confirmar el webhook firmado de QvaPay, nunca por redirección del navegador.</p><div class="two">${card("Créditos", res(c, x => `<div class="k">${esc(x.balance)}</div>`))}${card("Comprar créditos", `${res(pr, x => `<p class="mu">Precio por crédito: ${esc((x.unitPriceCents / 100).toFixed(2))} ${esc(x.currency)}</p>`)}<form data-form="buy" style="margin:0;max-width:none"><input name="credits" type="number" min="1" max="100000" required placeholder="Créditos a comprar"><button class="btn p">Comprar</button></form>`)}</div><h3>Planes</h3>${res(p, x => tbl(x.plans.filter(r => r.active !== false && r.active !== 0), r => `<button class="btn p" data-act="checkout" data-id="${esc(r.id)}">Contratar</button>`))}<h3>Mis suscripciones</h3>${res(sb, x => tbl(x.subscriptions, r => live(r) ? `<button class="btn" data-act="renew" data-id="${esc(r.id)}">Renovar</button> <button class="btn" data-act="cancelsub" data-id="${esc(r.id)}">Cancelar</button>` : ""))}<h3>Facturas</h3>${res(iv, x => tbl(x.invoices))}`);
  },
  "/app/chat": async id => {
    const [cv, catalog] = await Promise.all([api("/chat/conversations"), api("/chat/models")]);
    const modelPicker = catalog.ok
      ? `<label for="chat-model">Modelo de IA</label><select id="chat-model" name="modelId" style="width:100%;margin:6px 0 12px;padding:10px;border-radius:10px;border:1px solid var(--ln);background:var(--s);color:var(--tx)" onchange="window.__axyronSelectedModel=this.value">${catalog.models.map(m => `<option value="${esc(m.id)}" ${m.id === selectedModelId ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select><p class="mu">${catalog.models.length - 1} modelos de texto disponibles.</p>`
      : '<p class="st wn">No se pudo cargar el catálogo de modelos. El modo automático sigue disponible.</p>';
    const list = res(cv, x => `<p><button class="btn p" data-act="newconv">Nueva conversación</button></p>` + (x.conversations.length ? x.conversations.map(c => `<a class="card" style="display:block;margin-bottom:6px;${c.id === id ? "border-color:var(--ac)" : ""}" href="#/app/chat/${esc(c.id)}">${esc(c.title)}</a>`).join("") : '<p class="mu">Aún no tienes conversaciones.</p>'));
    let body = '<p class="mu">Elige o crea una conversación.</p>';
    if (id) {
      const m = await api(`/chat/conversations/${id}/messages`);
      body = res(m, x => `${x.messages.map(b => `<div class="card" style="margin:8px 0"><span class="tag">${esc(b.role)}</span><p style="white-space:pre-wrap">${esc(b.content)}</p></div>`).join("") || '<p class="mu">Sin mensajes.</p>'}<form data-form="send" data-id="${esc(id)}" style="margin:12px 0;max-width:none">${modelPicker}<textarea name="content" required maxlength="24000" rows="3" placeholder="Escribe tu mensaje" style="padding:11px;border-radius:10px;border:1px solid var(--ln);background:var(--s);color:var(--tx);font:inherit"></textarea><button class="btn p">Enviar</button></form>`);
    }
    return shell(UN, "#/app/chat", `<h2>Chat</h2><div class="chat"><div>${list}</div><div>${body}</div></div>`);
  },
  "/app/account": async () => {
    const [a, s] = await Promise.all([api("/auth/activity"), api("/auth/sessions")]);
    return shell(UN, "#/app/account", `<h2>Cuenta</h2>${kv({ correo: me.email, rol: me.role, estado: me.status })}<p><button class="btn" data-act="logoutall">Cerrar todas las sesiones</button></p><h3>Actividad</h3>${res(a, x => tbl(x.activity))}<h3>Sesiones</h3>${res(s, x => tbl(x.sessions))}`);
  },
  "/admin": async () => { const r = await api("/admin/summary"); return shell(AN, "#/admin", `<h2>Resumen</h2>${res(r, x => `<div class="grid">${[["Usuarios", x.users], ["Planes", x.plans], ["Facturas", x.invoices], ["Trabajos", x.jobs]].map(([t, a]) => `<div class="card"><div class="mu">${t}</div><div class="k">${a.length}</div></div>`).join("")}</div><h3>Ajustar créditos</h3><form data-form="adjust" style="margin:0;max-width:420px"><input name="userId" placeholder="ID de usuario (UUID)" required><input name="amount" type="number" min="1" placeholder="Créditos" required><input name="reason" placeholder="Motivo" minlength="3" required><button class="btn p">Aplicar</button></form>`)}`); },
  "/admin/users": async () => { const r = await api("/admin/summary"); return shell(AN, "#/admin/users", `<h2>Usuarios</h2>${res(r, x => tbl(x.users, u => ["active", "suspended", "blocked"].filter(s => s !== u.status).map(s => `<button class="btn" data-act="ustatus" data-id="${esc(u.id)}" data-s="${s}">${s}</button>`).join(" ")))}`); },
  "/admin/billing": async () => { const r = await api("/admin/summary"); return shell(AN, "#/admin/billing", `<h2>Facturas y planes</h2>${res(r, x => `<h3>Facturas</h3>${tbl(x.invoices)}<h3>Planes</h3>${tbl(x.plans)}<h3>Suscripciones</h3>${tbl(x.subscriptions)}`)}`); },
  "/admin/audit": async () => { const r = await api("/admin/summary"); return shell(AN, "#/admin/audit", `<h2>Auditoría</h2>${res(r, x => tbl(x.audit))}`); },
  "/admin/system": async () => { const [h, s, y] = await Promise.all([api("/health"), api("/inference/status"), api("/system")]); return shell(AN, "#/admin/system", `<h2>Sistema</h2>${card("Salud", res(h, kv))}${card("Inferencia", res(s, x => kv({ integración: x.integration, "ejecución de pago autorizada": x.paidExecutionAuthorized, proveedor: x.provider, streaming: x.streaming, mensaje: x.message })))}${card("Sistema", res(y, kv))}`); },
  "/admin/gpu-bridge": async () => { const r = await api("/admin/gpu-bridge/summary"); return shell(AN, "#/admin/gpu-bridge", `<h2>GPU Bridge</h2><p class="mu">Control de los workers de inferencia conectados al backend.</p>${res(r, x => `${tbl(x.workers, w => `<button class="btn p" data-act="rotate-worker" data-id="${esc(w.id)}">Rotar token</button>`)}<p class="mu">La rotación invalida el token anterior y las autorizaciones de trabajos asociadas.</p><div id="worker-token-result"></div>`)}`); },
};

async function render() {
  let r = (location.hash || "#/").slice(1), arg = null;
  const cm = r.match(/^\/app\/chat\/([0-9a-f-]{36})$/i); if (cm) { arg = cm[1]; r = "/app/chat"; }
  if (!V[r]) r = "/";
  if (tok() && !me) { const m = await api("/auth/me"); me = m.ok ? m.user : null; }
  if (r.startsWith("/app") && !me) r = "/login";
  if (r.startsWith("/admin") && !isStaff()) r = me ? "/app" : "/login";
  $.innerHTML = '<p class="mu" style="padding:24px">Cargando…</p>';
  $.innerHTML = await V[r](arg); flash = ""; extra = "";
  window.scrollTo(0, 0);
}
const go = (h, f = "") => { flash = f; if (location.hash === h) render(); else location.hash = h; };

window.__axyronSelectedModel = value => { selectedModelId = String(value || "auto-model"); };\ndocument.addEventListener("click", async e => {
  const b = e.target.closest("[data-act]"); if (!b) return;
  const a = b.dataset.act, id = b.dataset.id;
  if (a === "theme") { const d = document.documentElement; d.dataset.theme = d.dataset.theme === "light" ? "dark" : "light"; }
  if (a === "logout" || a === "logoutall") { await api(a === "logout" ? "/auth/logout" : "/auth/logout-all", { method: "POST" }); setTok(null); me = null; go("#/"); }
  if (a === "jsync" || a === "jcancel") { const r = await api(`/inference/jobs/${id}/${a === "jsync" ? "sync" : "cancel"}`, { method: "POST" }); go("#/app/jobs", r.ok ? "Listo." : "Error: " + r.error); }
  if (a === "newconv") { const r = await api("/chat/conversations", { method: "POST", body: {} }); go(r.ok ? "#/app/chat/" + r.conversation.id : "#/app/chat", r.ok ? "" : "Error: " + r.error); }
  if (a === "checkout" || a === "renew") { const r = await api(a === "checkout" ? "/billing/subscriptions/checkout" : `/billing/subscriptions/${id}/renew-intent`, { method: "POST", body: a === "checkout" ? { planId: id } : undefined }); extra = r.ok ? payBox(r) : ""; go("#/app/billing", r.ok ? "" : "Error: " + r.error); }
  if (a === "cancelsub") { if (!confirm("¿Cancelar esta suscripción?")) return; const r = await api(`/billing/subscriptions/${id}/cancel`, { method: "POST" }); go("#/app/billing", r.ok ? "Suscripción cancelada." : "Error: " + r.error); }
  if (a === "ustatus") { if (!confirm("¿Cambiar el estado del usuario a " + b.dataset.s + "?")) return; const r = await api(`/admin/users/${id}/status`, { method: "POST", body: { status: b.dataset.s } }); go("#/admin/users", r.ok ? "Estado actualizado." : "Error: " + r.error); }
  if (a === "rotate-worker") { if (!confirm("¿Rotar el token de este worker? El token anterior quedará invalidado.")) return; const r = await api(`/admin/gpu-bridge/workers/${id}/rotate-token`, { method: "POST", body: {} }); if (r.ok) { extra = `<div class="card"><b>Nuevo token del worker</b><p class="mu">Guárdalo ahora. El servidor lo muestra una sola vez.</p><textarea readonly rows="3" style="width:100%;font-family:monospace">${esc(r.workerTokenOnce)}</textarea><p class="mu">Después actualiza GPU_BRIDGE_WORKER_TOKEN en el servicio del inference-agent.</p></div>`; go("#/admin/gpu-bridge", "Token rotado correctamente."); } else { go("#/admin/gpu-bridge", "Error: " + r.error); } }
});
document.addEventListener("submit", async e => {
  const f = e.target.closest("[data-form]"); if (!f) return; e.preventDefault();
  const d = Object.fromEntries(new FormData(f)), k = f.dataset.form, msg = document.getElementById("fm");
  if (k === "login") {
    const r = await api("/auth/login", { method: "POST", body: { email: d.email, password: d.password } });
    if (!r.ok) { msg.textContent = r.error === "invalid_credentials" ? "Credenciales inválidas o correo sin verificar." : "Error: " + r.error; return; }
    setTok(r.token); me = r.user; go(r.user.role === "user" ? "#/app" : "#/admin");
  } else if (k === "register") {
    const r = await api("/auth/register", { method: "POST", body: { email: d.email, password: d.password, acceptTerms: true } });
    if (!r.ok) { msg.textContent = "Error: " + r.error; return; }
    go("#/login", "Cuenta creada. Revisa tu correo para verificarla antes de entrar.");
  } else if (k === "buy") {
    const r = await api("/billing/credits/purchase-intent", { method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() }, body: { credits: Number(d.credits) } });
    extra = r.ok ? payBox(r) : ""; go("#/app/billing", r.ok ? "" : "Error: " + r.error);
  } else if (k === "send") {
    const id = f.dataset.id; f.querySelector("button").disabled = true;
    const r = await api(`/chat/conversations/${id}/messages`, { method: "POST", body: { content: d.content, modelId: d.modelId || selectedModelId } });
    const st = { queued: "Trabajo en cola; resultado pendiente.", submitted: "Enviado al proveedor; resultado pendiente.", not_configured: "Inferencia no configurada en el servidor.", blocked_or_pending: "Inferencia bloqueada o pendiente: " + (r.reason || "") };
    go("#/app/chat/" + id, r.ok ? st[r.inference] || "Enviado." : r.error === "insufficient_credits" ? "Créditos insuficientes." : "Error: " + r.error);
  } else if (k === "adjust") {
    const r = await api("/admin/credits/adjust", { method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() }, body: { userId: d.userId, amount: Number(d.amount), reason: d.reason } });
    go("#/admin", r.ok ? "Créditos ajustados." : "Error: " + r.error);
  }
});
addEventListener("hashchange", render); render();
