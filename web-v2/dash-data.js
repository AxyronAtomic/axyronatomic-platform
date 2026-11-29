/* ============================================================
   CAPA DE DATOS DEL DASHBOARD — AXYRON ATOMIC
   - Con CFG.apiBase vacío el panel arranca en MODO DEMO: usa los
     datos de ejemplo de este archivo (MOCK DATA — NOT PRODUCTION DATA)
     y muestra un aviso permanente.
   - Para producción: rellena apiBase y los endpoints reales. Todo el
     dato (saldo, ledger, precios, licencias) debe venir del backend;
     el cliente nunca calcula importes ni créditos definitivos.
   ============================================================ */
const CFG = {
  apiBase: '',                         // p. ej. 'https://api.axyronatomic.com'
  loginUrl: 'login.html',
  docsUrl: '',                         // URL de documentación (vacío = deshabilitado)
  endpoints: {                         // rutas relativas a apiBase; vacío = sin conectar
    me:'', credits:'', ledger:'', usage:'', activity:'', notifications:'',
    subscription:'', plans:'', packs:'', checkout:'', invoices:'',
    models:'', inference:'', core:'', devices:'', sessions:'', account:'', tickets:''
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
const M = {
  me: { name: 'Usuario Demo', email: 'demo@axyronatomic.com', plan: 'Pro', session: 'Activa',
    services: [{ name: 'API de inferencia', status: 'ok' }, { name: 'AXYRON Core', status: 'ok' }, { name: 'Facturación', status: 'warn' }] },
  credits: { balance: 8420, used: 3580, purchased: 10000, included: 2000, received: 12000, lowThreshold: 1000 },
  ledger: { total: 6, items: [
    { id: 'L-1006', date: day(0), type: 'Consumo', desc: 'Inferencia · Atomic Reasoning', amount: -42, balance: 8420 },
    { id: 'L-1005', date: day(1), type: 'Consumo', desc: 'Inferencia · Atomic Code', amount: -118, balance: 8462 },
    { id: 'L-1004', date: day(3), type: 'Compra', desc: 'Paquete de créditos', amount: 5000, balance: 8580 },
    { id: 'L-1003', date: day(8), type: 'Incluidos', desc: 'Créditos del plan Pro', amount: 2000, balance: 3580 },
    { id: 'L-1002', date: day(9), type: 'Consumo', desc: 'Inferencia · Atomic Vision', amount: -260, balance: 1580 },
    { id: 'L-1001', date: day(14), type: 'Compra', desc: 'Paquete de créditos', amount: 5000, balance: 1840 }] },
  subscription: { plan: 'Pro', price: 29, currency: 'USD', period: 'mensual', status: 'Activa', start: day(120), renewal: day(-18),
    credits: 2000, core: '4 vCPU · 8 GB RAM · 100 GB', autoRenew: true, autoRenewSupported: true, cancelable: true },
  plans: { items: [{ id: 'free', name: 'Free', price: 0, period: 'mensual', credits: 100, core: '—' },
    { id: 'pro', name: 'Pro', price: 29, period: 'mensual', credits: 2000, core: '4 vCPU · 8 GB · 100 GB' },
    { id: 'team', name: 'Team', price: 99, period: 'mensual', credits: 10000, core: '16 vCPU · 32 GB · 500 GB' }] },
  packs: { items: [{ id: 'p1', credits: 1000, price: 10, currency: 'USD' }, { id: 'p2', credits: 5000, price: 45, currency: 'USD' }, { id: 'p3', credits: 20000, price: 160, currency: 'USD' }] },
  invoices: { invoices: [{ id: 'INV-0042', date: day(12), amount: 29, currency: 'USD', status: 'Pagada', url: '' }, { id: 'INV-0031', date: day(42), amount: 29, currency: 'USD', status: 'Pagada', url: '' }],
    payments: [{ id: 'PAY-881', date: day(12), amount: 29, currency: 'USD', method: 'Visa ···· 4242', status: 'Completado' }, { id: 'PAY-870', date: day(3), amount: 45, currency: 'USD', method: 'Visa ···· 4242', status: 'Completado' }],
    methods: [{ id: 'pm1', label: 'Visa ···· 4242 · vence 08/28', default: true }] },
  models: { items: [
    { id: 'atomic-code', name: 'Atomic Code', provider: 'AXYRON', category: 'Código', desc: 'Generación, revisión y depuración de código.', caps: ['Texto', 'Código', 'Streaming'], ctx: 128000, cost: 1.2, status: 'ok' },
    { id: 'atomic-reasoning', name: 'Atomic Reasoning', provider: 'AXYRON', category: 'Razonamiento', desc: 'Razonamiento paso a paso para problemas complejos.', caps: ['Texto', 'Razonamiento', 'Streaming'], ctx: 200000, cost: 2.4, status: 'ok' },
    { id: 'atomic-vision', name: 'Atomic Vision', provider: 'AXYRON', category: 'Visión', desc: 'Análisis y comprensión de imágenes.', caps: ['Imagen', 'Texto'], ctx: 64000, cost: 3.1, status: 'ok' },
    { id: 'atomic-video', name: 'Atomic Video', provider: 'AXYRON', category: 'Video', desc: 'Generación y análisis de video.', caps: ['Video'], ctx: 32000, cost: 9.5, status: 'down' },
    { id: 'partner-chat', name: 'Partner Chat', provider: 'Proveedor externo', category: 'Chat', desc: 'Modelo conversacional de propósito general.', caps: ['Texto', 'Streaming'], ctx: 32000, cost: 0.6, status: 'ok' }] },
  core: { vcpu: 4, ram: 8, storage: 100, used: { vcpu: 2.4, ram: 5.1, storage: 38 }, installerUrl: '', activations: { used: 2, max: 3 },
    instances: [{ id: 'i-01', name: 'core-prod-01', status: 'Activa' }, { id: 'i-02', name: 'core-dev-01', status: 'Detenida' }],
    licenses: [{ id: 'LIC-7F3A', key: 'AXY-····-····-7F3A', expires: day(-210), status: 'Válida' }] },
  devices: { items: [{ id: 'd1', name: 'Laptop de trabajo', os: 'Windows 11', last: day(0), authorized: true }, { id: 'd2', name: 'Servidor VPS', os: 'Ubuntu 24.04', last: day(2), authorized: true }] },
  sessions: { items: [{ id: 's1', device: 'Chrome · Windows', ip: '203.0.113.10', last: 'Ahora', current: true }, { id: 's2', device: 'Safari · iPhone', ip: '203.0.113.55', last: day(1), current: false }] },
  account: { name: 'Usuario Demo', email: 'demo@axyronatomic.com', phone: '', lang: 'es', providers: { google: true, github: false }, mfa: { supported: false, enabled: false }, prefs: { lowBalance: true, news: false } },
  tickets: { items: [{ id: 'T-204', subject: 'Duda sobre facturación', status: 'Abierto', date: day(2) }, { id: 'T-188', subject: 'Error al activar Core', status: 'Resuelto', date: day(20) }] }
};
const ACT = [['login', 'Inicio de sesión desde Chrome · Windows'], ['inference', 'Inferencia · Atomic Reasoning (42 créditos)'], ['purchase', 'Compra de 5.000 créditos'], ['payment', 'Pago de 45 USD completado'],
  ['plan', 'Cambio de plan a Pro'], ['core', 'Activación Core en core-prod-01'], ['device', 'Dispositivo autorizado: Laptop de trabajo'], ['security', 'Contraseña actualizada'], ['credits', 'Créditos incluidos del plan acreditados'], ['inference', 'Inferencia · Atomic Code (118 créditos)']];
M.activity = n => ({ total: 40, items: Array.from({ length: n }, (_, i) => { const a = ACT[i % ACT.length]; return { id: 'A' + i, date: day(i * 0.7), type: a[0], desc: a[1] }; }) });
M.usage = d => ({ points: Array.from({ length: d }, (_, i) => ({ d: day(d - 1 - i), credits: Math.round(60 + rnd(i, 1) * 220 + i * 1.5), inf: Math.round(8 + rnd(i, 2) * 40) })),
  byModel: [{ name: 'Atomic Code', credits: 1620 }, { name: 'Atomic Reasoning', credits: 1180 }, { name: 'Atomic Vision', credits: 520 }, { name: 'Partner Chat', credits: 260 }] });

async function mock(key, o) {
  await new Promise(r => setTimeout(r, 220));
  if (o.method && o.method !== 'GET') {
    if (key === 'inference') return { demo: true, text: '[DEMO] Respuesta simulada. Conecta el backend para ejecutar inferencias reales con tus proveedores configurados.', credits: 3, tokens: 412 };
    if (key === 'checkout') return { demo: true };
    return { ok: true, demo: true };
  }
  if (key === 'usage') return M.usage(+o.query.days);
  if (key === 'activity') return M.activity(+(o.query && o.query.limit) || 10);
  if (!M[key]) throw new ApiError(404, 'Sin datos');
  return M[key];
}
