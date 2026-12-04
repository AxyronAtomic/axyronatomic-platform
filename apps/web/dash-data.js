/* AXYRON ATOMIC — adaptador de datos para la API real.
   Los datos comerciales y de uso proceden del servidor. Las funciones que
   el backend aún no expone fallan explícitamente; nunca se sustituyen por mocks. */
const CFG = {
  apiBase: 'https://api.axyronatomic.com',
  loginUrl: 'login.html',
  docsUrl: '',
  endpoints: {
    me: '/auth/me',
    credits: '/billing/credits',
    subscription: '/billing/subscriptions',
    plans: '/billing/plans',
    invoices: '/billing/invoices',
    activity: '/auth/activity',
    notifications: '/auth/notifications',
    sessions: '/auth/sessions',
    core: '/core/license',
    devices: '/core/license',
    models: '/inference/status',
    inference: '/chat/conversations',
    logout: '/auth/logout'
  }
};
const DEMO = false;
class ApiError extends Error {
  constructor(status, message, code) { super(message || code || 'Error de API'); this.status = status; this.code = code || ''; }
}
const TOKEN_KEYS = ['axyron_token', 'axyron.token'];
function authToken() { try { for (const key of TOKEN_KEYS) { const token = localStorage.getItem(key); if (token) return token; } } catch {} return null; }
function clearAuth() { try { TOKEN_KEYS.forEach(key => localStorage.removeItem(key)); } catch {} }
async function request(path, options = {}) {
  const headers = { Accept: 'application/json', ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
  const token = authToken();
  if (token) headers.Authorization = 'Bearer ' + token;
  let response;
  let timeoutId = null;
  let timedOut = false;
  const controller = options.signal ? null : new AbortController();
  const signal = options.signal || controller.signal;
  if (controller) timeoutId = setTimeout(() => { timedOut = true; controller.abort(); }, 15000);
  try {
    response = await fetch(CFG.apiBase + '/api' + path, {
      method: options.method || 'GET', headers, credentials: 'omit',
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal
    });
  } catch (error) {
    if (timedOut) throw new ApiError(-1, 'El servicio tardó demasiado en responder.', 'request_timeout');
    if (error && error.name === 'AbortError') throw error;
    throw new ApiError(0, 'No se pudo conectar con api.axyronatomic.com', 'network_error');
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    clearAuth();
    throw new ApiError(401, 'Tu sesión no es válida o ha caducado. Inicia sesión nuevamente.', data.error || 'unauthorized');
  }
  if (!response.ok || data.ok === false) {
    const messages = {
      insufficient_credits: 'No tienes créditos suficientes.',
      paid_execution_not_authorized: 'La ejecución de inferencia pagada no está autorizada.',
      no_compatible_provider: 'No hay un proveedor de inferencia compatible configurado.',
      credit_pricing_not_configured: 'El precio de los créditos aún no está configurado.',
      active_subscription_exists_use_renewal_or_support: 'Ya existe una suscripción activa.',
      plan_credit_allowance_not_configured: 'Este plan no tiene una asignación de créditos válida.'
    };
    throw new ApiError(response.status, messages[data.error] || data.error || 'La API rechazó la solicitud.', data.error);
  }
  return data;
}
let legacyCreditPurchaseIntentKey = null;
const unsupported = feature => { throw new ApiError(501, feature + ' todavía no tiene un endpoint disponible en el backend.', 'backend_endpoint_missing'); };
const firstSubscription = async () => {
  const r = await request(CFG.endpoints.subscription);
  const rows = r.subscriptions || [];
  return rows.find(x => ['active', 'past_due'].includes(String(x.status))) || rows[0] || null;
};
async function api(key, o = {}) {
  const method = String(o.method || 'GET').toUpperCase();
  const path = o.path || '';
  if (key === 'me') {
    const r = await request(CFG.endpoints.me);
    const u = r.user || {};
    const [health, inference, core, billing] = await Promise.all([
      request('/health').catch(() => ({ ok: false })),
      request('/inference/status').catch(() => ({ provider: { configured: false } })),
      request('/core/license').catch(() => ({ status: 'unavailable' })),
      request('/billing/credits').catch(() => ({ ok: false }))
    ]);
    const services = [
      { name: 'API de AXYRON', status: health.ok ? 'ok' : 'down' },
      { name: 'Inferencia IA', status: inference.provider?.configured ? 'ok' : 'warn' },
      { name: 'AXYRON Core', status: core.status === 'active' ? 'ok' : 'warn' },
      { name: 'Facturación', status: billing.ok ? 'ok' : 'warn' }
    ];
    return { id: u.id, name: u.displayName || u.email || 'Usuario', email: u.email || '', role: u.role, status: u.status, session: 'Activa', emailVerifiedAt: u.emailVerifiedAt, services };
  }
  if (key === 'credits') {
    const [r, pricing] = await Promise.all([
      request(CFG.endpoints.credits),
      request('/billing/pricing').catch(() => null)
    ]);
    const unitPriceCents = Number(pricing?.unitPriceCents);
    return {
      balance: Number(r.balance), used: null, purchased: null, included: null, received: null, lowThreshold: null,
      unitPriceCents: Number.isSafeInteger(unitPriceCents) && unitPriceCents > 0 ? unitPriceCents : null,
      currency: pricing?.currency || 'USD'
    };
  }
  if (key === 'ledger') {
    const r = await request('/billing/credits/ledger');
    return {
      entries: (r.entries || []).map(x => ({
        id: x.id,
        type: x.type,
        source: x.source,
        amount: Number(x.amount),
        balanceAfter: x.balance_after ?? x.balanceAfter ?? null,
        refType: x.ref_type ?? x.refType ?? '',
        refId: x.ref_id ?? x.refId ?? '',
        meta: x.meta_json ?? x.metaJson ?? null,
        date: x.created_at ?? x.createdAt
      }))
    };
  }
  if (key === 'conversations') {
    const r = await request('/chat/conversations');
    return {
      items: (r.conversations || []).map(x => ({
        id: x.id,
        title: x.title || 'Nueva conversación',
        date: x.created_at || x.createdAt
      }))
    };
  }
  if (key === 'conversation') {
    const id = String(o.path || '').replace(/^\//, '');
    if (!id) unsupported('La consulta de la conversación');
    const r = await request('/chat/conversations/' + encodeURIComponent(id) + '/messages');
    return {
      id,
      messages: (r.messages || []).map(x => ({
        id: x.id,
        role: x.role,
        content: x.content,
        date: x.created_at || x.createdAt
      }))
    };
  }
  if (key === 'subscription') {
    if (method !== 'GET') {
      const sub = await firstSubscription();
      if (method === 'DELETE') {
        if (!sub) throw new ApiError(404, 'No tienes una suscripción que se pueda cancelar.', 'subscription_not_found');
        return request('/billing/subscriptions/' + encodeURIComponent(sub.id) + '/cancel', { method: 'POST' });
      }
      if (method === 'POST' && path === '/renew') {
        if (!sub || !sub.id) throw new ApiError(404, 'No tienes una suscripción renovable.', 'subscription_not_found');
        const result = await request('/billing/subscriptions/' + encodeURIComponent(sub.id) + '/renew-intent', { method: 'POST' });
        if (!result.paymentUrl) throw new ApiError(503, 'La factura de renovación se creó, pero QvaPay no devolvió un enlace de pago.', result.providerStatus || 'payment_url_missing');
        return { ...result, url: result.paymentUrl };
      }
      if (method === 'PATCH' && o.body?.plan) {
        if (sub && ['active', 'past_due'].includes(String(sub.status))) {
          throw new ApiError(409, 'El backend todavía no admite cambios de plan sobre una suscripción activa. La renovación disponible conserva el plan actual.', 'plan_change_not_supported');
        }
        const result = await request('/billing/subscriptions/checkout', { method: 'POST', body: { planId: String(o.body.plan) } });
        if (!result.paymentUrl) throw new ApiError(503, 'La factura se creó, pero QvaPay no devolvió un enlace de pago. Estado: ' + (result.providerStatus || 'desconocido') + '.', result.providerStatus || 'payment_url_missing');
        return { ...result, url: result.paymentUrl };
      }
      unsupported('La modificación del plan');
    }
    const s = await firstSubscription();
    if (!s) return { plan: 'Sin suscripción', price: null, currency: 'USD', period: '', status: 'Inactiva', start: null, renewal: null, credits: null, core: '—', id: null };
    return {
      id: s.id, planId: s.plan_id || s.planId || '', plan: s.plan_name || s.planName || s.plan_id || s.planId || '',
      price: Number(s.price_cents ?? s.priceCents ?? 0) / 100,
      currency: s.currency || 'USD', period: s.interval || 'mensual', status: s.status,
      start: s.created_at || s.createdAt || null,
      renewal: s.current_period_end || s.currentPeriodEnd || null,
      credits: Number(s.included_credits ?? s.includedCredits ?? 0), core: 'Según los permisos del plan',
      autoRenew: false, autoRenewSupported: false, cancelable: ['active', 'past_due'].includes(String(s.status))
    };
  }
  if (key === 'plans') {
    const r = await request('/billing/public-plans');
    return { items: (r.plans || []).map(p => ({
      id: p.id, name: p.name, price: Number(p.price_cents ?? p.priceCents ?? 0) / 100,
      currency: p.currency || 'USD', period: p.interval || 'mensual',
      credits: Number(p.included_credits ?? p.includedCredits ?? 0), core: 'Según los permisos del plan'
    })) };
  }
  if (key === 'invoices') {
    const r = await request(CFG.endpoints.invoices);
    return { invoices: (r.invoices || []).map(i => {
      const raw = i.meta_json ?? i.metaJson;
      let meta = {};
      try { meta = typeof raw === 'string' ? JSON.parse(raw) : (raw || {}); } catch {}
      const candidate = meta.paymentUrl;
      let paymentUrl = '';
      try {
        const u = new URL(candidate);
        if (u.protocol === 'https:') paymentUrl = u.href;
      } catch {}
      return {
        id: i.id, date: i.created_at || i.createdAt, amount: Number(i.amount_cents ?? i.amountCents ?? 0) / 100,
        currency: i.currency || 'USD', status: i.status, url: paymentUrl,
        provider: i.provider || '—', kind: i.kind || '—',
        providerStatus: meta.providerStatus || '', credits: Number.isFinite(Number(meta.credits)) ? Number(meta.credits) : null
      };
    }), payments: [], methods: [] };
  }
  if (key === 'usage') {
    const r = await request('/inference/jobs');
    const jobs = r.jobs || [];
    const days = Math.max(1, Math.min(90, Number(o.query?.days || 30)));
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const points = Array.from({ length: days }, (_, i) => {
      const d = new Date(today.getTime() - (days - 1 - i) * 86400000);
      const key = d.toISOString().slice(0, 10);
      const same = jobs.filter(j => String(j.created_at || j.createdAt || '').slice(0, 10) === key);
      return { d: key, credits: same.reduce((sum, j) => sum + Number(j.consumed_credits ?? j.consumedCredits ?? 0), 0), inf: same.length };
    });
    const groups = new Map();
    for (const job of jobs) {
      const name = String(job.modelName || 'Modelo no especificado');
      groups.set(name, (groups.get(name) || 0) + Number(job.consumed_credits ?? job.consumedCredits ?? 0));
    }
    return { points, byModel: [...groups].map(([name, credits]) => ({ name, credits })) };
  }
  if (key === 'notifications') {
    if (method === 'POST') {
      if (o.body?.readAll) return request('/auth/notifications/read-all', { method: 'POST' });
      const id = String(o.path || '').replace(/^\//, '');
      if (!id) unsupported('La actualización de notificaciones');
      return request('/auth/notifications/' + encodeURIComponent(id) + '/read', { method: 'POST' });
    }
    const r = await request('/auth/notifications');
    return { items: (r.notifications || []).map(x => ({
      id: x.id, title: x.title, message: x.message, href: x.href || '',
      read: !!(x.read_at || x.readAt), date: x.created_at || x.createdAt
    })), unreadCount: Number(r.unreadCount || 0) };
  }
  if (key === 'activity') {
    const r = await request(CFG.endpoints.activity);
    const all = (r.activity || []).map((a, i) => {
      const action = String(a.action || '').toLowerCase();
      const type = /login|oauth_login/.test(action) ? 'login'
        : /inference/.test(action) ? 'inference'
        : /invoice|credit.*purchase/.test(action) ? 'purchase'
        : /subscription/.test(action) ? 'plan'
        : /core/.test(action) ? 'core'
        : /device|installation/.test(action) ? 'device'
        : /password|session|security/.test(action) ? 'security' : 'account';
      return {
        id: a.id || String(i), date: a.created_at || a.createdAt, type,
        desc: [a.action, a.target_type || a.targetType, a.target_id || a.targetId].filter(Boolean).join(' · ')
      };
    });
    const page = Math.max(1, Number(o.query?.page || 1)), limit = Math.max(1, Math.min(100, Number(o.query?.limit || 10)));
    const type = o.query?.type;
    const filtered = type ? all.filter(x => x.type === type) : all;
    return { total: filtered.length, items: filtered.slice((page - 1) * limit, page * limit) };
  }
  if (key === 'sessions') {
    if (method === 'GET') {
      const r = await request(CFG.endpoints.sessions);
      return { items: (r.sessions || []).map(s => ({
        id: s.id, device: s.current ? 'Sesión actual' : 'Otra sesión',
        ip: 'No disponible', last: s.created_at || s.createdAt, current: !!s.current,
        expiresAt: s.expires_at || s.expiresAt, revokedAt: s.revoked_at || s.revokedAt
      })) };
    }
    if (path === '/others') {
      const current = await request('/auth/sessions');
      const others = (current.sessions || []).filter(s => !s.current && !(s.revoked_at || s.revokedAt));
      for (const session of others) await request('/auth/sessions/' + encodeURIComponent(session.id), { method: 'DELETE' });
      return { ok: true, revoked: others.length };
    }
    if (path === '/current') {
      const result = await request('/auth/logout', { method: 'POST' });
      clearAuth();
      return result;
    }
    const id = path.replace(/^\//, '');
    if (id) return request('/auth/sessions/' + encodeURIComponent(id), { method: 'DELETE' });
    unsupported('La gestión de sesiones');
  }
  if (key === 'core' || key === 'devices') {
    if (key === 'devices' && method === 'DELETE') {
      const id = path.replace(/^\//, '');
      if (!id) unsupported('La revocación del dispositivo');
      return request('/core/installations/' + encodeURIComponent(id), { method: 'DELETE' });
    }
    const r = await request('/core/license');
    const installs = r.installations || [];
    if (key === 'devices') return { items: installs.map(x => ({
      id: x.id, name: x.device_name || x.deviceName || x.device_id || x.deviceId,
      os: x.platform || '—', last: x.last_seen_at || x.lastSeenAt || x.created_at || x.createdAt,
      authorized: x.status === 'active'
    })) };
    return {
      status: r.status || 'unavailable',
      reason: r.reason || null,
      planId: r.planId || null,
      subscriptionId: r.subscriptionId || null,
      expiresAt: r.expiresAt || null,
      maxDevices: r.maxDevices != null && Number.isFinite(Number(r.maxDevices)) ? Number(r.maxDevices) : null,
      offlineGraceHours: r.offlineGraceHours != null && Number.isFinite(Number(r.offlineGraceHours)) ? Number(r.offlineGraceHours) : null,
      installerUrl: '',
      activations: { used: installs.filter(x => x.status === 'active').length, max: r.maxDevices != null && Number.isFinite(Number(r.maxDevices)) ? Number(r.maxDevices) : null },
      instances: installs.map(x => ({ id: x.id, name: x.device_name || x.deviceName || x.device_id || x.deviceId, platform: x.platform || '—', version: x.core_version || x.coreVersion || '—', last: x.last_seen_at || x.lastSeenAt || x.created_at || x.createdAt, status: x.status })),
      licenses: r.status === 'active' ? [{ id: r.subscriptionId, key: r.subscriptionId, expires: r.expiresAt, status: 'Activa' }] : []
    };
  }
  if (key === 'account') {
    if (method === 'GET') {
      const r = await request('/auth/me'), u = r.user || {};
      return { name: u.displayName || '', email: u.email || '', emailVerified: !!(u.emailVerifiedAt || u.email_verified_at), createdAt: u.createdAt || u.created_at || null, phone: '', lang: 'es', providers: {}, mfa: { supported: false, enabled: false }, prefs: {} };
    }
    if (method === 'PATCH' || method === 'PUT') {
      const displayName = o.body?.name ?? o.body?.displayName;
      if (!displayName || String(displayName).trim().length < 1) throw new ApiError(400, 'Escribe un nombre visible válido.', 'invalid_profile');
      if (o.body?.email) {
        const current = await request('/auth/me');
        if (o.body.email !== current.user?.email) throw new ApiError(501, 'El backend no permite cambiar el correo desde el perfil.', 'backend_endpoint_missing');
      }
      return request('/auth/profile', { method: 'PATCH', body: { displayName: String(displayName).trim() } });
    }
    unsupported('Esta acción de cuenta');
  }
  if (key === 'models') {
    const r = await request('/chat/models');
    return { items: (r.models || []).map(m => ({
      id: m.id, name: m.name || m.id, provider: null,
      category: m.automatic ? 'Selección automática' : 'Modelo disponible',
      desc: m.automatic ? 'El backend selecciona un modelo compatible según la solicitud.' : 'Modelo disponible para usar en AXYRON.',
      caps: ['Texto'], ctx: m.contextLength ?? null, cost: null, status: 'ok',
      automatic: !!m.automatic, pricing: m.customerPricing || null
    })) };
  }
  if (key === 'jobs') {
    const r = await request('/inference/jobs');
    return { items: (r.jobs || []).map(j => ({
      id: j.id, status: j.status, modelName: j.modelName || 'Modelo no especificado',
      estimated: j.estimated_cost_credits ?? j.estimatedCostCredits ?? null,
      reserved: j.reserved_credits ?? j.reservedCredits ?? null,
      consumed: j.consumed_credits ?? j.consumedCredits ?? null,
      error: j.error || '', created: j.created_at || j.createdAt,
      updated: j.updated_at || j.updatedAt
    })) };
  }
  if (key === 'job') {
    const id = String(o.path || '').replace(/^\//, '');
    if (!id) unsupported('La consulta del trabajo');
    if (method === 'POST' && o.body?.action === 'sync') return request('/inference/jobs/' + encodeURIComponent(id) + '/sync', { method: 'POST' });
    if (method === 'POST' && o.body?.action === 'cancel') return request('/inference/jobs/' + encodeURIComponent(id) + '/cancel', { method: 'POST' });
    return request('/inference/jobs/' + encodeURIComponent(id));
  }
  if (key === 'inference' && method === 'POST') {
    const created = await request('/chat/conversations', { method: 'POST', body: { title: String(o.body?.prompt || 'Inferencia').slice(0, 120) } });
    const id = created.conversation?.id;
    if (!id) throw new ApiError(502, 'La API no devolvió el identificador de conversación.', 'invalid_api_response');
    const sent = await request('/chat/conversations/' + encodeURIComponent(id) + '/messages', {
      method: 'POST', body: { content: String(o.body?.prompt || ''), modelId: String(o.body?.model || 'auto-model'), maxTokens: 256, temperature: 0.2 }
    });
    return { ...sent, conversationId: id };
  }
  if (key === 'tickets') {
    const id = String(path || '').replace(/^\//, '');
    if (method === 'GET' && id) {
      const r = await request('/support/tickets/' + encodeURIComponent(id));
      const t = r.ticket || {};
      return {
        ticket: {
          id: t.id, subject: t.subject || '—', priority: t.priority || 'normal',
          status: t.status || 'open', createdAt: t.createdAt || t.created_at,
          updatedAt: t.updatedAt || t.updated_at,
          category: t.category || 'general', refundStatus: t.refundRequest?.status || t.refundStatus || null,
          refundInvoiceId: t.refundRequest?.invoiceId || t.refundInvoiceId || null,
          refundReason: t.refundRequest?.requestReason || '', refundDecisionReason: t.refundRequest?.decisionReason || ''
        },
        messages: (r.messages || []).map(m => ({
          id: m.id, author: m.authorEmail || 'Soporte',
          body: m.body || '', date: m.createdAt || m.created_at
        }))
      };
    }
    if (method === 'GET') {
      const r = await request('/support/tickets');
      return { items: (r.tickets || []).map(t => ({
        id: t.id, subject: t.subject || '—', priority: t.priority || 'normal',
        status: t.status || 'open', date: t.createdAt || t.created_at,
        updated: t.updatedAt || t.updated_at, category: t.category || 'general',
        refundStatus: t.refundStatus || null, refundInvoiceId: t.refundInvoiceId || null
      })) };
    }
    if (method === 'POST' && /\/replies$/.test(path)) {
      const ticketId = id.replace(/\/replies$/, '');
      const message = String(o.body?.message || '').trim();
      if (!ticketId || message.length < 2 || message.length > 5000) throw new ApiError(400, 'La respuesta debe tener entre 2 y 5000 caracteres.', 'invalid_input');
      return request('/support/tickets/' + encodeURIComponent(ticketId) + '/replies', { method: 'POST', body: { message } });
    }
    if (method === 'POST') {
      const subject = String(o.body?.subject || '').trim();
      const message = String(o.body?.message || '').trim();
      const priority = String(o.body?.priority || 'normal');
      const refundInvoiceId = String(o.body?.refundInvoiceId || '').trim();
      const refundReason = String(o.body?.refundReason || '').trim();
      if (subject.length < 5 || subject.length > 160 || message.length < 10 || message.length > 5000 || !['low', 'normal', 'high', 'urgent'].includes(priority)) {
        throw new ApiError(400, 'El asunto debe tener 5–160 caracteres y el mensaje 10–5000 caracteres.', 'invalid_input');
      }
      if ((refundInvoiceId && (!/^[0-9a-f-]{36}$/i.test(refundInvoiceId) || refundReason.length < 10 || refundReason.length > 2000)) || (!refundInvoiceId && refundReason)) {
        throw new ApiError(400, 'Para solicitar un reembolso, selecciona una factura y explica el motivo (10–2000 caracteres).', 'invalid_refund_request');
      }
      return request('/support/tickets', { method: 'POST', body: { subject, message, priority, ...(refundInvoiceId ? { refundRequest: { invoiceId: refundInvoiceId, reason: refundReason } } : {}) } });
    }
    throw new ApiError(405, 'Operación de ticket no permitida.', 'method_not_allowed');
  }
  if (key === 'packs') unsupported('Los paquetes de créditos');
  if (key === 'checkout' && method === 'POST') {
    if (o.body?.portal) unsupported('El portal de pagos y métodos de pago');
    const credits = Number(o.body?.credits);
    if (!Number.isSafeInteger(credits) || credits < 1 || credits > 100000) throw new ApiError(400, 'Indica una cantidad de créditos válida.', 'invalid_input');
    const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : String(Date.now()) + '-' + Math.random().toString(36).slice(2);
    const idempotencyKey = legacyCreditPurchaseIntentKey || ('legacy-credit-purchase-' + id);
    legacyCreditPurchaseIntentKey = idempotencyKey;
    const r = await request('/billing/credits/purchase-intent', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: { credits, description: 'AXYRON ATOMIC - compra de créditos' }
    });
    if (!r.paymentUrl) throw new ApiError(503, 'La orden quedó registrada, pero QvaPay no devolvió un enlace de pago. Estado: ' + (r.providerStatus || 'desconocido') + '.', r.providerStatus || 'payment_url_missing');
    legacyCreditPurchaseIntentKey = null;
    return { ...r, url: r.paymentUrl };
  }
  unsupported('La función ' + key);
}

export { CFG, DEMO, api };
