(() => {
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat('es', { useGrouping: 'always' }), n = v => nf.format(v);
const money = (v, c = 'USD') => new Intl.NumberFormat('es', { style: 'currency', currency: c }).format(v);
const fd = d => { const t = new Date(d); return isNaN(t) ? e(d) : t.toLocaleDateString('es', { day: '2-digit', month: 'short', year: 'numeric' }); };
const IC = { home: 'M3 11 12 3l9 8v10h-6v-6H9v6H3z', spark: 'M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z', cube: 'm12 2 9 5v10l-9 5-9-5V7zM12 12l9-5M12 12 3 7M12 12v10', coin: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v10M9 9.500h4.500a1.700 1.700 0 0 1 0 3.500h-3a1.700 1.700 0 0 0 0 3.500H15', card: 'M3 6h18v12H3zM3 10h18', receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6', cpu: 'M6 6h12v12H6zM9 9h6v6H9zM9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4', device: 'M4 5h16v11H4zM8 20h8M12 16v4', user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0', list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01', shield: 'M12 2 4 5v6c0 5 3.500 9 8 11 4.500-2 8-6 8-11V5z', help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.500 9.500a2.500 2.500 0 1 1 3.500 2.300c-.7.4-1 1-1 1.700M12 17h.01', bell: 'M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5', logout: 'M9 4H4v16h5M16 8l5 4-5 4M21 12H9', menu: 'M3 6h18M3 12h18M3 18h18', copy: 'M9 9h11v11H9zM5 15V4h11', send: 'M22 2 11 13M22 2l-7 20-4-9-9-4z', download: 'M12 3v12m0 0-4-4m4 4 4-4M4 21h16' };
const ic = k => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${IC[k]}"/></svg>`;
const NAV = [['GENERAL', [['inicio', 'Inicio', 'home'], ['inferencia', 'Inferencia IA', 'spark'], ['modelos', 'Modelos', 'cube']]], ['FINANZAS', [['creditos', 'Créditos', 'coin'], ['suscripcion', 'Suscripción', 'card'], ['facturacion', 'Facturación', 'receipt']]], ['INFRAESTRUCTURA', [['core', 'AXYRON Core', 'cpu'], ['dispositivos', 'Dispositivos', 'device']]], ['CUENTA', [['cuenta', 'Mi cuenta', 'user'], ['actividad', 'Actividad', 'list'], ['seguridad', 'Seguridad', 'shield'], ['soporte', 'Soporte', 'help']]]];
const BOTTOM = ['inicio', 'inferencia', 'creditos', 'core', 'cuenta'];
let main = $('#view'); const S = { days: 30, model: null, q: '', hist: [], page: 1, type: '' };
const ART = '<svg viewBox="0 0 120 90" class="art" aria-hidden="true"><circle cx="60" cy="45" r="30" fill="none" stroke="url(#gA)" stroke-width="2"/><ellipse cx="60" cy="45" rx="46" ry="14" fill="none" stroke="#a855f7" stroke-width="1.500" transform="rotate(-20 60 45)"/><circle cx="60" cy="45" r="5" fill="#22e0f5"/></svg>';

/* ---------- utilidades de UI ---------- */
function toast(m, t = 'ok') { const d = document.createElement('div'); d.className = 'toast ' + t; d.textContent = m; $('#toasts').append(d); setTimeout(() => d.remove(), 4200); }
const ERR = { 401: ['Sesión expirada', 'Inicia sesión de nuevo para continuar.'], 403: ['Sin permiso', 'Tu cuenta no tiene acceso a este recurso.'], 404: ['Sin información', 'Todavía no hay datos para mostrar.'], 409: ['Conflicto', 'El recurso cambió en el servidor. Recarga e inténtalo de nuevo.'], 500: ['Error del servidor', 'Algo falló de nuestro lado. Inténtalo en unos minutos.'], 0: ['Backend no conectado', 'Configura apiBase y los endpoints en dash-data.js.'], '-1': ['Servicio no disponible', 'No se pudo contactar con el servicio. Revisa tu conexión.'] };
const errOf = x => ERR[x.status] || ['Error inesperado', x.message || 'Inténtalo de nuevo.'];
const stateBox = x => { const [t, p] = errOf(x); return `<div class="state">${ART}<h3>${t}</h3><p>${e(p)}</p><div class="row-actions"><button class="btn btn-outline" data-retry>Reintentar</button>${x.status === 401 ? `<a class="btn btn-primary" href="${CFG.loginUrl}">Iniciar sesión</a>` : ''}</div></div>`; };
const empty = (t = 'Sin información') => `<div class="empty">${ART}<p>${t}</p></div>`;
const badge = (t, k) => { const c = k || ({ ok: 'ok', activa: 'ok', 'válida': 'ok', pagada: 'ok', completado: 'ok', resuelto: 'ok', abierto: 'warn', detenida: 'warn', down: 'bad' }[String(t).toLowerCase()] || 'info'); return `<span class="badge ${c}">${e(t)}</span>`; };
const head = (t, s, a = '') => `<div class="page-head"><div><h1>${t}</h1><p>${s}</p></div><div class="row-actions">${a}</div></div>`;
const kpi = (l, v, i, sub = '') => `<div class="panel kpi"><span class="kpi-ic">${ic(i)}</span><small>${l}</small><strong>${v}</strong>${sub ? `<em>${sub}</em>` : ''}</div>`;
const table = (cols, rows) => rows.length ? `<div class="tbl-wrap"><table><thead><tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td data-l="${cols[i]}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : empty();
const meter = (l, u, t, unit) => `<div class="meter"><div><span>${l}</span><b>${u} / ${t} ${unit}</b></div><i><u style="width:${Math.min(100, u / t * 100)}%"></u></i></div>`;

function line(p, k, l) {
  if (!p.length) return empty();
  const W = 600, H = 190, max = Math.max(...p.map(v => v[k]), 1), x = i => p.length > 1 ? 10 + i * (W - 20) / (p.length - 1) : W / 2, y = v => H - 22 - v / max * (H - 44);
  const d = p.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v[k]).toFixed(1)}`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${l}"><defs><linearGradient id="a${k}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b82f6" stop-opacity=".45"/><stop offset="1" stop-color="#3b82f6" stop-opacity="0"/></linearGradient><linearGradient id="s${k}"><stop offset="0" stop-color="#22e0f5"/><stop offset="1" stop-color="#a855f7"/></linearGradient></defs>${[0, 1, 2, 3].map(i => `<line x1="10" x2="${W - 10}" y1="${22 + i * 42}" y2="${22 + i * 42}" class="grid"/>`).join('')}<path d="${d}L${x(p.length - 1)} ${H - 22}L${x(0)} ${H - 22}Z" fill="url(#a${k})"/><path d="${d}" fill="none" stroke="url(#s${k})" stroke-width="2.500" stroke-linejoin="round"/><text x="10" y="14" class="axis">${n(max)}</text><text x="10" y="${H - 5}" class="axis">${fd(p[0].d)}</text><text x="${W - 10}" y="${H - 5}" text-anchor="end" class="axis">${fd(p[p.length - 1].d)}</text></svg>`;
}
function bars(p, k, l) {
  if (!p.length) return empty();
  const W = 600, H = 190, max = Math.max(...p.map(v => v[k]), 1), w = (W - 20) / p.length;
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${l}"><defs><linearGradient id="b${k}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a855f7"/><stop offset="1" stop-color="#3b82f6"/></linearGradient></defs>${[0, 1, 2, 3].map(i => `<line x1="10" x2="${W - 10}" y1="${22 + i * 42}" y2="${22 + i * 42}" class="grid"/>`).join('')}${p.map((v, i) => { const h = v[k] / max * (H - 44); return `<rect x="${10 + i * w + w * .15}" y="${H - 22 - h}" width="${w * .7}" height="${h}" rx="2" fill="url(#b${k})"/>`; }).join('')}<text x="10" y="14" class="axis">${n(max)}</text><text x="10" y="${H - 5}" class="axis">${fd(p[0].d)}</text><text x="${W - 10}" y="${H - 5}" text-anchor="end" class="axis">${fd(p[p.length - 1].d)}</text></svg>`;
}
function donut(it) {
  const tot = it.reduce((a, b) => a + b.credits, 0), col = ['#22e0f5', '#3b82f6', '#a855f7', '#d946ef', '#22e0a0'], R = 48, C = 2 * Math.PI * R; let off = 0;
  if (!tot) return empty();
  return `<div class="donut"><svg viewBox="0 0 120 120" role="img" aria-label="Distribución por modelo"><g transform="rotate(-90 60 60)" fill="none" stroke-width="16">${it.map((v, i) => { const l = v.credits / tot * C, s = `<circle cx="60" cy="60" r="${R}" stroke="${col[i % 5]}" stroke-dasharray="${l} ${C - l}" stroke-dashoffset="${-off}"/>`; off += l; return s; }).join('')}</g><text x="60" y="58" text-anchor="middle" class="dn">${n(tot)}</text><text x="60" y="72" text-anchor="middle" class="axis">créditos</text></svg><ul>${it.map((v, i) => `<li><i style="background:${col[i % 5]}"></i>${e(v.name)}<b>${Math.round(v.credits / tot * 100)}%</b></li>`).join('')}</ul></div>`;
}
const act = a => `<li class="act"><span class="act-ic t-${e(a.type)}">${ic({ login: 'user', inference: 'spark', purchase: 'coin', payment: 'card', plan: 'receipt', core: 'cpu', device: 'device', security: 'shield', credits: 'coin' }[a.type] || 'list')}</span><div><b>${e(a.desc)}</b><small>${fd(a.date)}</small></div></li>`;
const av = nm => `<span class="avatar">${e((nm || '?').split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase())}</span>`;

/* ---------- vistas ---------- */
const V = {};
V.inicio = async el => {
  const q = S.from ? { days: Math.max(1, Math.round((new Date(S.to) - new Date(S.from)) / 864e5) + 1), from: S.from, to: S.to } : { days: S.days };
  const [me, cr, sub, us, ac, co] = await Promise.all([api('me'), api('credits'), api('subscription'), api('usage', { query: q }), api('activity', { query: { limit: 6 } }), api('core')]);
  const st = { ok: 'Operativo', warn: 'Degradado', down: 'Caído' };
  el.innerHTML = head(`Hola, ${e(me.name.split(' ')[0])}`, 'Resumen de tu cuenta, consumo y recursos.') + `
  <section class="panel hello">${av(me.name)}<div><h2>${e(me.name)}</h2><small>${e(me.email)}</small></div><div class="chips">${badge('Sesión ' + me.session, 'ok')}${badge('Plan ' + sub.plan, 'info')}${badge(sub.status)}<span class="chip">Renueva: ${fd(sub.renewal)}</span></div></section>
  <section class="grid kpis">${kpi('Créditos disponibles', n(cr.balance), 'coin')}${kpi('Créditos consumidos', n(cr.used), 'spark')}${kpi('Créditos recibidos', n(cr.received), 'download')}${kpi('Plan actual', e(sub.plan), 'card', money(sub.price, sub.currency) + ' / ' + e(sub.period))}${kpi('Recursos Core', `${co.vcpu} vCPU`, 'cpu', `${co.ram} GB RAM · ${co.storage} GB`)}<div class="panel kpi"><span class="kpi-ic">${ic('shield')}</span><small>Estado de servicios</small><ul class="svc">${me.services.map(s => `<li><i class="dot ${s.status}"></i>${e(s.name)}<b>${st[s.status] || e(s.status)}</b></li>`).join('')}</ul></div></section>
  <div class="filters" role="group" aria-label="Período">${[7, 30, 90].map(d => `<button class="pill-btn ${!S.from && S.days === d ? 'on' : ''}" data-days="${d}">${d} días</button>`).join('')}<button class="pill-btn ${S.from ? 'on' : ''}" data-custom>Personalizado</button><span class="custom" ${S.from || S.showCustom ? '' : 'hidden'}><input type="date" id="df" value="${S.from || ''}" aria-label="Desde"><input type="date" id="dt" value="${S.to || ''}" aria-label="Hasta"><button class="btn btn-outline" data-apply>Aplicar</button></span></div>
  <section class="grid charts"><div class="panel span2"><h3>Consumo de créditos</h3>${line(us.points, 'credits', 'Consumo de créditos')}</div><div class="panel"><h3>Distribución por modelo</h3>${donut(us.byModel)}</div><div class="panel span2"><h3>Historial de inferencias</h3>${bars(us.points, 'inf', 'Inferencias por día')}</div><div class="panel"><h3>Evolución del uso</h3>${line(us.points.map(p => ({ d: p.d, v: p.credits + p.inf * 3 })), 'v', 'Evolución del uso')}</div></section>
  <section class="grid two"><div class="panel"><div class="ph"><h3>Actividad reciente</h3><a href="#/actividad" class="link">Ver todo</a></div><ul class="acts">${ac.items.length ? ac.items.map(act).join('') : empty()}</ul></div><div class="panel"><h3>Accesos rápidos</h3><div class="quick">${[['inferencia', 'spark', 'Ejecutar inferencia'], ['modelos', 'cube', 'Explorar modelos'], ['creditos', 'coin', 'Comprar créditos'], ['facturacion', 'receipt', 'Consultar facturas'], ['core', 'cpu', 'Administrar Core'], ['soporte', 'help', 'Contactar soporte']].map(q => `<a href="#/${q[0]}" class="qa">${ic(q[1])}<span>${q[2]}</span></a>`).join('')}</div></div></section>`;
};
V.inferencia = async el => {
  const [{ items: ms }, cr] = await Promise.all([api('models'), api('credits')]);
  if (!ms.length) { el.innerHTML = head('Inferencia IA', 'Espacio de trabajo') + empty('No hay modelos disponibles.'); return; }
  S.model = ms.find(m => m.id === S.model)?.id || ms[0].id;
  const provs = [...new Set(ms.map(m => m.provider))];
  el.innerHTML = head('Inferencia IA', 'Ejecuta modelos y consulta el coste antes de enviar.') + `<div class="grid infer"><section class="panel"><div class="sel3"><label>Proveedor<select id="prov">${provs.map(p => `<option>${e(p)}</option>`).join('')}</select></label><label>Modelo<select id="mod"></select></label><label>Buscar modelo<input id="msearch" placeholder="Filtrar…"></label></div><div id="minfo" class="minfo"></div><label class="lbl">Prompt<textarea id="prompt" rows="6" placeholder="Escribe tu solicitud…"></textarea></label><div class="est"><span id="est"></span><button class="btn btn-primary" id="send">${ic('send')} Enviar</button></div><div id="why" class="msg-warn"></div><div class="resp panel-in" id="resp" aria-live="polite">${empty('La respuesta aparecerá aquí.')}</div></section><aside class="panel"><h3>Historial de conversaciones</h3><ul class="hist">${S.hist.length ? S.hist.map((h, i) => `<li><button data-hist="${i}"><b>${e(h.p.slice(0, 48))}</b><small>${e(h.m)} · ${h.c ?? '—'} créditos</small></button></li>`).join('') : empty('Aún no hay conversaciones.')}</ul></aside></div>`;
  const prov = $('#prov'), mod = $('#mod'), ms2 = $('#msearch'), pr = $('#prompt');
  prov.value = ms.find(m => m.id === S.model).provider;
  const fill = () => { const l = ms.filter(m => m.provider === prov.value && m.name.toLowerCase().includes(ms2.value.toLowerCase())); mod.innerHTML = l.map(m => `<option value="${e(m.id)}" ${m.id === S.model ? 'selected' : ''}>${e(m.name)}${m.status !== 'ok' ? ' (no disponible)' : ''}</option>`).join(''); if (l.length && !l.find(m => m.id === S.model)) S.model = l[0].id; upd(); };
  const upd = () => {
    S.model = mod.value || S.model; const m = ms.find(x => x.id === S.model); if (!m) return;
    const est = Math.ceil((Math.ceil(pr.value.length / 4) + 500) / 1000 * m.cost), why = m.status !== 'ok' ? 'El proveedor no está disponible ahora mismo.' : !pr.value.trim() ? '' : est > cr.balance ? 'Saldo insuficiente para esta solicitud.' : '';
    $('#minfo').innerHTML = `<b>${e(m.name)}</b> ${badge(m.status === 'ok' ? 'Operativo' : 'No disponible', m.status === 'ok' ? 'ok' : 'bad')}<p>${e(m.desc)}</p><div class="chips">${m.caps.map(c => `<span class="chip">${e(c)}</span>`).join('')}<span class="chip">Contexto: ${n(m.ctx)}</span><span class="chip">${m.cost} créd. / 1K tokens</span></div>`;
    $('#est').innerHTML = `Estimación: <b>${n(est)} créditos</b> · Saldo: <b>${n(cr.balance)}</b> <small>(estimado; el servidor confirma el coste final)</small>`;
    $('#why').textContent = why; $('#send').disabled = !pr.value.trim() || !!why || m.status !== 'ok';
  };
  prov.onchange = () => { S.model = null; fill(); }; ms2.oninput = fill; mod.onchange = upd; pr.oninput = upd; fill();
  $('#send').onclick = async () => {
    const b = $('#send'), r = $('#resp'); b.disabled = true; r.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    try {
      const o = await api('inference', { method: 'POST', body: { model: S.model, prompt: pr.value }, raw: !DEMO });
      let text = '', c = null;
      if (DEMO) { text = o.text; c = o.credits; }
      else if (o.body && /stream|text\/plain/.test(o.headers.get('content-type') || '')) { const rd = o.body.getReader(), dc = new TextDecoder(); r.textContent = ''; for (;;) { const { done, value } = await rd.read(); if (done) break; text += dc.decode(value); r.textContent = text; } c = +o.headers.get('x-credits-used') || null; }
      else { const d = await o.json(); text = d.text; c = d.credits; }
      r.innerHTML = `<div class="ans">${e(text).replace(/\n/g, '<br>')}</div><div class="row-actions"><button class="btn btn-outline" data-copy>${ic('copy')} Copiar</button><span class="chip">Consumo: ${c ?? 'consulta el ledger'} créditos</span></div>`; r.dataset.t = text;
      S.hist.unshift({ p: pr.value, m: ms.find(x => x.id === S.model).name, c, t: text });
    } catch (x) { r.innerHTML = `<div class="alert error">${e(errOf(x)[0] + ': ' + (x.message || errOf(x)[1]))}</div>`; }
    upd();
  };
};
V.modelos = async el => {
  const { items } = await api('models');
  const cats = [...new Set(items.map(m => m.category))];
  el.innerHTML = head('Catálogo de modelos', 'Modelos disponibles en tu cuenta.') + `<div class="toolbar"><input id="ms" type="search" placeholder="Buscar modelo…" value="${e(S.q)}"><select id="mc"><option value="">Todas las categorías</option>${cats.map(c => `<option>${e(c)}</option>`).join('')}</select><select id="mst"><option value="">Todos los estados</option><option value="ok">Operativo</option><option value="down">No disponible</option></select><select id="mso"><option value="name">Ordenar: nombre</option><option value="cost">Ordenar: coste</option><option value="ctx">Ordenar: contexto</option></select></div><div class="grid cards" id="mg"></div>`;
  const draw = () => {
    const q = $('#ms').value.toLowerCase(), c = $('#mc').value, s = $('#mst').value, o = $('#mso').value;
    const l = items.filter(m => (!q || (m.name + m.provider + m.desc).toLowerCase().includes(q)) && (!c || m.category === c) && (!s || m.status === s)).sort((a, b) => o === 'name' ? a.name.localeCompare(b.name) : o === 'cost' ? a.cost - b.cost : b.ctx - a.ctx);
    $('#mg').innerHTML = l.length ? l.map(m => `<article class="panel mcard"><div class="ph"><h3>${e(m.name)}</h3>${badge(m.status === 'ok' ? 'Operativo' : 'No disponible', m.status === 'ok' ? 'ok' : 'bad')}</div><small>${e(m.provider)} · ${e(m.category)}</small><p>${e(m.desc)}</p><div class="chips">${m.caps.map(x => `<span class="chip">${e(x)}</span>`).join('')}</div><dl><div><dt>Contexto</dt><dd>${n(m.ctx)}</dd></div><div><dt>Coste</dt><dd>${m.cost} créd./1K</dd></div></dl><a class="btn btn-outline" href="#/inferencia" data-use="${e(m.id)}">Usar en inferencia</a></article>`).join('') : empty('Ningún modelo coincide.');
  };
  $$('.toolbar input,.toolbar select', el).forEach(i => i.oninput = draw); draw();
};
V.creditos = async el => {
  const [cr, lg, pk] = await Promise.all([api('credits'), api('ledger'), api('packs')]);
  el.innerHTML = head('Créditos', 'Saldo, movimientos y compra de créditos.') + (cr.balance <= cr.lowThreshold ? `<div class="alert error">Saldo bajo: te quedan ${n(cr.balance)} créditos. Recarga para no interrumpir tus inferencias.</div>` : '') + `<section class="grid kpis">${kpi('Saldo actual', n(cr.balance), 'coin')}${kpi('Utilizados', n(cr.used), 'spark')}${kpi('Comprados', n(cr.purchased), 'card')}${kpi('Incluidos en suscripción', n(cr.included), 'receipt')}</section><section class="panel"><h3>Comprar créditos</h3><div class="grid cards">${pk.items.length ? pk.items.map(p => `<div class="pack"><b>${n(p.credits)}</b><small>créditos</small><strong>${money(p.price, p.currency)}</strong><button class="btn btn-primary" data-api="checkout|POST" data-body='${e(JSON.stringify({ pack: p.id }))}' data-ok="Redirigiendo al pago…">Comprar</button></div>`).join('') : empty('Sin paquetes disponibles.')}</div><small class="note">El importe final y la acreditación los confirma el servidor.</small></section><section class="panel"><h3>Movimientos del ledger</h3>${table(['Fecha', 'Tipo', 'Descripción', 'Importe', 'Saldo'], lg.items.map(l => [fd(l.date), badge(l.type, l.amount > 0 ? 'ok' : 'info'), e(l.desc), `<b class="${l.amount > 0 ? 'pos' : 'neg'}">${l.amount > 0 ? '+' : ''}${n(l.amount)}</b>`, n(l.balance)]))}</section>`;
};
V.suscripcion = async el => {
  const [s, pl] = await Promise.all([api('subscription'), api('plans')]);
  el.innerHTML = head('Suscripción', 'Tu plan, renovación y cambios.') + `<section class="panel plan"><div><small>Plan actual</small><h2>${e(s.plan)}</h2><strong>${money(s.price, s.currency)} <small>/ ${e(s.period)}</small></strong></div><dl class="dl">${[['Estado', badge(s.status)], ['Inicio', fd(s.start)], ['Próxima renovación', fd(s.renewal)], ['Créditos incluidos', n(s.credits)], ['Recursos Core', e(s.core)]].map(r => `<div><dt>${r[0]}</dt><dd>${r[1]}</dd></div>`).join('')}</dl><div class="row-actions">${s.autoRenewSupported ? `<button class="btn btn-outline" data-api="subscription|PATCH" data-body='${e(JSON.stringify({ autoRenew: !s.autoRenew }))}' data-ok="Renovación actualizada" data-reload>${s.autoRenew ? 'Desactivar' : 'Activar'} renovación automática</button>` : '<small class="note">Tu método de pago no admite renovación automática.</small>'}${s.cancelable ? `<button class="btn btn-ghost danger" data-api="subscription|DELETE" data-confirm="¿Cancelar tu suscripción?" data-ok="Cancelación solicitada" data-reload>Cancelar suscripción</button>` : ''}</div></section><section class="panel"><h3>Cambiar de plan</h3><div class="grid cards">${pl.items.map(p => `<div class="pack ${p.name === s.plan ? 'cur' : ''}"><b>${e(p.name)}</b><strong>${money(p.price, s.currency)}</strong><small>${e(p.period)}</small><ul><li>${n(p.credits)} créditos</li><li>Core: ${e(p.core)}</li></ul>${p.name === s.plan ? badge('Plan actual', 'ok') : `<button class="btn btn-primary" data-api="subscription|PATCH" data-body='${e(JSON.stringify({ plan: p.id }))}' data-confirm="¿Cambiar al plan ${e(p.name)}? El servidor calculará el importe." data-ok="Cambio de plan solicitado" data-reload>Elegir</button>`}</div>`).join('')}</div></section>`;
};
V.facturacion = async el => {
  const d = await api('invoices');
  el.innerHTML = head('Facturación', 'Facturas, pagos y métodos de pago.') + `<section class="panel"><h3>Facturas</h3>${table(['Factura', 'Fecha', 'Importe', 'Estado', ''], d.invoices.map(i => [e(i.id), fd(i.date), money(i.amount, i.currency), badge(i.status), i.url ? `<a class="link" href="${e(i.url)}" target="_blank" rel="noopener">${ic('download')} Descargar</a>` : '—']))}</section><section class="panel"><h3>Historial de pagos</h3>${table(['Pago', 'Fecha', 'Importe', 'Método', 'Estado'], d.payments.map(p => [e(p.id), fd(p.date), money(p.amount, p.currency), e(p.method), badge(p.status)]))}</section><section class="panel"><h3>Métodos de pago</h3><ul class="list">${d.methods.length ? d.methods.map(m => `<li>${ic('card')}<span>${e(m.label)}</span>${m.default ? badge('Predeterminado', 'ok') : ''}</li>`).join('') : empty()}</ul><button class="btn btn-outline" data-api="checkout|POST" data-body='{"portal":true}' data-ok="Abriendo el portal de pagos…">Gestionar métodos de pago</button></section>`;
};
V.core = async el => {
  const c = await api('core');
  el.innerHTML = head('AXYRON Core', 'Recursos de computación y licencias validadas por el servidor.', c.installerUrl ? `<a class="btn btn-primary" href="${e(c.installerUrl)}">${ic('download')} Descargar instalador</a>` : '<button class="btn btn-primary" disabled title="El instalador aún no está disponible">Instalador no disponible</button>') + `<section class="grid kpis">${kpi('vCPU contratadas', c.vcpu, 'cpu')}${kpi('RAM', c.ram + ' GB', 'cpu')}${kpi('Almacenamiento', c.storage + ' GB', 'device')}${kpi('Activaciones', `${c.activations.used} / ${c.activations.max}`, 'shield')}</section><section class="grid two"><div class="panel"><h3>Recursos utilizados</h3>${meter('vCPU', c.used.vcpu, c.vcpu, 'vCPU')}${meter('RAM', c.used.ram, c.ram, 'GB')}${meter('Almacenamiento', c.used.storage, c.storage, 'GB')}</div><div class="panel"><h3>Instancias</h3>${table(['Nombre', 'Estado'], c.instances.map(i => [e(i.name), badge(i.status)]))}</div></section><section class="panel"><h3>Licencias</h3>${table(['Licencia', 'Clave', 'Vence', 'Estado'], c.licenses.map(l => [e(l.id), `<code>${e(l.key)}</code>`, fd(l.expires), badge(l.status)]))}</section><section class="panel"><div class="ph"><h3>Dispositivos autorizados</h3><a class="link" href="#/dispositivos">Administrar</a></div><small class="note">Las activaciones dependen de las licencias validadas en el backend.</small></section>`;
};
V.dispositivos = async el => {
  const d = await api('devices');
  el.innerHTML = head('Dispositivos', 'Equipos autorizados para usar AXYRON Core.') + `<section class="panel">${table(['Dispositivo', 'Sistema', 'Último uso', 'Estado', ''], d.items.map(x => [e(x.name), e(x.os), fd(x.last), badge(x.authorized ? 'Autorizado' : 'Revocado', x.authorized ? 'ok' : 'bad'), x.authorized ? `<button class="btn btn-ghost danger" data-api="devices|DELETE|/${e(x.id)}" data-confirm="¿Revocar ${e(x.name)}?" data-ok="Dispositivo revocado" data-reload>Revocar</button>` : '']))}</section>`;
};
V.cuenta = async el => {
  const a = await api('account'), p = a.providers;
  el.innerHTML = head('Mi cuenta', 'Tus datos, cuentas vinculadas y preferencias.') + `<section class="panel"><h3>Datos personales</h3><form class="form" data-api="account|PUT" data-ok="Datos guardados"><label>Nombre<input name="name" value="${e(a.name)}" required></label><label>Correo<input name="email" type="email" value="${e(a.email)}" required></label><label>Teléfono<input name="phone" value="${e(a.phone)}"></label><button class="btn btn-primary">Guardar cambios</button></form></section><section class="panel"><h3>Cuentas vinculadas</h3><ul class="list">${['google', 'github'].map(k => `<li><span>${k === 'google' ? 'Google' : 'GitHub'}</span>${p[k] ? badge('Vinculada', 'ok') : badge('No vinculada', 'info')}<button class="btn btn-outline" data-api="account|${p[k] ? 'DELETE' : 'POST'}|/providers/${k}" ${p[k] ? 'data-confirm="¿Desvincular esta cuenta?"' : ''} data-ok="Cuenta actualizada" data-reload>${p[k] ? 'Desvincular' : 'Vincular'}</button></li>`).join('')}</ul></section><section class="panel"><h3>Preferencias</h3><form class="form" data-api="account|PATCH|/prefs" data-ok="Preferencias guardadas"><label class="check"><input type="checkbox" name="lowBalance" ${a.prefs.lowBalance ? 'checked' : ''}> Avisarme cuando el saldo sea bajo</label><label class="check"><input type="checkbox" name="news" ${a.prefs.news ? 'checked' : ''}> Recibir novedades de producto</label><button class="btn btn-outline">Guardar preferencias</button></form></section><section class="panel danger-zone"><h3>Eliminar cuenta</h3><p>Se enviará una solicitud de eliminación que el servidor procesará. Esta acción no se puede deshacer.</p><button class="btn btn-ghost danger" data-api="account|DELETE" data-confirm="¿Solicitar la eliminación de tu cuenta?" data-ok="Solicitud de eliminación enviada">Solicitar eliminación</button></section>`;
};
V.actividad = async el => {
  const d = await api('activity', { query: { page: S.page, limit: 10, ...(S.type ? { type: S.type } : {}) } }), pages = Math.max(1, Math.ceil(d.total / 10));
  const T = { '': 'Todos', login: 'Inicios de sesión', inference: 'Inferencias', purchase: 'Compras', payment: 'Pagos', plan: 'Cambios de plan', core: 'Core', device: 'Dispositivos', security: 'Seguridad' };
  el.innerHTML = head('Actividad', 'Registro cronológico de tu cuenta.') + `<div class="toolbar"><select id="at">${Object.entries(T).map(([k, v]) => `<option value="${k}" ${k === S.type ? 'selected' : ''}>${v}</option>`).join('')}</select></div><section class="panel"><ul class="acts">${d.items.length ? d.items.map(act).join('') : empty()}</ul><div class="pager"><button class="btn btn-outline" data-pg="-1" ${S.page <= 1 ? 'disabled' : ''}>Anterior</button><span>Página ${S.page} de ${pages}</span><button class="btn btn-outline" data-pg="1" ${S.page >= pages ? 'disabled' : ''}>Siguiente</button></div></section>`;
  $('#at').onchange = ev => { S.type = ev.target.value; S.page = 1; show(); };
  $$('[data-pg]').forEach(b => b.onclick = () => { S.page += +b.dataset.pg; show(); });
};
V.seguridad = async el => {
  const [ss, ac] = await Promise.all([api('sessions'), api('account')]);
  el.innerHTML = head('Seguridad', 'Contraseña, sesiones y acceso.') + `<section class="panel"><h3>Cambiar contraseña</h3><form class="form" data-api="account|POST|/password" data-ok="Contraseña actualizada" data-reset><label>Contraseña actual<input name="current" type="password" autocomplete="current-password" required></label><label>Nueva contraseña<input name="next" type="password" autocomplete="new-password" minlength="8" required></label><button class="btn btn-primary">Actualizar contraseña</button></form></section><section class="panel"><div class="ph"><h3>Sesiones activas</h3><button class="btn btn-ghost danger" data-api="sessions|DELETE|/others" data-confirm="¿Cerrar todas las demás sesiones?" data-ok="Otras sesiones cerradas" data-reload>Cerrar otras sesiones</button></div>${table(['Dispositivo', 'IP', 'Último acceso', ''], ss.items.map(s => [e(s.device), e(s.ip), e(s.last), s.current ? badge('Esta sesión', 'ok') : `<button class="btn btn-ghost danger" data-api="sessions|DELETE|/${e(s.id)}" data-ok="Sesión cerrada" data-reload>Cerrar</button>`]))}</section><section class="panel"><h3>Autenticación en dos pasos (MFA)</h3>${ac.mfa.supported ? `<button class="btn btn-outline" data-api="account|POST|/mfa" data-ok="MFA actualizado" data-reload>${ac.mfa.enabled ? 'Desactivar' : 'Activar'} MFA</button>` : '<p class="note">MFA aún no está disponible en la plataforma.</p>'}</section><section class="panel"><div class="ph"><h3>Dispositivos</h3><a class="link" href="#/dispositivos">Administrar</a></div></section>`;
};
V.soporte = async el => {
  const t = await api('tickets');
  el.innerHTML = head('Soporte', 'Ayuda, documentación y tickets.', CFG.docsUrl ? `<a class="btn btn-outline" href="${e(CFG.docsUrl)}" target="_blank" rel="noopener">Documentación</a>` : '<button class="btn btn-outline" disabled title="Documentación no configurada">Documentación</button>') + `<section class="grid two"><div class="panel"><h3>Preguntas frecuentes</h3><div class="faq">${[['¿Cómo funcionan los créditos?', 'Cada inferencia descuenta créditos según el modelo y los tokens usados. El ledger registra cada movimiento.'], ['¿Dónde veo mi facturación?', 'En Finanzas → Facturación encontrarás facturas, pagos y métodos de pago.'], ['¿Cómo autorizo un dispositivo?', 'Instala AXYRON Core con una licencia válida; el dispositivo aparecerá en Dispositivos.'], ['¿Puedo usar la cuenta en el móvil?', 'Sí, el panel está adaptado a móvil, tablet y escritorio.']].map(q => `<details><summary>${q[0]}</summary><p>${q[1]}</p></details>`).join('')}</div></div><div class="panel"><h3>Crear ticket</h3><form class="form" data-api="tickets|POST" data-ok="Ticket creado" data-reset data-reload><label>Tipo<select name="kind"><option value="support">Consulta</option><option value="bug">Reporte de error</option><option value="billing">Facturación</option></select></label><label>Asunto<input name="subject" required></label><label>Descripción<textarea name="body" rows="4" required></textarea></label><button class="btn btn-primary">Enviar ticket</button></form></div></section><section class="panel"><h3>Mis solicitudes</h3>${table(['Ticket', 'Asunto', 'Fecha', 'Estado'], t.items.map(x => [e(x.id), e(x.subject), fd(x.date), badge(x.status)]))}</section>`;
};

/* ---------- router y shell ---------- */
const cur = () => (location.hash.replace('#/', '') || 'inicio');
let ver = 0;
async function show() {
  const id = V[cur()] ? cur() : 'inicio', my = ++ver;
  $$('[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === id));
  document.title = ({ inicio: 'Inicio' }[id] || NAV.flatMap(g => g[1]).find(i => i[0] === id)[1]) + ' · AXYRON ATOMIC';
  const el = document.createElement('main'); el.id = 'view'; el.tabIndex = -1; el.innerHTML = '<div class="skel"><i></i><i></i><i></i></div>'; main.replaceWith(el); main = el;
  try { await V[id](el); } catch (x) { if (my === ver) el.innerHTML = stateBox(x); }
  closeNav(); window.scrollTo(0, 0);
}
$('#nav').innerHTML = NAV.map(g => `<p class="grp">${g[0]}</p>${g[1].map(i => `<a href="#/${i[0]}" data-nav="${i[0]}">${ic(i[2])}<span>${i[1]}</span></a>`).join('')}`).join('');
$('#bnav').innerHTML = BOTTOM.map(b => { const i = NAV.flatMap(g => g[1]).find(x => x[0] === b); return `<a href="#/${b}" data-nav="${b}">${ic(i[2])}<span>${i[1].replace('AXYRON ', '')}</span></a>`; }).join('');
$('#uname').textContent = '…'; api('me').then(m => { $('#uname').textContent = m.name; $('#uav').innerHTML = av(m.name); }).catch(() => { $('#uname').textContent = 'Cuenta'; $('#uav').innerHTML = av('?'); });
if (DEMO) $('#demo').hidden = false;
const closeNav = () => { document.body.classList.remove('navopen'); $$('.pop').forEach(p => p.hidden = true); };
$('#burger').onclick = () => document.body.classList.toggle('navopen');
$('#scrim').onclick = closeNav;
$('#bell').onclick = async ev => { ev.stopPropagation(); const p = $('#notif'); p.hidden = !p.hidden; $('#umenu').hidden = true; if (!p.hidden) { p.innerHTML = '<p class="muted">Cargando…</p>'; try { const a = await api('activity', { query: { limit: 5 } }); p.innerHTML = `<b>Notificaciones</b><ul class="acts">${a.items.length ? a.items.map(act).join('') : empty()}</ul>`; } catch (x) { p.innerHTML = `<p class="muted">${e(errOf(x)[0])}</p>`; } } };
$('#ubtn').onclick = ev => { ev.stopPropagation(); const p = $('#umenu'); p.hidden = !p.hidden; $('#notif').hidden = true; };
document.addEventListener('click', ev => { if (!ev.target.closest('.pop,#bell,#ubtn')) $$('.pop').forEach(p => p.hidden = true); });
$('#gs').addEventListener('keydown', ev => { if (ev.key === 'Enter') { S.q = ev.target.value; location.hash = '#/modelos'; if (cur() === 'modelos') show(); } });

/* acciones genéricas por data-attributes */
async function run(el, form) {
  const [key, method, path] = el.dataset.api.split('|');
  if (el.dataset.confirm && !confirm(el.dataset.confirm)) return;
  let body = el.dataset.body ? JSON.parse(el.dataset.body) : undefined;
  if (form) { body = {}; new FormData(form).forEach((v, k) => body[k] = v); $$('input[type=checkbox]', form).forEach(c => body[c.name] = c.checked); }
  const b = el.tagName === 'FORM' ? $('button', el) : el; if (b) b.disabled = true;
  try {
    const r = await api(key, { method, path, body });
    toast(el.dataset.ok + (DEMO ? ' (demo: no se guardó)' : ''), 'ok');
    if (r && r.url && /^https:/.test(r.url)) location.href = r.url;
    if (form && 'reset' in el.dataset) form.reset();
    if ('reload' in el.dataset) show();
  } catch (x) { toast(errOf(x)[0] + (x.message ? ': ' + x.message : ''), 'err'); if (x.status === 401) main.innerHTML = stateBox(x); }
  if (b) b.disabled = false;
}
document.addEventListener('submit', ev => { const f = ev.target.closest('form[data-api]'); if (f) { ev.preventDefault(); run(f, f); } });
document.addEventListener('click', ev => {
  const t = ev.target.closest('button,a'); if (!t) return;
  if (t.dataset.api && t.tagName === 'BUTTON') run(t);
  else if (t.hasAttribute('data-retry')) show();
  else if (t.dataset.days) { S.days = +t.dataset.days; S.from = S.to = null; show(); }
  else if (t.hasAttribute('data-custom')) { S.showCustom = true; $('.custom').hidden = false; }
  else if (t.hasAttribute('data-apply')) { const f = $('#df').value, to = $('#dt').value; if (!f || !to || f > to) return toast('Elige un rango de fechas válido.', 'err'); S.from = f; S.to = to; show(); }
  else if (t.hasAttribute('data-copy')) navigator.clipboard.writeText($('#resp').dataset.t || '').then(() => toast('Respuesta copiada'));
  else if (t.dataset.hist !== undefined) { const h = S.hist[+t.dataset.hist]; $('#prompt').value = h.p; $('#resp').innerHTML = `<div class="ans">${e(h.t).replace(/\n/g, '<br>')}</div>`; $('#prompt').dispatchEvent(new Event('input')); }
  else if (t.dataset.use) S.model = t.dataset.use;
});
$('#logout').onclick = async () => { try { await api('sessions', { method: 'DELETE', path: '/current' }); if (DEMO) toast('Demo: no se cierra la sesión.'); else location.href = CFG.loginUrl; } catch (x) { toast(errOf(x)[0], 'err'); } };

/* tema */
const KEY = 'axyron-theme', modes = ['system', 'light', 'dark'], mq = matchMedia('(prefers-color-scheme: dark)'); let mode = 'system'; try { mode = localStorage.getItem(KEY) || 'system'; } catch (x) {}
const theme = () => { const d = mode === 'system' ? mq.matches : mode === 'dark'; document.documentElement.dataset.theme = d ? 'dark' : 'light'; document.documentElement.dataset.mode = mode; $('#themeBtn').title = 'Tema: ' + mode; };
$('#themeBtn').onclick = () => { mode = modes[(modes.indexOf(mode) + 1) % 3]; try { localStorage.setItem(KEY, mode); } catch (x) {} theme(); };
mq.addEventListener('change', () => mode === 'system' && theme()); theme();
addEventListener('hashchange', show); show();
})();
