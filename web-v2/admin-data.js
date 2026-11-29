/* ============================================================
   CAPA DE DATOS DEL PANEL ADMIN — AXYRON ATOMIC
   - Con CFG.apiBase vacío arranca en MODO DEMO con datos de ejemplo
     (MOCK DATA — NOT PRODUCTION DATA) y un aviso permanente.
   - En producción TODO permiso debe validarse en el backend (RBAC):
     este panel solo oculta o muestra; el servidor decide (403).
   - Las acciones sensibles envían un "reason" que el backend debe
     guardar en la auditoría. Nada financiero se calcula en el cliente.
   ============================================================ */
const CFG = {
  apiBase: '',                         // p. ej. 'https://api.axyronatomic.com'
  loginUrl: 'login.html',
  endpoints: {                         // rutas relativas (vacío = sin conectar)
    me:'', overview:'', notifications:'', users:'', subscriptions:'', payments:'', ledger:'',
    models:'', inferences:'', core:'', health:'', tickets:'', audit:'', security:'',
    settings:'', roles:'', sessions:''
  }
};
const DEMO = !CFG.apiBase;

class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function api(key, o = {}) {
  if (DEMO) return mock(key, o);
  const base = CFG.endpoints[key];
  if (!base) throw new ApiError(0, 'Endpoint no configurado: ' + key);
  const q = o.query ? '?' + new URLSearchParams(o.query) : '';
  let r;
  try {
    r = await fetch(CFG.apiBase + base + (o.path || '') + q, {
      method: o.method || 'GET', credentials: 'include', signal: o.signal,
      headers: { 'Content-Type': 'application/json' },
      body: o.body ? JSON.stringify(o.body) : undefined
    });
  } catch (e) { if (e.name === 'AbortError') throw e; throw new ApiError(-1, 'Sin conexión con el servicio'); }
  if (o.raw && r.ok) return r;
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(r.status, (d && d.message) || '');
  return d;
}


/* ---------------- MOCK DATA — NOT PRODUCTION DATA ---------------- */
const day = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const rnd = (i, s) => { const x = Math.sin(i * 12.9898 + s) * 43758.5453; return x - Math.floor(x); };
const gen = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const NAMES = ['Ana Torres', 'Luis Pérez', 'Marta Gil', 'Carlos Ruiz', 'Elena Soto', 'Diego Mora', 'Lucía Vega', 'Pablo Ríos', 'Sara León', 'Jorge Cano'];
const PLANS = ['Free', 'Pro', 'Team'], MODELS = ['Atomic Code', 'Atomic Reasoning', 'Atomic Vision', 'Partner Chat'];
const USERS = gen(47, i => ({ id: 'U-' + (1000 + i), name: NAMES[i % 10] + (i > 9 ? ' ' + (i % 7 + 1) : ''), email: `user${i}@ejemplo.com`, plan: PLANS[i % 3], status: i % 11 === 0 ? 'Suspendido' : 'Activo', credits: Math.round(rnd(i, 3) * 9000), joined: day(i * 5 + 3), last: day(i % 9) }));
const MK = {
  me: { name: 'Admin Demo', email: 'admin@axyronatomic.com', role: 'Superadmin' },
  overview: Q => { const d = +Q.days || 30; return { kpis: { users: 1284, active: 862, newUsers: 94, mrr: 18420, revenue: 21650, credits: 482300, inferences: 31840, tickets: 7 },
    services: [{ name: 'API de inferencia', status: 'ok' }, { name: 'Base de datos', status: 'ok' }, { name: 'Pasarela de pagos', status: 'warn' }, { name: 'AXYRON Core', status: 'ok' }],
    series: gen(d, i => ({ d: day(d - 1 - i), revenue: Math.round(500 + rnd(i, 4) * 700 + i * 8), users: Math.round(1 + rnd(i, 5) * 6), credits: Math.round(9000 + rnd(i, 6) * 9000), inf: Math.round(600 + rnd(i, 7) * 900) })),
    byModel: MODELS.map((m, i) => ({ name: m, credits: [210000, 160000, 80000, 32300][i] })) }; },
  notifications: () => ({ items: [{ type: 'security', desc: 'Intento de acceso bloqueado desde 198.51.100.7', date: day(0) }, { type: 'payment', desc: 'Pago rechazado · U-1004', date: day(0) }, { type: 'core', desc: 'Licencia por vencer · LIC-7F3A', date: day(1) }] }),
  users: (Q, P) => P(USERS),
  subscriptions: (Q, P) => ({ ...P(USERS.map((u, i) => ({ id: 'S-' + (500 + i), user: u.email, plan: u.plan, status: u.plan === 'Free' ? 'Gratis' : i % 13 === 0 ? 'Vencida' : 'Activa', price: [0, 29, 99][i % 3], renewal: day(-(i % 28))}))), summary: [{ name: 'Free', subs: 640, mrr: 0 }, { name: 'Pro', subs: 512, mrr: 14848 }, { name: 'Team', subs: 132, mrr: 13068 }] }),
  payments: (Q, P) => P(gen(60, i => ({ id: 'PAY-' + (900 - i), date: day(i * 0.8), user: USERS[i % 47].email, amount: [29, 99, 45, 10][i % 4], currency: 'USD', method: 'Tarjeta', status: i % 17 === 0 ? 'Fallido' : i % 9 === 0 ? 'Reembolsado' : 'Completado' }))),
  ledger: (Q, P) => P(gen(80, i => ({ id: 'L-' + (3000 - i), date: day(i * 0.5), user: USERS[i % 47].email, type: ['Consumo', 'Compra', 'Incluidos', 'Ajuste'][i % 4], desc: ['Inferencia', 'Paquete de créditos', 'Créditos del plan', 'Ajuste manual'][i % 4], amount: [-42, 5000, 2000, 150][i % 4] }))),
  models: () => ({ items: MODELS.map((m, i) => ({ id: 'm' + i, name: m, provider: i === 3 ? 'Proveedor externo' : 'AXYRON', status: i === 2 ? 'Degradado' : 'Operativo', enabled: true, cost: [1.2, 2.4, 3.1, 0.6][i], calls: [12400, 8100, 3900, 7440][i] })),
    providers: [{ name: 'AXYRON', status: 'Operativo', latency: 380 }, { name: 'Proveedor externo', status: 'Operativo', latency: 610 }] }),
  inferences: (Q, P) => P(gen(70, i => ({ id: 'INF-' + (8000 - i), date: day(i * 0.2), user: USERS[i % 47].email, model: MODELS[i % 4], tokens: Math.round(200 + rnd(i, 8) * 3000), credits: Math.round(1 + rnd(i, 9) * 40), latency: Math.round(300 + rnd(i, 10) * 1800), status: i % 19 === 0 ? 'Error' : 'OK' }))),
  core: (Q, P) => P(gen(30, i => ({ id: 'LIC-' + (7000 + i), user: USERS[i % 47].email, plan: PLANS[1 + i % 2], act: i % 3, max: 3, expires: day(-(30 + i * 9)), status: i % 10 === 0 ? 'Revocada' : 'Válida' }))),
  health: () => ({ services: [['API de inferencia', 'ok', 142, 99.98], ['Base de datos', 'ok', 8, 99.99], ['Pasarela de pagos', 'warn', 920, 99.4], ['AXYRON Core', 'ok', 61, 99.95], ['Cola de trabajos', 'ok', 12, 99.9]].map(s => ({ name: s[0], status: s[1], latency: s[2], uptime: s[3] })),
    incidents: [{ date: day(2), title: 'Latencia elevada en la pasarela de pagos', status: 'Monitorizando' }, { date: day(11), title: 'Reinicio programado de la cola de trabajos', status: 'Resuelto' }] }),
  tickets: (Q, P) => P(gen(25, i => ({ id: 'T-' + (300 - i), user: USERS[i % 47].email, subject: ['Duda de facturación', 'Error al activar Core', 'Solicitud de reembolso', 'No puedo iniciar sesión'][i % 4], priority: ['Alta', 'Media', 'Baja'][i % 3], status: i % 4 === 0 ? 'Resuelto' : 'Abierto', date: day(i) }))),
  audit: (Q, P) => P(gen(60, i => ({ id: 'AU-' + i, date: day(i * 0.4), admin: ['admin@axyronatomic.com', 'soporte@axyronatomic.com'][i % 2], action: ['Suspendió usuario', 'Ajustó créditos', 'Reembolsó pago', 'Revocó licencia', 'Cambió ajuste'][i % 5], target: USERS[i % 47].id, ip: '203.0.113.' + (10 + i % 40) }))),
  security: () => ({ alerts: [{ id: 'a1', date: day(0), sev: 'Alta', desc: '12 intentos fallidos de login desde 198.51.100.7' }, { id: 'a2', date: day(1), sev: 'Media', desc: 'Pico anómalo de inferencias en U-1012' }], blocked: [{ ip: '198.51.100.7', reason: 'Fuerza bruta' }, { ip: '192.0.2.44', reason: 'Abuso de API' }] }),
  settings: () => ({ maintenance: false, openSignup: true, lowBalance: 1000, maxActivations: 3 }),
  roles: () => ({ items: [{ id: 'r1', email: 'admin@axyronatomic.com', role: 'Superadmin' }, { id: 'r2', email: 'soporte@axyronatomic.com', role: 'Soporte' }, { id: 'r3', email: 'finanzas@axyronatomic.com', role: 'Finanzas' }] })
};
async function mock(key, o) {
  await new Promise(r => setTimeout(r, 220));
  if (o.method && o.method !== 'GET') return { ok: true, demo: true };
  const Q = o.query || {}, P = a => { const q = (Q.q || '').toLowerCase(), l = q ? a.filter(x => JSON.stringify(x).toLowerCase().includes(q)) : a, p = +Q.page || 1, n = +Q.limit || 10; return { items: l.slice((p - 1) * n, p * n), total: l.length }; };
  const D = MK[key]; if (!D) throw new ApiError(404, 'Sin datos');
  return typeof D === 'function' ? D(Q, P) : D;
}
