import { CFG, DEMO, api } from './dash-data.js';

(() => {
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat('es', { useGrouping: 'always' }), n = v => v == null || !Number.isFinite(Number(v)) ? '—' : nf.format(Number(v));
const money = (v, c = 'USD') => v == null || !Number.isFinite(Number(v)) ? '—' : new Intl.NumberFormat('es', { style: 'currency', currency: c }).format(Number(v));
const fd = d => { if (d == null || d === '') return '—'; const t = new Date(d); return isNaN(t) ? e(d) : t.toLocaleDateString('es', { day: '2-digit', month: 'short', year: 'numeric' }); };
const IC = { home: 'M3 11 12 3l9 8v10h-6v-6H9v6H3z', spark: 'M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z', cube: 'm12 2 9 5v10l-9 5-9-5V7zM12 12l9-5M12 12 3 7M12 12v10', coin: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v10M9 9.500h4.500a1.700 1.700 0 0 1 0 3.500h-3a1.700 1.700 0 0 0 0 3.500H15', card: 'M3 6h18v12H3zM3 10h18', receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6', cpu: 'M6 6h12v12H6zM9 9h6v6H9zM9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4', device: 'M4 5h16v11H4zM8 20h8M12 16v4', user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0', list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01', shield: 'M12 2 4 5v6c0 5 3.500 9 8 11 4.500-2 8-6 8-11V5z', help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.500 9.500a2.500 2.500 0 1 1 3.500 2.300c-.7.4-1 1-1 1.700M12 17h.01', bell: 'M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5', logout: 'M9 4H4v16h5M16 8l5 4-5 4M21 12H9', menu: 'M3 6h18M3 12h18M3 18h18', copy: 'M9 9h11v11H9zM5 15V4h11', send: 'M22 2 11 13M22 2l-7 20-4-9-9-4z', download: 'M12 3v12m0 0-4-4m4 4 4-4M4 21h16' };
const ic = k => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${IC[k]}"/></svg>`;
const NAV = [['GENERAL', [['inicio', 'Inicio', 'home'], ['inferencia', 'Inferencia IA', 'spark'], ['modelos', 'Modelos', 'cube'], ['trabajos', 'Trabajos', 'list']]], ['FINANZAS', [['creditos', 'Créditos', 'coin'], ['suscripcion', 'Suscripción', 'card'], ['facturacion', 'Facturación', 'receipt']]], ['INFRAESTRUCTURA', [['core', 'AXYRON Core', 'cpu'], ['dispositivos', 'Dispositivos', 'device']]], ['CUENTA', [['cuenta', 'Mi cuenta', 'user'], ['actividad', 'Actividad', 'list'], ['seguridad', 'Seguridad', 'shield'], ['soporte', 'Soporte', 'help']]]];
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
function pricingParts(p) {
  if (!p || typeof p !== 'object') return [];
  const currency = String(p.currency || 'USD').trim();
  const perMillion = value => Number.isFinite(Number(value)) ? Number(value) : null;
  const parts = [];
  const input = perMillion(p.inputPerMillion);
  const output = perMillion(p.outputPerMillion);
  const cacheRead = Number.isFinite(Number(p.cacheReadPer1k)) ? Number(p.cacheReadPer1k) : null;
  const cacheWrite = Number.isFinite(Number(p.cacheWritePer1k)) ? Number(p.cacheWritePer1k) : null;
  if (input != null) parts.push(`Entrada: ${input} ${currency}/1M tokens`);
  if (output != null) parts.push(`Salida: ${output} ${currency}/1M tokens`);
  if (cacheRead != null) parts.push(`Cache lectura: ${cacheRead} ${currency}/1K tokens`);
  if (cacheWrite != null) parts.push(`Cache escritura: ${cacheWrite} ${currency}/1K tokens`);
  return parts;
}
const pricingLabel = p => {
  const parts = pricingParts(p);
  return parts.length ? parts.join(' · ') : 'Precio no disponible';
};
const customerPricingLabel = p => pricingLabel(p);

/* ---------- vistas ---------- */
const V = {};
V.inicio = async el => {
  const q = S.from ? { days: Math.max(1, Math.round((new Date(S.to) - new Date(S.from)) / 864e5) + 1), from: S.from, to: S.to } : { days: S.days };
  const [me, cr, sub, us, ac, co] = await Promise.all([api('me'), api('credits'), api('subscription'), api('usage', { query: q }), api('activity', { query: { limit: 6 } }), api('core')]);
  const st = { ok: 'Operativo', warn: 'Degradado', down: 'Caído' };
  el.innerHTML = head(`Hola, ${e(me.name.split(' ')[0])}`, 'Resumen de tu cuenta, consumo y recursos.') + `
  <section class="panel hello">${av(me.name)}<div><h2>${e(me.name)}</h2><small>${e(me.email)}</small></div><div class="chips">${badge('Sesión ' + me.session, 'ok')}${badge('Plan ' + sub.plan, 'info')}${badge(sub.status)}<span class="chip">Renueva: ${fd(sub.renewal)}</span></div></section>
  <section class="grid kpis">${kpi('Créditos disponibles', n(cr.balance), 'coin')}${kpi('Créditos consumidos', n(cr.used), 'spark')}${kpi('Créditos recibidos', n(cr.received), 'download')}${kpi('Plan actual', e(sub.plan), 'card', money(sub.price, sub.currency) + ' / ' + e(sub.period))}${kpi('Recursos Core', co.vcpu == null ? 'No especificado' : `${co.vcpu} vCPU`, 'cpu', co.ram == null && co.storage == null ? 'Capacidad no publicada por el backend' : `${co.ram ?? '—'} GB RAM · ${co.storage ?? '—'} GB`)}<div class="panel kpi"><span class="kpi-ic">${ic('shield')}</span><small>Estado de servicios</small><ul class="svc">${me.services.map(s => `<li><i class="dot ${s.status}"></i>${e(s.name)}<b>${st[s.status] || e(s.status)}</b></li>`).join('')}</ul></div></section>
  <div class="filters" role="group" aria-label="Período">${[7, 30, 90].map(d => `<button class="pill-btn ${!S.from && S.days === d ? 'on' : ''}" data-days="${d}">${d} días</button>`).join('')}<button class="pill-btn ${S.from ? 'on' : ''}" data-custom>Personalizado</button><span class="custom" ${S.from || S.showCustom ? '' : 'hidden'}><input type="date" id="df" value="${S.from || ''}" aria-label="Desde"><input type="date" id="dt" value="${S.to || ''}" aria-label="Hasta"><button class="btn btn-outline" data-apply>Aplicar</button></span></div>
  <section class="grid charts"><div class="panel span2"><h3>Consumo de créditos</h3>${line(us.points, 'credits', 'Consumo de créditos')}</div><div class="panel"><h3>Distribución por modelo</h3>${donut(us.byModel)}</div><div class="panel span2"><h3>Historial de inferencias</h3>${bars(us.points, 'inf', 'Inferencias por día')}</div><div class="panel"><h3>Evolución del uso</h3>${line(us.points.map(p => ({ d: p.d, v: p.credits + p.inf * 3 })), 'v', 'Evolución del uso')}</div></section>
  <section class="grid two"><div class="panel"><div class="ph"><h3>Actividad reciente</h3><a href="#/actividad" class="link">Ver todo</a></div><ul class="acts">${ac.items.length ? ac.items.map(act).join('') : empty()}</ul></div><div class="panel"><h3>Accesos rápidos</h3><div class="quick">${[['inferencia', 'spark', 'Ejecutar inferencia'], ['modelos', 'cube', 'Explorar modelos'], ['creditos', 'coin', 'Comprar créditos'], ['facturacion', 'receipt', 'Consultar facturas'], ['core', 'cpu', 'Administrar Core'], ['soporte', 'help', 'Contactar soporte']].map(q => `<a href="#/${q[0]}" class="qa">${ic(q[1])}<span>${q[2]}</span></a>`).join('')}</div></div></section>`;
};
V.inferencia = async el => {
  const [{ items: ms }, cr, convs] = await Promise.all([api('models'), api('credits'), api('conversations')]);
  S.hist = convs.items.map(x => ({ id: x.id, p: x.title || 'Nueva conversación', m: fd(x.date), c: null, t: '' }));
  if (!ms.length) { el.innerHTML = head('Inferencia IA', 'Espacio de trabajo') + empty('No hay modelos disponibles.'); return; }
  S.model = ms.find(m => m.id === S.model)?.id || ms[0].id;
  el.innerHTML = head('Inferencia IA', 'Ejecuta modelos y consulta el coste antes de enviar.') + `<div class="grid infer"><section class="panel"><div class="sel3"><label>Modelo<select id="mod"></select></label><label>Buscar modelo<input id="msearch" placeholder="Filtrar…"></label></div><div id="minfo" class="minfo"></div><label class="lbl">Prompt<textarea id="prompt" rows="6" placeholder="Escribe tu solicitud…"></textarea></label><div class="est"><span id="est"></span><button class="btn btn-primary" id="send">${ic('send')} Enviar</button></div><div id="why" class="msg-warn"></div><div class="resp panel-in" id="resp" aria-live="polite">${empty('La respuesta aparecerá aquí.')}</div></section><aside class="panel"><h3>Historial de conversaciones</h3><ul class="hist">${S.hist.length ? S.hist.map((h, i) => `<li><button data-hist="${i}"><b>${e(h.p.slice(0, 48))}</b><small>${e(h.m)} · ${h.c ?? '—'} créditos</small></button></li>`).join('') : empty('Aún no hay conversaciones.')}</ul></aside></div>`;
  const mod = $('#mod'), ms2 = $('#msearch'), pr = $('#prompt');
  const fill = () => { const l = ms.filter(m => m.name.toLowerCase().includes(ms2.value.toLowerCase())); mod.innerHTML = l.map(m => `<option value="${e(m.id)}" ${m.id === S.model ? 'selected' : ''}>${e(m.name)}${m.status !== 'ok' ? ' (no disponible)' : ''}</option>`).join(''); if (l.length && !l.find(m => m.id === S.model)) S.model = l[0].id; upd(); };
  const upd = () => {
    S.model = mod.value || S.model; const m = ms.find(x => x.id === S.model); if (!m) return;
    const est = null;
    const why = m.status !== 'ok' ? 'El proveedor no está disponible ahora mismo.' : !pr.value.trim() ? '' : '';
    $('#minfo').innerHTML = `<b>${e(m.name)}</b> ${badge(m.status === 'ok' ? 'Operativo' : 'No disponible', m.status === 'ok' ? 'ok' : 'bad')}<p>${e(m.desc)}</p><div class="chips">${m.caps.map(c => `<span class="chip">${e(c)}</span>`).join('')}<span class="chip">Contexto: ${n(m.ctx)}</span><span class="chip">${e(pricingLabel(m.pricing))}</span></div>`;
    $('#est').innerHTML = `Precio: <b>${e(customerPricingLabel(m.pricing))}</b> · Saldo: <b>${n(cr.balance)}</b> <small>El coste final de la solicitud lo confirma el servidor según los tokens realmente consumidos.</small>`;
    $('#why').textContent = why; $('#send').disabled = !pr.value.trim() || !!why || m.status !== 'ok';
  };
  ms2.oninput = fill; mod.onchange = upd; pr.oninput = upd;
  $$('[data-hist]').forEach(btn => btn.onclick = async () => {
    const h = S.hist[Number(btn.dataset.hist)];
    if (!h?.id) return;
    const r = $('#resp');
    r.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    try {
      const conv = await api('conversation', { path: '/' + h.id });
      const msgs = conv.messages || [];
      const last = [...msgs].reverse().find(x => x.role === 'assistant');
      const firstUser = msgs.find(x => x.role === 'user');
      if (firstUser) pr.value = firstUser.content || '';
      if (last) {
        r.innerHTML = '<div class="ans">' + e(last.content || '') + '</div>';
        r.dataset.t = last.content || '';
      } else r.innerHTML = empty('La conversación no tiene respuestas todavía.');
      upd();
    } catch (x) {
      r.innerHTML = '<div class="alert error">' + e(errOf(x)[0] + ': ' + (x.message || errOf(x)[1])) + '</div>';
    }
  });
  fill();
  $('#send').onclick = async () => {
    const b = $('#send'), r = $('#resp'); b.disabled = true; r.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    try {
      const o = await api('inference', { method: 'POST', body: { model: S.model, prompt: pr.value } });
      let text = o.inference === 'not_configured'
        ? 'La API recibió la solicitud, pero todavía no hay un proveedor GPU compatible/configurado. No se generó una respuesta.'
        : o.inference === 'completed'
          ? 'Inferencia completada. Cargando la respuesta real…'
          : o.jobId
            ? 'Solicitud aceptada por AXYRON. El trabajo está en cola o en proceso; consulta su estado en la sección Trabajos.'
            : 'La API respondió sin crear un trabajo de inferencia. Estado: ' + (o.inference || 'no disponible') + '.';
      const c = o.consumedCredits ?? null;
      const conversationId = o.conversationId || null;
      if (o.inference === 'completed' && conversationId) {
        try {
          const conv = await api('conversation', { path: '/' + conversationId });
          const last = [...(conv.messages || [])].reverse().find(x => x.role === 'assistant');
          if (last?.content) text = last.content;
        } catch {
          text = 'La inferencia terminó correctamente, pero no se pudo cargar la respuesta. Abre la conversación desde el historial.';
        }
      }
      r.innerHTML = `<div class="ans">${e(text)}</div><div class="row-actions">${o.jobId ? `<span class="chip">Trabajo: ${e(o.jobId)}</span>` : ''}<span class="chip">Reserva: ${o.reservedCredits ?? '—'} créditos</span>${o.consumedCredits != null ? `<span class="chip">Consumido: ${e(o.consumedCredits)} créditos</span>` : ''}<a class="btn btn-outline" href="#/trabajos">Ver trabajos</a></div>`;
      r.dataset.t = text;
      S.hist.unshift({ id: conversationId, p: pr.value, m: ms.find(x => x.id === S.model).name, c, t: text });
      if (conversationId) S.hist = S.hist.slice(0, 50);
    } catch (x) { r.innerHTML = `<div class="alert error">${e(errOf(x)[0] + ': ' + (x.message || errOf(x)[1]))}</div>`; }
    upd();
  };
};
V.trabajos = async el => {
  const d = await api('jobs');
  const labels = { reserved: 'Reservado', queued: 'En cola', submitted: 'Enviado', running: 'En ejecución', succeeded: 'Completado', failed: 'Fallido', canceled: 'Cancelado' };
  const tone = status => status === 'succeeded' ? 'ok' : ['failed','canceled'].includes(status) ? 'bad' : ['reserved','queued','submitted','running'].includes(status) ? 'warn' : 'info';
  el.innerHTML = head('Trabajos de inferencia', 'Estado de tus solicitudes procesadas por el backend.') +
    `<section class="panel"><div class="ph"><h3>Historial de trabajos</h3><button class="btn btn-outline" data-jobs-refresh>Actualizar</button></div>${table(['Trabajo','Modelo','Estado','Reserva','Consumo','Creado','Acciones'], d.items.map(j => [
      `<code>${e(j.id.slice(0,8))}</code>`, e(j.modelName), badge(labels[j.status] || j.status, tone(j.status)),
      n(j.reserved), n(j.consumed), fd(j.created),
      `<div class="row-actions">${['reserved','queued','submitted','running'].includes(j.status) ? `<button class="btn btn-outline" data-job-sync="${e(j.id)}">Sincronizar</button><button class="btn btn-ghost danger" data-job-cancel="${e(j.id)}">Cancelar</button>` : ''}</div>`
    ]))}</section><p class="note">La reserva no se presenta como consumo final hasta que el servidor confirme el resultado.</p>`;
  $('[data-jobs-refresh]')?.addEventListener('click', show);
  $$('[data-job-sync]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    try { await api('job', { method: 'POST', path: '/' + b.dataset.jobSync, body: { action: 'sync' } }); toast('Estado del trabajo actualizado'); show(); }
    catch (x) { toast(errOf(x)[0] + ': ' + (x.message || ''), 'err'); b.disabled = false; }
  });
  $$('[data-job-cancel]').forEach(b => b.onclick = async () => {
    if (!confirm('¿Cancelar este trabajo de inferencia?')) return;
    b.disabled = true;
    try { await api('job', { method: 'POST', path: '/' + b.dataset.jobCancel, body: { action: 'cancel' } }); toast('Solicitud de cancelación enviada'); show(); }
    catch (x) { toast(errOf(x)[0] + ': ' + (x.message || ''), 'err'); b.disabled = false; }
  });
};
V.modelos = async el => {
  const { items } = await api('models');
  el.innerHTML = head('Catálogo de modelos', 'Elige el modelo que quieras usar.') + `<div class="toolbar"><input id="ms" type="search" placeholder="Buscar modelo…" value="${e(S.q)}"><select id="mst"><option value="">Todos los estados</option><option value="ok">Operativo</option><option value="down">No disponible</option></select><select id="mso"><option value="name">Ordenar: nombre</option><option value="cost">Ordenar: coste</option><option value="ctx">Ordenar: contexto</option></select></div><div class="model-list-wrap"><div class="model-list-head"><span>Nombre del modelo</span><span>Contexto</span><span>Entrada</span><span>Salida</span><span>Lectura de caché</span><span>Escritura de caché</span><span>Acción</span></div><ul class="model-list" id="mg"></ul></div>`;
  const price = (p, key, unit) => {
    const v = p && Number.isFinite(Number(p[key])) ? Number(p[key]) : null;
    if (v == null) return '—';
    return `${Number(v.toFixed(6))} ${p.currency || 'USD'}${unit}`;
  };
  const draw = () => {
    const q = $('#ms').value.toLowerCase(), s = $('#mst').value, o = $('#mso').value;
    const l = items.filter(m => (!q || m.name.toLowerCase().includes(q)) && (!s || m.status === s))
      .sort((a, b) => o === 'name' ? a.name.localeCompare(b.name) : o === 'cost' ? (a.pricing?.inputPerMillion ?? Infinity) - (b.pricing?.inputPerMillion ?? Infinity) : (b.ctx ?? 0) - (a.ctx ?? 0));
    $('#mg').innerHTML = l.length ? l.map(m => `<li class="model-row">
      <div class="model-name"><h3>${e(m.name)}</h3>${badge(m.status === 'ok' ? 'Operativo' : 'No disponible', m.status === 'ok' ? 'ok' : 'bad')}</div>
      <div class="model-price">${e(m.ctx == null ? '—' : Number(m.ctx).toLocaleString())}</div>
      <div class="model-price">${e(price(m.pricing, 'inputPerMillion', '/1M'))}</div>
      <div class="model-price">${e(price(m.pricing, 'outputPerMillion', '/1M'))}</div>
      <div class="model-price">${e(price(m.pricing, 'cacheReadPer1k', '/1K'))}</div>
      <div class="model-price">${e(price(m.pricing, 'cacheWritePer1k', '/1K'))}</div>
      <div><a class="btn btn-outline" href="#/inferencia" data-use="${e(m.id)}">Usar</a></div>
    </li>`).join('') : empty('Ningún modelo coincide.');
  };
  $$('.toolbar input,.toolbar select', el).forEach(i => i.oninput = draw); draw();
};
V.creditos = async el => {
  const [cr, ledger] = await Promise.all([api('credits'), api('ledger')]);
  const labels = {
    grant_subscription: 'Crédito de suscripción',
    grant_purchase: 'Compra de créditos',
    reserve: 'Reserva de inferencia',
    consume: 'Consumo de inferencia',
    release: 'Liberación de reserva',
    refund: 'Reembolso',
    adjust_admin: 'Ajuste administrativo'
  };
  const tone = type => ['grant_subscription','grant_purchase','release','refund'].includes(type) ? 'ok' : ['reserve','consume'].includes(type) ? 'warn' : 'info';
  el.innerHTML = head('Créditos', 'Saldo disponible, recargas y movimientos registrados por el servidor.') +
    `<section class="grid kpis">${kpi('Saldo actual', n(cr.balance), 'coin')}${kpi('Precio por crédito', cr.unitPriceCents == null ? 'No configurado' : money(cr.unitPriceCents / 100, cr.currency), 'card')}</section>
    <section class="panel"><h3>Comprar créditos</h3>
      <form class="form" data-api="checkout|POST" data-ok="Orden de pago creada">
        <label>Cantidad de créditos<input name="credits" id="credit-amount" type="number" min="1" max="100000" step="1" required placeholder="Ej. 1000"></label>
        <p class="note" id="credit-estimate">${cr.unitPriceCents == null ? 'Precio unitario no configurado.' : 'Precio unitario: ' + money(cr.unitPriceCents / 100, cr.currency)}</p>
        <button class="btn btn-primary" ${cr.unitPriceCents == null ? 'disabled title="El precio por crédito no está configurado en el servidor"' : ''}>Crear orden de pago</button>
      </form>
      <small class="note">El precio lo calcula el backend. Los créditos solo se acreditan después de confirmar el pago con el proveedor.</small>
    </section>
    <section class="panel"><h3>Movimientos de créditos</h3>
      ${table(['Fecha','Tipo','Origen','Cantidad','Saldo después','Referencia'], ledger.entries.map(x => [
        fd(x.date), e(labels[x.type] || x.type), e(x.source || '—'),
        ['grant_subscription','grant_purchase','release','refund'].includes(x.type) ? '+' + n(x.amount) : x.type === 'consume' || x.type === 'reserve' ? '-' + n(x.amount) : n(x.amount),
        n(x.balanceAfter), e(x.refId ? (x.refType ? x.refType + ' · ' : '') + x.refId.slice(0, 12) : '—')
      ]))}</section>`;
  const amount = $('#credit-amount'), estimate = $('#credit-estimate');
  amount?.addEventListener('input', () => { const qty = Number(amount.value); estimate.textContent = cr.unitPriceCents == null || !Number.isSafeInteger(qty) || qty < 1 ? 'Introduce una cantidad válida.' : 'Total estimado: ' + money(qty * cr.unitPriceCents / 100, cr.currency) + '. El servidor confirma el importe final.'; });
};
V.suscripcion = async el => {
  const [s, pl] = await Promise.all([api('subscription'), api('plans')]);
  el.innerHTML = head('Suscripción', 'Tu plan, renovación y cambios.') + `<section class="panel plan"><div><small>Plan actual</small><h2>${e(s.plan)}</h2><strong>${money(s.price, s.currency)} <small>/ ${e(s.period)}</small></strong></div><dl class="dl">${[['Estado', badge(s.status)], ['Inicio', fd(s.start)], ['Próxima renovación', fd(s.renewal)], ['Créditos incluidos', n(s.credits)], ['Recursos Core', e(s.core)]].map(r => `<div><dt>${r[0]}</dt><dd>${r[1]}</dd></div>`).join('')}</dl><div class="row-actions">${s.cancelable ? `<button class="btn btn-primary" data-api="subscription|POST|/renew" data-ok="Factura de renovación creada" data-reload>Renovar con QvaPay</button>` : ''}${s.autoRenewSupported ? `<button class="btn btn-outline" data-api="subscription|PATCH" data-body='${e(JSON.stringify({ autoRenew: !s.autoRenew }))}' data-ok="Renovación actualizada" data-reload>${s.autoRenew ? 'Desactivar' : 'Activar'} renovación automática</button>` : '<small class="note">La renovación automática no está disponible; la renovación se realiza mediante una factura y pago verificado.</small>'}${s.cancelable ? `<button class="btn btn-ghost danger" data-api="subscription|DELETE" data-confirm="¿Cancelar tu suscripción?" data-ok="Cancelación solicitada" data-reload>Cancelar suscripción</button>` : ''}</div></section><section class="panel"><h3>Cambiar de plan</h3><div class="grid cards">${pl.items.map(p => `<div class="pack ${p.name === s.plan ? 'cur' : ''}"><b>${e(p.name)}</b><strong>${money(p.price, s.currency)}</strong><small>${e(p.period)}</small><ul><li>${n(p.credits)} créditos</li><li>Core: ${e(p.core)}</li></ul>${p.name === s.plan ? badge('Plan actual', 'ok') : s.cancelable ? '<small class="note">El backend no admite cambios de plan mientras exista una suscripción activa.</small>' : `<button class="btn btn-primary" data-api="subscription|PATCH" data-body='${e(JSON.stringify({ plan: p.id }))}' data-confirm="¿Cambiar al plan ${e(p.name)}? El servidor calculará el importe." data-ok="Cambio de plan solicitado" data-reload>Elegir</button>`}</div>`).join('')}</div></section>`;
};
V.facturacion = async el => {
  const d = await api('invoices');
  el.innerHTML = head('Facturación', 'Órdenes de pago y facturas registradas por el servidor.') + `<section class="panel"><h3>Facturas y órdenes</h3>${table(['Referencia', 'Fecha', 'Tipo', 'Importe', 'Estado', 'Proveedor', ''], d.invoices.map(i => [e(i.id), fd(i.date), e(i.kind || '—'), money(i.amount, i.currency), badge(i.status), e(i.provider + (i.providerStatus ? ' · ' + i.providerStatus : '')), i.url ? `<a class="link" href="${e(i.url)}" target="_blank" rel="noopener noreferrer">Continuar pago</a>` : '—']))}</section><section class="panel"><h3>Historial de pagos</h3>${table(['Pago', 'Fecha', 'Importe', 'Método', 'Estado'], d.payments.map(p => [e(p.id), fd(p.date), money(p.amount, p.currency), e(p.method), badge(p.status)]))}</section><section class="panel"><h3>Métodos de pago</h3><p class="note">La API todavía no ofrece un portal de cliente ni gestión de métodos guardados. Aquí se muestran las órdenes de pago realmente registradas.</p></section>`;
};
V.core = async el => {
  const [c, sub] = await Promise.all([api('core'), api('subscription')]);
  const active = c.status === 'active';
  const planName = sub.plan && sub.plan !== 'Sin suscripción' ? sub.plan : 'Sin plan registrado';
  const activationLimit = c.maxDevices == null ? 'No informado por el servidor' : `${c.activations.used} / ${c.maxDevices}`;
  const statusText = active ? 'Licencia Core activa' : 'Sin licencia Core activa';
  const licenseRows = c.licenses.map(l => [e(l.id), `<code>${e(l.key)}</code>`, fd(l.expires), badge(l.status, 'ok')]);
  const instanceRows = c.instances.map(i => [e(i.name), e(i.platform), e(i.version), fd(i.last), badge(i.status, i.status === 'active' ? 'ok' : 'warn')]);
  el.innerHTML = head('AXYRON Core', 'Estado de tu licencia y dispositivos vinculados a tu suscripción.', c.installerUrl ? `<a class="btn btn-primary" href="${e(c.installerUrl)}">${ic('download')} Descargar instalador</a>` : '<button class="btn btn-primary" disabled title="El backend todavía no publica una URL de instalador">Instalador no disponible</button>') +
    `<section class="grid kpis">${kpi('Plan de la cuenta', e(planName), 'card', sub.status ? 'Estado: ' + e(sub.status) : '')}${kpi('Acceso AXYRON Core', active ? 'Activo' : 'No habilitado', 'shield', statusText)}${kpi('Dispositivos autorizados', activationLimit, 'device')}${kpi('Vencimiento', active ? fd(c.expiresAt) : 'No disponible', 'card')}</section>
    <section class="grid two">
      <div class="panel"><h3>Licencia vinculada</h3>
        ${active ? table(['Identificador de suscripción', 'Plan', 'Vence', 'Estado'], [[`<code>${e(c.subscriptionId)}</code>`, e(planName), fd(c.expiresAt), badge('Activa', 'ok')]]) : `<div class="state"><h3>No hay una licencia Core activa</h3><p>El panel consulta tu suscripción existente. No se ha creado ni asignado otro plan.</p>${sub.id ? `<p class="note">Suscripción encontrada: <code>${e(sub.id)}</code> · ${e(planName)}</p>` : '<p class="note">No se encontró una suscripción en la cuenta.</p>'}</div>`}
      </div>
      <div class="panel"><h3>Capacidades confirmadas por el servidor</h3>
        ${active ? `<dl class="dl"><div><dt>Límite de dispositivos</dt><dd>${c.maxDevices == null ? '—' : n(c.maxDevices)}</dd></div><div><dt>Gracia sin conexión</dt><dd>${c.offlineGraceHours == null ? '—' : n(c.offlineGraceHours) + ' horas'}</dd></div><div><dt>Recursos vCPU / RAM / almacenamiento</dt><dd>No expuestos por la API</dd></div></dl>` : '<p class="note">Los límites de Core solo se muestran cuando el servidor confirma una licencia activa. No se inventan recursos ni cuotas.</p>'}
      </div>
    </section>
    <section class="panel"><h3>Instancias registradas</h3>${instanceRows.length ? table(['Dispositivo', 'Sistema', 'Versión', 'Último uso', 'Estado'], instanceRows) : empty('No hay dispositivos registrados en esta cuenta.')}</section>
    <section class="panel"><div class="ph"><h3>Dispositivos autorizados</h3><a class="link" href="#/dispositivos">Administrar</a></div><small class="note">El acceso se valida con la suscripción y los permisos de Core configurados en el servidor.</small></section>`;
};
V.dispositivos = async el => {
  const d = await api('devices');
  el.innerHTML = head('Dispositivos', 'Equipos autorizados para usar AXYRON Core.') + `<section class="panel">${table(['Dispositivo', 'Sistema', 'Último uso', 'Estado', ''], d.items.map(x => [e(x.name), e(x.os), fd(x.last), badge(x.authorized ? 'Autorizado' : 'Revocado', x.authorized ? 'ok' : 'bad'), x.authorized ? `<button class="btn btn-ghost danger" data-api="devices|DELETE|/${e(x.id)}" data-confirm="¿Revocar ${e(x.name)}?" data-ok="Dispositivo revocado" data-reload>Revocar</button>` : '']))}</section>`;
};
V.cuenta = async el => {
  const a = await api('account');
  el.innerHTML = head('Mi cuenta', 'Datos de identidad sincronizados con AXYRON IDENTITY.') +
    `<section class="panel"><h3>Datos personales</h3>
      <form class="form" data-api="account|PATCH" data-ok="Nombre actualizado" data-reload>
        <label>Nombre visible<input name="name" value="${e(a.name)}" required maxlength="80"></label>
        <label>Correo electrónico<input type="email" value="${e(a.email)}" readonly aria-readonly="true"></label>
        <button class="btn btn-primary">Guardar nombre</button>
      </form>
      <div class="chips">${badge(a.emailVerified ? "Correo verificado" : "Correo pendiente de verificación", a.emailVerified ? "ok" : "warn")}<span class="chip">Cuenta creada: ${fd(a.createdAt)}</span></div><small class="note">El correo se verifica durante el registro y no puede modificarse desde este panel.</small>
    </section>
    <section class="panel"><h3>Integraciones de acceso</h3><p class="note">El backend permite iniciar sesión con Google o GitHub cuando sus credenciales OAuth están configuradas. La gestión de cuentas vinculadas todavía no está disponible.</p></section>`;
};
V.actividad = async el => {
  const d = await api('activity', { query: { page: S.page, limit: 10, ...(S.type ? { type: S.type } : {}) } }), pages = Math.max(1, Math.ceil(d.total / 10));
  const T = { '': 'Todos', login: 'Inicios de sesión', inference: 'Inferencias', purchase: 'Compras', payment: 'Pagos', plan: 'Cambios de plan', core: 'Core', device: 'Dispositivos', security: 'Seguridad' };
  el.innerHTML = head('Actividad', 'Registro cronológico de tu cuenta.') + `<div class="toolbar"><select id="at">${Object.entries(T).map(([k, v]) => `<option value="${k}" ${k === S.type ? 'selected' : ''}>${v}</option>`).join('')}</select></div><section class="panel"><ul class="acts">${d.items.length ? d.items.map(act).join('') : empty()}</ul><div class="pager"><button class="btn btn-outline" data-pg="-1" ${S.page <= 1 ? 'disabled' : ''}>Anterior</button><span>Página ${S.page} de ${pages}</span><button class="btn btn-outline" data-pg="1" ${S.page >= pages ? 'disabled' : ''}>Siguiente</button></div></section>`;
  $('#at').onchange = ev => { S.type = ev.target.value; S.page = 1; show(); };
  $$('[data-pg]').forEach(b => b.onclick = () => { S.page += +b.dataset.pg; show(); });
};
V.seguridad = async el => {
  const ss = await api('sessions');
  el.innerHTML = head('Seguridad', 'Controla las sesiones abiertas de tu cuenta.') +
    `<section class="panel"><div class="ph"><h3>Sesiones activas</h3><button class="btn btn-ghost danger" data-api="sessions|DELETE|/others" data-confirm="¿Cerrar todas las demás sesiones?" data-ok="Otras sesiones cerradas" data-reload>Cerrar otras sesiones</button></div>
      ${table(['Sesión', 'IP', 'Último acceso', ''], ss.items.filter(x => !x.revokedAt).map(x => [e(x.device), e(x.ip), fd(x.last), x.current ? badge('Esta sesión', 'ok') : `<button class="btn btn-ghost danger" data-api="sessions|DELETE|/${e(x.id)}" data-ok="Sesión cerrada" data-reload>Cerrar</button>`]))}
    </section>
    <section class="panel"><h3>Protección de cuenta</h3><p class="note">El restablecimiento de contraseña se realiza mediante el enlace seguro enviado al correo. La autenticación en dos pasos todavía no está disponible.</p></section>
    <section class="panel"><div class="ph"><h3>Dispositivos autorizados</h3><a class="link" href="#/dispositivos">Administrar</a></div></section>`;
};
V.soporte = async el => {
  const [d, billing] = await Promise.all([api('tickets'), api('invoices')]);
  const paidInvoices = (billing.invoices || []).filter(x => String(x.status).toLowerCase() === 'paid');
  const priorities = { low: 'Baja', normal: 'Normal', high: 'Alta', urgent: 'Urgente' };
  const refundStatuses = { pending: 'Pendiente de revisión administrativa', approved: 'Aprobada · pendiente de ejecución externa', rejected: 'Rechazada', refund_pending_credit_review: 'Reembolso externo registrado · revisión de créditos', refunded: 'Reembolso registrado' };
  const statuses = { open: 'Abierto', pending: 'En espera', resolved: 'Resuelto' };
  el.innerHTML = head('Soporte', 'Centro de ayuda de AXYRON ATOMIC.') +
    `<section class="panel"><h3>Preguntas frecuentes</h3><div class="faq">${[['¿Cómo funcionan los créditos?', 'Cada inferencia reserva créditos y el backend liquida el consumo cuando confirma el resultado.'], ['¿Dónde veo mi facturación?', 'En Finanzas → Facturación encontrarás las facturas registradas por el servidor.'], ['¿Cómo autorizo un dispositivo?', 'Instala AXYRON Core y autorízalo con una licencia de suscripción activa.'], ['¿Puedo usar la cuenta en el móvil?', 'Sí, el panel está adaptado a móvil, tablet y escritorio.']].map(q => `<details><summary>${q[0]}</summary><p>${q[1]}</p></details>`).join('')}</div></section>
    <section class="panel"><div class="ph"><h3>Crear solicitud de soporte</h3></div>
      <form class="form" data-api="tickets|POST" data-ok="Solicitud enviada" data-reload data-reset>
        <label>Asunto<input name="subject" minlength="5" maxlength="160" required placeholder="Describe brevemente el problema"></label>
        <label>Prioridad<select name="priority"><option value="low">Baja</option><option value="normal" selected>Normal</option><option value="high">Alta</option><option value="urgent">Urgente</option></select></label>
        <label>Mensaje<textarea name="message" minlength="10" maxlength="5000" required rows="4" placeholder="Explica qué necesitas"></textarea></label>
        <div class="field-divider"><strong>Solicitud de reembolso (opcional)</strong><p class="note">Esto solo crea una solicitud por ticket. No devuelve dinero ni modifica tus créditos. Un administrador revisará tu caso y decidirá si lo aprueba o lo rechaza.</p></div>
        <label>Factura pagada<select name="refundInvoiceId"><option value="">No estoy solicitando un reembolso</option>${paidInvoices.map(i => `<option value="${e(i.id)}">${e(i.id)} · ${money(i.amount, i.currency)} · ${fd(i.date)}</option>`).join('')}</select></label>
        <label>Motivo de la solicitud<textarea name="refundReason" minlength="10" maxlength="2000" rows="3" placeholder="Explica por qué solicitas el reembolso (si corresponde)"></textarea></label>
        <button class="btn btn-primary">Enviar solicitud</button>
      </form>
    </section>
    <section class="panel"><h3>Mis solicitudes</h3>
      ${d.items.length ? `<div class="table-wrap"><table><thead><tr><th>Asunto</th><th>Prioridad</th><th>Estado</th><th>Actualizado</th><th></th></tr></thead><tbody>${d.items.map(t => `<tr><td>${e(t.subject)}</td><td>${e(priorities[t.priority] || t.priority)}</td><td>${badge(statuses[t.status] || t.status)}${t.refundStatus ? `<small class="muted">${e(refundStatuses[t.refundStatus] || t.refundStatus)}</small>` : ''}</td><td>${fd(t.updated || t.date)}</td><td><button class="btn btn-ghost" type="button" data-ticket-open="${e(t.id)}">Ver</button></td></tr>`).join('')}</tbody></table></div>` : empty()}
      <div id="ticket-detail" class="ticket-detail" aria-live="polite"></div>
    </section>`;
  el.querySelectorAll('[data-ticket-open]').forEach(button => button.addEventListener('click', async () => {
    const panel = el.querySelector('#ticket-detail');
    panel.innerHTML = '<p class="muted">Cargando solicitud…</p>';
    try {
      const detail = await api('tickets', { path: '/' + button.dataset.ticketOpen });
      const t = detail.ticket;
      panel.innerHTML = `<div class="ph"><h3>${e(t.subject)}</h3>${badge(statuses[t.status] || t.status)}</div>
        ${t.refundStatus ? `<section class="note"><strong>Solicitud de reembolso: ${e(refundStatuses[t.refundStatus] || t.refundStatus)}</strong><p>Factura: ${e(t.refundInvoiceId || '—')}</p><p>${e(t.refundReason || '')}</p>${t.refundDecisionReason ? `<p>Respuesta administrativa: ${e(t.refundDecisionReason)}</p>` : ''}</section>` : ''}
        <div class="acts">${detail.messages.map(m => `<article class="act"><div><b>${e(m.author)}</b><p>${e(m.body).replace(/\n/g, '<br>')}</p><small>${fd(m.date)}</small></div></article>`).join('')}</div>
        ${t.status === 'resolved' ? '<p class="note">Esta solicitud está resuelta. Crea una nueva si necesitas más ayuda.</p>' : `<form class="form" data-api="tickets|POST|/${e(t.id)}/replies" data-ok="Respuesta enviada" data-reload data-reset><label>Responder<textarea name="message" minlength="2" maxlength="5000" required rows="3" placeholder="Escribe tu respuesta"></textarea></label><button class="btn btn-primary">Enviar respuesta</button></form>`}`;
    } catch (error) {
      panel.innerHTML = `<p class="note">${e(errOf(error)[0])}</p>`;
    }
  }));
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
async function loadNotifications() {
  const p = $('#notif'); p.innerHTML = '<p class="muted">Cargando…</p>';
  try {
    const a = await api('notifications');
    $('#bell').title = a.unreadCount ? a.unreadCount + ' notificaciones sin leer' : 'Notificaciones';
    p.innerHTML = `<div class="ph"><b>Notificaciones</b><button class="btn btn-outline" data-notif-all ${a.unreadCount ? '' : 'disabled'}>Marcar todas leídas</button></div><ul class="acts">${a.items.length ? a.items.map(x => {
      const href = /^\/(?!\/)/.test(x.href) ? x.href : '';
      return `<li class="act"><span class="act-ic">${ic('bell')}</span><div><b>${e(x.title || 'Notificación')}</b><small>${e(x.message || '')} · ${fd(x.date)}</small>${href ? `<a class="link" href="${e(href)}">Abrir</a>` : ''}</div>${x.read ? badge('Leída') : `<button class="btn btn-outline" data-notif-read="${e(x.id)}">Marcar leída</button>`}</li>`;
    }).join('') : '<li class="muted">No tienes notificaciones.</li>'}</ul>`;
    p.querySelectorAll('[data-notif-read]').forEach(b => b.onclick = async () => { b.disabled = true; try { await api('notifications',{method:'POST',path:'/'+b.dataset.notifRead}); await loadNotifications(); } catch(x) { toast(errOf(x)[0],'err'); b.disabled=false; } });
    p.querySelector('[data-notif-all]')?.addEventListener('click', async () => { try { await api('notifications',{method:'POST',body:{readAll:true}}); await loadNotifications(); } catch(x) { toast(errOf(x)[0],'err'); } });
  } catch (x) { p.innerHTML = `<p class="muted">${e(errOf(x)[0])}</p>`; }
}
$('#bell').onclick = async ev => { ev.stopPropagation(); const p = $('#notif'); p.hidden = !p.hidden; $('#umenu').hidden = true; if (!p.hidden) await loadNotifications(); };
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
