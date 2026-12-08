(() => {
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat('es', { useGrouping: 'always' }), n = v => v == null || !Number.isFinite(Number(v)) ? '—' : nf.format(v);
const money = (v, c = 'USD') => v == null || !Number.isFinite(Number(v)) ? '—' : new Intl.NumberFormat('es', { style: 'currency', currency: c }).format(v);
const fd = d => { const t = new Date(d); return isNaN(t) ? e(d) : t.toLocaleDateString('es', { day: '2-digit', month: 'short', year: 'numeric' }); };
const IC = { users: 'M16 11a3 3 0 1 0 0-6M2 21a6 6 0 0 1 12 0M8 11a3 3 0 1 0 0-6M22 21a6 6 0 0 0-5-6', pulse: 'M3 12h4l3-8 4 16 3-8h4', gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2', home: 'M3 11 12 3l9 8v10h-6v-6H9v6H3z', spark: 'M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z', cube: 'm12 2 9 5v10l-9 5-9-5V7zM12 12l9-5M12 12 3 7M12 12v10', coin: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v10M9 9.500h4.500a1.700 1.700 0 0 1 0 3.500h-3a1.700 1.700 0 0 0 0 3.500H15', card: 'M3 6h18v12H3zM3 10h18', receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6', cpu: 'M6 6h12v12H6zM9 9h6v6H9zM9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4', device: 'M4 5h16v11H4zM8 20h8M12 16v4', user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0', list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01', shield: 'M12 2 4 5v6c0 5 3.500 9 8 11 4.500-2 8-6 8-11V5z', help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.500 9.500a2.500 2.500 0 1 1 3.500 2.300c-.7.4-1 1-1 1.700M12 17h.01', bell: 'M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5', logout: 'M9 4H4v16h5M16 8l5 4-5 4M21 12H9', menu: 'M3 6h18M3 12h18M3 18h18', copy: 'M9 9h11v11H9zM5 15V4h11', send: 'M22 2 11 13M22 2l-7 20-4-9-9-4z', download: 'M12 3v12m0 0-4-4m4 4 4-4M4 21h16' };
const ic = k => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${IC[k]}"/></svg>`;
const NAV = [['GENERAL', [['resumen', 'Resumen', 'home'], ['sistema', 'Estado del sistema', 'pulse']]], ['USUARIOS Y FINANZAS', [['usuarios', 'Usuarios', 'users'], ['suscripciones', 'Suscripciones', 'card'], ['pagos', 'Pagos', 'receipt'], ['consumo-gpu', 'Consumo GPU.ai', 'pulse'], ['creditos', 'Créditos', 'coin']]], ['IA E INFRAESTRUCTURA', [['modelos', 'Modelos', 'cube'], ['inferencias', 'Inferencias', 'spark'], ['gpu', 'GPU Bridge', 'device'], ['compute', 'Compute', 'cube'], ['aee', 'AEE', 'spark'], ['aee-gobernanza', 'Gobernanza AEE', 'shield'], ['core', 'Core y licencias', 'cpu']]], ['OPERACIONES', [['soporte', 'Soporte', 'help'], ['auditoria', 'Auditoría', 'list'], ['seguridad', 'Seguridad', 'shield'], ['ajustes', 'Ajustes', 'gear']]]];
const BOTTOM = ['resumen', 'usuarios', 'pagos', 'modelos', 'soporte'];
let main = $('#view'); const S = { days: 30, model: null, q: '', hist: [], page: 1, type: '', outboxStatus: '', outboxOffset: 0 };
const ART = '<svg viewBox="0 0 120 90" class="art" aria-hidden="true"><circle cx="60" cy="45" r="30" fill="none" stroke="url(#gA)" stroke-width="2"/><ellipse cx="60" cy="45" rx="46" ry="14" fill="none" stroke="#a855f7" stroke-width="1.500" transform="rotate(-20 60 45)"/><circle cx="60" cy="45" r="5" fill="#22e0f5"/></svg>';

/* ---------- utilidades de UI ---------- */
function toast(m, t = 'ok') { const d = document.createElement('div'); d.className = 'toast ' + t; d.textContent = m; $('#toasts').append(d); setTimeout(() => d.remove(), 4200); }
const ERR = { 401: ['Sesión expirada', 'Inicia sesión de nuevo para continuar.'], 403: ['Sin permiso', 'Tu cuenta no tiene acceso a este recurso.'], 404: ['Sin información', 'Todavía no hay datos para mostrar.'], 409: ['Conflicto', 'El recurso cambió en el servidor. Recarga e inténtalo de nuevo.'], 500: ['Error del servidor', 'Algo falló de nuestro lado. Inténtalo en unos minutos.'], 0: ['Backend no conectado', 'No se pudo completar la conexión con admin-data.js.'], '-1': ['Servicio no disponible', 'No se pudo contactar con el servicio. Revisa tu conexión.'] };
const errOf = x => ERR[x.status] || ['Error inesperado', x.message || 'Inténtalo de nuevo.'];
const stateBox = x => { const [t, p] = errOf(x); return `<div class="state">${ART}<h3>${t}</h3><p>${e(p)}</p><div class="row-actions"><button class="btn btn-outline" data-retry>Reintentar</button>${x.status === 401 ? `<a class="btn btn-primary" href="${CFG.loginUrl}">Iniciar sesión</a>` : ''}</div></div>`; };
const empty = (t = 'Sin información') => `<div class="empty">${ART}<p>${t}</p></div>`;
const badge = (t, k) => { const c = k || ({ ok: 'ok', activa: 'ok', 'válida': 'ok', pagada: 'ok', completado: 'ok', resuelto: 'ok', abierto: 'warn', detenida: 'warn', down: 'bad' }[String(t).toLowerCase()] || 'info'); return `<span class="badge ${c}">${e(t)}</span>`; };
const head = (t, s, a = '') => `<div class="page-head"><div><h1>${t}</h1><p>${s}</p></div><div class="row-actions">${a}</div></div>`;
const kpi = (l, v, i, sub = '') => `<div class="panel kpi"><span class="kpi-ic">${ic(i)}</span><small>${l}</small><strong>${v}</strong>${sub ? `<em>${sub}</em>` : ''}</div>`;
const table = (cols, rows) => rows.length ? `<div class="tbl-wrap"><table><thead><tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td data-l="${cols[i]}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : empty();
const meter = (l, u, t, unit) => `<div class="meter"><div><span>${l}</span><b>${u} / ${t} ${unit}</b></div><i><u style="width:${Math.min(100, u / t * 100)}%"></u></i></div>`;

function line(p, k, l) {
  const points = (p || []).filter(v => v && v[k] != null && Number.isFinite(Number(v[k]))).map(v => ({ ...v, [k]: Number(v[k]) }));
  if (!points.length) return empty('No hay datos numéricos disponibles para este período.');
  const W = 600, H = 190, max = Math.max(...points.map(v => v[k]), 1), x = i => points.length > 1 ? 10 + i * (W - 20) / (points.length - 1) : W / 2, y = v => H - 22 - v / max * (H - 44);
  const d = points.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v[k]).toFixed(1)}`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${l}"><defs><linearGradient id="a${k}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b82f6" stop-opacity=".45"/><stop offset="1" stop-color="#3b82f6" stop-opacity="0"/></linearGradient><linearGradient id="s${k}"><stop offset="0" stop-color="#22e0f5"/><stop offset="1" stop-color="#a855f7"/></linearGradient></defs>${[0, 1, 2, 3].map(i => `<line x1="10" x2="${W - 10}" y1="${22 + i * 42}" y2="${22 + i * 42}" class="grid"/>`).join('')}<path d="${d}L${x(points.length - 1)} ${H - 22}L${x(0)} ${H - 22}Z" fill="url(#a${k})"/><path d="${d}" fill="none" stroke="url(#s${k})" stroke-width="2.500" stroke-linejoin="round"/><text x="10" y="14" class="axis">${n(max)}</text><text x="10" y="${H - 5}" class="axis">${fd(points[0].d)}</text><text x="${W - 10}" y="${H - 5}" text-anchor="end" class="axis">${fd(points[points.length - 1].d)}</text></svg>`;
}
function bars(p, k, l) {
  const points = (p || []).filter(v => v && v[k] != null && Number.isFinite(Number(v[k]))).map(v => ({ ...v, [k]: Number(v[k]) }));
  if (!points.length) return empty('No hay datos numéricos disponibles para este período.');
  const W = 600, H = 190, max = Math.max(...points.map(v => v[k]), 1), w = (W - 20) / points.length;
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${l}"><defs><linearGradient id="b${k}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a855f7"/><stop offset="1" stop-color="#3b82f6"/></linearGradient></defs>${[0, 1, 2, 3].map(i => `<line x1="10" x2="${W - 10}" y1="${22 + i * 42}" y2="${22 + i * 42}" class="grid"/>`).join('')}${points.map((v, i) => { const h = v[k] / max * (H - 44); return `<rect x="${10 + i * w + w * .15}" y="${H - 22 - h}" width="${w * .7}" height="${h}" rx="2" fill="url(#b${k})"/>`; }).join('')}<text x="10" y="14" class="axis">${n(max)}</text><text x="10" y="${H - 5}" class="axis">${fd(p[0].d)}</text><text x="${W - 10}" y="${H - 5}" text-anchor="end" class="axis">${fd(p[p.length - 1].d)}</text></svg>`;
}
function donut(it) {
  const points = (it || []).filter(v => v && v.credits != null && Number.isFinite(Number(v.credits))).map(v => ({ ...v, credits: Number(v.credits) }));
  const tot = points.reduce((a, b) => a + b.credits, 0), col = ['#22e0f5', '#3b82f6', '#a855f7', '#d946ef', '#22e0a0'], R = 48, C = 2 * Math.PI * R; let off = 0;
  if (!tot) return empty('No hay consumo de modelos disponible.');
  return `<div class="donut"><svg viewBox="0 0 120 120" role="img" aria-label="Distribución por modelo"><g transform="rotate(-90 60 60)" fill="none" stroke-width="16">${points.map((v, i) => { const l = v.credits / tot * C, s = `<circle cx="60" cy="60" r="${R}" stroke="${col[i % 5]}" stroke-dasharray="${l} ${C - l}" stroke-dashoffset="${-off}"/>`; off += l; return s; }).join('')}</g><text x="60" y="58" text-anchor="middle" class="dn">${n(tot)}</text><text x="60" y="72" text-anchor="middle" class="axis">créditos</text></svg><ul>${points.map((v, i) => `<li><i style="background:${col[i % 5]}"></i>${e(v.name)}<b>${Math.round(v.credits / tot * 100)}%</b></li>`).join('')}</ul></div>`;
}
const act = a => {
  const support = ['support_new_ticket', 'support_customer_reply'].includes(a.kind);
  const icon = a.kind === 'support_new_ticket' || a.kind === 'support_customer_reply' ? 'help'
    : ({ login: 'user', inference: 'spark', purchase: 'coin', payment: 'card', plan: 'receipt', core: 'cpu', device: 'device', security: 'shield', credits: 'coin' }[a.kind] || 'list');
  return `<li class="act notif-item ${a.readAt ? 'is-read' : 'is-unread'}">
    <span class="act-ic t-${e(a.kind)}">${ic(icon)}</span>
    <div class="notif-copy"><b>${e(a.title)}</b><p>${e(a.message)}</p><small>${fd(a.date)}</small>
      <div class="notif-actions">${support ? `<a href="#/soporte" data-notification-open="${e(a.id)}">Ver soporte</a>` : ''}
      ${a.readAt ? '' : `<button type="button" data-notification-read="${e(a.id)}">Marcar leída</button>`}</div>
    </div>
  </li>`;
};
function renderNotificationPopover(data) {
  const bell = $('#bell');
  let count = bell.querySelector('[data-notification-count]');
  if (!count) {
    count = document.createElement('span');
    count.className = 'notification-count';
    count.dataset.notificationCount = '';
    count.setAttribute('aria-live', 'polite');
    bell.append(count);
  }
  const unread = data.unreadCount == null ? null : Math.max(0, Number(data.unreadCount));
  count.textContent = unread == null ? '—' : unread > 99 ? '99+' : String(unread);
  count.hidden = unread == null || unread === 0;
  const items = Array.isArray(data.items) ? data.items : [];
  return `<div class="notif-head"><b>Notificaciones</b><span>${unread == null ? '—' : unread + ' sin leer'}</span></div>
    ${unread != null && unread > 0 ? '<div class="notif-toolbar"><button type="button" data-notification-read-all>Marcar todas como leídas</button></div>' : ''}
    <ul class="acts">${items.length ? items.map(act).join('') : empty('No hay notificaciones recientes.')}</ul>`;
}
const av = nm => `<span class="avatar">${e((nm || '?').split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase())}</span>`;

const V = {};
S.q2 = {}; S.pg = {};
const sk = t => ({ activo: 'ok', activa: 'ok', ok: 'ok', completado: 'ok', resuelto: 'ok', 'válida': 'ok', operativo: 'ok', suspendido: 'bad', revocada: 'bad', fallido: 'bad', error: 'bad', alta: 'bad', vencida: 'bad', reembolsado: 'warn', abierto: 'warn', media: 'warn', degradado: 'warn', warn: 'warn', monitorizando: 'warn' }[String(t).toLowerCase()] || 'info');
const B = t => badge(t, sk(t));
const btn = (label, a, o = {}) => `<button class="btn btn-ghost sm ${o.danger ? 'danger' : ''}" data-api="${a}" ${o.body ? `data-body='${e(JSON.stringify(o.body))}'` : ''} ${o.reason ? 'data-reason' : ''} ${o.confirm ? `data-confirm="${e(o.confirm)}"` : ''} ${o.ask ? `data-ask="${e(o.ask)}" data-key="${o.key}"` : ''} ${o.ask2 ? `data-ask2="${e(o.ask2)}" data-key2="${o.key2}"` : ''} data-ok="${e(o.ok || 'Hecho')}" data-reload>${label}</button>`;
const CSV = '<button class="btn btn-outline" data-csv>Exportar CSV</button>';
const LV = (title, sub, key, cols, row, o = {}) => async el => {
  const q = S.q2[key] || '', pg = S.pg[key] || 1, d = await api(key, { query: { page: pg, limit: 10, q } }), pages = Math.max(1, Math.ceil(d.total / 10));
  el.innerHTML = head(title, sub, o.actions || '') + (o.top ? o.top(d) : '') + `<div class="toolbar"><input id="lq" type="search" placeholder="Buscar…" value="${e(q)}" aria-label="Buscar"></div><section class="panel">${table(cols, d.items.map(row))}<div class="pager"><button class="btn btn-outline" data-pg="-1" ${pg <= 1 ? 'disabled' : ''}>Anterior</button><span>Página ${pg} de ${pages} · ${n(d.total)} registros</span><button class="btn btn-outline" data-pg="1" ${pg >= pages ? 'disabled' : ''}>Siguiente</button></div></section>`;
  $('#lq').onkeydown = ev => { if (ev.key === 'Enter') { S.q2[key] = ev.target.value; S.pg[key] = 1; show(); } };
  $('[data-pg]').forEach(b => b.onclick = () => { S.pg[key] = pg + +b.dataset.pg; show(); });
  if (key === 'subscriptions') {
    const searchUsers = async () => {
      const input = $('#assign-user-query'), select = $('#assign-user-id'), count = $('#assign-user-count');
      const button = $('[data-assign-user-search]');
      if (!input || !select || !button) return;
      const query = input.value.trim();
      button.disabled = true;
      try {
        const result = await api('assignableUsers', { query: { q: query } });
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = 'Selecciona una cuenta';
        select.replaceChildren(placeholder);
        for (const user of result.items || []) {
          const option = document.createElement('option');
          option.value = user.id;
          option.textContent = `${user.name} · ${user.email} · ${user.id}`;
          select.append(option);
        }
        if (count) count.textContent = `Encontradas ${(result.items || []).length} de ${result.total || 0} cuentas`;
      } catch (error) {
        if (count) count.textContent = error.message || 'No se pudo buscar usuarios';
      } finally {
        button.disabled = false;
      }
    };
    $('[data-assign-user-search]')?.addEventListener('click', searchUsers);
    $('#assign-user-query')?.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); searchUsers(); }
    });
  }
};
const svcList = l => `<ul class="svc">${l.map(s => `<li><i class="dot ${s.status}"></i>${e(s.name)}<b>${({ ok: 'Operativo', warn: 'Degradado', down: 'Caído' })[s.status] || e(s.status)}</b></li>`).join('')}</ul>`;

V.resumen = async el => {
  const o = await api('overview', { query: { days: S.days } }), k = o.kpis || {};
  el.innerHTML = head('👋 ¡Bienvenido, Admin!', 'Aquí tienes un resumen general de tu plataforma.') +
    `<section class="grid kpis">${kpi('Total de usuarios', n(k.users), 'users', `${n(k.newUsers)} nuevos en el período`)}${kpi('Créditos consumidos', n(k.credits), 'coin', 'Consumo del período')}${kpi('Solicitudes IA', n(k.inferences), 'spark', 'Inferencias del período')}${kpi('Ingresos totales', money(k.revenue), 'receipt', 'Ingresos del período')}</section>
    <div class="filters">${[7, 30, 90].map(d => `<button class="pill-btn ${S.days === d ? 'on' : ''}" data-days="${d}">${d} días</button>`).join('')}</div>
    <section class="grid charts"><div class="panel"><h3>Estadísticas de ingresos</h3>${line(o.series || [], 'revenue', 'Ingresos')}</div><div class="panel"><h3>⚡ Uso de modelos IA</h3>${donut(o.byModel || [])}</div><div class="panel"><h3>Registro de nuevos usuarios</h3>${bars(o.series || [], 'users', 'Nuevos usuarios')}</div><div class="panel"><h3>Solicitudes de IA</h3>${line(o.series || [], 'inf', 'Inferencias')}</div></section>
    <section class="grid two"><div class="panel"><h3>Estado del sistema</h3>${svcList(o.services || [])}<p class="muted" style="margin-top:12px;font-size:12px">Estado consultado directamente desde los servicios.</p></div><div class="panel"><h3>Acciones rápidas</h3><div class="quick">${[['usuarios','users','Gestionar usuarios'],['creditos','coin','Ajustar créditos'],['modelos','cube','Configurar modelos'],['pagos','receipt','Ver facturación'],['soporte','help','Atender soporte'],['auditoria','list','Ver auditoría']].map(q => `<a href="#/${q[0]}" class="qa">${ic(q[1])}<span>${q[2]}</span></a>`).join('')}</div></div></section>`;
};
V.sistema = async el => {
  const h = await api('health');
  const sys = h.system || {}, rd = h.readiness, metrics = h.metrics;
  const uptime = sys.uptimeSec == null ? '—' : Math.floor(sys.uptimeSec / 86400) + ' d ' + Math.floor((sys.uptimeSec % 86400) / 3600) + ' h';
  const readinessPanel = rd ? `<section class="panel"><h3>Preparación de producción ${badge(rd.ready ? 'Listo' : 'Requiere atención', rd.ready ? 'ok' : 'warn')}</h3><p class="muted">Entorno: ${e(rd.environment)} · Correctos: ${n(rd.summary.pass)} · Advertencias: ${n(rd.summary.warn)} · Fallos: ${n(rd.summary.fail)} · Bloqueantes: ${n(rd.summary.blockingFailures)}</p>${table(['Control', 'Resultado', 'Bloqueante', 'Detalle'], rd.checks.map(x => [e(x.id), badge(x.status, x.status === 'pass' ? 'ok' : x.status === 'fail' ? 'bad' : 'warn'), x.blocking ? 'Sí' : 'No', e(x.detail)]))}</section>` : `<section class="panel"><h3>Preparación de producción</h3><p class="muted">No se pudo consultar el diagnóstico administrativo.</p></section>`;
  const metricsPanel = metrics ? `<section class="panel"><h3>Métricas internas de la API</h3><p class="muted">Snapshot devuelto por el endpoint administrativo /system/metrics · ${e(h.system.timestamp || '—')}</p><pre class="admin-metrics" style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:520px;overflow:auto"></pre></section>` : `<section class="panel"><h3>Métricas internas de la API</h3><p class="muted">${h.metricsUnavailable ? 'El endpoint de métricas no está disponible o rechazó la consulta.' : 'El backend no devolvió métricas en este momento.'}</p></section>`;
  const incidentsAvailable = Array.isArray(h.incidents);
  const incidents = incidentsAvailable ? h.incidents : [];
  const incidentRows = incidents.map(x => [
    e(x.title),
    B(x.severity),
    B(x.status),
    e(x.createdBy || '—'),
    fd(x.createdAt),
    x.status === 'resolved' ? fd(x.resolvedAt) : `<button class="btn btn-outline sm" data-api="incidents|PATCH|/${e(x.id)}" data-body='{"status":"resolved"}' data-confirm="Marcar este incidente como resuelto?" data-ok="Incidente resuelto" data-reload>Resolver</button>`
  ]);
  const incidentsPanel = `<section class="panel"><div class="row-actions" style="justify-content:space-between"><div><h3>Registro de incidentes</h3><p class="muted">Incidentes administrativos persistidos en la base de datos y gestionados mediante la API.</p></div></div>
    <form class="form aform" data-api="incidents|POST" data-confirm="El incidente se guardará en el registro administrativo. ¿Continuar?" data-ok="Incidente creado" data-reset data-reload>
      <div class="grid two"><label>Título<input name="title" required minlength="5" maxlength="200" placeholder="Ej. Latencia elevada en inferencia"></label>
      <label>Severidad<select name="severity"><option value="low">Baja</option><option value="medium" selected>Media</option><option value="high">Alta</option><option value="critical">Crítica</option></select></label></div>
      <label>Descripción<textarea name="description" required minlength="1" maxlength="10000" rows="3" placeholder="Describe el incidente y su impacto."></textarea>
      <div class="row-actions"><button class="btn btn-primary">Registrar incidente</button></div>
    </form>
    ${!incidentsAvailable ? '<p class="muted">El registro de incidentes no está disponible en este momento.</p>' : (incidents.length ? table(['Incidente','Severidad','Estado','Creado por','Fecha','Acción'], incidentRows) : '<p class="muted">No hay incidentes registrados.</p>')}</section>`;
  el.innerHTML = head('Estado del sistema', 'Estado, preparación y métricas consultados directamente en la API administrativa.') + `<section class="grid kpis">${kpi('Entorno', e(sys.env || '—'), 'gear')}${kpi('Base de datos', e(sys.dbMode || '—'), 'device')}${kpi('Versión API', e(sys.version || '—'), 'cpu')}${kpi('Tiempo activo', uptime, 'pulse')}</section>${readinessPanel}${metricsPanel}<section class="panel"><h3>Servicios</h3>${table(['Servicio', 'Estado', 'Latencia', 'Disponibilidad'], h.services.map(s => [`<i class="dot ${s.status}"></i> ${e(s.name)}`, B({ ok: 'Operativo', warn: 'Degradado', down: 'Caído' }[s.status] || s.status), (s.latency == null ? '—' : s.latency + ' ms'), (s.uptime == null ? '—' : s.uptime + '%')]))}</section>${incidentsPanel}`;
  if (metrics) el.querySelector('.admin-metrics').textContent = JSON.stringify(metrics, null, 2);
};
V['aee-gobernanza'] = async el => {
  const decisions = await api('aeeGovernance', { method: 'GET', path: '/decisions', query: { limit: 10 } }).catch(() => ({ decisions: [] }));
  const chain = await api('aeeGovernance', { method: 'GET', path: '/decisions/verify' }).catch(() => ({ chain: {} }));
  const latestDecisions = (decisions.decisions || []).slice().sort((a, b) => {
    const dateA = Date.parse(a.createdAt || a.created_at || '') || 0;
    const dateB = Date.parse(b.createdAt || b.created_at || '') || 0;
    return dateB - dateA;
  }).slice(0, 10);
  const rows = latestDecisions.map(x => [
    e(x.id || '—'), e(x.action || '—'), e(x.actorId || x.actor_id || '—'),
    e(x.status || x.decision || '—'), e(x.createdAt || x.created_at || '—')
  ]);
  el.innerHTML = head('Gobernanza AEE', 'Operaciones de evidencia y ciclos conectadas directamente con la API y sujetas a autorización humana.') +
    '<div class="aee-governance-view"><section class="grid two aee-governance-grid">' +
      '<section class="panel"><h3>Cadena de decisiones</h3><p class="muted">Verificación real del historial de autorizaciones.</p><pre data-aee-chain style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:320px;overflow:auto"></pre></section>' +
      '<section class="panel"><h3>Registrar evidencia</h3><form data-aee-evidence class="form-grid aee-governance-form">' +
        '<label>Artifact ID<input name="artifactId" required maxlength="200"></label>' +
        '<label>Tipo de artifact<input name="artifactType" required maxlength="120"></label>' +
        '<label>Commit SHA<input name="commitSha" required minlength="40" maxlength="40" pattern="[0-9a-fA-F]{40}"></label>' +
        '<label>Artifact hash<input name="artifactHash" required minlength="64" maxlength="64" pattern="[0-9a-fA-F]{64}"></label>' +
        '<label>File hashes JSON<textarea name="fileHashes" required placeholder="{&quot;file.ts&quot;:&quot;64hex...&quot;}"></textarea></label>' +
        '<label>Entorno JSON<textarea name="environment" required placeholder="{&quot;runtime&quot;:&quot;node&quot;}"></textarea></label>' +
        '<label>Comando<input name="command" required maxlength="2000"></label>' +
        '<label>Resultado JSON<textarea name="rawResult" required placeholder="{&quot;passed&quot;:true}"></textarea></label>' +
        '<label>Clase<select name="evidenceClass"><option>unit</option><option>integration</option><option>production</option></select></label>' +
        '<label>Proveniencia declarada JSON<textarea name="declaredProvenance" placeholder="{}"></textarea></label>' +
        '<label>Identidad del ejecutor declarada<input name="declaredExecutorIdentity" maxlength="200"></label>' +
        '<label>Generado por declarado<input name="declaredGeneratedBy" maxlength="200"></label>' +
        '<label>Attestation JSON<textarea name="attestation" placeholder="{&quot;origin&quot;:&quot;...&quot;,&quot;version&quot;:&quot;1&quot;,&quot;payload&quot;:{}}"></textarea></label>' +
        '<label>Metadata JSON<textarea name="metadata" placeholder="{}"></textarea></label>' +
        '<div class="row-actions"><button class="btn btn-primary" type="submit">Registrar evidencia</button></div>' +
      '</form></section>' +
    '</section>' +
    '<section class="panel aee-recent-decisions"><h3>Decisiones recientes <span class="muted">(últimas 10)</span></h3><div class="aee-decisions-scroll" tabindex="0" aria-label="Desplazamiento vertical de las últimas diez decisiones">' + table(['ID','Acción','Actor','Estado','Fecha'], rows) + '</div></section>' +
    '<section class="grid two aee-governance-grid">' +
      '<section class="panel"><h3>Verificar evidencia</h3><form data-aee-evidence-verify class="form-grid aee-governance-form">' +
        '<label>Evidence ID<input name="id" required maxlength="128"></label>' +
        '<label>Target artifact ID<input name="targetArtifactId" required maxlength="200"></label>' +
        '<label>Target commit SHA<input name="targetCommitSha" required minlength="40" maxlength="40"></label>' +
        '<label>Clase mínima<select name="minimumClass"><option value="">Cualquiera</option><option>unit</option><option>integration</option><option>production</option></select></label>' +
        '<div class="row-actions"><button class="btn btn-primary" type="submit">Verificar</button></div>' +
      '</form></section>' +
      '<section class="panel"><h3>Consultar verificaciones</h3><form data-aee-evidence-list class="form-grid aee-governance-form"><label>Evidence ID<input name="id" required maxlength="128"></label><div class="row-actions"><button class="btn btn-outline" type="submit">Consultar</button></div></form><pre data-aee-evidence-result style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:300px;overflow:auto"></pre></section>' +
    '</section>' +
    '<section class="panel"><h3>Crear ciclo AEE gobernado</h3><form data-aee-cycle-create class="form-grid aee-governance-form">' +
      '<label>Idempotency key<input name="idempotencyKey" required minlength="8" maxlength="200"></label>' +
      '<label>Correlation ID<input name="correlationId" minlength="8" maxlength="200"></label>' +
      '<label>Máximo de pasos<input name="maxSteps" type="number" min="1" max="1000" value="10" required></label>' +
      '<label>Máximo coste<input name="maxCost" type="number" min="1" max="1000000" value="100" required></label>' +
      '<label>Timeout (ms)<input name="timeoutMs" type="number" min="1000" max="86400000" value="3600000" required></label>' +
      '<div class="row-actions"><button class="btn btn-primary" type="submit">Solicitar creación de ciclo</button></div>' +
    '</form><p class="muted">Crear/avanzar/controlar ciclos requiere dos aprobaciones independientes.</p></section>' +
    '<section class="grid two aee-governance-grid">' +
      '<section class="panel"><h3>Consultar ciclo</h3><form data-aee-cycle-get class="form-grid aee-governance-form"><label>Cycle ID<input name="id" required maxlength="128"></label><div class="row-actions"><button class="btn btn-outline" type="submit">Consultar</button></div></form><pre data-aee-cycle-result style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:420px;overflow:auto"></pre></section>' +
      '<section class="panel"><h3>Controlar ciclo</h3><form data-aee-cycle-control class="form-grid aee-governance-form"><label>Cycle ID<input name="cycleId" required maxlength="128"></label><label>Acción<select name="action"><option value="cycle_pause">Pausar</option><option value="cycle_resume">Reanudar</option><option value="cycle_cancel">Cancelar</option></select></label><label>Motivo<textarea name="reason" required minlength="3" maxlength="500"></textarea></label><div class="row-actions"><button class="btn btn-primary" type="submit">Solicitar control</button></div></form></section>' +
    '</section>' +
    '<section class="panel"><h3>Avanzar ciclo</h3><form data-aee-cycle-advance class="form-grid aee-governance-form">' +
      '<label>Cycle ID<input name="cycleId" required maxlength="128"></label><label>Action<input name="action" required maxlength="120" placeholder="start_research"></label><label>Step key<input name="stepKey" required minlength="8" maxlength="200"></label><label>Coste<input name="cost" type="number" min="0" max="10000" value="1"></label><label>Evidence ID<input name="evidenceId" maxlength="200"></label><label>Artifact ID<input name="artifactId" maxlength="200"></label><label>Commit SHA<input name="commitSha" minlength="40" maxlength="40"></label><label>Clase mínima<select name="minimumEvidenceClass"><option value="">Sin requisito</option><option>unit</option><option>integration</option><option>production</option></select></label>' +
      '<div class="row-actions"><button class="btn btn-primary" type="submit">Solicitar avance</button></div></form></section></div>';
  const chainEl = el.querySelector('[data-aee-chain]');
  if (chainEl) chainEl.textContent = JSON.stringify(chain.chain || chain, null, 2);
};
V.aee = async el => {
  const d = await api('aee');
  const raw = (key) => d[key] || {};
  const data = (key, field) => Array.isArray(raw(key)[field]) ? raw(key)[field] : [];
  const status = (key) => d.available?.[key] ? 'Disponible' : 'No disponible';
  const json = (value) => e(JSON.stringify(value ?? {}, null, 2));
  const rows = (items, fields) => items.map(item => fields.map(field => e(item?.[field] ?? '—')));
  const objectives = data('objectives', 'objectives');
  const workers = data('workers', 'workers');
  const tasks = data('tasks', 'tasks');
  const orchestrationWorkers = data('orchestrationWorkers', 'workers');
  const decisions = data('decisions', 'decisions');
  const engines = data('engines', 'engines');
  const catalog = data('catalog', 'workers');
  const contracts = data('contracts', 'contracts');
  const policies = data('policies', 'policies');
  const summary = raw('summary');
  const persistence = raw('persistence');
  const health = raw('orchestrationHealth').health || {};
  const metrics = raw('orchestrationMetrics').metrics || {};
  const chain = raw('chain').chain || {};
  const panel = (title, key, content) => `<section class="panel"><div class="row-actions" style="justify-content:space-between"><h3>${title}</h3>${badge(status(key), d.available?.[key] ? 'ok' : 'warn')}</div>${content}</section>`;
  el.innerHTML = head('AEE · Autonomous Evolution Engine', 'Supervisión de contratos, trabajadores, colas, gobernanza y orquestación. Esta vista consulta el backend; no simula ejecuciones.') +
    `<section class="grid kpis">${kpi('Persistencia', e(persistence.status || '—'), 'device', e(persistence.adapter || '—'))}${kpi('Motores registrados', n(raw('engines').count ?? engines.length), 'cpu')}${kpi('Trabajadores de contrato', n(raw('workers').count ?? workers.length), 'users')}${kpi('Objetivos de orquestación', n(raw('objectives').count ?? objectives.length), 'spark')}</section>` +
    panel('Persistencia AEE', 'persistence', `<p>${e(persistence.reason || 'Sin diagnóstico')}</p><p class="muted">Adaptador: ${e(persistence.adapter || '—')} · Disponible: ${persistence.available === true ? 'Sí' : 'No'}</p>`) +
    panel('Resumen del Core', 'summary', `<pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:360px;overflow:auto">${json(summary)}</pre>`) +
    panel('Motores AEE', 'engines', table(['ID', 'Nombre', 'Estado'], engines.map(x => [e(x.id || x.key || '—'), e(x.name || x.label || '—'), B(x.status || 'Registrado')])) ) +
    panel('Catálogo de trabajadores', 'catalog', table(['ID', 'Equipo', 'Nombre', 'Especialidad', 'Riesgo'], rows(catalog, ['id','team','name','specialty','risk']))) +
    panel('Contratos de trabajadores', 'contracts', `<p class="muted">Cobertura: ${e(raw('contracts').coverage?.covered ?? '—')} / ${e(raw('contracts').coverage?.total ?? '—')}</p>${table(['ID', 'Equipo', 'Tipo', 'Descripción'], contracts.map(x => [e(x.workerId || x.id || '—'), e(x.team || '—'), e(x.type || '—'), e(x.description || x.purpose || '—')]))}`) +
    panel('Trabajadores de la cola', 'workers', table(['ID', 'Equipo', 'Nombre', 'Estado', 'Actualizado', 'Acciones'], workers.map(x => { const id=e(x.id); const status=String(x.status||'').toLowerCase(); const actions = status === 'registered' ? '<button class="btn btn-primary sm" data-aee-worker-action="worker_enable" data-aee-worker-id="' + id + '" data-aee-worker-expected="registered" data-aee-worker-next="enabled">Habilitar</button>' : status === 'enabled' ? '<button class="btn btn-outline sm" data-aee-worker-action="worker_suspend" data-aee-worker-id="' + id + '" data-aee-worker-expected="enabled" data-aee-worker-next="suspended">Suspender</button>' : status === 'suspended' ? '<button class="btn btn-outline sm" data-aee-worker-action="worker_enable" data-aee-worker-id="' + id + '" data-aee-worker-expected="suspended" data-aee-worker-next="enabled">Reanudar</button>' : ''; const retire = status !== 'retired' ? '<button class="btn btn-ghost sm" data-aee-worker-action="worker_retire" data-aee-worker-id="' + id + '" data-aee-worker-expected="' + e(status) + '" data-aee-worker-next="retired">Retirar</button>' : ''; return [id,e(x.team),e(x.name),B(x.status),fd(x.updatedAt),'<div class="row-actions">'+actions+retire+'</div>']; }))) +
    panel('Completar tarea AEE', 'tasks', '<p class="muted">Operación sensible: requiere autorización temporal y dos aprobaciones humanas independientes.</p><form class="form" data-aee-worker-task-complete><label>ID de tarea<input name="taskId" required minlength="8" maxlength="128" placeholder="task-001"></label><label>ID de trabajador<input name="workerId" required maxlength="128"></label><label>Asignada en<input name="assignedAt" type="datetime-local" required></label><label>Vence el lease<input name="leaseExpiresAt" type="datetime-local" required></label><label>Fencing token<input name="fencingToken" type="number" min="1" required></label><label>ID del evento<input name="eventId" required maxlength="200"></label><label>Equipo<input name="team" required maxlength="120"></label><label>Tópico<input name="topic" required maxlength="200"></label><label>Resultado JSON<textarea name="result" rows="3">{}</textarea></label><label>Payload del evento JSON<textarea name="eventPayload" rows="3">{}</textarea></label><button class="btn btn-primary">Solicitar completado</button></form>') +panel('Encolar tarea AEE', 'tasks', '<p class="muted">Operación sensible: requiere autorización temporal y dos aprobaciones humanas independientes.</p><form class="form" data-aee-worker-task><label>ID de tarea<input name="id" required minlength="8" maxlength="128" placeholder="task-001"></label><label>Tipo<input name="type" required maxlength="120" placeholder="research"></label><label>Capacidades requeridas<input name="requiredCapabilities" required placeholder="aee:read,aee:research"></label><label>Riesgo<select name="risk"><option value="read_only">Solo lectura</option><option value="proposal">Propuesta</option><option value="controlled_write">Escritura controlada</option></select></label><label>Payload JSON<textarea name="payload" rows="4">{}</textarea></label><label>Creada en<input name="createdAt" type="datetime-local" required></label><label>Vence en<input name="deadlineAt" type="datetime-local" required></label><label>Máximo de intentos<input name="maxAttempts" type="number" min="1" max="100" value="3" required></label><button class="btn btn-primary">Solicitar encolado</button></form>') +
    panel('Tareas AEE', 'tasks', table(['ID', 'Tipo', 'Estado', 'Intentos', 'Trabajador', 'Vence'], tasks.map(x => [e(x.id), e(x.type), B(x.status), n(x.attempts) + ' / ' + n(x.maxAttempts), e(x.workerId || '—'), fd(x.deadlineAt)]))) +
    panel('Políticas de gobernanza', 'policies', table(['Motor', 'Acción', 'Permiso', 'Aprobación requerida'], policies.map(x => [e(x.engine || '—'), e(x.action || '—'), e(x.permission || '—'), x.approvalRequired === true ? 'Sí' : x.approvalRequired === false ? 'No' : '—']))) +
    panel('Decisiones y cadena de integridad', 'decisions', `<p>Decisiones consultadas: <b>${n(raw('decisions').decisions?.length || 0)}</b> · Cadena: ${badge(chain.valid === true ? 'Íntegra' : chain.valid === false ? 'No válida' : 'Sin verificación', chain.valid === true ? 'ok' : 'warn')}</p>${table(['ID', 'Actor', 'Motor', 'Acción', 'Resultado', 'Fecha'], decisions.map(x => [e(x.id || x.requestId || '—'), e(x.actorId || '—'), e(x.engine || '—'), e(x.action || '—'), B(x.status || x.decision || '—'), fd(x.createdAt || x.created_at)]))}`) +
    panel('Salud de orquestación', 'orchestrationHealth', `<pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:260px;overflow:auto">${json(health)}</pre>`) +
    panel('Métricas de orquestación', 'orchestrationMetrics', `<pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:320px;overflow:auto">${json(metrics)}</pre>`) +
    panel('Trabajadores de orquestación', 'orchestrationWorkers', table(['ID', 'Equipo', 'Nombre', 'Estado', 'Actualizado'], orchestrationWorkers.map(x => [e(x.id), e(x.team), e(x.name || '—'), B(x.status), fd(x.updatedAt)]))) +
    panel('Aprobar solicitud de otro administrador', 'decisions', '<p class="muted">La API rechaza la autoaprobación. Usa esta sección desde una cuenta administradora distinta de quien solicitó la autorización.</p><form class="form" data-aee-approve><label>ID de solicitud<input name="requestId" required maxlength="200" placeholder="Identificador de autorización"></label><label>Decisión<select name="decision"><option value="approve">Aprobar</option><option value="reject">Rechazar</option></select></label><label>Comentario (opcional)<input name="comment" maxlength="500"></label><button class="btn btn-primary">Registrar decisión</button></form>') +
    panel('Supervisar AEE', 'orchestrationHealth', '<p class="muted">Ejecuta la supervisión gobernada del orquestador. Requiere autorización y aprobación de otro administrador.</p><button type="button" class="btn btn-outline" data-aee-supervision>Solicitar supervisión</button>') +
    panel('Ejecutar ciclos AEE', 'orchestrationHealth', '<p class="muted">Ejecuta una pasada limitada sobre objetivos elegibles. Requiere autorización gobernada y aprobación de otro administrador.</p><form class="form" data-aee-cycles><label>Máximo de objetivos<input name="maxObjectives" type="number" min="1" max="200" step="1" value="20" required></label><label>Máximo de ciclos por objetivo<input name="maxCyclesPerObjective" type="number" min="1" max="100" step="1" value="3" required></label><label>IDs de objetivos (opcional, separados por coma)<textarea name="objectiveIds" rows="2" placeholder="Vacío = objetivos elegibles"></textarea></label><button class="btn btn-primary">Solicitar ejecución gobernada</button></form>') +
    panel('Crear objetivo AEE', 'objectives', '<p class="muted">La creación requiere una autorización gobernada, un permiso temporal limitado y la aprobación de otro administrador. No ejecuta ciclos automáticamente.</p><form class="form" data-aee-create><label>Título<input name="title" required minlength="3" maxlength="200" placeholder="Ej. Revisar consistencia del catálogo"></label><label>Descripción<textarea name="description" required minlength="3" maxlength="8000" rows="4"></textarea></label><label>Tipo<input name="kind" maxlength="80" value="generic"></label><label>Prioridad (0–100)<input name="priority" type="number" min="0" max="100" step="1" value="50" required></label><label>Ciclos máximos<input name="maxCycles" type="number" min="1" max="1000" step="1" value="8" required></label><button class="btn btn-primary">Solicitar creación gobernada</button></form>') +
    panel('Objetivos', 'objectives', table(['ID', 'Título', 'Estado', 'Prioridad', 'Actualizado', 'Acciones'], objectives.map(x => { const id = e(x.id); const status = String(x.status || '').toLowerCase(); const terminal = ['completed','failed','canceled','cancelled'].includes(status); const running = ['running','active'].includes(status); const paused = status === 'paused'; return [id, e(x.title || x.name || '—'), B(x.status), e(x.priority ?? '—'), fd(x.updatedAt), '<div class="row-actions"><button class="btn btn-ghost sm" data-aee-objective="' + id + '">Detalle</button>' + (!terminal && !running ? '<button class="btn btn-primary sm" data-aee-action="run" data-aee-id="' + id + '">Ejecutar</button>' : '') + (running ? '<button class="btn btn-outline sm" data-aee-action="pause" data-aee-id="' + id + '">Pausar</button>' : '') + (paused ? '<button class="btn btn-outline sm" data-aee-action="resume" data-aee-id="' + id + '">Reanudar</button>' : '') + (!terminal ? '<button class="btn btn-ghost sm" data-aee-action="cancel" data-aee-id="' + id + '">Cancelar</button>' : '') + '</div>']; })));
};
V.usuarios = LV('Usuarios', 'Cuentas registradas, UUID, estado y acciones.', 'users', ['Usuario', 'UUID de usuario', 'Plan', 'Estado', 'Créditos', 'Alta', 'Último inicio de sesión', 'Acciones'], u => [`<b>${e(u.name)}</b><br><small>${e(u.email)}</small>`, `<code class="user-uuid" title="UUID completo de la cuenta">${e(u.id || 'UUID no disponible')}</code>`, e(u.plan), B(u.status), (u.credits == null ? '—' : n(u.credits)), fd(u.joined), fd(u.last),
  (u.status === 'Activo'
    ? btn('Suspender', `users|PATCH|/${e(u.id)}`, { body: { status: 'Suspendido' }, reason: 1, danger: 1, confirm: '¿Suspender a este usuario? Se revocarán sus sesiones activas.', ok: 'Usuario suspendido' })
      + ' ' + btn('Bloquear', `users|PATCH|/${e(u.id)}`, { body: { status: 'Bloqueado' }, reason: 1, danger: 1, confirm: '¿Bloquear el acceso de esta cuenta? Se revocarán sus sesiones activas y solo un administrador podrá reactivarla.', ok: 'Usuario bloqueado' })
    : btn('Reactivar', `users|PATCH|/${e(u.id)}`, { body: { status: 'Activo' }, reason: 1, ok: 'Usuario reactivado' }))]);
V.suscripciones = LV('Suscripciones', 'Planes activos y renovaciones.', 'subscriptions', ['Suscripción', 'Usuario', 'UUID de usuario', 'Plan', 'Estado', 'Precio', 'Renovación', ''], s => [e(s.id), e(s.user), `<code class="user-uuid">${e(s.userId || '—')}</code>`, e(s.plan), B(s.status), money(s.price), fd(s.renewal), ['active', 'past_due'].includes(s.rawStatus) ? btn('Cancelar', `subscriptions|POST|/${e(s.id)}/cancel`, { reason: 1, danger: 1, confirm: '¿Cancelar esta suscripción? El usuario perderá el plan activo; los créditos ya otorgados no se modifican.', ok: 'Suscripción cancelada' }) : ''],
  { top: d => `<section class="grid kpis">${d.summary.map(p => kpi('Plan ' + e(p.name), n(p.subs) + ' suscriptores', 'card', 'MRR ' + money(p.mrr))).join('')}</section><section class="panel"><h3>Catálogo de planes</h3>${table(['Plan', 'Precio', 'Intervalo', 'Créditos incluidos', 'Estado', 'Acciones'], (d.catalog || []).map(p => [`<b>${e(p.name)}</b>`, money(p.price, p.currency), p.interval === 'year' ? 'Anual' : p.interval === 'month' ? 'Mensual' : '—', n(p.includedCredits), p.active == null ? '—' : (p.active ? badge('Activo', 'ok') : badge('Inactivo', 'bad')), p.active == null ? '—' : (p.active ? btn('Desactivar', `plans|PATCH|/${e(p.id)}`, { body: { active: false }, reason: 1, danger: 1, confirm: '¿Desactivar este plan? Dejará de ofrecerse a nuevos clientes; las suscripciones existentes no cambian.', ok: 'Plan desactivado' }) : btn('Activar', `plans|PATCH|/${e(p.id)}`, { body: { active: true }, confirm: '¿Activar este plan? Quedará disponible en el catálogo público si cumple las reglas de facturación.', ok: 'Plan activado' }))]))}</section><section class="grid two"><div class="panel"><h3>Crear plan</h3><form class="form aform" data-api="plans|POST" data-confirm="El plan se guardará en el catálogo. ¿Continuar?" data-ok="Plan creado" data-reset data-reload><label>Nombre<input name="name" required minlength="2" maxlength="120" placeholder="Ej. Pro mensual"></label><label>Precio (centavos USD)<input name="priceCents" type="number" min="1" max="10000000" step="1" required></label><label>Intervalo<select name="interval"><option value="month">Mensual</option><option value="year">Anual</option></select></label><label>Créditos incluidos<input name="includedCredits" type="number" min="0" max="1000000" value="0" step="1"></label><label class="check"><input name="active" type="checkbox"> Activar al crear</label><button class="btn btn-primary">Crear plan</button></form></div><div class="panel"><h3>Asignar suscripción</h3><form class="form aform" data-api="subscriptions|POST|/assign" data-confirm="Se asignará una suscripción activa y se aplicarán las reglas de créditos del plan. ¿Continuar?" data-ok="Suscripción asignada" data-reset data-reload><label>Buscar cuenta por correo o UUID<div class="row"><input id="assign-user-query" type="search" maxlength="120" placeholder="Correo o UUID completo"><button class="btn btn-outline" type="button" data-assign-user-search>Buscar</button></div></label><small id="assign-user-count" class="muted">Mostrando ${(d.users || []).length} de ${n(d.userTotal || 0)} cuentas</small><label>Usuario<select id="assign-user-id" name="userId" required><option value="">Selecciona una cuenta</option>${(d.users || []).map(u => `<option value="${e(u.id)}">${e(u.name)} · ${e(u.email)} · ${e(u.id)}</option>`).join('')}</select></label><label>Plan<select name="planId" required><option value="">Selecciona un plan elegible</option>${d.plans.map(p => `<option value="${e(p.id)}">${e(p.name)} · ${p.interval === 'year' ? 'Anual' : 'Mensual'}</option>`).join('')}</select></label><label>Duración (días)<input name="periodDays" type="number" min="1" max="365" value="30" required></label><button class="btn btn-primary" ${d.plans.length && d.users.length ? '' : 'disabled'}>Asignar plan</button></form></div></section>` });
V['consumo-gpu'] = async el => { const d = await api('gpuUsage', { query: { days: S.days || 30 } }); const totals = d.totals || {}; el.innerHTML = head('Consumo GPU.ai', 'Coste medido directamente por el proveedor; no son créditos estimados.', [7,30,90].map(days => `<button class="btn ${Number(S.days || 30) === days ? 'btn-primary' : 'btn-outline'}" data-days="${days}">${days} días</button>`).join('')) + `<section class="grid kpis">${kpi('Coste del período', money(totals.costUsd), 'coin')}${kpi('Horas GPU', n(totals.gpuHours), 'pulse')}${kpi('Segundos GPU', n(totals.gpuSeconds), 'device')}${kpi('Registros', n(totals.buckets), 'list')}</section><section class="panel"><h3>Uso por instancia y día</h3>${table(['Fecha', 'Tipo de GPU', 'Instancia', 'Horas GPU', 'Coste'], (d.rows || []).map(x => [fd(x.bucket_start), e(x.gpu_type || '—'), e(x.instance_id || '—'), n((Number(x.gpu_seconds) / 3600).toFixed(3)), money(Number(x.cost_cents) / 100)]))}<p class="muted">${d.complete ? 'Datos completos para el período consultado.' : 'El proveedor devolvió datos parciales: se alcanzó el límite de páginas consultadas.'} ${e(d.note || '')}</p></section>`; };
V.pagos = LV('Pagos', 'Facturas, conciliación QvaPay, reembolsos aprobados y contracargos.', 'payments', ['Pago', 'Fecha', 'Usuario', 'Importe', 'Método', 'Estado', 'Acciones'], p => {
  const fc=p.financialCase;
  const chargebackAction=fc?.caseType==='chargeback'
    ? (fc.status==='chargeback_open'
      ? btn('Resolver como ganada', `payments|POST|/${e(p.id)}/chargeback`, {body:{decision:'won',externalReference:fc.externalReference,evidenceReference:fc.evidenceReference},reason:true,confirm:'La disputa se ha resuelto a favor de AXYRON. No se retirarán créditos ni acceso.',ok:'Contracargo cerrado como ganado'})
        + btn('Confirmar pérdida', `payments|POST|/${e(p.id)}/chargeback`, {body:{decision:'lost',externalReference:fc.externalReference,evidenceReference:fc.evidenceReference},reason:true,danger:true,confirm:'Confirma únicamente si la pérdida del contracargo está oficialmente confirmada. Se revocará el período de suscripción afectado y se revertirán créditos sin crear saldo negativo.',ok:'Pérdida registrada'})
      : fc.status==='pending_credit_review'
        ? btn('Reintentar reversión', `payments|POST|/${e(p.id)}/chargeback`, {body:{decision:'lost',externalReference:fc.externalReference,evidenceReference:fc.evidenceReference,reason:fc.reason},danger:true,confirm:'Se volverá a intentar la reversión pendiente. No se ejecutará ninguna transferencia.',ok:'Revisión de créditos actualizada'})
        : '<small>Contracargo: '+e(fc.status)+' · Ref: '+e(fc.externalReference)+'</small>')
    : (p.rawStatus==='paid'&&!p.refunded&&!p.refundPending&&!fc
      ? btn('Abrir contracargo', `payments|POST|/${e(p.id)}/chargeback`, {body:{decision:'open'},ask:'Referencia de disputa del proveedor (mínimo 6 caracteres):',key:'externalReference',ask2:'Referencia de evidencia verificable (documento o expediente, mínimo 6 caracteres):',key2:'evidenceReference',reason:true,confirm:'Registrar una disputa abierta no retira créditos ni revoca acceso. Usa la referencia oficial del proveedor.',ok:'Contracargo abierto'})
      : '');
  const reconcileAction=(p.status==='Pendiente'||p.status==='Cancelado')&&p.provider==='qvapay'&&p.providerInvoiceId
    ? btn(p.status==='Cancelado'?'Verificar pago tardío':'Reconciliar', `payments|POST|/${e(p.id)}/reconcile`, p.status==='Cancelado'
      ? {body:{authorizeLatePayment:true},ask:'Motivo obligatorio para autorizar el pago tardío (quedará auditado):',key:'reason',confirm:'Solo continúa si has decidido autorizar la liquidación tras verificar que el pago fue recibido. La API consultará QvaPay y exigirá coincidencia exacta de UUID, factura e importe.',ok:'Autorización y conciliación procesadas'}
      : {confirm:'Consultar el estado real de esta factura en el proveedor y aplicar el resultado verificado.',ok:'Reconciliación completada'})
    : '';
  const refundLabel=p.refunded||p.refundPending?'<small>'+(p.refundPending?'Pendiente de reversión de créditos · ':'Reembolso registrado · ')+'Ref: '+e(p.refundReference||'—')+'</small>':'';
  return [e(p.id),fd(p.date),e(p.user),money(p.amount,p.currency),e(p.method),B(p.status),reconcileAction+refundLabel+chargebackAction||'Los reembolsos se gestionan desde un ticket aprobado'];
}, { actions: CSV, top: d => {
  const rows = d.cryptoReconciliation || [], summary = d.cryptoReconciliationSummary || {};
  const issueLabels = {
    paid_invoice_missing_receipt: 'Factura pagada sin comprobante',
    paid_invoice_receipt_not_confirmed: 'Factura pagada sin comprobante confirmado',
    receipt_confirmed_invoice_unpaid: 'Comprobante confirmado, factura no pagada',
    receipt_rejected: 'Comprobante rechazado por verificación',
    unsupported_invoice_currency: 'Moneda de factura no compatible',
    paid_subscription_missing: 'Suscripción no encontrada',
    invalid_credit_metadata: 'Metadatos de créditos inválidos',
    subscription_credit_grant_mismatch: 'Créditos otorgados no coinciden'
  };
  const statusLabel = s => ({ attention: 'Requiere revisión', awaiting_payment: 'Esperando pago', awaiting_confirmations: 'Esperando confirmaciones', consistent: 'Conciliado' })[s] || s;
  const statusTone = s => s === 'attention' ? 'bad' : s === 'consistent' ? 'ok' : 'warn';
  const auto = d.qvapayAutoReconciliation || {}, autoRows = auto.items || [];
  const autoSummary = (auto.summary || []).reduce((out, item) => { out[item.status] = Number(item.count || 0); return out; }, {});
  return `<section class="panel"><h3>Conciliación automática QvaPay</h3><p class="muted">${auto.enabled ? 'Activa en el servicio API.' : 'Desactivada por configuración; el proceso manual sigue disponible.'} ${auto.credentialsConfigured ? 'Credenciales App detectadas.' : 'Credenciales App no detectadas.'}</p><div class="grid kpis">${kpi('Pendientes', n(autoSummary.pending), 'clock')}${kpi('Conciliadas', n(autoSummary.reconciled), 'check-circle')}${kpi('Requieren revisión', n(autoSummary.attention), 'shield')}</div>${auto.unavailable ? '<p class="muted">No se pudo consultar el estado del worker.</p>' : autoRows.length ? table(['Factura', 'Estado', 'Estado proveedor', 'Intentos', 'Última consulta', 'Diagnóstico'], autoRows.map(x => [e(x.invoiceId), B(x.status), e(x.providerStatus || '—'), n(x.attempts), fd(x.lastCheckedAt), e(x.lastError || '—')])) : '<p class="muted">Todavía no hay facturas en la cola de conciliación automática.</p>'}</section>
  <section class="panel"><h3>Conciliar página de QvaPay</h3><p class="muted">Consulta una página del proveedor, compara identidad e importe y aplica solo los estados verificados. Requiere credenciales App de QvaPay configuradas en la API.</p><form class="form aform" data-api="payments|POST|/qvapay/reconcile-page" data-confirm="Se consultará QvaPay y se intentarán aplicar los cambios verificados de esta página. ¿Continuar?" data-ok="Conciliación de página terminada" data-reset><label>Página<input name="page" type="number" min="1" max="100000" value="1" required></label><label>Transacciones por página<input name="take" type="number" min="1" max="100" value="50" required></label><button class="btn btn-primary">Conciliar página</button></form></section>
  <section class="panel"><h3>Comprobantes Trust Wallet</h3><p class="muted">Registros de cadena guardados por la API. Supervisión de solo lectura; no modifica pagos ni saldos.</p>${(d.cryptoReceipts || []).length ? table(['Factura', 'Usuario', 'Red', 'Activo', 'Importe', 'Comprobante', 'Confirmaciones', 'Bloque', 'Tx hash', 'Fecha'], d.cryptoReceipts.map(r => [e(r.invoiceId), e(r.user), e(r.network), e(r.asset), money(r.amount), badge(r.status === 'confirmed' ? 'Confirmado' : r.status === 'pending' ? 'Pendiente' : 'Rechazado', r.status === 'confirmed' ? 'ok' : r.status === 'pending' ? 'warn' : 'bad'), n(r.confirmations), e(r.blockNumber ?? '—'), `<code title="${e(r.txHash)}">${e(r.txHash ? r.txHash.slice(0, 18) + '…' : '—')}</code>`, fd(r.created)])) : empty('Todavía no hay comprobantes cripto registrados.')}</section>
  <section class="panel"><h3>Conciliación factura → comprobante → suscripción → créditos</h3><p class="muted">Comprobación automática de coherencia. Los estados de espera son normales; las discrepancias se señalan sin ejecutar reparaciones ni modificar datos.</p>
  ${d.cryptoReconciliationUnavailable ? '<p class="muted">El diagnóstico requiere PostgreSQL; no está disponible en este entorno.</p>' : ''}
  <div class="grid kpis">${kpi('Requieren revisión', n(summary.attention), 'shield', 'Discrepancias detectadas')}${kpi('Esperando pago', n(summary.awaitingPayment), 'receipt')}${kpi('Esperando confirmaciones', n(summary.awaitingConfirmations), 'pulse')}${kpi('Conciliadas', n(summary.consistent), 'coin')}</div>
  ${rows.length ? table(['Factura', 'Usuario', 'Factura / comprobante', 'Red / transacción', 'Suscripción', 'Créditos esperados / otorgados', 'Ledger', 'Diagnóstico', 'Siguiente paso seguro'], rows.map(r => [
    e(r.invoiceId),
    e(r.user),
    B(r.invoiceStatus) + '<br>' + B(r.receiptStatus) + '<br><small>Factura: ' + money(r.amount, r.currency) + '</small>',
    e(r.network) + '<br><code title="' + e(r.txHash) + '">' + e(r.txHash ? r.txHash.slice(0, 16) + '…' : '—') + '</code><br><small>' + n(r.confirmations) + ' confirmaciones</small>',
    e(r.subscriptionStatus) + '<br><small>Fin: ' + e(r.subscriptionPeriodEnd || '—') + '</small>',
    (r.invoiceStatus === 'paid' && (!r.creditsMetadataValid || r.expectedCredits == null) ? 'Metadatos inválidos' : r.expectedCredits == null ? '—' : n(r.expectedCredits)) + ' / ' + n(r.grantedCredits),
    n(r.subscriptionGrantCount) + ' otorgamiento(s)',
    badge(statusLabel(r.reconciliationStatus), statusTone(r.reconciliationStatus)) + (r.issues.length ? '<p class="muted">' + r.issues.map(x => e(issueLabels[x] || x)).join('<br>') + '</p>' : ''),
    '<small>' + e(r.recoveryGuidance || 'Sin reparación automática.') + '</small>' +
      (r.auditEvents && r.auditEvents.length ? '<p class="muted"><small>Eventos registrados (' + n(r.auditEvents.length) + '):<br>' + r.auditEvents.map(ev => e(ev.createdAt || '—') + ' · ' + e(ev.action) + ' · ' + e(ev.actor) + (ev.network ? ' · ' + e(ev.network) : '') + (ev.asset ? ' ' + e(ev.asset) : '') + (ev.confirmations != null ? ' · ' + n(ev.confirmations) + ' conf.' : '') + (ev.providerStatus ? ' · ' + e(ev.providerStatus) : '') + (ev.reason ? ' · ' + e(ev.reason) : '')).join('<br>') + '</small></p>' : '<p class="muted"><small>Sin eventos de auditoría vinculados a esta factura.</small></p>')
  ])) : empty('No hay facturas Trust Wallet para conciliar.')}</section>`;
} });
V.creditos = LV('Créditos (ledger)', 'Movimientos globales de créditos y ajustes manuales.', 'ledger', ['Movimiento', 'Fecha', 'Usuario', 'Tipo', 'Descripción', 'Importe', 'Auditoría del ajuste'], l => [e(l.id), fd(l.date), e(l.user), B(l.type, 'info'), e(l.desc), `<b class="${l.amount > 0 ? 'pos' : 'neg'}">${l.amount > 0 ? '+' : ''}${n(l.amount)}</b>`, l.type === 'adjust_admin' ? (l.auditLinked ? '<small>' + e(l.auditAction) + '<br>Operador: ' + e(l.auditActor || '—') + '<br>' + e(l.auditDate || '—') + (l.auditReason ? '<br>Motivo: ' + e(l.auditReason) : '') + '</small>' : '<small>Sin vínculo de auditoría exacto (registro histórico o auditoría incompleta).</small>') : '—'],
  { top: d => {
    const r = d.reconciliation, s = r?.summary || {};
    const ir = d.inferenceReconciliation, is = ir?.summary || {};
    const attention = Number(s.negativeBalanceUsers || 0) + Number(s.invalidNegativeEntries || 0) + Number(s.unknownTypes || 0) + Number(s.adjustmentsMissingAudit || 0);
    const inferenceAttention = Number(is.jobsWithIssues || 0) + Number(is.orphanLifecycleEntries || 0);
    const inferenceDiagnostics = ir
      ? `<section class="panel"><h3>Ciclo de reservas de inferencia</h3><p class="muted">Contrasta cada trabajo GPU con su reserva, consumo y liberación. Consulta de solo lectura; muestra hasta 100 trabajos con incidencias.</p>
        <section class="grid kpis">${kpi('Trabajos revisados', n(is.totalJobs), 'device')}${kpi('Trabajos con incidencias', n(is.jobsWithIssues), 'shield')}${kpi('Reservas ausentes o distintas', n(is.reservationIssues), 'coin')}${kpi('Liquidaciones de éxito inconsistentes', n(is.successfulSettlementIssues), 'receipt')}${kpi('Liberaciones fallidas/canceladas', n(is.failedReleaseIssues), 'pulse')}${kpi('Liquidaciones en trabajos activos', n(is.activeSettlementIssues), 'gear')}${kpi('Entradas con origen incorrecto', n(is.wrongSourceIssues), 'list')}${kpi('Entradas huérfanas', n(is.orphanLifecycleEntries), 'shield')}</section>
        <p>${inferenceAttention ? badge('Requiere revisión', 'warn') : badge('Sin anomalías detectadas', 'ok')} <small class="muted">Estados de trabajo desconocidos: ${n(is.unknownStatusIssues)}</small></p>
        ${(ir.issueSamples || []).length ? table(['Trabajo', 'Usuario', 'Estado', 'Reservado / ledger', 'Consumido / ledger', 'Liberado / ledger', 'Diagnóstico'], ir.issueSamples.map(x => [e(x.jobId), e(x.userId), B(x.status), n(x.reservedCredits) + ' / ' + n(x.ledgerReserved), n(x.consumedCredits) + ' / ' + n(x.ledgerConsumed), n(x.ledgerReleased), badge(x.issue, 'warn')])) : ''}
        <p class="muted"><small>Las entradas huérfanas se cuentan aparte. No se crean movimientos ni se alteran estados de trabajos.</small></p>
      </section>`
      : '<section class="panel"><h3>Ciclo de reservas de inferencia</h3><p class="muted">Diagnóstico de trabajos no disponible. No se han realizado cambios.</p></section>';
    const diagnostics = r
      ? `<section class="panel"><h3>Conciliación global del ledger</h3><p class="muted">Lectura de todos los movimientos guardados. No modifica saldos, movimientos ni auditorías.</p>
        <section class="grid kpis">${kpi('Movimientos revisados', n(s.totalEntries), 'list')}${kpi('Usuarios con saldo negativo', n(s.negativeBalanceUsers), 'users')}${kpi('Importes negativos inválidos', n(s.invalidNegativeEntries), 'shield')}${kpi('Tipos desconocidos', n(s.unknownTypes), 'gear')}${kpi('Ajustes administrativos', n(s.adminAdjustments), 'coin')}${kpi('Ajustes sin auditoría vinculada', n(s.adjustmentsMissingAudit), 'receipt')}</section>
        <p>${attention ? badge('Requiere revisión', 'warn') : badge('Sin anomalías detectadas', 'ok')} <small class="muted">Usuarios registrados: ${n(s.totalUsers)} · Alcance: ledger completo</small></p>
        ${(r.negativeBalanceSamples || []).length ? '<h4>Usuarios con saldo calculado negativo</h4>' + table(['Usuario', 'Correo', 'Saldo calculado'], r.negativeBalanceSamples.map(x => [e(x.userId), e(x.email), '<b class="neg">' + n(x.balance) + '</b>'])) : ''}
        ${(r.missingAuditSamples || []).length ? '<h4>Ajustes sin vínculo exacto de auditoría (muestra máx. 100)</h4>' + table(['Movimiento', 'Usuario', 'Importe', 'Fecha'], r.missingAuditSamples.map(x => [e(x.id), e(x.email), n(x.amount), fd(x.createdAt)])) : ''}
        <p class="muted"><small>${e(r.balanceAfterNote || '')} Los snapshots balance_after no se comparan mediante una reconstrucción temporal no demostrable.</small></p>
      </section>`
      : '<section class="panel"><h3>Conciliación global del ledger</h3><p class="muted">Diagnóstico no disponible. El historial de movimientos sigue visible; no se han realizado cambios.</p></section>';
    return diagnostics + inferenceDiagnostics + `<section class="panel"><h3>Ajuste manual de créditos</h3><form class="form aform" data-api="ledger|POST" data-confirm="El ajuste quedará registrado en el ledger y en la auditoría. ¿Continuar?" data-ok="Ajuste registrado" data-reset data-reload><label>Usuario (ID o correo)<input name="user" required></label><label>Operación<select name="direction" required><option value="add">Añadir créditos</option><option value="remove">Restar créditos</option></select></label><label>Cantidad de créditos<input name="amount" type="number" min="1" max="1000000" step="1" required></label><label>Motivo<input name="reason" required minlength="5"></label><button class="btn btn-primary">Aplicar ajuste</button></form></section>`;
  } });
V.gpu = async el => {
  const d = await api('gpuBridge');
  const workers = d.workers || [], experiments = d.experiments || [], jobs = d.jobs || [];
  const statusText = d.realExternalGpuValidated === true ? 'Validación externa confirmada' : 'Sin validación externa de GPU';
  const rows = workers.map(w => {
    const actions = w.rawStatus === 'revoked'
      ? badge('Revocado', 'bad')
      : `${btn('Registrar / emitir token', `gpuBridge|POST|/workers/${e(w.id)}/register`, { body: { hardware: '{}' }, confirm: 'Se emitirá una credencial que solo se mostrará una vez. ¿Continuar?', ok: 'Worker registrado' })} ${btn('Rotar token', `gpuBridge|POST|/workers/${e(w.id)}/rotate-token`, { confirm: 'El token anterior y las autorizaciones vigentes quedarán invalidados. ¿Continuar?', ok: 'Token rotado' })} ${btn('Revocar', `gpuBridge|POST|/workers/${e(w.id)}/revoke`, { danger: 1, confirm: 'Se revocará el worker y sus autorizaciones activas. Esta acción no se puede deshacer. ¿Continuar?', ok: 'Worker revocado' })}`;
    const tokenExpiry = w.tokenExpiresAt ? new Date(w.tokenExpiresAt).getTime() : NaN;
    const tokenStatus = Number.isFinite(tokenExpiry)
      ? (tokenExpiry <= Date.now() ? badge('Token caducado', 'bad') : tokenExpiry <= Date.now() + 24 * 60 * 60 * 1000 ? badge('Token vence en 24 h', 'warn') : badge('Token vigente', 'ok'))
      : badge('Token no registrado', 'warn');
    const tokenMeta = Number.isFinite(tokenExpiry) ? 'Credencial: ' + fd(w.tokenExpiresAt) : 'Sin vencimiento registrado';
    return [`<b>${e(w.label)}</b><br><small>${e(w.id)}</small><br><small>${e(tokenMeta)}</small>`, e(w.provider), B(w.status) + '<br>' + tokenStatus, badge(w.readiness, w.readiness === 'prepared' ? 'ok' : 'warn'), w.heartbeat ? fd(w.heartbeat) : '—', actions];
  });
  const experimentRows = experiments.map(x => [`<b>${e(x.name || x.id)}</b><br><small>${e(x.id)}</small>`, B(x.status), fd(x.createdAt || x.created_at), e(x.notes || '—')]);
  const jobRows = jobs.map(x => {
    const status = String(x.status || '').toLowerCase();
    const terminal = ['completed', 'failed', 'canceled'].includes(status);
    const action = terminal ? '—' : btn('Autorizar worker', `gpuBridge|POST|/jobs/${e(x.id)}/authorize`, { ask: 'Introduce el ID de un worker registrado y activo:', key: 'workerSessionId', body: { ttlMinutes: 120 }, confirm: 'Se asignará este trabajo al worker indicado y se creará una autorización temporal. ¿Continuar?', ok: 'Trabajo autorizado' });
    return [`<b>${e(x.id)}</b>`, e(x.experimentId || x.experiment_id || '—'), B(x.status), e(x.workerSessionId || x.worker_session_id || 'Sin asignar'), fd(x.createdAt || x.created_at), action];
  });
  el.innerHTML = head('GPU Bridge', 'Administración de trabajadores, experimentos y trabajos de entrenamiento.', '<button class="btn btn-outline" data-retry>Actualizar</button>') +
    `<section class="grid kpis">${kpi('Trabajadores', n(workers.length), 'device')}${kpi('Registrados', n(workers.filter(w => w.rawStatus === 'registered').length), 'shield')}${kpi('Experimentos', n(experiments.length), 'cube')}${kpi('Trabajos', n(jobs.length), 'pulse')}</section>
    <section class="panel"><h3>Crear trabajador GPU</h3><form class="form aform" data-api="gpuBridge|POST|/workers" data-confirm="Se creará un registro de trabajador GPU. Esto no inicia ni valida una GPU externa. ¿Continuar?" data-ok="Trabajador creado" data-reset data-reload>
      <label>Proveedor<select name="provider" required><option value="gpu.ai">gpu.ai</option><option value="onlinegpu">OnlineGPU</option><option value="colab">Google Colab</option><option value="kaggle">Kaggle</option><option value="runpod_training">RunPod Training</option><option value="local">Local</option><option value="other">Otro</option></select></label>
      <label>Nombre del trabajador<input name="label" required maxlength="160" placeholder="Ej. gpu-worker-01"></label>
      <label>Capacidades (separadas por coma)<input name="capabilities" maxlength="1000" placeholder="training, inference, checkpoint"></label>
      <button class="btn btn-primary">Crear trabajador</button></form></section>
    <section class="panel"><h3>Trabajadores</h3>${table(['Trabajador / ID', 'Proveedor', 'Estado', 'Preparación', 'Último heartbeat', 'Acciones'], rows)}<p class="muted">Los tokens se muestran una sola vez. Guárdalos en un gestor seguro; nunca los publiques ni los incluyas en el repositorio.</p></section>
    <section class="panel"><h3>Crear experimento de entrenamiento</h3><form class="form aform" data-api="gpuBridge|POST|/experiments" data-confirm="Se validará la configuración y se guardará el experimento como borrador. ¿Continuar?" data-ok="Experimento creado" data-reset data-reload>
      <label>Nombre<input name="name" required maxlength="160" placeholder="Ej. experimento-transformer-01"></label>
      <label>Configuración del modelo (JSON)<textarea name="modelConfig" required rows="7" placeholder='{"architecture":"transformer","init":"random","tokenizer":{"strategy":"train_new"},"corpus":{"id":"corpus-id"},"training":{"objective":"causal_language_modeling"}}'></textarea></label>
      <label>Notas<textarea name="notes" rows="3" maxlength="4000" placeholder="Descripción opcional del experimento"></textarea></label>
      <button class="btn btn-primary">Validar y crear borrador</button></form></section>
    <section class="panel"><h3>Experimentos</h3>${table(['Experimento / ID', 'Estado', 'Creado', 'Notas'], experimentRows)}
      <h3>Encolar trabajo</h3><form class="form aform" data-api="gpuBridge|POST|/jobs" data-confirm="Se creará un trabajo en cola con la configuración validada del experimento. ¿Continuar?" data-ok="Trabajo encolado" data-reset data-reload>
      <label>Experimento<select name="experimentId" required>${experiments.map(x => `<option value="${e(x.id)}">${e(x.name || x.id)} · ${e(x.status || '')}</option>`).join('')}</select></label>
      <button class="btn btn-primary" ${experiments.length ? '' : 'disabled'}>Encolar trabajo</button></form></section>
    <section class="panel"><h3>Trabajos de entrenamiento</h3>${table(['Trabajo', 'Experimento', 'Estado', 'Worker asignado', 'Creado', 'Acción'], jobRows)}<p class="muted">La autorización solo se concede a workers registrados con token vigente y revoca autorizaciones anteriores cuando corresponde.</p></section>
    <section class="panel"><h3>Estado de integración</h3><p>${badge(statusText, 'warn')} El backend informa ${e(d.status || 'estado no disponible')}. La gestión administrativa no demuestra que exista una GPU externa conectada ni que la inferencia GPU esté operativa.</p></section>`;
};
V.compute = async el => {
  const d = await api('compute');
  const s = d.summary || {}, jobs = d.jobs || [], nodes = d.nodes || [], models = d.models || [];
  const nodeRows = nodes.map(x => [
    `<b>${e(x.ownerEmail || x.id)}</b><br><small>${e(x.id)}</small>`,
    B(x.status) + ' ' + (x.online ? B('Online', 'ok') : B('Offline', 'warn')),
    x.capabilities ? `${e((x.capabilities.runtimes || []).join(', ') || 'sin runtime')}<br><small>${n(x.capabilities.vramTotalMb)} MB VRAM · ${n(x.capabilities.gpuCount)} GPU</small>` : '—',
    x.lastHeartbeatAtMs == null ? '—' : fd(x.lastHeartbeatAtMs)
  ]);
  const modelRows = models.map(x => [
    `<b>${e(x.name)}</b><br><small>${e(x.version)} · ${e(x.id)}</small>`,
    B(x.status),
    e(x.runtime || '—'),
    x.minVramMb == null ? '—' : n(x.minVramMb) + ' MB',
    x.licenseVerified ? B('Verificada', 'ok') : B('Pendiente', 'warn')
  ]);
  const jobRows = jobs.map(x => [
    `<b>${e(x.id)}</b>`,
    e(x.modelName || x.modelId),
    B(x.status),
    `${n(x.attempts)} / ${n(x.maxAttempts)}`,
    x.assignedNodeId ? e(String(x.assignedNodeId).slice(0, 8)) : '—',
    x.errorCode ? e(x.errorCode) + (x.errorMessage ? '<br><small>' + e(x.errorMessage) + '</small>' : '') : '—',
    x.createdAtMs == null ? '—' : fd(x.createdAtMs)
  ]);
  const jobsEnabled = !!(s.jobs && s.jobs.jobsEnabled);
  const artifactsEnabled = !!(s.artifacts && s.artifacts.artifactsEnabled);
  const activeLeases = ((s.jobs && s.jobs.leased) || 0) + ((s.jobs && s.jobs.running) || 0);
  el.innerHTML = head('Compute Network', 'Nodos, modelos y jobs reales del Controller. Solo lectura; la ejecución de modelos sigue deshabilitada.', '<button class="btn btn-outline" data-retry>Actualizar</button>') +
    `<section class="grid kpis">${kpi('Nodos online', n(s.nodes && s.nodes.online), 'device', `${n(s.nodes && s.nodes.total)} registrados`)}${kpi('Modelos aprobados', n(s.models && s.models.approved), 'cube', `${n(s.models && s.models.total)} en catálogo`)}${kpi('Jobs en cola', n(s.jobs && s.jobs.queued), 'pulse', `${n(s.jobs && s.jobs.total)} registrados`)}${kpi('Leases activos', n(activeLeases), 'shield', `${n(s.credentials && s.credentials.active)} credenciales`)}${kpi('Artefactos verificados', n(s.artifacts && s.artifacts.verified), 'shield', `${n(s.artifacts && s.artifacts.total)} manifiestos`)}</section>
    <section class="panel"><h3>Estado de la cola</h3><p>${jobsEnabled ? B('Jobs habilitados', 'ok') : B('Jobs fail-closed', 'warn')} ${artifactsEnabled ? B('Artefactos habilitados', 'ok') : B('Artefactos fail-closed', 'warn')} ${s.quota && s.quota.enabled ? B('Cuotas Free habilitadas', 'ok') : B('Cuotas Free fail-closed', 'warn')} ${s.credits && s.credits.enabled ? B('Compute Credits habilitados', 'ok') : B('Compute Credits fail-closed', 'warn')} ${s.ok ? B('Resumen disponible', 'ok') : B('Resumen no disponible', 'warn')}</p><p class="muted">Los jobs solo se asignan a nodos aprobados, online, con runtime compatible y VRAM suficiente, y únicamente si el modelo tiene un manifiesto de artefacto verificado que coincide con su hash y tamaño. La lista administrativa no expone prompts ni resultados. Cuotas Free: ${n(s.quota && s.quota.reservations && s.quota.reservations.reserved)} reservas activas, ${n(s.quota && s.quota.reservations && s.quota.reservations.settled)} liquidadas y ${n(s.quota && s.quota.reservations && s.quota.reservations.released)} liberadas.</p><p class="muted">Compute Credits: ${n(s.credits && s.credits.rewards && s.credits.rewards.credited && s.credits.rewards.credited.count)} recompensas acreditadas, saldo total ${n(s.credits && s.credits.accounts && s.credits.accounts.totalBalance)} y ${n(s.credits && s.credits.ledger && s.credits.ledger.reward && s.credits.ledger.reward.count)} asientos de recompensa.</p></section>
    <section class="panel"><h3>Nodos</h3>${table(['Nodo / ID', 'Estado', 'Runtime / VRAM', 'Último heartbeat'], nodeRows)}</section>
    <section class="panel"><h3>Modelos</h3>${table(['Modelo', 'Estado', 'Runtime', 'VRAM mínima', 'Licencia'], modelRows)}</section>
    <section class="panel"><h3>Jobs</h3>${table(['Job', 'Modelo', 'Estado', 'Intentos', 'Nodo', 'Error', 'Creado'], jobRows)}</section>`;
};
V.modelos = async el => {
  const d = await api('models');
  const toggle = m => m.enabled === false
    ? btn('Habilitar', 'models|PUT|', { body: { modelId: m.id, enabled: true }, confirm: `¿Habilitar «${m.name}»? Volverá a estar disponible para los usuarios.`, ok: 'Modelo habilitado' })
    : btn('Deshabilitar', 'models|PUT|', { danger: 1, reason: 1, body: { modelId: m.id, enabled: false }, confirm: `¿Deshabilitar «${m.name}»? Dejará de aparecer en el catálogo de usuarios y se rechazarán nuevas solicitudes con este modelo. La selección automática no se ve afectada.`, ok: 'Modelo deshabilitado' });
  const notice = d.catalogAvailable ? '' : '<p class="muted">El catálogo del proveedor no está disponible en este momento; no se puede listar ni modificar modelos hasta que responda.</p>';
  const unmatched = d.unmatchedOverrides.length ? `<section class="panel"><h3>Ajustes sin modelo en el catálogo</h3>${table(['Identificador', 'Habilitado', 'Motivo', 'Actualizado', 'Acciones'], d.unmatchedOverrides.map(x => [e(x.id), x.enabled ? B('Sí', 'ok') : B('No', 'bad'), e(x.reason || '—'), fd(x.updatedAt), x.enabled ? '—' : toggle({ id: x.id, name: x.id, enabled: false })]))}</section>` : '';
  el.innerHTML = head('Modelos y proveedores', 'Disponibilidad, coste y uso.') + `<section class="panel"><h3>Proveedores</h3>${table(['Proveedor', 'Estado', 'Latencia'], d.providers.map(p => [e(p.name), B(p.status), p.latency == null ? '—' : p.latency + ' ms']))}</section><section class="panel"><h3>Modelos</h3>${notice}${table(['Nombre del modelo', 'Proveedor', 'Estado', 'Habilitado', 'Contexto', 'Entrada', 'Salida', 'Lectura de caché', 'Escritura de caché', 'Llamadas 30d', 'Acciones'], d.items.map(m => [`<b>${e(m.name)}</b>`, e(m.provider), B(m.status), m.enabled == null ? '—' : (m.enabled ? B('Sí', 'ok') : B('No', 'bad')), m.context == null ? '—' : n(m.context), e(m.inputPrice || '—'), e(m.outputPrice || '—'), e(m.cacheReadPrice || '—'), e(m.cacheWritePrice || '—'), n(m.calls), m.enabled == null ? '—' : toggle(m)]))}</section>${unmatched}`;
};
V.inferencias = LV('Inferencias', 'Registro de solicitudes a modelos.', 'inferences', ['ID', 'Fecha', 'Usuario', 'Modelo', 'Tokens', 'Créditos', 'Latencia', 'Estado'], i => [e(i.id), fd(i.date), e(i.user), e(i.model), n(i.tokens), n(i.credits), (i.latency == null ? '—' : i.latency + ' ms'), B(i.status)], { top: () => `<section class="panel"><h3>Recuperación de trabajos atascados</h3><p class="muted">Revisa y recupera trabajos antiguos que quedaron sin heartbeat. La acción puede reencolar trabajos y queda registrada en auditoría.</p><form class="form aform" data-api="inferences|POST|/recover" data-confirm="Se ejecutará la recuperación de trabajos de inferencia antiguos. ¿Continuar?" data-ok="Recuperación ejecutada" data-reset><label>Antigüedad mínima (minutos)<input name="olderThanMinutes" type="number" min="1" max="10080" value="30" required></label><label>Límite de trabajos<input name="limit" type="number" min="1" max="500" value="50" required></label><button class="btn btn-primary">Ejecutar recuperación</button></form></section>` });
V.core = async el => {
  const [d, installations, audit, leases] = await Promise.all([
    api('core', { query: { page: 1, limit: 100 } }),
    api('coreInstallations', { query: { limit: 100, offset: S.coreOffset || 0, userId: S.coreUserFilter || '', status: S.coreStatusFilter || '' } }),
    api('coreAudit', { query: { limit: 50, offset: S.coreAuditOffset || 0, q: S.coreAuditQuery || '', action: S.coreAuditAction || '' } }),
    api('coreLeases', { query: { limit: 100, offset: S.coreLeaseOffset || 0, q: S.coreLeaseQuery || '', status: S.coreLeaseStatus || '' } })
  ]);
  const releaseReady = d.releaseReady === true;
  const apiChecks = `<p class="muted">Conexión API: ${d.httpStatus >= 200 && d.httpStatus < 300 ? B('HTTP ' + d.httpStatus + ' · correcta', 'ok') : B('HTTP ' + e(d.httpStatus ?? 'sin respuesta'), 'warn')} · Instalaciones: ${installations.httpStatus >= 200 && installations.httpStatus < 300 ? B('HTTP ' + installations.httpStatus + ' · correcta', 'ok') : B('HTTP ' + e(installations.httpStatus ?? 'sin respuesta'), 'warn')}</p>`;
  const auditRows = audit.items.map(x => [
    fd(x.created), e(x.action), e(x.actor), e(x.targetType + ': ' + x.target),
    e(x.reason), `<code>${e(x.id)}</code>`
  ]);
  const leaseRows = leases.items.map(x => [
    `<code>${e(x.id)}</code><br><small>JTI: ${e(x.jti)}</small>`,
    `<code>${e(x.userId)}</code><br><small>${e(x.email)}</small>`,
    `<code>${e(x.installationId)}</code><br><small>${e(x.deviceName)}</small>`,
    e(x.plan), e(x.keyId), x.issuedAt ? fd(x.issuedAt) : '—',
    x.expiresAt ? fd(x.expiresAt) : '—', B(x.status === 'active' ? 'Activo' : x.status === 'revoked' ? 'Revocado' : x.status === 'expired' ? 'Vencido' : 'Inactivo'),
    x.status === 'active' ? btn('Revocar lease', `coreLeases|POST|/${e(x.id)}/revoke`, { danger:true, reason:true, confirm:'¿Revocar este lease firmado? El cliente debe consultar el estado en línea para detectar la revocación.' }) : e(x.revokeReason)
  ]);
  const installRows = installations.items.map(x => [
    `<code>${e(x.id)}</code>`,
    `<code>${e(x.userId)}</code><br><small>${e(x.email)}</small>`,
    e(x.plan),
    e(x.subscriptionStatus),
    x.subscriptionEnd ? fd(x.subscriptionEnd) : '—',
    e(x.deviceName),
    e(x.platform),
    e(x.version),
    x.status === 'Activo' ? B('Activo', 'ok') : B(x.status),
    x.created ? fd(x.created) : '—',
    x.lastSeen ? fd(x.lastSeen) : '—',
    x.status === 'Activo' ? btn('Revocar', `coreInstallations|DELETE|/${e(x.id)}`, { danger: true, reason: true, confirm: '¿Revocar esta instalación y todos sus permisos asociados?' }) : x.status === 'Revocada' ? btn('Restaurar', `coreInstallations|POST|/${e(x.id)}/restore`, { reason: true, confirm: '¿Restaurar esta instalación? Se comprobarán de nuevo la suscripción y el límite de dispositivos.' }) : B('Sin acciones')
  ]);
  el.innerHTML = head('AXYRON-CYBER-CORE · Licencias', 'Suscripciones, dispositivos e instalaciones del producto local de ciberseguridad.') +
    `<section class="panel"><h3>Control de disponibilidad comercial</h3>${apiChecks}<p class="muted">${releaseReady ? 'La comprobación de preparación de licencias está habilitada en este entorno.' : 'Habilitación bloqueada: no activar planes para clientes hasta completar el instalador firmado, la distribución confiable de la clave pública y la validación del runtime local. En producción se requiere AXYRON_CORE_LICENSE_RELEASE_READY=true y una clave privada Ed25519 válida.'}</p></section>` +
    `<section class="panel"><h3>Derechos de Cyber Core por plan</h3><p class="muted">Se muestran todos los planes existentes. Los planes sin una configuración explícita permanecen deshabilitados. Free nunca puede recibir Cyber Core.</p>${d.items.length ? d.items.map(x => `<form class="panel form aform core-entitlement-form" data-api="core|PUT|/${e(x.id)}" data-confirm="Guardar los derechos de Cyber Core para ${e(x.plan)}?" data-ok="Derechos del plan guardados" data-reload>
      <div class="row-actions" style="justify-content:space-between"><div><b>${e(x.plan)}</b><br><small>Plan ID: <code>${e(x.id)}</code></small></div>${x.enabled ? B('Habilitado','ok') : B('Deshabilitado','warn')}</div>
      <div class="grid two"><label class="checkline">Permitir Cyber Core <input type="checkbox" name="enabled" ${x.enabled ? 'checked' : ''} ${String(x.id) === '00000000-0000-4000-8000-000000000011' || (!releaseReady && !x.enabled) ? 'disabled' : ''}></label>
      <label>Máximo de dispositivos<input type="number" name="maxDevices" min="1" max="100" value="${n(x.maxDevices) === '—' ? 1 : Number(x.maxDevices)}" required></label>
      <label>Gracia sin conexión (horas)<input type="number" name="offlineGraceHours" min="0" max="720" value="${n(x.offlineGraceHours) === '—' ? 0 : Number(x.offlineGraceHours)}" required></label></div>
      ${String(x.id) === '00000000-0000-4000-8000-000000000011' ? '<p class="muted">El plan Free está protegido y no puede habilitar Cyber Core.</p>' : !releaseReady && !x.enabled ? '<p class="muted">La habilitación está bloqueada hasta que el entorno valide la firma y distribución de licencias. Puedes guardar límites sin habilitar el acceso.</p>' : ''}
      <button class="btn btn-primary" type="submit">Guardar configuración</button>
    </form>`).join('') : empty('No hay planes registrados en el catálogo de facturación.')}</section>` +
    `<section class="panel"><div class="row-actions"><h3>Instalaciones registradas</h3>${B(String(installations.total) + ' registros')}</div><p class="muted">Listado administrativo de solo lectura. Busca por UUID de usuario y filtra por estado. Los identificadores permiten vincular una autorización a una instalación concreta; no se muestran secretos del dispositivo.</p>
    <div class="toolbar"><input id="core-user-filter" type="search" placeholder="UUID del usuario" value="${e(S.coreUserFilter || '')}"><select id="core-status-filter"><option value="">Todos los estados</option><option value="active" ${S.coreStatusFilter === 'active' ? 'selected' : ''}>Activas</option><option value="revoked" ${S.coreStatusFilter === 'revoked' ? 'selected' : ''}>Revocadas</option></select><button type="button" class="btn btn-outline" id="core-filter-apply">Filtrar</button><button type="button" class="btn btn-outline" id="core-filter-clear">Limpiar</button></div>
    ${table(['Installation ID', 'Usuario / UUID', 'Plan vinculado', 'Estado suscripción', 'Fin de período', 'Dispositivo', 'Plataforma', 'Versión', 'Estado instalación', 'Registrada', 'Última actividad', 'Acciones'],installRows)}
    <div class="pager"><button type="button" class="btn btn-outline" id="core-prev" ${(S.coreOffset || 0) <= 0 ? 'disabled' : ''}>Anterior</button><span>${n(installations.total)} instalaciones · lote de 100</span><button type="button" class="btn btn-outline" id="core-next" ${installations.items.length < 100 ? 'disabled' : ''}>Siguiente</button></div></section>` +
    `<section class="panel"><h3>Políticas avanzadas por plan</h3><p class="muted">Configura permisos de agentes, herramientas y skills, además de límites de consumo. Los identificadores deben existir en el catálogo validado por el servidor.</p>
      <div class="toolbar"><select id="core-policy-plan"><option value="">Selecciona un plan existente</option>${d.items.map(x => `<option value="${e(x.id)}">${e(x.plan)}</option>`).join('')}</select><button type="button" class="btn btn-outline" id="core-plan-policy-load">Cargar política</button></div>
      <label>Capacidades JSON<textarea id="core-plan-capabilities" rows="7" spellcheck="false">[]</textarea></label>
      <label>Límites JSON<textarea id="core-plan-limits" rows="10" spellcheck="false">${e(JSON.stringify({period:'month',maxInstallations:0,maxActiveDevices:0,executionsPerPeriod:0,requestsPerPeriod:0,creditsPerPeriod:0,modelCostUsdPerPeriod:0,storageBytes:0,logRetentionDays:0,maxConcurrentExecutions:0,advancedSecurityFeatures:[]},null,2))}</textarea></label>
      <label>Motivo obligatorio y auditable<input id="core-plan-reason" maxlength="500" placeholder="Justificación del cambio"></label>
      <button type="button" class="btn btn-primary" id="core-plan-policy-save">Guardar política del plan</button>
      <p class="muted" id="core-plan-policy-status" aria-live="polite">Carga un plan para consultar su configuración actual.</p>
    </section>` +
    `<section class="panel"><h3>Excepciones individuales por usuario</h3><p class="muted">Consulta y configura permisos y límites especiales vinculados al UUID real de una cuenta. Cada excepción requiere motivo; el servidor registra la operación en auditoría.</p>
      <div class="toolbar"><input id="core-policy-user-id" type="text" maxlength="128" placeholder="UUID exacto del usuario" value="${e(S.corePolicyUserId || '')}"><button type="button" class="btn btn-outline" id="core-user-policy-load">Consultar usuario</button></div>
      <p class="muted" id="core-user-policy-identity" aria-live="polite">No hay usuario cargado.</p>
      <label>Excepciones de capacidades JSON<textarea id="core-user-capabilities" rows="7" spellcheck="false">[]</textarea></label>
      <label>Límites individuales JSON<textarea id="core-user-limits" rows="10" spellcheck="false">null</textarea></label>
      <div class="grid two"><label>Vencimiento de límites (ISO-8601 opcional)<input id="core-user-limits-expiry" placeholder="2027-01-01T00:00:00.000Z"></label><label>Motivo de los límites (obligatorio si se establecen)<input id="core-user-limits-reason" maxlength="500"></label></div>
      <label>Motivo general obligatorio y auditable<input id="core-user-reason" maxlength="500" placeholder="Justificación del cambio"></label>
      <button type="button" class="btn btn-primary" id="core-user-policy-save">Guardar excepciones del usuario</button>
      <p class="muted">Para retirar todas las excepciones, guarda capacidades vacías y límites <code>null</code>. Esto no crea suscripciones ni concede acceso comercial por sí solo.</p>
      <p class="muted" id="core-user-policy-status" aria-live="polite">Introduce el UUID y consulta primero los datos actuales.</p>
    </section>` +
    `<section class="panel"><div class="row-actions"><h3>Auditoría de Cyber Core</h3><span class="muted">${n(audit.total)} eventos</span></div>
      <p class="muted">Historial de cambios de derechos, políticas, usuarios e instalaciones. Incluye administrador, cuenta afectada, motivo y fecha. Los registros son de solo lectura.</p>
      <div class="toolbar"><input id="core-audit-query" type="search" placeholder="Buscar UUID, correo o acción" value="${e(S.coreAuditQuery || '')}"><select id="core-audit-action"><option value="">Todas las acciones</option><option value="core.entitlement.updated" ${S.coreAuditAction === 'core.entitlement.updated' ? 'selected' : ''}>Derechos por plan</option><option value="core.plan_policy.updated" ${S.coreAuditAction === 'core.plan_policy.updated' ? 'selected' : ''}>Política de plan</option><option value="core.user_policy.updated" ${S.coreAuditAction === 'core.user_policy.updated' ? 'selected' : ''}>Política de usuario</option><option value="core.installation.admin_revoked" ${S.coreAuditAction === 'core.installation.admin_revoked' ? 'selected' : ''}>Revocación de instalación</option><option value="core.installation.admin_restored" ${S.coreAuditAction === 'core.installation.admin_restored' ? 'selected' : ''}>Restauración de instalación</option><option value="core.lease.revoked" ${S.coreAuditAction === 'core.lease.revoked' ? 'selected' : ''}>Revocación de lease</option></select><button type="button" class="btn btn-outline" id="core-audit-apply">Buscar</button><button type="button" class="btn btn-outline" id="core-audit-clear">Limpiar</button></div>
      ${table(['Fecha','Acción','Administrador','Cuenta / destino','Motivo','Evento ID'],auditRows)}
      <div class="pager"><button type="button" class="btn btn-outline" id="core-audit-prev" ${(S.coreAuditOffset || 0) <= 0 ? 'disabled' : ''}>Anterior</button><span>${audit.items.length} eventos en esta página</span><button type="button" class="btn btn-outline" id="core-audit-next" ${audit.items.length < 50 ? 'disabled' : ''}>Siguiente</button></div>
      ${audit.httpStatus >= 400 ? '<p class="muted">No se pudo consultar la auditoría. Comprueba los permisos y el estado de la API.</p>' : ''}
    </section>` +
    `<section class="panel"><div class="row-actions"><h3>Leases firmados</h3><span class="muted">${n(leases.total)} registros</span></div>
      <p class="muted">Registro persistente de licencias Ed25519 emitidas. Nunca se almacena ni muestra el token secreto. Revocar aquí marca el lease en servidor; la aplicación local debe consultar este estado en línea para aplicar la revocación. No se garantiza revocación instantánea en clientes desconectados.</p>
      <div class="toolbar"><input id="core-lease-query" type="search" placeholder="Buscar UUID, correo, instalación o JTI" value="${e(S.coreLeaseQuery || '')}"><select id="core-lease-status"><option value="">Todos los estados</option><option value="active" ${S.coreLeaseStatus === 'active' ? 'selected' : ''}>Activos</option><option value="revoked" ${S.coreLeaseStatus === 'revoked' ? 'selected' : ''}>Revocados</option><option value="expired" ${S.coreLeaseStatus === 'expired' ? 'selected' : ''}>Vencidos</option><option value="inactive" ${S.coreLeaseStatus === 'inactive' ? 'selected' : ''}>Sin entitlement</option></select><button type="button" class="btn btn-outline" id="core-lease-apply">Buscar</button><button type="button" class="btn btn-outline" id="core-lease-clear">Limpiar</button></div>
      ${table(['Lease ID / JTI','Usuario','Instalación','Plan','Key ID','Emitido','Vence','Estado','Acciones'],leaseRows)}
      <div class="pager"><button type="button" class="btn btn-outline" id="core-lease-prev" ${(S.coreLeaseOffset || 0) <= 0 ? 'disabled' : ''}>Anterior</button><span>${leaseRows.length} leases en esta página</span><button type="button" class="btn btn-outline" id="core-lease-next" ${leaseRows.length < 100 ? 'disabled' : ''}>Siguiente</button></div>
      ${leases.httpStatus >= 400 ? '<p class="muted">No se pudo consultar el registro de leases. Comprueba la API y el permiso billing:manage.</p>' : ''}
    </section>`;
  $('#core-filter-apply')?.addEventListener('click', () => { S.coreUserFilter = $('#core-user-filter')?.value.trim() || ''; S.coreStatusFilter = $('#core-status-filter')?.value || ''; S.coreOffset = 0; show(); });
  $('#core-filter-clear')?.addEventListener('click', () => { S.coreUserFilter = ''; S.coreStatusFilter = ''; S.coreOffset = 0; show(); });
  $('#core-prev')?.addEventListener('click', () => { S.coreOffset = Math.max(0,(S.coreOffset || 0)-100); show(); });
  $('#core-next')?.addEventListener('click', () => { S.coreOffset = (S.coreOffset || 0)+100; show(); });
  $('#core-audit-apply')?.addEventListener('click', () => { S.coreAuditQuery = $('#core-audit-query')?.value.trim() || ''; S.coreAuditAction = $('#core-audit-action')?.value || ''; S.coreAuditOffset = 0; show(); });
  $('#core-audit-clear')?.addEventListener('click', () => { S.coreAuditQuery = ''; S.coreAuditAction = ''; S.coreAuditOffset = 0; show(); });
  $('#core-audit-prev')?.addEventListener('click', () => { S.coreAuditOffset = Math.max(0,(S.coreAuditOffset || 0)-50); show(); });
  $('#core-audit-next')?.addEventListener('click', () => { S.coreAuditOffset = (S.coreAuditOffset || 0)+50; show(); });
  $('#core-lease-apply')?.addEventListener('click', () => { S.coreLeaseQuery = $('#core-lease-query')?.value.trim() || ''; S.coreLeaseStatus = $('#core-lease-status')?.value || ''; S.coreLeaseOffset = 0; show(); });
  $('#core-lease-clear')?.addEventListener('click', () => { S.coreLeaseQuery = ''; S.coreLeaseStatus = ''; S.coreLeaseOffset = 0; show(); });
  $('#core-lease-prev')?.addEventListener('click', () => { S.coreLeaseOffset = Math.max(0,(S.coreLeaseOffset || 0)-100); show(); });
  $('#core-lease-next')?.addEventListener('click', () => { S.coreLeaseOffset = (S.coreLeaseOffset || 0)+100; show(); });
  $('#core-plan-policy-load')?.addEventListener('click', async () => {
    const planId = $('#core-policy-plan')?.value;
    const status = $('#core-plan-policy-status');
    if (!planId) { if (status) status.textContent = 'Selecciona un plan.'; return; }
    try {
      const [policy, catalog] = await Promise.all([api('corePlanPolicy',{path:'/'+planId}),api('coreCatalog')]);
      $('#core-plan-capabilities').value = JSON.stringify(policy.capabilities || [],null,2);
      $('#core-plan-limits').value = JSON.stringify(policy.limits || {},null,2);
      if (status) status.textContent = 'Política cargada: '+policy.plan.name+' · Catálogo '+String(catalog.sourceVersion || 'sin versión')+' · '+(catalog.items || []).length+' elementos disponibles.';
      $('#core-plan-capabilities').dataset.catalog = JSON.stringify(catalog.items || []);
    } catch(error) { if(status)status.textContent = 'Error: '+error.message; toast('No se pudo cargar la política del plan.','err'); }
  });
  $('#core-plan-policy-save')?.addEventListener('click', async () => {
    const planId=$('#core-policy-plan')?.value, status=$('#core-plan-policy-status');
    try {
      if(!planId)throw new Error('Selecciona un plan.');
      const capabilities=JSON.parse($('#core-plan-capabilities').value);
      const limits=JSON.parse($('#core-plan-limits').value);
      const reason=$('#core-plan-reason').value.trim();
      if(!Array.isArray(capabilities)||!limits||typeof limits!=='object'||Array.isArray(limits)||!reason)throw new Error('Capacidades debe ser una lista, límites un objeto JSON y el motivo es obligatorio.');
      await api('corePlanPolicy',{method:'PUT',path:'/'+planId,body:{capabilities,limits,reason}});
      if(status)status.textContent='Política guardada y registrada en auditoría.';
      toast('Política del plan guardada.','ok');
    } catch(error) { if(status)status.textContent='No guardado: '+error.message; toast('No se pudo guardar la política. '+error.message,'err'); }
  });
  $('#core-user-policy-load')?.addEventListener('click', async () => {
    const userId=$('#core-policy-user-id')?.value.trim(), status=$('#core-user-policy-status');
    if(!userId){if(status)status.textContent='Introduce el UUID del usuario.';return;}
    try {
      const policy=await api('coreUserPolicy',{path:'/'+userId});
      S.corePolicyUserId=userId;
      $('#core-user-policy-identity').textContent='Cuenta encontrada: '+policy.user.email+' · UUID: '+policy.user.id;
      $('#core-user-capabilities').value=JSON.stringify(policy.capabilities || [],null,2);
      $('#core-user-limits').value=JSON.stringify(policy.limits ?? null,null,2);
      $('#core-user-limits-expiry').value=policy.limitOverride?.expiresAt || '';
      $('#core-user-limits-reason').value=policy.limitOverride?.reason || '';
      if(status)status.textContent='Política actual cargada. Las excepciones vencidas o no válidas serán rechazadas por el servidor.';
    } catch(error){if(status)status.textContent='No se encontró la cuenta o falló la consulta: '+error.message;toast('No se pudo consultar el usuario.','err');}
  });
  $('#core-user-policy-save')?.addEventListener('click', async () => {
    const userId=$('#core-policy-user-id')?.value.trim(), status=$('#core-user-policy-status');
    try {
      if(!userId)throw new Error('UUID obligatorio.');
      const capabilities=JSON.parse($('#core-user-capabilities').value);
      const rawLimits=JSON.parse($('#core-user-limits').value);
      const reason=$('#core-user-reason').value.trim();
      if(!Array.isArray(capabilities)||!reason)throw new Error('Capacidades debe ser una lista y el motivo general es obligatorio.');
      const body={capabilities,limits:rawLimits,reason};
      const expiry=$('#core-user-limits-expiry').value.trim();
      const limitsReason=$('#core-user-limits-reason').value.trim();
      if(expiry)body.limitsExpiresAt=expiry;
      if(limitsReason)body.limitsReason=limitsReason;
      if(rawLimits!==null&&!limitsReason)throw new Error('Indica el motivo específico de los límites individuales.');
      await api('coreUserPolicy',{method:'PUT',path:'/'+userId,body});
      if(status)status.textContent='Excepciones guardadas y registradas en auditoría.';
      toast('Política individual guardada.','ok');
    } catch(error){if(status)status.textContent='No guardado: '+error.message;toast('No se pudo guardar la política individual. '+error.message,'err');}
  });
};
V.soporte = async el => {
  if (S.ticketId) {
    const d = await api('tickets', { path: '/' + S.ticketId });
    const t = d.ticket;
    el.innerHTML = head('Conversación de soporte', e(t.subject), '<button class="btn btn-outline" data-ticket-back>Volver a tickets</button>') +
      `<section class="panel"><p><b>Usuario:</b> ${e(t.user)} &nbsp; <b>Prioridad:</b> ${B(t.priority)} &nbsp; <b>Estado:</b> ${B(t.status)}</p></section>
      ${t.refundRequest ? (() => { const r=t.refundRequest; const labels={pending:'Pendiente de decisión',approved:'Aprobada · falta ejecutar externamente',rejected:'Rechazada',refund_pending_credit_review:'Devolución externa registrada · revisión de créditos',refunded:'Reembolso registrado'}; return `<section class="panel"><h3>Solicitud de reembolso</h3><p><b>Estado:</b> ${B(labels[r.status] || r.status)}</p><p><b>Factura:</b> <code>${e(r.invoiceId)}</code></p><p><b>Motivo del usuario:</b> ${e(r.requestReason)}</p>${r.decisionReason ? `<p><b>Decisión administrativa:</b> ${e(r.decisionReason)}</p>` : ''}${r.externalRefundReference ? `<p><b>Referencia externa:</b> ${e(r.externalRefundReference)}</p>` : ''}<div class="row-actions">${r.status==='pending' ? btn('Aprobar solicitud', `tickets|POST|/${e(t.id)}/refund-decision`, { body:{decision:'approved'}, ask:'Motivo de aprobación (obligatorio y auditado):', key:'reason', confirm:'Aprobar no devuelve dinero. La devolución deberá ejecutarse externamente y registrarse después.', ok:'Solicitud aprobada' }) + btn('Rechazar solicitud', `tickets|POST|/${e(t.id)}/refund-decision`, { danger:true, body:{decision:'rejected'}, ask:'Motivo del rechazo (obligatorio y auditado):', key:'reason', confirm:'¿Rechazar esta solicitud de reembolso?', ok:'Solicitud rechazada' }) : ''}${['approved','refund_pending_credit_review'].includes(r.status) ? btn(r.status==='approved'?'Registrar devolución externa':'Completar reversión de créditos', `payments|POST|/${e(r.invoiceId)}/refund`, { danger:true, body:{ticketId:t.id}, reason:true, ask:'Referencia externa verificable (mínimo 6 caracteres):', key:'externalRefundReference', confirm:'Continúa solo si la devolución de dinero ya se ejecutó fuera de AXYRON ATOMIC. No se enviará dinero desde la plataforma. Si es una suscripción, solo se revocará el período pagado por esta factura; los períodos posteriores pagados por separado se conservan.', ok:'Devolución registrada' }) : ''}</div></section>`; })() : ''}
      <section class="panel"><h3>Mensajes</h3>${d.messages.length ? d.messages.map(m => `<article class="panel"><div class="row-actions"><b>${e(m.author)}</b><small>${fd(m.date)}</small>${m.internal ? B('Interno') : ''}</div><p style="white-space:pre-wrap;overflow-wrap:anywhere">${e(m.body)}</p></article>`).join('') : empty('Este ticket todavía no tiene mensajes.')}</section>
      <section class="panel"><h3>Trazabilidad</h3>${d.audit.length ? table(['Fecha', 'Administrador', 'Acción', 'Resultado'], d.audit.map(a => [fd(a.date), e(a.actor), e(a.action), e(a.result)])) : empty('No hay eventos de auditoría para este ticket.')}</section>
      <section class="panel"><h3>Responder al usuario</h3><form class="form aform" data-api="tickets|POST|/${e(t.id)}/replies" data-ok="Respuesta enviada" data-reload><label>Mensaje<textarea name="message" minlength="2" maxlength="5000" required rows="4" placeholder="Escribe una respuesta clara para el usuario…"></textarea></label><button class="btn btn-primary">Enviar respuesta</button></form>
      <div class="row-actions">${t.status !== 'Abierto' ? btn('Reabrir ticket', `tickets|PATCH|/${e(t.id)}`, { body: { status: 'open' }, confirm: '¿Reabrir este ticket?', ok: 'Ticket reabierto' }) : ''}${t.status !== 'En espera' ? btn('Poner en espera', `tickets|PATCH|/${e(t.id)}`, { body: { status: 'pending' }, confirm: '¿Poner este ticket en espera?', ok: 'Ticket puesto en espera' }) : ''}${t.status !== 'Resuelto' ? btn('Resolver ticket', `tickets|PATCH|/${e(t.id)}`, { body: { status: 'resolved' }, confirm: '¿Marcar este ticket como resuelto?', ok: 'Ticket resuelto' }) : ''}</div></section>`;
    return;
  }
  const [d, outboxResult] = await Promise.all([
    api('tickets', { query: { page: 1, limit: 100 } }),
    api('notificationOutbox', { query: { status: S.outboxStatus, limit: 50, offset: S.outboxOffset } }).then(value => ({ ok: true, value })).catch(error => ({ ok: false, error }))
  ]);
  const outbox = outboxResult.ok ? outboxResult.value : null;
  const counts = outbox?.summary || {};
  const outboxStatuses = [['', 'Todos'], ['pending', 'Pendientes'], ['processing', 'Procesando'], ['delivered', 'Entregadas'], ['dead_letter', 'Fallidas']];
  const outboxPanel = outbox ?
    `<section class="panel"><div class="ph"><h3>Cola de notificaciones de soporte</h3><button class="btn btn-outline" type="button" data-outbox-refresh>Actualizar</button></div>
      <p class="muted">Estado persistente de entrega. Los reintentos solo se permiten para eventos fallidos definitivamente.</p>
      <div class="grid kpis">${kpi('Pendientes', n(counts.pending), 'pulse')}${kpi('Procesando', n(counts.processing), 'device')}${kpi('Entregadas', n(counts.delivered), 'receipt')}${kpi('Fallidas definitivas', n(counts.dead_letter), 'shield')}</div>
      <div class="filters" aria-label="Filtrar eventos de la cola">${outboxStatuses.map(([value, label]) => `<button type="button" class="pill-btn ${S.outboxStatus === value ? 'on' : ''}" data-outbox-filter="${value}">${label}</button>`).join('')}</div>
      ${table(['Evento', 'Tipo', 'Audiencia', 'Estado', 'Intentos', 'Creado', 'Procesado', 'Acción'], outbox.events.map(event => [
        `<small>${e(event.id)}</small>`, e(event.kind), e(event.audience), B(event.status), n(event.attempts), fd(event.createdAt), fd(event.processedAt),
        event.status === 'dead_letter' ? btn('Reintentar', `notificationOutbox|POST|/retry/${e(event.id)}`, { danger: 1, confirm: 'Se reencolará este evento fallido y se reiniciará su contador de intentos. ¿Continuar?', ok: 'Evento reencolado' }) : '—'
      ]))}
      <div class="pager"><button type="button" class="btn btn-outline" data-outbox-page="-1" ${S.outboxOffset <= 0 ? 'disabled' : ''}>Anterior</button><span>Eventos ${outbox.events.length ? S.outboxOffset + 1 : 0}–${S.outboxOffset + outbox.events.length} · 50 por página</span><button type="button" class="btn btn-outline" data-outbox-page="1" ${outbox.events.length < 50 ? 'disabled' : ''}>Siguiente</button></div>
    </section>` :
    `<section class="panel"><div class="ph"><h3>Cola de notificaciones de soporte</h3><button class="btn btn-outline" type="button" data-outbox-refresh>Reintentar consulta</button></div><p class="muted">No se pudo consultar la cola: ${e(outboxResult.error?.message || 'servicio no disponible')}. Esta función requiere PostgreSQL; no se simulan datos en SQLite.</p></section>`;
  el.innerHTML = head('Soporte', 'Tickets reales recibidos desde la API.', CSV) +
    `<section class="panel">${table(['Ticket', 'Usuario', 'Asunto', 'Prioridad', 'Estado', 'Fecha', 'Acciones'], d.items.map(t => [
      e(t.id.slice(0, 8)), e(t.user), e(t.subject), B(t.priority), B(t.status), fd(t.date),
      `<button class="btn btn-ghost sm" data-ticket="${e(t.id)}">Ver conversación</button>`
    ]))}<p class="muted">${n(d.total)} tickets registrados.</p></section>` + outboxPanel;
};
V.auditoria = async el => {
  const scope = S.auditScope || '';
  const query = S.q2.audit || '';
  const pageNumber = S.pg.audit || 1;
  const d = await api('audit', { query: { page: pageNumber, limit: 10, q: query, scope } });
  const pages = Math.max(1, Math.ceil(d.total / 10));
  const filters = [['', 'Todas'], ['support', 'Soporte']];
  el.innerHTML = head('Auditoría', 'Acciones administrativas registradas. El filtro de soporte incluye respuestas, cambios de estado y reintentos de notificaciones.', CSV) +
    `<div class="filters">${filters.map(([value, label]) => `<button class="pill-btn ${scope === value ? 'on' : ''}" type="button" data-audit-scope="${value}">${label}</button>`).join('')}</div>` +
    `<div class="toolbar"><input id="lq" type="search" placeholder="Buscar en la auditoría…" value="${e(query)}" aria-label="Buscar en la auditoría"></div>` +
    `<section class="panel">${table(['Fecha', 'Administrador', 'Acción', 'Objetivo', 'Resultado', 'IP'], d.items.map(a => [fd(a.date), e(a.admin), e(a.action), e(a.target), e(a.result), e(a.ip)]))}<div class="pager"><button class="btn btn-outline" data-pg="-1" ${pageNumber <= 1 ? 'disabled' : ''}>Anterior</button><span>Página ${pageNumber} de ${pages} · ${n(d.total)} registros</span><button class="btn btn-outline" data-pg="1" ${pageNumber >= pages ? 'disabled' : ''}>Siguiente</button></div></section>`;
  $('#lq').onkeydown = ev => { if (ev.key === 'Enter') { S.q2.audit = ev.target.value; S.pg.audit = 1; show(); } };
  $('[data-audit-scope]').forEach(button => button.onclick = () => { S.auditScope = button.dataset.auditScope; S.pg.audit = 1; show(); });
  $('[data-pg]').forEach(button => button.onclick = () => { S.pg.audit = pageNumber + Number(button.dataset.pg); show(); });
};
V.seguridad = async el => {
  const s = await api('security');
  const checks = (s.readiness?.checks || []).filter(x => ['postgresql', 'cors', 'trusted_proxy', 'authorized_model', 'email_delivery', 'object_storage', 'gpu_execution_gate'].includes(x.id));
  const blocks = Array.isArray(s.ipBlocks) ? s.ipBlocks : [];
  el.innerHTML = head('Seguridad', 'Controles de producción, accesos rechazados y bloqueos IP administrados por la API.') +
    (checks.length ? `<section class="panel"><h3>Controles de seguridad e infraestructura</h3>${table(['Control', 'Resultado', 'Bloqueante', 'Detalle'], checks.map(x => [e(x.id), B(x.status), x.blocking ? 'Sí' : 'No', e(x.detail)]))}</section>` : `<section class="panel"><h3>Diagnóstico no disponible</h3><p>No se pudo obtener el informe de preparación del backend.</p></section>`) +
    `<section class="panel"><h3>Intentos de acceso rechazados</h3><p class="muted">${n(s.total)} eventos recientes registrados en la base de datos</p>${table(['Fecha', 'Correo', 'Dirección IP', 'Resultado'], s.items.map(x => [fd(x.date), e(x.email), e(x.ip), B(x.result)]))}</section>
    <section class="panel"><h3>Bloqueos manuales de IP</h3>
      <form class="form aform" data-api="security|POST|/ip-blocks" data-confirm="La IP quedará bloqueada para nuevos inicios de sesión. ¿Continuar?" data-ok="IP bloqueada" data-reset data-reload>
        <div class="grid two"><label>Dirección IP<input name="ip" required maxlength="64" placeholder="203.0.113.10"></label>
        <label>Motivo<input name="reason" required minlength="3" maxlength="500" placeholder="Actividad sospechosa"></label></div>
        <div class="row-actions"><button class="btn btn-primary">Bloquear IP</button></div>
      </form>
      ${blocks.length ? table(['IP','Motivo','Creado por','Fecha','Acción'], blocks.map(x => [e(x.ip), e(x.reason), e(x.createdBy), fd(x.createdAt), btn('Desbloquear', `security|DELETE|/ip-blocks/${e(x.id)}`, { danger: 1, confirm: '¿Eliminar este bloqueo de IP?', ok: 'IP desbloqueada' })])) : '<p class="muted">No hay IPs bloqueadas.</p>'}
    </section>`;
};
V.ajustes = async el => {
  const [h, r, s] = await Promise.all([api('health'), api('roles'), api('settings')]), sys = h.system || {}, settings = s.settings || {};
  el.innerHTML = head('Ajustes', 'Información de configuración y controles administrativos persistentes.') +
    `<section class="panel"><h3>Configuración del servicio</h3>${table(['Parámetro', 'Valor'], [['Entorno', e(sys.env || '—')], ['Base de datos', e(sys.dbMode || '—')], ['Versión API', e(sys.version || '—')], ['Tiempo activo', sys.uptimeSec == null ? '—' : n(sys.uptimeSec) + ' segundos']])}</section>
    <section class="panel"><h3>Administradores registrados</h3>${table(['Correo', 'Rol', 'Estado', 'Fecha de registro'], r.items.map(x => [e(x.email), B(x.role), B(x.status), fd(x.created)]))}<p class="muted">${n(r.total)} administradores encontrados. Los cambios de privilegios requieren un modelo de superadministrador separado; por seguridad, aquí solo se consulta el directorio.</p></section>
    <section class="panel"><h3>Modo mantenimiento</h3>
      <p class="muted">Este ajuste se persiste en la base de datos, queda auditado y se aplica a las rutas de negocio de la API. Salud, autenticación y administración permanecen accesibles para recuperación.</p>
      <form class="form aform" data-api="settings|PATCH" data-confirm="Se cambiará el modo de mantenimiento de la API. ¿Continuar?" data-ok="Ajustes guardados" data-reload>
        <label class="check"><input name="maintenanceEnabled" type="checkbox" ${settings.maintenanceEnabled === true ? 'checked' : ''}> Activar modo mantenimiento</label>
        <label>Mensaje de mantenimiento<textarea name="maintenanceMessage" required minlength="1" maxlength="500" rows="3">${e(settings.maintenanceMessage || 'El servicio está temporalmente en mantenimiento. Inténtalo de nuevo más tarde.')}</textarea></label>
        <button class="btn btn-primary">Guardar ajustes</button>
      </form>
    </section>`;
};

/* ---------- router y shell ---------- */
const cur = () => (location.hash.replace('#/', '') || 'resumen');
let ver = 0;
async function show() {
  const id = V[cur()] ? cur() : 'resumen', my = ++ver;
  $$('[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === id));
  document.title = ({ inicio: 'Inicio' }[id] || NAV.flatMap(g => g[1]).find(i => i[0] === id)[1]) + ' · AXYRON ATOMIC';
  const el = document.createElement('main'); el.id = 'view'; el.tabIndex = -1; el.innerHTML = '<div class="skel"><i></i><i></i><i></i></div>'; main.replaceWith(el); main = el;
  try { await V[id](el); } catch (x) { if (my === ver) el.innerHTML = stateBox(x); }
  closeNav(); window.scrollTo(0, 0);
}
$('#nav').innerHTML = NAV.map(g => `<p class="grp">${g[0]}</p>${g[1].map(i => `<a href="#/${i[0]}" data-nav="${i[0]}">${ic(i[2])}<span>${i[1]}</span></a>`).join('')}`).join('');
$('#bnav').innerHTML = BOTTOM.map(b => { const i = NAV.flatMap(g => g[1]).find(x => x[0] === b); return `<a href="#/${b}" data-nav="${b}">${ic(i[2])}<span>${i[1].replace('AXYRON ', '')}</span></a>`; }).join('');
$('#uname').textContent = '…'; api('me').then(m => { $('#uname').textContent = m.name; $('#uav').innerHTML = av(m.name); $('#sideName').textContent = m.name; $('#sideAvatar').textContent = (m.name || 'AX').split(' ').map(w => w[0]).slice(0,2).join('').toUpperCase(); }).catch(() => { $('#uname').textContent = 'Cuenta'; $('#uav').innerHTML = av('?'); $('#sideName').textContent = 'Administrador'; });
api('notifications').then(data => { renderNotificationPopover(data); }).catch(() => {});
const closeNav = () => { document.body.classList.remove('navopen'); $$('.pop').forEach(p => p.hidden = true); };
$('#burger').onclick = () => document.body.classList.toggle('navopen');
$('#scrim').onclick = closeNav;
let adminNotificationRequest = false;
let adminNotificationPoll = null;
async function refreshAdminNotifications({ background = false } = {}) {
  const p = $('#notif');
  if (adminNotificationRequest) return;
  adminNotificationRequest = true;
  if (!background) p.innerHTML = '<p class="muted">Cargando notificaciones…</p>';
  try {
    const data = await api('notifications');
    const markup = renderNotificationPopover(data);
    if (!background || !p.hidden) p.innerHTML = markup;
  } catch (x) {
    if (!background || !p.hidden) {
      p.innerHTML = `<p class="muted">${e(errOf(x)[0])}</p><button type="button" class="btn btn-outline" data-notification-refresh>Reintentar</button>`;
    }
  } finally {
    adminNotificationRequest = false;
  }
}
const pollAdminNotifications = () => {
  if (document.visibilityState === 'visible') refreshAdminNotifications({ background: true });
};
adminNotificationPoll = window.setInterval(pollAdminNotifications, 30000);
document.addEventListener('visibilitychange', pollAdminNotifications);
window.addEventListener('beforeunload', () => {
  if (adminNotificationPoll !== null) window.clearInterval(adminNotificationPoll);
  document.removeEventListener('visibilitychange', pollAdminNotifications);
}, { once: true });
$('#bell').onclick = async ev => {
  ev.stopPropagation();
  const p = $('#notif');
  p.hidden = !p.hidden;
  $('#umenu').hidden = true;
  if (!p.hidden) await refreshAdminNotifications();
};
$('#ubtn').onclick = ev => { ev.stopPropagation(); const p = $('#umenu'); p.hidden = !p.hidden; $('#notif').hidden = true; };
document.addEventListener('click', ev => { if (!ev.target.closest('.pop,#bell,#ubtn')) $$('.pop').forEach(p => p.hidden = true); });
$('#gs').addEventListener('keydown', ev => { if (ev.key === 'Enter') { S.q2.users = ev.target.value; S.pg.users = 1; if (cur() === 'usuarios') show(); else location.hash = '#/usuarios'; } });

/* Ciclo de vida de workers AEE: operaciones sensibles requieren dos aprobaciones. */
let aeePendingWorkerAction = null;
async function beginAeeWorkerAction(action, workerId, expected, next) {
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(workerId)) return toast('Identificador de trabajador no válido.', 'err');
  const labels = { enabled: 'habilitar', suspended: 'suspender', retired: 'retirar' };
  const label = labels[next] || next;
  if (!confirm('Se solicitará autorización gobernada para ' + label + ' el trabajador ' + workerId + '. La operación requiere dos aprobaciones independientes. ¿Continuar?')) return;
  const payload = { workerId, expected, next };
  const button = document.querySelector('[data-aee-worker-action="' + action + '"][data-aee-worker-id="' + CSS.escape(workerId) + '"]');
  if (button) button.disabled = true;
  try {
    const me = await api('me');
    const resource = { type: 'aee_worker', id: workerId };
    await api('aeeGovernance', { method: 'POST', path: '/grants', body: {
      actorId: me.id,
      permission: 'aee:atomic_core:sensitive',
      resource,
      maxUses: 1,
      expiresInMs: 900000,
      reason: 'Permiso temporal de un solo uso para ' + action + ' el worker ' + workerId,
      nonce: aeeNonce(),
      idempotencyKey: aeeNonce()
    }});
    const authorizationNonce = aeeNonce();
    const authorizationIdempotencyKey = aeeNonce();
    const result = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core',
      action,
      resource,
      payload,
      nonce: authorizationNonce,
      idempotencyKey: authorizationIdempotencyKey
    }});
    const authorization = result.authorization || {};
    if (!authorization.requestId) throw new Error('La API no devolvió el identificador de autorización.');
    aeePendingWorkerAction = { action, workerId, expected, next, payload, authorizeNonce: authorizationNonce, authorizationIdempotencyKey, consumeNonce: aeeNonce(), authorization };
    const panel = document.createElement('section');
    panel.className = 'panel';
    panel.dataset.aeeWorkerActionPanel = '1';
    panel.innerHTML = '<h3>Autorización de worker</h3><p class="muted"></p><p class="muted"></p><p class="muted">Esta operación sensible exige dos administradores aprobadores distintos del solicitante.</p><div class="row-actions"><button type="button" class="btn btn-primary" data-aee-worker-recheck>Comprobar aprobaciones y continuar</button><button type="button" class="btn btn-ghost" data-aee-worker-close>Cerrar</button></div>';
    panel.querySelectorAll('p')[0].textContent = 'Solicitud: ' + authorization.requestId + ' · Acción: ' + action;
    panel.querySelectorAll('p')[1].textContent = 'Aprobaciones: ' + n(authorization.approvalsReceived) + ' / ' + n(authorization.approvalsRequired) + ' · ' + String(authorization.reason || '');
    main.prepend(panel);
    toast('Solicitud sensible creada. Deben registrarse dos aprobaciones independientes.', 'ok');
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { if (button) button.disabled = false; }
}
async function recheckAeeWorkerAction(button) {
  const pending = aeePendingWorkerAction;
  if (!pending) return toast('No hay una operación de worker pendiente en esta sesión.', 'err');
  button.disabled = true;
  try {
    const result = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core',
      action: pending.action,
      resource: { type: 'aee_worker', id: pending.workerId },
      payload: pending.payload,
      nonce: pending.authorizeNonce,
      idempotencyKey: pending.authorizationIdempotencyKey
    }});
    const authorization = result.authorization || {};
    pending.authorization = authorization;
    if (authorization.executionPermitted !== true) {
      const panel = button.closest('[data-aee-worker-action-panel]');
      const lines = panel ? panel.querySelectorAll('p') : [];
      if (lines[0]) lines[0].textContent = 'Solicitud: ' + (authorization.requestId || '—') + ' · Acción: ' + pending.action;
      if (lines[1]) lines[1].textContent = 'Aprobaciones: ' + n(authorization.approvalsReceived) + ' / ' + n(authorization.approvalsRequired) + ' · ' + String(authorization.reason || '');
      toast('Todavía faltan aprobaciones para ejecutar la operación sensible.', 'err');
      return;
    }
    const resultAction = await api('aeeOrchestration', { method: 'POST', path: '/workers/' + encodeURIComponent(pending.workerId) + '/transition', body: {
      expected: pending.expected,
      next: pending.next,
      authorizationRequestId: authorization.requestId,
      authorizationNonce: pending.consumeNonce
    }});
    aeePendingWorkerAction = null;
    const report = document.createElement('section');
    report.className = 'panel';
    report.innerHTML = '<h3>Resultado de transición del worker</h3><pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:480px;overflow:auto"></pre>';
    report.querySelector('pre').textContent = JSON.stringify(resultAction, null, 2);
    main.prepend(report);
    toast('Transición del worker completada por el backend.', 'ok');
    show();
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { button.disabled = false; }
}
/* Ejecución autónoma AEE: una pasada gobernada sobre objetivos elegibles. */
let aeePendingCycles = null;
async function requestAeeCycles(form) {
  const button = form.querySelector('button[type="submit"],button:not([type])');
  if (button) button.disabled = true;
  try {
    const values = new FormData(form);
    const maxObjectives = Number(values.get('maxObjectives'));
    const maxCyclesPerObjective = Number(values.get('maxCyclesPerObjective'));
    const rawIds = String(values.get('objectiveIds') || '').trim();
    if (!Number.isInteger(maxObjectives) || maxObjectives < 1 || maxObjectives > 200) throw new Error('El máximo de objetivos debe estar entre 1 y 200.');
    if (!Number.isInteger(maxCyclesPerObjective) || maxCyclesPerObjective < 1 || maxCyclesPerObjective > 100) throw new Error('El máximo de ciclos por objetivo debe estar entre 1 y 100.');
    const objectiveIds = rawIds ? rawIds.split(',').map(x => x.trim()).filter(Boolean) : undefined;
    if (objectiveIds && (objectiveIds.length > 200 || objectiveIds.some(id => !/^[A-Za-z0-9._:-]{8,128}$/.test(id)))) throw new Error('Los IDs de objetivos no son válidos.');
    const payload = { maxObjectives, maxCyclesPerObjective, objectiveCount: objectiveIds?.length ?? null };
    const me = await api('me');
    const resource = { type: 'aee_orchestration', id: 'core' };
    await api('aeeGovernance', { method: 'POST', path: '/grants', body: {
      actorId: me.id,
      permission: 'aee:atomic_core:local_write',
      resource,
      maxUses: 1,
      expiresInMs: 900000,
      reason: 'Permiso temporal de un solo uso para ejecutar ciclos autónomos AEE.',
      nonce: aeeNonce(),
      idempotencyKey: aeeNonce()
    }});
    const authorizationNonce = aeeNonce();
    const authorizationIdempotencyKey = aeeNonce();
    const result = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core',
      action: 'autonomous_cycles_run',
      resource,
      payload,
      nonce: authorizationNonce,
      idempotencyKey: authorizationIdempotencyKey
    }});
    const authorization = result.authorization || {};
    if (!authorization.requestId) throw new Error('La API no devolvió el identificador de autorización.');
    aeePendingCycles = { maxObjectives, maxCyclesPerObjective, objectiveIds, payload, authorizationNonce, authorizationIdempotencyKey, consumeNonce: aeeNonce(), authorization };
    const panel = document.createElement('section');
    panel.className = 'panel';
    panel.dataset.aeeCyclesPanel = '1';
    panel.innerHTML = '<h3>Autorización de ciclos AEE</h3><p class="muted"></p><p class="muted"></p><p class="muted">Un administrador distinto del solicitante debe aprobar esta operación. No se ejecutará ningún ciclo hasta que la API confirme la autorización.</p><div class="row-actions"><button type="button" class="btn btn-primary" data-aee-cycles-recheck>Comprobar aprobación y ejecutar</button><button type="button" class="btn btn-ghost" data-aee-cycles-close>Cerrar</button></div>';
    panel.querySelectorAll('p')[0].textContent = 'Solicitud: ' + authorization.requestId + ' · Estado: ' + String(authorization.status || authorization.decision || 'pendiente');
    panel.querySelectorAll('p')[1].textContent = 'Aprobaciones: ' + n(authorization.approvalsReceived) + ' / ' + n(authorization.approvalsRequired) + ' · ' + String(authorization.reason || '');
    main.prepend(panel);
    toast('Solicitud de ciclos creada. Falta la aprobación independiente.', 'ok');
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { if (button) button.disabled = false; }
}
async function recheckAeeCycles(button) {
  const pending = aeePendingCycles;
  if (!pending) return toast('No hay una ejecución de ciclos pendiente en esta sesión.', 'err');
  button.disabled = true;
  try {
    const result = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core',
      action: 'autonomous_cycles_run',
      resource: { type: 'aee_orchestration', id: 'core' },
      payload: pending.payload,
      nonce: pending.authorizationNonce,
      idempotencyKey: pending.authorizationIdempotencyKey
    }});
    const authorization = result.authorization || {};
    pending.authorization = authorization;
    if (authorization.executionPermitted !== true) {
      const panel = button.closest('[data-aee-cycles-panel]');
      const lines = panel ? panel.querySelectorAll('p') : [];
      if (lines[0]) lines[0].textContent = 'Solicitud: ' + (authorization.requestId || '—') + ' · Estado: ' + String(authorization.status || authorization.decision || 'pendiente');
      if (lines[1]) lines[1].textContent = 'Aprobaciones: ' + n(authorization.approvalsReceived) + ' / ' + n(authorization.approvalsRequired) + ' · ' + String(authorization.reason || '');
      toast('La autorización todavía no permite ejecutar los ciclos.', 'err');
      return;
    }
    const body = {
      maxObjectives: pending.maxObjectives,
      maxCyclesPerObjective: pending.maxCyclesPerObjective,
      ...(pending.objectiveIds ? { objectiveIds: pending.objectiveIds } : {}),
      authorizationRequestId: authorization.requestId,
      authorizationNonce: pending.consumeNonce
    };
    const resultAction = await api('aeeOrchestration', { method: 'POST', path: '/cycles/run', body });
    aeePendingCycles = null;
    const report = document.createElement('section');
    report.className = 'panel';
    report.innerHTML = '<h3>Resultado de ciclos AEE</h3><pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:520px;overflow:auto"></pre>';
    report.querySelector('pre').textContent = JSON.stringify(resultAction, null, 2);
    main.prepend(report);
    toast('Ciclos AEE ejecutados por el backend.', 'ok');
    show();
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { button.disabled = false; }
}


async function requestAeeWorkerTaskCompletion(form) {
  const button = form.querySelector('button[type="submit"],button:not([type])');
  if (button) button.disabled = true;
  try {
    const values = new FormData(form);
    const taskId = String(values.get('taskId') || '').trim();
    const workerId = String(values.get('workerId') || '').trim();
    const assignedAt = new Date(String(values.get('assignedAt') || '')).toISOString();
    const leaseExpiresAt = new Date(String(values.get('leaseExpiresAt') || '')).toISOString();
    const fencingToken = Number(values.get('fencingToken'));
    const eventId = String(values.get('eventId') || '').trim();
    const team = String(values.get('team') || '').trim();
    const topic = String(values.get('topic') || '').trim();
    let result = {}, eventPayload = {};
    try { result = JSON.parse(String(values.get('result') || '{}')); } catch { throw new Error('El resultado debe ser JSON válido.'); }
    try { eventPayload = JSON.parse(String(values.get('eventPayload') || '{}')); } catch { throw new Error('El payload del evento debe ser JSON válido.'); }
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(taskId) || !workerId || !eventId || !team || !topic || !Number.isSafeInteger(fencingToken) || fencingToken < 1) {
      throw new Error('Tarea, trabajador, evento, equipo, tópico y fencing token son obligatorios.');
    }
    const assignment = { taskId, workerId, assignedAt, leaseExpiresAt, fencingToken };
    const event = { id: eventId, team, topic, payload: eventPayload };
    const payload = { taskId, workerId, fencingToken, leaseExpiresAt, result, event, now: null };
    const me = await api('me');
    const resource = { type: 'aee_worker', id: taskId };
    await api('aeeGovernance', { method: 'POST', path: '/grants', body: {
      actorId: me.id,
      permission: 'aee:atomic_core:sensitive',
      resource,
      maxUses: 1,
      expiresInMs: 900000,
      reason: 'Permiso temporal de un solo uso para completar una tarea AEE con autorización humana.',
      nonce: aeeNonce(),
      idempotencyKey: aeeNonce()
    }});
    const authorizationNonce = aeeNonce();
    const authorizationIdempotencyKey = aeeNonce();
    const resultAuth = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core', action: 'worker_task_complete', resource, payload,
      nonce: authorizationNonce, idempotencyKey: authorizationIdempotencyKey
    }});
    const authorization = resultAuth.authorization || {};
    if (!authorization.requestId) throw new Error('La API no devolvió el identificador de autorización.');
    const panel = document.createElement('section');
    panel.className = 'panel';
    panel.dataset.aeeTaskCompletePanel = '1';
    panel.innerHTML = '<h3>Autorización para completar tarea AEE</h3><p class="muted"></p><p class="muted"></p><p class="muted">Operación sensible: requiere dos aprobaciones humanas independientes antes de consumir la autorización.</p><div class="row-actions"><button type="button" class="btn btn-primary" data-aee-task-complete-recheck>Comprobar aprobación y completar</button><button type="button" class="btn btn-ghost" data-aee-task-complete-close>Cerrar</button></div>';
    panel.querySelectorAll('p')[0].textContent = 'Solicitud: ' + authorization.requestId + ' · Estado: ' + String(authorization.status || authorization.decision || 'pendiente');
    panel.querySelectorAll('p')[1].textContent = 'Aprobaciones: ' + n(authorization.approvalsReceived) + ' / ' + n(authorization.approvalsRequired) + ' · Motivo: ' + String(authorization.reason || '—');
    panel._aeeTaskComplete = { taskId, assignment, result, event, payload, authorizationNonce, authorizationIdempotencyKey, consumeNonce: aeeNonce() };
    main.prepend(panel);
    toast('Solicitud de completado creada. Falta la aprobación independiente.', 'ok');
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { if (button) button.disabled = false; }
}

async function recheckAeeWorkerTaskCompletion(button) {
  const panel = button.closest('[data-aee-task-complete-panel]');
  const pending = panel?._aeeTaskComplete;
  if (!pending) return toast('No hay una solicitud de completado válida en esta sesión.', 'err');
  button.disabled = true;
  try {
    const result = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core', action: 'worker_task_complete',
      resource: { type: 'aee_worker', id: pending.taskId },
      payload: pending.payload,
      nonce: pending.authorizationNonce,
      idempotencyKey: pending.authorizationIdempotencyKey
    }});
    const authorization = result.authorization || {};
    const lines = panel.querySelectorAll('p');
    if (authorization.executionPermitted !== true) {
      if (lines[0]) lines[0].textContent = 'Solicitud: ' + (authorization.requestId || '—') + ' · Estado: ' + String(authorization.status || authorization.decision || 'pendiente');
      if (lines[1]) lines[1].textContent = 'Aprobaciones: ' + n(authorization.approvalsReceived) + ' / ' + n(authorization.approvalsRequired) + ' · Motivo: ' + String(authorization.reason || '—');
      toast('La autorización todavía no permite completar la tarea.', 'err');
      return;
    }
    const completed = await api('aeeContracts', {
      method: 'POST',
      path: '/workers/tasks/' + encodeURIComponent(pending.taskId) + '/complete',
      body: {
        assignment: pending.assignment,
        result: pending.result,
        event: pending.event,
        authorizationRequestId: authorization.requestId,
        authorizationNonce: pending.consumeNonce
      }
    });
    panel.remove();
    const report = document.createElement('section');
    report.className = 'panel';
    report.innerHTML = '<h3>Tarea AEE completada</h3><pre style="white-space:pre-wrap;overflow-wrap:anywhere"></pre>';
    report.querySelector('pre').textContent = JSON.stringify(completed, null, 2);
    main.prepend(report);
    toast('La tarea fue completada por el backend.', 'ok');
    show();
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { button.disabled = false; }
}

async function requestAeeWorkerTask(form) {
  const button = form.querySelector('button[type="submit"],button:not([type])');
  if (button) button.disabled = true;
  try {
    const values = new FormData(form);
    const taskId = String(values.get('id') || '').trim();
    const type = String(values.get('type') || '').trim();
    const capabilities = String(values.get('requiredCapabilities') || '').split(',').map(x => x.trim()).filter(Boolean);
    const payloadRaw = String(values.get('payload') || '{}').trim();
    let payload;
    try { payload = JSON.parse(payloadRaw); } catch { throw new Error('El payload debe ser JSON válido.'); }
    const createdAt = new Date(String(values.get('createdAt') || '')).toISOString();
    const deadlineAt = new Date(String(values.get('deadlineAt') || '')).toISOString();
    if (!taskId || !type || !capabilities.length) throw new Error('ID, tipo y al menos una capacidad son obligatorios.');
    const me = await api('me');
    const resource = { type: 'aee_worker', id: taskId };
    await api('aeeGovernance', { method: 'POST', path: '/grants', body: {
      actorId: me.id,
      permission: 'aee:atomic_core:sensitive',
      resource,
      maxUses: 1,
      expiresInMs: 900000,
      reason: 'Permiso temporal de un solo uso para encolar la tarea AEE ' + taskId,
      nonce: aeeNonce(),
      idempotencyKey: aeeNonce()
    }});
    const authorizationNonce = aeeNonce();
    const authorizationIdempotencyKey = aeeNonce();
    const result = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core',
      action: 'worker_task_enqueue',
      resource,
      payload: { task: { id: taskId, type, requiredCapabilities: capabilities, risk: String(values.get('risk') || 'read_only'), payload, createdAt, deadlineAt }, maxAttempts: Number(values.get('maxAttempts') || 3) },
      nonce: authorizationNonce,
      idempotencyKey: authorizationIdempotencyKey
    }});
    const a = result.authorization || {};
    if (!a.requestId) throw new Error('La API no devolvió el identificador de autorización.');
    const panel = document.createElement('section');
    panel.className = 'panel';
    panel.dataset.aeeTaskAuthPanel = '1';
    panel.innerHTML = '<h3>Autorización para encolar tarea AEE</h3><p class="muted"></p><p class="muted"></p><p class="muted">Esta operación es sensible y requiere dos aprobaciones humanas independientes.</p><div class="row-actions"><button type="button" class="btn btn-primary" data-aee-task-recheck>Comprobar aprobación y encolar</button><button type="button" class="btn btn-ghost" data-aee-task-close>Cerrar</button></div>';
    panel.querySelectorAll('p')[0].textContent = 'Solicitud: ' + a.requestId + ' · Estado: ' + String(a.status || a.decision || 'pendiente');
    panel.querySelectorAll('p')[1].textContent = 'Aprobaciones: ' + n(a.approvalsReceived) + ' / ' + n(a.approvalsRequired) + ' · ' + String(a.reason || '');
    panel.dataset.requestId = a.requestId;
    panel.dataset.authNonce = authorizationNonce;
    panel.dataset.authIdempotency = authorizationIdempotencyKey;
    panel.dataset.payload = JSON.stringify({ task: { id: taskId, type, requiredCapabilities: capabilities, risk: String(values.get('risk') || 'read_only'), payload, createdAt, deadlineAt }, maxAttempts: Number(values.get('maxAttempts') || 3) });
    main.prepend(panel);
    toast('Solicitud de encolado creada. Falta la aprobación independiente.', 'ok');
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { if (button) button.disabled = false; }
}
async function recheckAeeWorkerTask(button) {
  const panel = button.closest('[data-aee-task-auth-panel]');
  if (!panel) return;
  button.disabled = true;
  try {
    const payload = JSON.parse(panel.dataset.payload);
    const result = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core',
      action: 'worker_task_enqueue',
      resource: { type: 'aee_worker', id: payload.task.id },
      payload,
      nonce: panel.dataset.authNonce,
      idempotencyKey: panel.dataset.authIdempotency
    }});
    const a = result.authorization || {};
    panel.querySelectorAll('p')[0].textContent = 'Solicitud: ' + (a.requestId || panel.dataset.requestId) + ' · Estado: ' + String(a.status || a.decision || 'pendiente');
    panel.querySelectorAll('p')[1].textContent = 'Aprobaciones: ' + n(a.approvalsReceived) + ' / ' + n(a.approvalsRequired) + ' · ' + String(a.reason || '');
    if (a.executionPermitted !== true) {
      toast('La autorización todavía no permite encolar la tarea.', 'err');
      return;
    }
    const task = await api('aeeContracts', { method: 'POST', path: '/workers/tasks', body: {
      ...payload,
      authorizationRequestId: a.requestId,
      authorizationNonce: aeeNonce()
    }});
    panel.remove();
    const report = document.createElement('section');
    report.className = 'panel';
    report.innerHTML = '<h3>Tarea AEE encolada</h3><pre style="white-space:pre-wrap;overflow-wrap:anywhere"></pre>';
    report.querySelector('pre').textContent = JSON.stringify(task.task || task, null, 2);
    main.prepend(report);
    toast('Tarea encolada en el backend.', 'ok');
    show();
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { button.disabled = false; }
}

async function requestAeeSupervision(button) {
  button.disabled = true;
  try {
    const me = await api('me');
    const resource = { type: 'aee_orchestration', id: 'supervisor' };
    const nonce = aeeNonce();
    const idempotencyKey = aeeNonce();
    await api('aeeGovernance', { method: 'POST', path: '/grants', body: {
      actorId: me.id,
      permission: 'aee:atomic_core:local_write',
      resource,
      maxUses: 1,
      expiresInMs: 900000,
      reason: 'Permiso temporal de un solo uso para supervisar la orquestación AEE.',
      nonce: aeeNonce(),
      idempotencyKey: aeeNonce()
    }});
    const authorization = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core',
      action: 'objective_supervise',
      resource,
      payload: {},
      nonce,
      idempotencyKey
    }});
    const a = authorization.authorization || {};
    if (!a.requestId) throw new Error('La API no devolvió el identificador de autorización.');
    const panel = document.createElement('section');
    panel.className = 'panel';
    panel.dataset.aeeSupervisionPanel = '1';
    panel.innerHTML = '<h3>Autorización de supervisión AEE</h3><p class="muted"></p><p class="muted"></p><p class="muted">Un administrador distinto del solicitante debe aprobar esta operación.</p><div class="row-actions"><button type="button" class="btn btn-primary" data-aee-supervision-recheck>Comprobar aprobación y supervisar</button><button type="button" class="btn btn-ghost" data-aee-supervision-close>Cerrar</button></div>';
    panel.querySelectorAll('p')[0].textContent = 'Solicitud: ' + a.requestId + ' · Estado: ' + String(a.status || a.decision || 'pendiente');
    panel.querySelectorAll('p')[1].textContent = 'Aprobaciones: ' + n(a.approvalsReceived) + ' / ' + n(a.approvalsRequired) + ' · ' + String(a.reason || '');
    panel.dataset.requestId = a.requestId;
    panel.dataset.authNonce = nonce;
    panel.dataset.authIdempotency = idempotencyKey;
    main.prepend(panel);
    toast('Solicitud de supervisión creada. Falta la aprobación independiente.', 'ok');
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { button.disabled = false; }
}
async function recheckAeeSupervision(button) {
  const panel = button.closest('[data-aee-supervision-panel]');
  if (!panel) return;
  button.disabled = true;
  try {
    const authorization = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core',
      action: 'objective_supervise',
      resource: { type: 'aee_orchestration', id: 'supervisor' },
      payload: {},
      nonce: panel.dataset.authNonce,
      idempotencyKey: panel.dataset.authIdempotency
    }});
    const a = authorization.authorization || {};
    panel.querySelectorAll('p')[0].textContent = 'Solicitud: ' + (a.requestId || panel.dataset.requestId || '—') + ' · Estado: ' + String(a.status || a.decision || 'pendiente');
    panel.querySelectorAll('p')[1].textContent = 'Aprobaciones: ' + n(a.approvalsReceived) + ' / ' + n(a.approvalsRequired) + ' · ' + String(a.reason || '');
    if (a.executionPermitted !== true) {
      toast('La autorización todavía no permite supervisar el AEE.', 'err');
      return;
    }
    const result = await api('aeeOrchestration', { method: 'POST', path: '/supervise', body: {
      authorizationRequestId: a.requestId,
      authorizationNonce: aeeNonce()
    }});
    panel.remove();
    const report = document.createElement('section');
    report.className = 'panel';
    report.innerHTML = '<h3>Resultado de supervisión AEE</h3><pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:520px;overflow:auto"></pre>';
    report.querySelector('pre').textContent = JSON.stringify(result, null, 2);
    main.prepend(report);
    toast('Supervisión AEE ejecutada por el backend.', 'ok');
    show();
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { button.disabled = false; }
}

/* Operaciones de objetivos AEE: todas pasan por autorización, aprobación y consumo backend. */
let aeePendingAction = null;
async function beginAeeObjectiveAction(action, objectiveId) {
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(objectiveId)) return toast('Identificador de objetivo no válido.', 'err');
  let payload;
  if (action === 'run') {
    const raw = prompt('Máximo de ciclos (1–1000):', '8');
    if (raw === null) return;
    const maxCycles = Number(raw);
    if (!Number.isInteger(maxCycles) || maxCycles < 1 || maxCycles > 1000) return toast('El máximo de ciclos debe estar entre 1 y 1000.', 'err');
    payload = { objectiveId, maxCycles };
  } else {
    const reason = prompt('Motivo obligatorio (mínimo 3 caracteres):');
    if (reason === null) return;
    if (reason.trim().length < 3 || reason.trim().length > 500) return toast('El motivo debe tener entre 3 y 500 caracteres.', 'err');
    payload = { objectiveId, reason: reason.trim() };
  }
  const button = document.querySelector('[data-aee-action="' + action + '"][data-aee-id="' + CSS.escape(objectiveId) + '"]');
  if (button) button.disabled = true;
  try {
    const me = await api('me');
    const resource = { type: 'aee_objective', id: objectiveId };
    await api('aeeGovernance', { method: 'POST', path: '/grants', body: {
      actorId: me.id,
      permission: 'aee:atomic_core:local_write',
      resource,
      maxUses: 1,
      expiresInMs: 900000,
      reason: 'Permiso temporal de un solo uso para ' + action + ' el objetivo ' + objectiveId,
      nonce: aeeNonce(),
      idempotencyKey: aeeNonce()
    }});
    const authorizationNonce = aeeNonce();
    const authorizationIdempotencyKey = aeeNonce();
    const result = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core',
      action: 'objective_' + action,
      resource,
      payload,
      nonce: authorizationNonce,
      idempotencyKey: authorizationIdempotencyKey
    }});
    const authorization = result.authorization || {};
    if (!authorization.requestId) throw new Error('La API no devolvió el identificador de autorización.');
    aeePendingAction = { action, objectiveId, payload, authorizeNonce: authorizationNonce, authorizationIdempotencyKey, consumeNonce: aeeNonce(), authorizationRequestId: authorization.requestId, authorization, actorId: me.id };
    const panel = document.createElement('section');
    panel.className = 'panel';
    panel.dataset.aeeActionPanel = '1';
    panel.innerHTML = '<h3>Autorización para ' + e(action) + '</h3><p class="muted"></p><p class="muted"></p><p class="muted">Requiere aprobación independiente. No se realizará la operación hasta que la API confirme el permiso.</p><div class="row-actions"><button type="button" class="btn btn-primary" data-aee-action-recheck>Comprobar aprobación y continuar</button><button type="button" class="btn btn-ghost" data-aee-action-close>Cerrar</button></div>';
    panel.querySelectorAll('p')[0].textContent = 'Solicitud: ' + authorization.requestId + ' · Estado: ' + String(authorization.status || authorization.decision || 'pendiente');
    panel.querySelectorAll('p')[1].textContent = 'Aprobaciones: ' + n(authorization.approvalsReceived) + ' / ' + n(authorization.approvalsRequired) + ' · ' + String(authorization.reason || '');
    main.prepend(panel);
    toast('Solicitud enviada a gobernanza. Falta la aprobación independiente.', 'ok');
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { if (button) button.disabled = false; }
}
async function recheckAeeObjectiveAction(button) {
  const pending = aeePendingAction;
  if (!pending) return toast('No hay una operación pendiente en esta sesión.', 'err');
  button.disabled = true;
  try {
    const result = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core',
      action: 'objective_' + pending.action,
      resource: { type: 'aee_objective', id: pending.objectiveId },
      payload: pending.payload,
      nonce: pending.authorizeNonce,
      idempotencyKey: pending.authorizationIdempotencyKey
    }});
    const authorization = result.authorization || {};
    pending.authorization = authorization;
    if (authorization.executionPermitted !== true) {
      const panel = button.closest('[data-aee-action-panel]');
      const lines = panel ? panel.querySelectorAll('p') : [];
      if (lines[0]) lines[0].textContent = 'Solicitud: ' + (authorization.requestId || '—') + ' · Estado: ' + String(authorization.status || authorization.decision || 'pendiente');
      if (lines[1]) lines[1].textContent = 'Aprobaciones: ' + n(authorization.approvalsReceived) + ' / ' + n(authorization.approvalsRequired) + ' · ' + String(authorization.reason || '');
      toast('La autorización todavía no permite ejecutar la operación.', 'err');
      return;
    }
    const path = '/objectives/' + encodeURIComponent(pending.objectiveId) + '/' + pending.action;
    const body = pending.action === 'run'
      ? { maxCycles: pending.payload.maxCycles, authorizationRequestId: authorization.requestId, authorizationNonce: pending.consumeNonce }
      : { reason: pending.payload.reason, authorizationRequestId: authorization.requestId, authorizationNonce: pending.consumeNonce };
    const resultAction = await api('aeeOrchestration', { method: 'POST', path, body });
    aeePendingAction = null;
    const report = document.createElement('section');
    report.className = 'panel';
    report.innerHTML = '<h3>Resultado de la operación AEE</h3><pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:480px;overflow:auto"></pre>';
    report.querySelector('pre').textContent = JSON.stringify(resultAction, null, 2);
    main.prepend(report);
    toast('Operación ' + pending.action + ' completada por el backend.', 'ok');
    show();
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { button.disabled = false; }
}
/* Flujo de autorización AEE: solicitud, aprobación independiente y consumo único. */
let aeePendingObjective = null;
const aeeNonce = () => 'aee-' + crypto.randomUUID();
function aeeAuthorizationPanel(authorization) {
  const panel = document.createElement('section');
  panel.className = 'panel';
  panel.dataset.aeeAuthorizationPanel = '1';
  const requestId = authorization.requestId || '—';
  const approvals = n(authorization.approvalsReceived) + ' / ' + n(authorization.approvalsRequired);
  panel.innerHTML = '<h3>Autorización de creación AEE</h3><p class="muted"></p><p class="muted"></p><p class="muted">Un administrador distinto del solicitante debe aprobar esta operación. Después, el solicitante podrá comprobar la aprobación y crear el objetivo.</p><div class="row-actions"><button type="button" class="btn btn-primary" data-aee-recheck>Comprobar aprobación y crear</button><button type="button" class="btn btn-ghost" data-aee-auth-close>Cerrar</button></div>';
  panel.querySelectorAll('p')[0].textContent = 'Solicitud: ' + requestId + ' · Estado: ' + String(authorization.status || authorization.decision || 'pendiente');
  panel.querySelectorAll('p')[1].textContent = 'Aprobaciones: ' + approvals + ' · Motivo: ' + String(authorization.reason || '—');
  main.prepend(panel);
}
async function requestAeeObjective(form) {
  const button = form.querySelector('button[type="submit"],button:not([type])');
  if (button) button.disabled = true;
  try {
    const values = new FormData(form);
    const idempotencyKey = aeeNonce();
    const payload = {
      title: String(values.get('title') || '').trim(),
      description: String(values.get('description') || '').trim(),
      kind: String(values.get('kind') || 'generic').trim() || 'generic',
      priority: Number(values.get('priority')),
      idempotencyKey
    };
    const maxCycles = Number(values.get('maxCycles'));
    const me = await api('me');
    const resource = { type: 'aee_objective', id: idempotencyKey };
    await api('aeeGovernance', { method: 'POST', path: '/grants', body: {
      actorId: me.id,
      permission: 'aee:atomic_core:local_write',
      resource,
      maxUses: 1,
      expiresInMs: 900000,
      reason: 'Permiso temporal de un solo uso para crear el objetivo AEE solicitado.',
      nonce: aeeNonce(),
      idempotencyKey: aeeNonce()
    }});
    const authorizationNonce = aeeNonce();
    const authorizationIdempotencyKey = aeeNonce();
    const result = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core', action: 'objective_submit', resource, payload,
      nonce: authorizationNonce, idempotencyKey: authorizationIdempotencyKey
    }});
    const authorization = result.authorization || {};
    if (!authorization.requestId) throw new Error('La API no devolvió el identificador de autorización.');
    aeePendingObjective = { payload, maxCycles, authorizationNonce, authorizationIdempotencyKey, authorization, actorId: me.id };
    aeeAuthorizationPanel(authorization);
    toast('Solicitud de autorización creada. Falta la aprobación independiente.', 'ok');
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { if (button) button.disabled = false; }
}
async function recheckAeeObjective(button) {
  if (!aeePendingObjective) return toast('Esta sesión no conserva la solicitud original. Vuelve a iniciar el flujo.', 'err');
  button.disabled = true;
  try {
    const pending = aeePendingObjective;
    const result = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core', action: 'objective_submit',
      resource: { type: 'aee_objective', id: pending.payload.idempotencyKey },
      payload: pending.payload, nonce: pending.authorizationNonce,
      idempotencyKey: pending.authorizationIdempotencyKey
    }});
    const authorization = result.authorization || {};
    aeePendingObjective.authorization = authorization;
    if (authorization.executionPermitted !== true) {
      const p = button.closest('[data-aee-authorization-panel]');
      const lines = p ? p.querySelectorAll('p') : [];
      if (lines[0]) lines[0].textContent = 'Solicitud: ' + (authorization.requestId || '—') + ' · Estado: ' + String(authorization.status || authorization.decision || 'pendiente');
      if (lines[1]) lines[1].textContent = 'Aprobaciones: ' + n(authorization.approvalsReceived) + ' / ' + n(authorization.approvalsRequired) + ' · Motivo: ' + String(authorization.reason || '—');
      toast('La autorización todavía no permite ejecutar la creación.', 'err');
      return;
    }
    const created = await api('aeeOrchestration', { method: 'POST', path: '/objectives', body: {
      ...pending.payload, maxCycles: pending.maxCycles,
      authorizationRequestId: authorization.requestId,
      authorizationNonce: aeeNonce()
    }});
    aeePendingObjective = null;
    const report = document.createElement('section');
    report.className = 'panel';
    report.innerHTML = '<h3>Objetivo AEE creado</h3><pre style="white-space:pre-wrap;overflow-wrap:anywhere"></pre>';
    report.querySelector('pre').textContent = JSON.stringify(created.snapshot || created, null, 2);
    main.prepend(report);
    toast('Objetivo creado tras autorización y aprobación.', 'ok');
    show();
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { button.disabled = false; }
}
async function approveAeeRequest(form) {
  const button = form.querySelector('button[type="submit"],button:not([type])');
  if (button) button.disabled = true;
  try {
    const values = new FormData(form);
    const result = await api('aeeGovernance', { method: 'POST', path: '/approve', body: {
      requestId: String(values.get('requestId') || '').trim(),
      decision: String(values.get('decision') || 'approve'),
      comment: String(values.get('comment') || '').trim() || undefined,
      nonce: aeeNonce()
    }});
    const authorization = result.authorization || {};
    toast('Respuesta registrada. Aprobaciones: ' + n(authorization.approvalsReceived) + ' / ' + n(authorization.approvalsRequired), 'ok');
    form.reset();
  } catch (error) {
    toast(errOf(error)[0] + (error.message ? ': ' + error.message : ''), 'err');
  } finally { if (button) button.disabled = false; }
}

// Gobernanza AEE de ciclos/evidencia: no ejecuta nada hasta obtener autorización y aprobaciones del backend.
async function aeeGovernedCoreRequest(action, payload, executePath, executeBody, label) {
  const me = await api('me');
  const resource = { type: 'aee_core', id: 'core' };
  await api('aeeGovernance', { method: 'POST', path: '/grants', body: {
    actorId: me.id, permission: 'aee:atomic_core:sensitive', resource,
    maxUses: 1, expiresInMs: 900000,
    reason: 'Permiso temporal de un solo uso para ' + label,
    nonce: aeeNonce(), idempotencyKey: aeeNonce()
  }});
  const authNonce = aeeNonce(), authIdempotencyKey = aeeNonce();
  const authResult = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
    engine: 'atomic_core', action, resource, payload,
    nonce: authNonce, idempotencyKey: authIdempotencyKey
  }});
  const authorization = authResult.authorization || {};
  if (!authorization.requestId) throw new Error('La API no devolvió el identificador de autorización.');
  const panel = document.createElement('section');
  panel.className = 'panel';
  panel.dataset.aeeCorePending = '1';
  panel.innerHTML = '<h3>Autorización AEE</h3><p class="muted"></p><p class="muted"></p><p class="muted">Operación sensible: requiere dos aprobaciones independientes.</p><div class="row-actions"><button class="btn btn-primary" data-aee-core-recheck>Comprobar aprobaciones y continuar</button><button class="btn btn-ghost" data-aee-core-close>Cerrar</button></div>';
  panel.querySelectorAll('p')[0].textContent = 'Solicitud: ' + authorization.requestId + ' · ' + String(authorization.status || authorization.decision || 'pendiente');
  panel.querySelectorAll('p')[1].textContent = 'Aprobaciones: ' + n(authorization.approvalsReceived) + ' / ' + n(authorization.approvalsRequired);
  panel._aeeCorePending = { action, payload, executePath, executeBody, authNonce, authIdempotencyKey, consumeNonce: aeeNonce() };
  main.prepend(panel);
}
async function recheckAeeCoreRequest(button) {
  const panel = button.closest('[data-aee-core-pending]'), p = panel?._aeeCorePending;
  if (!p) return;
  button.disabled = true;
  try {
    const r = await api('aeeGovernance', { method: 'POST', path: '/authorize', body: {
      engine: 'atomic_core', action: p.action, resource: { type: 'aee_core', id: 'core' },
      payload: p.payload, nonce: p.authNonce, idempotencyKey: p.authIdempotencyKey
    }});
    const a = r.authorization || {};
    panel.querySelectorAll('p')[0].textContent = 'Solicitud: ' + (a.requestId || '—') + ' · ' + String(a.status || a.decision || 'pendiente');
    panel.querySelectorAll('p')[1].textContent = 'Aprobaciones: ' + n(a.approvalsReceived) + ' / ' + n(a.approvalsRequired);
    if (a.executionPermitted !== true) return toast('Todavía faltan aprobaciones.', 'err');
    const body = { ...(p.executeBody || {}), authorizationRequestId: a.requestId, authorizationNonce: p.consumeNonce };
    const result = await api('aeeGovernance', { method: 'POST', path: p.executePath, body });
    panel.remove();
    const report = document.createElement('section'); report.className = 'panel';
    report.innerHTML = '<h3>Operación AEE completada</h3><pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:520px;overflow:auto"></pre>';
    report.querySelector('pre').textContent = JSON.stringify(result, null, 2);
    main.prepend(report); toast('Operación AEE ejecutada por el backend.', 'ok');
  } catch (x) { toast(errOf(x)[0] + (x.message ? ': ' + x.message : ''), 'err'); }
  finally { button.disabled = false; }
}

/* acciones genéricas por data-attributes */
async function run(el, form) {
  const [key, method, path] = el.dataset.api.split('|');
  if (el.dataset.confirm && !confirm(el.dataset.confirm)) return;
  let body = el.dataset.body ? JSON.parse(el.dataset.body) : undefined;
  if (form) { body = {}; new FormData(form).forEach((v, k) => body[k] = v); $$('input[type=checkbox]', form).forEach(c => body[c.name] = c.checked); $$('input[type=number]', form).forEach(c => body[c.name] = +c.value); }
  if (el.dataset.reason !== undefined) { const r = prompt('Motivo (quedará registrado en la auditoría):'); if (!r || !r.trim()) return toast('El motivo es obligatorio.', 'err'); body = { ...(body || {}), reason: r.trim() }; }
  if (el.dataset.ask) { const v = prompt(el.dataset.ask); if (v === null || !v.trim()) return; body = { ...(body || {}), [el.dataset.key]: v.trim() }; }
  if (el.dataset.ask2) { const v = prompt(el.dataset.ask2); if (v === null || !v.trim()) return; body = { ...(body || {}), [el.dataset.key2]: v.trim() }; }
  const b = el.tagName === 'FORM' ? $('button', el) : el; if (b) b.disabled = true;
  try {
    const r = await api(key, { method, path, body });
    if (r && (r.received !== undefined || r.workerRecovery !== undefined)) { const report = document.createElement('section'); report.className = 'panel'; report.innerHTML = '<h3>Resultado de la operación</h3><pre style="white-space:pre-wrap;overflow-wrap:anywhere"></pre>'; report.querySelector('pre').textContent = JSON.stringify(r, null, 2); main.prepend(report); }
    if (r && r.workerTokenOnce) {
      const tokenPanel = document.createElement('section');
      tokenPanel.className = 'panel danger-zone';
      tokenPanel.innerHTML = '<h3>Credencial del trabajador — visible una sola vez</h3><p>Copiala ahora y guárdala en un gestor seguro. No vuelvas a compartirla.</p><p data-worker-token-expiry></p><p data-worker-token-id></p><p>En Railway, servicio @axyron/inference-agent: reemplaza únicamente GPU_BRIDGE_WORKER_TOKEN. Mantén GPU_BRIDGE_WORKER_SESSION_ID sin cambios.</p><p class="muted">La rotación invalida el token anterior y revoca las autorizaciones de trabajos existentes; vuelve a autorizar los trabajos que deban continuar.</p><code></code><div class="row-actions"><button type="button" class="btn btn-outline" data-copy-worker-token>Copiar token</button></div>';
      $('code', tokenPanel).textContent = r.workerTokenOnce;
      const expiry = r.expiresAt ? new Date(r.expiresAt) : null;
      tokenPanel.querySelector('[data-worker-token-expiry]').textContent = expiry && Number.isFinite(expiry.getTime()) ? 'Caduca: ' + expiry.toLocaleString() : 'Caducidad: consulta el registro de la operación.';
      tokenPanel.querySelector('[data-worker-token-id]').textContent = 'Worker ID: ' + String(r.workerId || '—');
      main.prepend(tokenPanel);
      tokenPanel.querySelector('[data-copy-worker-token]').addEventListener('click', () => navigator.clipboard.writeText(r.workerTokenOnce).then(() => toast('Token copiado')).catch(() => toast('No se pudo copiar; selecciona el token manualmente.', 'err')));
    }
    toast(r && r.pendingReview ? 'Caso registrado; la reversión de créditos queda pendiente de saldo suficiente.' : el.dataset.ok, r && r.pendingReview ? 'err' : 'ok');
    if (r && r.url && /^https:/.test(r.url)) location.href = r.url;
    if (form && 'reset' in el.dataset) form.reset();
    if ('reload' in el.dataset && !(r && (r.workerTokenOnce || r.received !== undefined || r.workerRecovery !== undefined))) show();
  } catch (x) { toast(errOf(x)[0] + (x.message ? ': ' + x.message : ''), 'err'); if (x.status === 401) main.innerHTML = stateBox(x); }
  if (b) b.disabled = false;
}
document.addEventListener('submit', ev => {
  const evidence = ev.target.closest('form[data-aee-evidence]');
  if (evidence) { ev.preventDefault(); (async () => {
    const v = new FormData(evidence); const jsonField = (name, required=true) => { const raw=String(v.get(name)||'').trim(); if(!raw && !required)return undefined; try{return JSON.parse(raw||'{}')}catch{throw new Error(name+' debe ser JSON válido.')} };
    try {
      const body={artifactId:String(v.get('artifactId')).trim(),artifactType:String(v.get('artifactType')).trim(),commitSha:String(v.get('commitSha')).trim(),artifactHash:String(v.get('artifactHash')).trim(),fileHashes:jsonField('fileHashes'),environment:jsonField('environment'),command:String(v.get('command')).trim(),rawResult:jsonField('rawResult'),evidenceClass:String(v.get('evidenceClass')),declaredProvenance:jsonField('declaredProvenance',false),metadata:jsonField('metadata',false)};
      for(const k of ['declaredExecutorIdentity','declaredGeneratedBy']) { const z=String(v.get(k)||'').trim(); if(z) body[k]=z; }
      const attestation=String(v.get('attestation')||'').trim(); if(attestation) body.attestation=jsonField('attestation');
      const r=await api('aeeGovernance',{method:'POST',path:'/evidence',body}); toast('Evidencia registrada en el backend.','ok'); const pre=document.createElement('pre'); pre.textContent=JSON.stringify(r,null,2); pre.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere'; evidence.after(pre);
    } catch(x){toast(errOf(x)[0]+(x.message?': '+x.message:''),'err');}
  })(); return; }
  const verify = ev.target.closest('form[data-aee-evidence-verify]');
  if (verify) { ev.preventDefault(); (async()=>{try{const v=new FormData(verify); const body={targetArtifactId:String(v.get('targetArtifactId')).trim(),targetCommitSha:String(v.get('targetCommitSha')).trim()}; if(String(v.get('minimumClass')||''))body.minimumClass=String(v.get('minimumClass')); const r=await api('aeeGovernance',{method:'POST',path:'/evidence/'+encodeURIComponent(String(v.get('id')).trim())+'/verify',body}); toast('Verificación registrada.','ok'); verify.after(Object.assign(document.createElement('pre'),{textContent:JSON.stringify(r,null,2)}));}catch(x){toast(errOf(x)[0]+(x.message?': '+x.message:''),'err');}})(); return; }
  const listEv = ev.target.closest('form[data-aee-evidence-list]');
  if (listEv) { ev.preventDefault(); (async()=>{try{const id=String(new FormData(listEv).get('id')).trim(); const r=await api('aeeGovernance',{method:'GET',path:'/evidence/'+encodeURIComponent(id)+'/verifications'}); const out=listEv.parentElement.querySelector('[data-aee-evidence-result]'); if(out)out.textContent=JSON.stringify(r,null,2);}catch(x){toast(errOf(x)[0]+(x.message?': '+x.message:''),'err');}})(); return; }
  const cycleGet = ev.target.closest('form[data-aee-cycle-get]');
  if (cycleGet) { ev.preventDefault(); (async()=>{try{const id=String(new FormData(cycleGet).get('id')).trim(); const r=await api('aeeGovernance',{method:'GET',path:'/cycles/'+encodeURIComponent(id)}); cycleGet.parentElement.querySelector('[data-aee-cycle-result]').textContent=JSON.stringify(r,null,2);}catch(x){toast(errOf(x)[0]+(x.message?': '+x.message:''),'err');}})(); return; }
  const cycleCreate = ev.target.closest('form[data-aee-cycle-create]');
  if (cycleCreate) { ev.preventDefault(); (async()=>{try{const v=new FormData(cycleCreate); const payload={...(String(v.get('correlationId')||'').trim()?{correlationId:String(v.get('correlationId')).trim()}:{}),idempotencyKey:String(v.get('idempotencyKey')).trim(),maxSteps:Number(v.get('maxSteps')),maxCost:Number(v.get('maxCost')),timeoutMs:Number(v.get('timeoutMs'))}; await aeeGovernedCoreRequest('cycle_create',payload,'/cycles',payload,'crear ciclo AEE');}catch(x){toast(errOf(x)[0]+(x.message?': '+x.message:''),'err');}})(); return; }
  const cycleAdvance = ev.target.closest('form[data-aee-cycle-advance]');
  if (cycleAdvance) { ev.preventDefault(); (async()=>{try{const v=new FormData(cycleAdvance); const payload={cycleId:String(v.get('cycleId')).trim(),action:String(v.get('action')).trim(),stepKey:String(v.get('stepKey')).trim(),cost:Number(v.get('cost')||1)}; for(const k of ['evidenceId','artifactId','commitSha','minimumEvidenceClass']){const z=String(v.get(k)||'').trim();if(z)payload[k]=z;} await aeeGovernedCoreRequest('cycle_advance',payload,'/cycles/'+encodeURIComponent(payload.cycleId)+'/advance',payload,'avanzar ciclo AEE');}catch(x){toast(errOf(x)[0]+(x.message?': '+x.message:''),'err');}})(); return; }
  const cycleControl = ev.target.closest('form[data-aee-cycle-control]');
  if (cycleControl) { ev.preventDefault(); (async()=>{try{const v=new FormData(cycleControl); const payload={cycleId:String(v.get('cycleId')).trim(),reason:String(v.get('reason')).trim()}; const action=String(v.get('action')); await aeeGovernedCoreRequest(action,payload,'/cycles/'+encodeURIComponent(payload.cycleId)+'/'+action.replace('cycle_',''),payload,'controlar ciclo AEE');}catch(x){toast(errOf(x)[0]+(x.message?': '+x.message:''),'err');}})(); return; }
  const taskComplete = ev.target.closest('form[data-aee-worker-task-complete]');
  if (taskComplete) { ev.preventDefault(); requestAeeWorkerTaskCompletion(taskComplete); return; }
  const task = ev.target.closest('form[data-aee-worker-task]');
  if (task) { ev.preventDefault(); requestAeeWorkerTask(task); return; }
  const cycles = ev.target.closest('form[data-aee-cycles]');
  if (cycles) { ev.preventDefault(); requestAeeCycles(cycles); return; }
  const create = ev.target.closest('form[data-aee-create]');
  if (create) { ev.preventDefault(); requestAeeObjective(create); return; }
  const approve = ev.target.closest('form[data-aee-approve]');
  if (approve) { ev.preventDefault(); approveAeeRequest(approve); return; }
  const f = ev.target.closest('form[data-api]'); if (f) { ev.preventDefault(); run(f, f); }
});
document.addEventListener('click', ev => {
  const t = ev.target.closest('button,a'); if (!t) return;
  if (t.hasAttribute('data-outbox-filter')) {
    S.outboxStatus = t.dataset.outboxFilter || '';
    S.outboxOffset = 0;
    show();
    return;
  }
  if (t.hasAttribute('data-outbox-page')) {
    S.outboxOffset = Math.max(0, Math.min(10000, S.outboxOffset + Number(t.dataset.outboxPage) * 50));
    show();
    return;
  }
  if (t.hasAttribute('data-outbox-refresh')) { show(); return; }
  if (t.hasAttribute('data-notification-refresh')) { refreshAdminNotifications(); return; }
  if (t.hasAttribute('data-notification-read')) {
    const id = t.dataset.notificationRead;
    t.disabled = true;
    api('notifications', { method: 'POST', path: '/' + id })
      .then(() => refreshAdminNotifications())
      .catch(x => { toast(errOf(x)[0] + (x.message ? ': ' + x.message : ''), 'err'); t.disabled = false; });
    return;
  }
  if (t.hasAttribute('data-notification-read-all')) {
    t.disabled = true;
    api('notifications', { method: 'POST', path: '/read-all' })
      .then(() => refreshAdminNotifications())
      .catch(x => { toast(errOf(x)[0] + (x.message ? ': ' + x.message : ''), 'err'); t.disabled = false; });
    return;
  }
  if (t.hasAttribute('data-notification-open')) {
    ev.preventDefault();
    const id = t.dataset.notificationOpen;
    api('notifications', { method: 'POST', path: '/' + id })
      .catch(x => toast(errOf(x)[0] + (x.message ? ': ' + x.message : ''), 'err'))
      .finally(() => { $('#notif').hidden = true; location.hash = '#/soporte'; });
    return;
  }
  if (t.hasAttribute('data-aee-core-recheck')) { recheckAeeCoreRequest(t); return; }
  if (t.hasAttribute('data-aee-core-close')) { t.closest('[data-aee-core-pending]')?.remove(); return; }
  if (t.hasAttribute('data-aee-task-complete-recheck')) { recheckAeeWorkerTaskCompletion(t); return; }
  if (t.hasAttribute('data-aee-task-complete-close')) { t.closest('[data-aee-task-complete-panel]')?.remove(); return; }
  if (t.hasAttribute('data-aee-task-recheck')) { recheckAeeWorkerTask(t); return; }
  if (t.hasAttribute('data-aee-task-close')) { t.closest('[data-aee-task-auth-panel]')?.remove(); return; }
  if (t.hasAttribute('data-aee-recheck')) { recheckAeeObjective(t); return; }
  if (t.hasAttribute('data-aee-cycles-recheck')) { recheckAeeCycles(t); return; }
  if (t.hasAttribute('data-aee-supervision')) { requestAeeSupervision(t); return; }
    if (t.hasAttribute('data-aee-supervision-recheck')) { recheckAeeSupervision(t); return; }
  if (t.hasAttribute('data-aee-supervision-close')) { t.closest('[data-aee-supervision-panel]')?.remove(); return; }
  if (t.hasAttribute('data-aee-cycles-close')) { t.closest('[data-aee-cycles-panel]')?.remove(); aeePendingCycles = null; return; }
  if (t.hasAttribute('data-aee-action')) { beginAeeObjectiveAction(t.dataset.aeeAction, t.dataset.aeeId); return; }
  if (t.hasAttribute('data-aee-worker-action')) { beginAeeWorkerAction(t.dataset.aeeWorkerAction, t.dataset.aeeWorkerId, t.dataset.aeeWorkerExpected, t.dataset.aeeWorkerNext); return; }
  if (t.hasAttribute('data-aee-worker-recheck')) { recheckAeeWorkerAction(t); return; }
  if (t.hasAttribute('data-aee-worker-close')) { t.closest('[data-aee-worker-action-panel]')?.remove(); return; }
  if (t.hasAttribute('data-aee-action-recheck')) { recheckAeeObjectiveAction(t); return; }
  if (t.hasAttribute('data-aee-action-close')) { t.closest('[data-aee-action-panel]')?.remove(); return; }
  if (t.hasAttribute('data-aee-auth-close')) { t.closest('[data-aee-authorization-panel]')?.remove(); return; }

  if (t.hasAttribute('data-aee-objective')) {
    const id = t.dataset.aeeObjective;
    const section = document.createElement('section');
    section.className = 'panel';
    section.innerHTML = '<div class="row-actions" style="justify-content:space-between"><h3>Detalle del objetivo AEE</h3><button type="button" class="btn btn-ghost sm" data-aee-detail-close>Cerrar</button></div><p class="muted">Consultando snapshot y mensajes reales de orquestación…</p>';
    main.prepend(section);
    (async () => {
      try {
        const [detail, messages] = await Promise.all([api('aeeObjective', { path: id }), api('aeeObjectiveMessages', { path: id })]);
        const pre = document.createElement('pre');
        pre.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:560px;overflow:auto';
        pre.textContent = JSON.stringify({ snapshot: detail.snapshot || {}, messages: messages.messages || [], messageCount: messages.count ?? (messages.messages || []).length }, null, 2);
        const loading = section.querySelector('p');
        if (loading) loading.replaceWith(pre);
      } catch (error) {
        const loading = section.querySelector('p');
        if (loading) loading.textContent = errOf(error)[0] || 'No se pudo consultar el objetivo.';
      }
    })();
    return;
  }
  if (t.hasAttribute('data-aee-detail-close')) { t.closest('.panel')?.remove(); return; }
  if (t.hasAttribute('data-ticket')) { S.ticketId = t.dataset.ticket; show(); return; }
  if (t.hasAttribute('data-ticket-back')) { S.ticketId = null; show(); return; }
  if (t.hasAttribute('data-csv')) { const tb = $('#view table'), keep = [...tb.tHead.rows[0].cells].map(c => c.textContent.trim() && c.textContent.trim() !== 'Acciones'), rows = [...tb.rows].map(r => [...r.cells].filter((c, i) => keep[i]).map(c => '"' + c.innerText.replace(/"/g, '""').replace(/\n/g, ' ') + '"').join(',')), a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' })); a.download = 'axyron-' + cur() + '.csv'; a.click(); }
  else if (t.dataset.api && t.tagName === 'BUTTON') run(t);
  else if (t.hasAttribute('data-retry')) show();
  else if (t.dataset.days) { S.days = +t.dataset.days; S.from = S.to = null; show(); }
  else if (t.hasAttribute('data-custom')) { S.showCustom = true; $('.custom').hidden = false; }
  else if (t.hasAttribute('data-apply')) { const f = $('#df').value, to = $('#dt').value; if (!f || !to || f > to) return toast('Elige un rango de fechas válido.', 'err'); S.from = f; S.to = to; show(); }
  else if (t.hasAttribute('data-copy')) navigator.clipboard.writeText($('#resp').dataset.t || '').then(() => toast('Respuesta copiada'));
  else if (t.dataset.hist !== undefined) { const h = S.hist[+t.dataset.hist]; $('#prompt').value = h.p; $('#resp').innerHTML = `<div class="ans">${e(h.t).replace(/\n/g, '<br>')}</div>`; $('#prompt').dispatchEvent(new Event('input')); }
  else if (t.dataset.use) S.model = t.dataset.use;
});
$('#logout').onclick = async () => { try { await api('sessions', { method: 'DELETE', path: '/current' }); location.href = CFG.loginUrl; } catch (x) { toast(errOf(x)[0], 'err'); } };

/* tema */
const KEY = 'axyron-theme', modes = ['system', 'light', 'dark'], mq = matchMedia('(prefers-color-scheme: dark)'); let mode = 'system'; try { mode = localStorage.getItem(KEY) || 'system'; } catch (x) {}
const theme = () => { const d = mode === 'system' ? mq.matches : mode === 'dark'; document.documentElement.dataset.theme = d ? 'dark' : 'light'; document.documentElement.dataset.mode = mode; $('#themeBtn').title = 'Tema: ' + mode; };
$('#themeBtn').onclick = () => { mode = modes[(modes.indexOf(mode) + 1) % 3]; try { localStorage.setItem(KEY, mode); } catch (x) {} theme(); };
mq.addEventListener('change', () => mode === 'system' && theme()); theme();
addEventListener('hashchange', show); show();
})();
