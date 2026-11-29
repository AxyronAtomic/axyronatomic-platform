/* AXYRON ATOMIC — conexión real del panel Admin con la API principal.
   No contiene datos simulados. Las funciones sin endpoint administrativo
   disponible fallan explícitamente en lugar de mostrar información ficticia. */
const CFG = {
  apiBase: 'https://api.axyronatomic.com',
  loginUrl: 'login.html',
  endpoints: {
    me: '/auth/me',
    adminSummary: '/admin/summary',
    notifications: '/auth/notifications',
    models: '/chat/models',
    health: '/health',
    inferenceStatus: '/inference/status',
    logout: '/auth/logout'
  }
};
const DEMO = false;
const TOKEN_KEY = 'axyron.token';

class ApiError extends Error {
  constructor(status, message, code) {
    super(message || code || 'Error de API');
    this.status = status;
    this.code = code || '';
  }
}
function authToken() {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
function clearAuth() {
  try { localStorage.removeItem(TOKEN_KEY); } catch {}
}
async function request(path, options = {}) {
  const token = authToken();
  if (!token) throw new ApiError(401, 'Inicia sesión para acceder al panel.', 'unauthorized');
  const headers = {
    Accept: 'application/json',
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    Authorization: 'Bearer ' + token,
    ...(options.headers || {})
  };
  let response;
  try {
    response = await fetch(CFG.apiBase + '/api' + path, {
      method: options.method || 'GET',
      headers,
      credentials: 'omit',
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal
    });
  } catch (error) {
    if (error && error.name === 'AbortError') throw error;
    throw new ApiError(-1, 'No se pudo conectar con api.axyronatomic.com.', 'network_error');
  }
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    clearAuth();
    throw new ApiError(401, 'La sesión expiró. Inicia sesión nuevamente.', data.error || 'unauthorized');
  }
  if (!response.ok || data.ok === false) {
    const message = data.error || 'La API rechazó la solicitud.';
    throw new ApiError(response.status, message, message);
  }
  return data;
}
const unsupported = feature => {
  throw new ApiError(501, feature + ' todavía no dispone de un endpoint administrativo en el backend.', 'backend_endpoint_missing');
};
const pick = (o, ...keys) => {
  for (const key of keys) if (o && o[key] !== undefined && o[key] !== null) return o[key];
  return null;
};
const dateValue = v => v ? new Date(v).toISOString() : null;
const statusLabel = v => ({
  active: 'Activo', suspended: 'Suspendido', blocked: 'Bloqueado',
  paid: 'Completado', pending: 'Pendiente', failed: 'Fallido',
  canceled: 'Cancelado', expired: 'Vencido', succeeded: 'Completado',
  queued: 'En cola', running: 'En ejecución', reserved: 'Reservado'
}[String(v || '').toLowerCase()] || String(v || '—'));
let summaryCache = null;
async function summary(force = false) {
  if (!summaryCache || force) summaryCache = await request(CFG.endpoints.adminSummary);
  return summaryCache;
}
function paginate(rows, query = {}) {
  const q = String(query.q || '').trim().toLowerCase();
  const filtered = q ? rows.filter(row => JSON.stringify(row).toLowerCase().includes(q)) : rows;
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.max(1, Math.min(100, Number(query.limit) || 10));
  return { items: filtered.slice((page - 1) * limit, page * limit), total: filtered.length };
}
function normalizeUsers(rows, subscriptions = [], plans = []) {
  const planById = new Map(plans.map(p => [p.id, p.name]));
  const activePlanByUser = new Map();
  for (const sub of subscriptions || []) {
    if (String(sub.status).toLowerCase() === 'active') activePlanByUser.set(pick(sub, 'user_id', 'userId'), planById.get(pick(sub, 'plan_id', 'planId')) || '—');
  }
  return (rows || []).map(u => ({
    id: u.id,
    name: u.display_name || u.displayName || u.email || '—',
    email: u.email || '—',
    plan: activePlanByUser.get(u.id) || '—',
    status: statusLabel(u.status),
    credits: null,
    joined: dateValue(pick(u, 'created_at', 'createdAt')),
    last: null
  }));
}
function normalizeSubscriptions(rows, users, plans) {
  const userById = new Map(users.map(u => [u.id, u.email]));
  const planById = new Map(plans.map(p => [p.id, p]));
  return (rows || []).map(s => {
    const plan = planById.get(pick(s, 'plan_id', 'planId'));
    return ({
    id: s.id,
    user: userById.get(pick(s, 'user_id', 'userId')) || pick(s, 'user_id', 'userId') || '—',
    plan: plan?.name || pick(s, 'plan_id', 'planId') || '—',
    status: statusLabel(s.status),
    price: plan ? Number(pick(plan, 'price_cents', 'priceCents') || 0) / 100 : null,
    renewal: dateValue(pick(s, 'current_period_end', 'currentPeriodEnd'))
  });
  });
}
function normalizeInvoices(rows, users) {
  const userById = new Map(users.map(u => [u.id, u.email]));
  return (rows || []).map(i => ({
    id: i.id,
    date: dateValue(pick(i, 'created_at', 'createdAt')),
    user: userById.get(pick(i, 'user_id', 'userId')) || pick(i, 'user_id', 'userId') || '—',
    amount: Number(pick(i, 'amount_cents', 'amountCents') || 0) / 100,
    currency: pick(i, 'currency') || 'USD',
    method: pick(i, 'provider') || '—',
    status: statusLabel(i.status),
    provider: pick(i, 'provider'),
    providerInvoiceId: pick(i, 'provider_invoice_id', 'providerInvoiceId')
  }));
}
function normalizeJobs(rows, users) {
  const userById = new Map(users.map(u => [u.id, u.email]));
  return (rows || []).map(j => {
    let req = {};
    try { req = typeof j.request_json === 'string' ? JSON.parse(j.request_json) : (j.requestJson || {}); } catch {}
    return {
      id: j.id,
      date: dateValue(pick(j, 'created_at', 'createdAt')),
      user: userById.get(pick(j, 'user_id', 'userId')) || pick(j, 'user_id', 'userId') || '—',
      model: pick(req, 'providerModelId', 'modelRef') || '—',
      tokens: pick(j, 'total_tokens', 'totalTokens') == null ? null : Number(pick(j, 'total_tokens', 'totalTokens')),
      credits: pick(j, 'consumed_credits', 'consumedCredits') == null ? null : Number(pick(j, 'consumed_credits', 'consumedCredits')),
      latency: null,
      status: statusLabel(j.status)
    };
  });
}
function normalizeAudit(rows) {
  return (rows || []).map(a => {
    let meta = {};
    try { meta = typeof a.meta_json === 'string' ? JSON.parse(a.meta_json) : (a.metaJson || {}); } catch {}
    return {
      id: a.id,
      date: dateValue(pick(a, 'created_at', 'createdAt')),
      admin: pick(a, 'actor_user_id', 'actorUserId') || 'Sistema',
      action: a.action || '—',
      target: [pick(a, 'target_type', 'targetType'), pick(a, 'target_id', 'targetId')].filter(Boolean).join(': ') || '—',
      ip: pick(meta, 'ip') || '—'
    };
  });
}
async function api(key, o = {}) {
  const method = String(o.method || 'GET').toUpperCase();
  const path = o.path || '';
  if (key === 'me') {
    const r = await request(CFG.endpoints.me);
    const u = r.user || {};
    if (u.role !== 'admin') throw new ApiError(403, 'Tu cuenta no tiene permisos de administrador.', 'forbidden');
    return { id: u.id, name: u.displayName || u.email || 'Administrador', email: u.email || '', role: u.role, status: u.status };
  }
  if (key === 'notifications') {
    const r = await request('/auth/notifications');
    return { items: (r.notifications || []).map(x => ({ type: x.kind || 'info', desc: x.title ? x.title + ': ' + (x.message || '') : (x.message || ''), date: dateValue(x.created_at || x.createdAt), href: x.href })) };
  }
  if (key === 'overview') {
    const [s, h, inf] = await Promise.all([
      summary(),
      request(CFG.endpoints.health).catch(() => ({ ok: false })),
      request(CFG.endpoints.inferenceStatus).catch(() => ({ provider: { configured: false } }))
    ]);
    const users = s.users || [], invoices = s.invoices || [], jobs = s.jobs || [];
    const paid = invoices.filter(x => String(x.status).toLowerCase() === 'paid');
    const revenue = paid.reduce((sum, x) => sum + Number(pick(x, 'amount_cents', 'amountCents') || 0), 0) / 100;
    const active = users.filter(x => String(x.status).toLowerCase() === 'active').length;
    const services = [
      { name: 'API de AXYRON', status: h.ok ? 'ok' : 'down' },
      { name: 'Inferencia IA', status: inf.provider && inf.provider.configured ? 'ok' : 'warn' },
      { name: 'Base de datos', status: h.ok ? 'ok' : 'warn' }
    ];
    return {
      kpis: { users: null, active: null, newUsers: null, mrr: null, revenue: null, credits: null, inferences: null, tickets: null },
      services, series: [], byModel: []
    };
  }
  if (key === 'users' && method === 'PATCH') {
    const id = path.replace(/^\\//, '');
    const rawStatus = String(o.body?.status || '').toLowerCase();
    const status = rawStatus === 'activo' ? 'active' : rawStatus === 'suspendido' ? 'suspended' : '';
    if (!id || !status) throw new ApiError(400, 'Estado de usuario no válido.', 'invalid_input');
    const result = await request('/admin/users/' + encodeURIComponent(id) + '/status', { method: 'POST', body: { status, ...(o.body?.reason ? { reason: String(o.body.reason) } : {}) } });
    summaryCache = null;
    return result;
  }
  if (key === 'ledger' && method === 'POST') {
    const emailOrId = String(o.body?.user || '').trim();
    const amount = Number(o.body?.amount);
    const reason = String(o.body?.reason || '').trim();
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new ApiError(400, 'El backend solo admite ajustes positivos; no se ejecutó el movimiento.', 'invalid_adjustment');
    const s = await summary();
    const target = (s.users || []).find(u => u.id === emailOrId || u.email === emailOrId);
    if (!target) throw new ApiError(404, 'No se encontró el usuario en los últimos 100 registros cargados.', 'user_not_found');
    if (reason.length < 3) throw new ApiError(400, 'El motivo debe tener al menos 3 caracteres.', 'invalid_reason');
    const idempotencyKey = 'admin-' + (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
    const result = await request('/admin/credits/adjust', { method: 'POST', body: { userId: target.id, amount, reason }, headers: { 'Idempotency-Key': idempotencyKey } });
    summaryCache = null;
    return result;
  }
  if (key === 'users' || key === 'subscriptions' || key === 'payments' || key === 'inferences' || key === 'audit') {
    const s = await summary();
    const users = normalizeUsers(s.users || [], s.subscriptions || [], s.plans || []);
    let rows;
    if (key === 'users') rows = users;
    else if (key === 'subscriptions') rows = normalizeSubscriptions(s.subscriptions || [], s.users || [], s.plans || []);
    else if (key === 'payments') rows = normalizeInvoices(s.invoices || [], s.users || []);
    else if (key === 'inferences') rows = normalizeJobs(s.jobs || [], s.users || []);
    else rows = normalizeAudit(s.audit || []);
    return paginate(rows, o.query || {});
  }
  if (key === 'models') {
    const r = await request('/chat/models');
    return {
      providers: [],
      items: (r.models || []).map(m => ({
        id: m.id, name: m.name || m.id, provider: m.provider || '—',
        status: 'Operativo', enabled: true,
        cost: m.customerPricing?.inputPerMillion != null ? ('
        calls: '—'
      }))
    };
  }
  if (key === 'health') {
    const [h, inf] = await Promise.all([
      request(CFG.endpoints.health),
      request(CFG.endpoints.inferenceStatus).catch(() => ({ provider: { configured: false }, integration: 'pending' }))
    ]);
    return {
      services: [
        { name: 'API principal', status: h.ok ? 'ok' : 'down', latency: null, uptime: null },
        { name: 'Inferencia', status: inf.provider?.configured ? 'ok' : 'warn', latency: null, uptime: null }
      ],
      incidents: []
    };
  }
  if (key === 'ledger' || key === 'core' || key === 'tickets' || key === 'security' || key === 'settings' || key === 'roles') {
    return unsupported(({ ledger: 'La consulta global del ledger', core: 'La administración de licencias', tickets: 'La gestión de tickets', security: 'La gestión de seguridad', settings: 'Los ajustes globales', roles: 'La administración de roles' })[key]);
  }
  if (key === 'users' && method === 'PATCH') {
    const id = path.replace(/^\//, '');
    const status = String(o.body?.status || '').toLowerCase() === 'activo' ? 'active' : String(o.body?.status || '').toLowerCase() === 'suspendido' ? 'suspended' : '';
    if (!id || !status) throw new ApiError(400, 'Estado de usuario no válido.', 'invalid_input');
    return request('/admin/users/' + encodeURIComponent(id) + '/status', { method: 'POST', body: { status } });
  }
  if (key === 'sessions' && method === 'DELETE' && path === '/current') {
    const r = await request(CFG.endpoints.logout, { method: 'POST' });
    clearAuth();
    return r;
  }
  return unsupported('La operación solicitada (' + key + ')');
}

// admin-entry.js carga esta capa antes del controlador visual clásico.
Object.assign(globalThis, { CFG, DEMO, api, ApiError });
 + Number(m.customerPricing.inputPerMillion).toFixed(4) + ' / 1M tokens') : '—',
        calls: '—'
      }))
    };
  }
  if (key === 'health') {
    const [h, inf] = await Promise.all([
      request(CFG.endpoints.health),
      request(CFG.endpoints.inferenceStatus).catch(() => ({ provider: { configured: false }, integration: 'pending' }))
    ]);
    return {
      services: [
        { name: 'API principal', status: h.ok ? 'ok' : 'down', latency: null, uptime: null },
        { name: 'Inferencia', status: inf.provider?.configured ? 'ok' : 'warn', latency: null, uptime: null }
      ],
      incidents: []
    };
  }
  if (key === 'ledger' || key === 'core' || key === 'tickets' || key === 'security' || key === 'settings' || key === 'roles') {
    return unsupported(({ ledger: 'La consulta global del ledger', core: 'La administración de licencias', tickets: 'La gestión de tickets', security: 'La gestión de seguridad', settings: 'Los ajustes globales', roles: 'La administración de roles' })[key]);
  }
  if (key === 'users' && method === 'PATCH') {
    const id = path.replace(/^\//, '');
    const status = String(o.body?.status || '').toLowerCase() === 'activo' ? 'active' : String(o.body?.status || '').toLowerCase() === 'suspendido' ? 'suspended' : '';
    if (!id || !status) throw new ApiError(400, 'Estado de usuario no válido.', 'invalid_input');
    return request('/admin/users/' + encodeURIComponent(id) + '/status', { method: 'POST', body: { status } });
  }
  if (key === 'sessions' && method === 'DELETE' && path === '/current') {
    const r = await request(CFG.endpoints.logout, { method: 'POST' });
    clearAuth();
    return r;
  }
  return unsupported('La operación solicitada (' + key + ')');
}
