/* AXYRON ATOMIC — conexión real del panel Admin con la API principal.
   No contiene datos simulados. Las funciones sin endpoint administrativo
   disponible fallan explícitamente en lugar de mostrar información ficticia. */
const CFG = {
  // Railway preview hosts serve the API through the same-origin /api proxy;
  // the custom hosts keep the public API origin.
  apiBase: (() => {
    try {
      if (/(^|\.)up\.railway\.app$/i.test(location.hostname)) return "";
    } catch { /* non-browser context */ }
    return 'https://api.axyronatomic.com';
  })(),
  loginUrl: 'login.html',
  endpoints: {
    me: '/auth/me',
    adminSummary: '/admin/summary',
    notifications: '/auth/notifications',
    models: '/chat/models',
    health: '/health',
    systemStatus: '/system/status',
    inferenceStatus: '/inference/status',
    logout: '/auth/logout'
  }
};
const DEMO = false;
const TOKEN_KEYS = ['axyron_token', 'axyron.token'];

class ApiError extends Error {
  constructor(status, message, code) {
    super(message || code || 'Error de API');
    this.status = status;
    this.code = code || '';
  }
}
function authToken() {
  try {
    for (const key of TOKEN_KEYS) {
      const token = localStorage.getItem(key);
      if (token) return token;
    }
  } catch {}
  return null;
}
function clearAuth() {
  try { for (const key of TOKEN_KEYS) localStorage.removeItem(key); } catch {}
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
  if (options.allowErrorResponse) return { ...data, httpStatus: response.status };
  if (!response.ok || data.ok === false) {
    const message = data.error || 'La API rechazó la solicitud.';
    throw new ApiError(response.status, message, message);
  }
  return options.includeHttpStatus ? { ...data, httpStatus: response.status } : data;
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
  active: 'Activo', revoked: 'Revocada', suspended: 'Suspendido', blocked: 'Bloqueado',
  paid: 'Completado', pending: 'Pendiente', failed: 'Fallido',
  canceled: 'Cancelado', expired: 'Vencido', succeeded: 'Completado',
  queued: 'En cola', running: 'En ejecución', reserved: 'Reservado'
}[String(v || '').toLowerCase()] || String(v || '—'));
const summaryCache = new Map();
async function summary(days = 30, force = false) {
  const windowDays = [7, 30, 90].includes(Number(days)) ? Number(days) : 30;
  if (!summaryCache.has(windowDays) || force) summaryCache.set(windowDays, await request(CFG.endpoints.adminSummary + '?days=' + windowDays));
  return summaryCache.get(windowDays);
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
    id: pick(u, 'id', 'user_id', 'userId') || '',
    name: u.display_name || u.displayName || u.email || '—',
    email: u.email || '—',
    plan: activePlanByUser.get(u.id) || '—',
    status: statusLabel(u.status),
    credits: pick(u, 'credits') == null ? null : Number(u.credits),
    joined: dateValue(pick(u, 'created_at', 'createdAt')),
    last: dateValue(pick(u, 'lastLoginAt', 'last_login_at'))
  }));
}
function normalizeSubscriptions(rows, users, plans) {
  const userById = new Map(users.map(u => [u.id, u.email]));
  const planById = new Map(plans.map(p => [p.id, p]));
  return (rows || []).map(s => {
    const plan = planById.get(pick(s, 'plan_id', 'planId'));
    return ({
    id: s.id,
    userId: pick(s, 'user_id', 'userId') || '—',
    user: userById.get(pick(s, 'user_id', 'userId')) || pick(s, 'user_id', 'userId') || '—',
    plan: plan?.name || pick(s, 'plan_id', 'planId') || '—',
    status: statusLabel(s.status),
    rawStatus: String(s.status || '').toLowerCase(),
    price: plan && pick(plan, 'price_cents', 'priceCents') != null ? Number(pick(plan, 'price_cents', 'priceCents')) / 100 : null,
    renewal: dateValue(pick(s, 'current_period_end', 'currentPeriodEnd'))
  });
  });
}
function normalizeInvoices(rows, users) {
  const userById = new Map(users.map(u => [u.id, u.email]));
  return (rows || []).map(i => {
    let meta = {};
    try { const rawMeta = pick(i, 'meta_json', 'metaJson'); meta = typeof rawMeta === 'string' ? JSON.parse(rawMeta) : (rawMeta || {}); } catch {}
    const refund = meta.refund && typeof meta.refund === 'object' ? meta.refund : null;
    return {
      id: i.id,
      date: dateValue(pick(i, 'created_at', 'createdAt')),
      user: userById.get(pick(i, 'user_id', 'userId')) || pick(i, 'user_id', 'userId') || '—',
      amount: pick(i, 'amount_cents', 'amountCents') == null ? null : Number(pick(i, 'amount_cents', 'amountCents')) / 100,
      currency: pick(i, 'currency'),
      method: pick(i, 'provider') || '—',
      status: refund?.status === 'recorded_externally' ? 'Reembolsado' : refund?.status === 'pending_credit_review' ? 'Revisión de créditos' : statusLabel(i.status),
      rawStatus: String(i.status || '').toLowerCase(),
      kind: pick(i, 'kind'),
      provider: pick(i, 'provider'),
      providerInvoiceId: pick(i, 'provider_invoice_id', 'providerInvoiceId'),
      refunded: refund?.status === 'recorded_externally',
      refundPending: refund?.status === 'pending_credit_review',
      refundReference: refund?.reference || ''
    };
  });
}
function normalizeJobs(rows, users) {
  const userById = new Map(users.map(u => [u.id, u.email]));
  return (rows || []).map(j => {
    let req = {};
    try { req = typeof j.request_json === 'string' ? JSON.parse(j.request_json) : (j.requestJson || {}); } catch {}
    const modelRequest = req && typeof req.req === 'object' && req.req !== null ? req.req : req;
    return {
      id: j.id,
      date: dateValue(pick(j, 'created_at', 'createdAt')),
      user: userById.get(pick(j, 'user_id', 'userId')) || pick(j, 'user_id', 'userId') || '—',
      model: pick(modelRequest, 'providerModelId', 'modelRef') || '—',
      tokens: pick(j, 'total_tokens', 'totalTokens') == null ? null : Number(pick(j, 'total_tokens', 'totalTokens')),
      credits: pick(j, 'consumed_credits', 'consumedCredits') == null ? null : Number(pick(j, 'consumed_credits', 'consumedCredits')),
      latency: (() => {
        const started = pick(j, 'running_at', 'runningAt');
        const finished = pick(j, 'settled_at', 'settledAt');
        if (started == null || finished == null) return null;
        const elapsed = new Date(finished).getTime() - new Date(started).getTime();
        return Number.isFinite(elapsed) && elapsed >= 0 ? Math.round(elapsed) : null;
      })(),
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
      admin: pick(a, 'actorEmail', 'actor_email') || pick(a, 'actor_user_id', 'actorUserId') || 'Sistema',
      action: a.action || '—',
      target: [pick(a, 'target_type', 'targetType'), pick(a, 'target_id', 'targetId')].filter(Boolean).join(': ') || '—',
      result: (() => {
        if (a.action === 'support.ticket_replied') return meta.messageId ? 'Respuesta enviada' : 'Respuesta registrada';
        if (a.action === 'support.ticket_status_changed') {
          const labels = { open: 'Abierto', pending: 'En espera', resolved: 'Resuelto' };
          return meta.status ? 'Estado: ' + (labels[String(meta.status)] || String(meta.status)) : 'Cambio de estado registrado';
        }
        return pick(meta, 'status') || pick(meta, 'kind') || pick(meta, 'audience') || '—';
      })(),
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
  if (key === 'notifications' && method === 'GET') {
    const r = await request('/auth/notifications');
    return {
      items: (r.notifications || []).map(x => ({
        id: String(x.id || ''),
        kind: String(x.kind || 'info'),
        title: String(x.title || 'Notificación'),
        message: String(x.message || ''),
        date: dateValue(x.created_at || x.createdAt),
        readAt: dateValue(x.read_at || x.readAt),
        href: String(x.href || '')
      })).filter(x => x.id),
      unreadCount: r.unreadCount == null ? null : Number(r.unreadCount)
    };
  }
  if (key === 'notifications' && method === 'POST' && path === '/read-all') {
    return request('/auth/notifications/read-all', { method: 'POST' });
  }
  if (key === 'notifications' && method === 'POST' && path.startsWith('/')) {
    const id = path.slice(1);
    if (!id || id.length > 256) throw new ApiError(400, 'Notificación no válida.', 'invalid_notification_id');
    return request('/auth/notifications/' + encodeURIComponent(id) + '/read', { method: 'POST' });
  }
  if (key === 'notificationOutbox' && method === 'GET') {
    const status = String(o.query?.status || '').trim();
    const allowedStatuses = ['', 'pending', 'processing', 'delivered', 'dead_letter'];
    const limit = Number(o.query?.limit || 50), offset = Number(o.query?.offset || 0);
    if (!allowedStatuses.includes(status) || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
        !Number.isInteger(offset) || offset < 0 || offset > 10000) {
      throw new ApiError(400, 'Filtro o paginación de la cola no válidos.', 'invalid_input');
    }
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (status) params.set('status', status);
    const r = await request('/admin/support/notification-outbox?' + params.toString());
    return {
      summary: r.summary || {},
      filter: r.filter || null,
      limit: Number(r.limit || limit),
      offset: Number(r.offset || offset),
      events: (r.events || []).map(event => ({
        id: event.id, kind: event.kind || '—', audience: event.audience || '—',
        status: event.status || '—', attempts: event.attempts == null ? null : Number(event.attempts),
        availableAt: dateValue(event.availableAt), createdAt: dateValue(event.createdAt),
        processedAt: dateValue(event.processedAt)
      }))
    };
  }
  if (key === 'notificationOutbox' && method === 'POST' && path.startsWith('/retry/')) {
    const id = path.slice('/retry/'.length);
    if (!id || id.length > 256) throw new ApiError(400, 'Evento de notificación no válido.', 'invalid_input');
    return request('/admin/support/notification-outbox/' + encodeURIComponent(id) + '/retry', { method: 'POST' });
  }
  if (key === 'tickets' && method === 'GET' && path) {
    const id = path.startsWith('/') ? path.slice(1) : path;
    const [r, audit] = await Promise.all([
      request('/admin/support/tickets/' + encodeURIComponent(id)),
      request('/admin/support/tickets/' + encodeURIComponent(id) + '/audit')
    ]);
    const t = r.ticket || {};
    return {
      ticket: {
        id: t.id, user: t.email || t.userId || '—', subject: t.subject || '—',
        priority: ({ low: 'Baja', normal: 'Normal', high: 'Alta', urgent: 'Urgente' })[t.priority] || t.priority,
        status: ({ open: 'Abierto', pending: 'En espera', resolved: 'Resuelto' })[t.status] || t.status,
        refundRequest: t.refundRequest ? {
          invoiceId: t.refundRequest.invoiceId, status: t.refundRequest.status,
          requestReason: t.refundRequest.requestReason || '', decisionReason: t.refundRequest.decisionReason || '',
          externalRefundReference: t.refundRequest.externalRefundReference || ''
        } : null
      },
      messages: (r.messages || []).map(m => ({
        author: m.authorEmail || (m.userId ? 'Usuario' : 'Sistema'),
        body: m.body || '', date: dateValue(m.createdAt), internal: m.isInternal === true
      })),
      audit: (audit.items || []).map(a => {
        let meta = {};
        try { meta = typeof a.metaJson === 'string' ? JSON.parse(a.metaJson) : (a.metaJson || {}); } catch {}
        return {
          id: a.id,
          action: a.action || '—',
          actor: a.actorEmail || a.actorUserId || 'Sistema',
          date: dateValue(a.createdAt),
          result: pick(meta, 'status') || pick(meta, 'kind') || pick(meta, 'audience') || '—'
        };
      })
    };
  }
  if (key === 'tickets' && method === 'GET') {
    const r = await request('/admin/support/tickets?limit=100');
    const rows = (r.tickets || []).map(t => ({
      id: t.id, user: t.email || t.userId || '—', subject: t.subject || '—',
      priority: ({ low: 'Baja', normal: 'Normal', high: 'Alta', urgent: 'Urgente' })[t.priority] || t.priority,
      status: ({ open: 'Abierto', pending: 'En espera', resolved: 'Resuelto' })[t.status] || t.status,
      refundStatus: t.refundStatus || null,
      date: dateValue(t.createdAt), updated: dateValue(t.updatedAt)
    }));
    return paginate(rows, o.query || {});
  }
  if (key === 'tickets' && method === 'POST' && path.endsWith('/refund-decision')) {
    const id = path.startsWith('/') ? path.slice(1, -16) : path.slice(0, -16);
    const decision = String(o.body?.decision || '');
    const reason = String(o.body?.reason || '').trim();
    if (!id || !['approved', 'rejected'].includes(decision) || reason.length < 5 || reason.length > 1000) {
      throw new ApiError(400, 'Decisión y motivo administrativo obligatorios.', 'invalid_input');
    }
    return request('/admin/support/tickets/' + encodeURIComponent(id) + '/refund-decision', { method: 'POST', body: { decision, reason } });
  }
  if (key === 'tickets' && method === 'POST' && path.endsWith('/replies')) {
    const id = path.startsWith('/') ? path.slice(1, -8) : path.slice(0, -8);
    const message = String(o.body?.message || '').trim();
    if (!id || message.length < 2 || message.length > 5000) throw new ApiError(400, 'La respuesta debe tener entre 2 y 5000 caracteres.', 'invalid_input');
    return request('/admin/support/tickets/' + encodeURIComponent(id) + '/replies', { method: 'POST', body: { message } });
  }
  if (key === 'tickets' && method === 'PATCH') {
    const id = path.startsWith('/') ? path.slice(1) : path;
    const status = String(o.body?.status || '').toLowerCase();
    if (!id || !['open', 'pending', 'resolved'].includes(status)) throw new ApiError(400, 'Estado de ticket no válido.', 'invalid_input');
    return request('/admin/support/tickets/' + encodeURIComponent(id), { method: 'PATCH', body: { status } });
  }
  if (key === 'users' && method === 'PATCH') {
    const id = path.replace(/^\//, '');
    const rawStatus = String(o.body?.status || '').toLowerCase();
    const status = rawStatus === 'activo' ? 'active' : rawStatus === 'suspendido' ? 'suspended' : rawStatus === 'bloqueado' ? 'blocked' : '';
    if (!id || !status) throw new ApiError(400, 'Estado de usuario no válido.', 'invalid_input');
    const result = await request('/admin/users/' + encodeURIComponent(id) + '/status', {
      method: 'POST',
      body: { status, ...(o.body?.reason ? { reason: String(o.body.reason) } : {}) }
    });
    summaryCache.clear();
    return result;
  }
  if (key === 'ledger' && method === 'POST') {
    const emailOrId = String(o.body?.user || '').trim();
    const rawAmount = Number(o.body?.amount);
    const direction = String(o.body?.direction || 'add');
    const amount = Math.abs(rawAmount) * (direction === 'remove' ? -1 : 1);
    const reason = String(o.body?.reason || '').trim();
    if (!Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > 1000000) throw new ApiError(400, 'Indica una cantidad entera entre 1 y 1.000.000.', 'invalid_adjustment');
    if (reason.length < 3) throw new ApiError(400, 'El motivo debe tener al menos 3 caracteres.', 'invalid_reason');
    const lookup = await request('/admin/users/lookup?q=' + encodeURIComponent(emailOrId));
    const target = lookup?.user;
    if (!target?.id) throw new ApiError(404, 'No se encontró una cuenta con ese ID o correo exacto.', 'user_not_found');
    const idempotencyKey = 'admin-' + crypto.randomUUID();
    const result = await request('/admin/credits/adjust', {
      method: 'POST',
      body: { userId: target.id, amount, reason },
      headers: { 'Idempotency-Key': idempotencyKey }
    });
    summaryCache.clear();
    return result;
  }
  if (key === 'payments' && method === 'POST' && path.endsWith('/chargeback')) {
    const id = path.slice(1, -11);
    if (!id || !['open', 'won', 'lost'].includes(String(o.body?.decision || ''))) throw new ApiError(400, 'Decisión o factura no válidas.', 'invalid_input');
    const externalReference = String(o.body?.externalReference || '').trim();
    const reason = String(o.body?.reason || '').trim();
    const evidenceReference = String(o.body?.evidenceReference || '').trim();
    if (externalReference.length < 6 || externalReference.length > 200 || reason.length < 3 || reason.length > 1000 || (evidenceReference && (evidenceReference.length < 6 || evidenceReference.length > 500))) {
      throw new ApiError(400, 'Referencia, motivo o evidencia no válidos.', 'invalid_input');
    }
    const result = await request('/admin/invoices/' + encodeURIComponent(id) + '/chargeback', {
      method: 'POST', body: { decision: o.body.decision, externalReference, reason, ...(evidenceReference ? { evidenceReference } : {}) }
    });
    summaryCache.clear();
    return result;
  }
  if (key === 'payments' && method === 'POST' && path.endsWith('/refund')) {
    const id = path.slice(1, -7);
    const ticketId = String(o.body?.ticketId || '').trim();
    const externalRefundReference = String(o.body?.externalRefundReference || '').trim();
    const reason = String(o.body?.reason || '').trim();
    if (!id || !ticketId || externalRefundReference.length < 6 || externalRefundReference.length > 200 || reason.length < 3 || reason.length > 500) {
      throw new ApiError(400, 'Ticket aprobado, referencia externa y motivo son obligatorios.', 'invalid_input');
    }
    const result = await request('/admin/invoices/' + encodeURIComponent(id) + '/refund', {
      method: 'POST', body: { ticketId, externalRefundReference, reason }
    });
    summaryCache.clear();
    return result;
  }
  if (key === 'payments' && method === 'POST' && /\/reconcile$/.test(path)) {
    const id = path.replace(/^\//, '').replace(/\/reconcile$/, '');
    if (!id) throw new ApiError(400, 'Factura no válida.', 'invalid_input');
    const result = await request('/admin/invoices/' + encodeURIComponent(id) + '/reconcile', { method: 'POST', body: o.body });
    summaryCache.clear();
    return result;
  }
  if (key === 'ledger' && method === 'GET') {
    const [r, reconciliation, inferenceReconciliation] = await Promise.all([
      request('/admin/credits/ledger?limit=100'),
      request('/admin/credits/reconciliation').catch(() => null),
      request('/admin/credits/inference-reconciliation').catch(() => null)
    ]);
    const rows = (r.entries || []).map(entry => {
      let meta = {};
      try { meta = typeof entry.meta_json === 'string' ? JSON.parse(entry.meta_json) : (entry.metaJson || {}); } catch {}
      const rawAmount = entry.amount == null ? null : Number(entry.amount);
      const amount = rawAmount == null ? null : (['consume', 'reserve'].includes(String(entry.type).toLowerCase()) ? -Math.abs(rawAmount) : rawAmount);
      return {
        id: entry.id,
        date: dateValue(pick(entry, 'created_at', 'createdAt')),
        user: entry.email || pick(entry, 'user_id', 'userId') || '—',
        type: entry.type || '—',
        desc: meta.reason || entry.source || entry.ref_type || entry.refType || 'Movimiento de créditos',
        amount,
        auditAction: entry.auditAction || '',
        auditActor: entry.auditActorEmail || '',
        auditDate: dateValue(entry.auditCreatedAt),
        auditReason: (() => {
          try {
            const auditMeta = typeof entry.auditMetaJson === 'string' ? JSON.parse(entry.auditMetaJson) : (entry.auditMetaJson || {});
            return String(auditMeta.reason || '');
          } catch { return ''; }
        })(),
        auditLinked: Boolean(entry.auditAction)
      };
    });
    return { ...paginate(rows, o.query || {}), reconciliation, inferenceReconciliation };
  }
  if (key === 'gpuUsage' && method === 'GET') {
    const days = Number(o.query?.days || 30);
    if (!Number.isInteger(days) || days < 1 || days > 90) throw new ApiError(400, 'El período debe estar entre 1 y 90 días.', 'invalid_days_range');
    return request('/admin/provider-usage/gpuai?days=' + days);
  }
  if (key === 'payments' && method === 'POST' && path === '/qvapay/reconcile-page') {
    const page = Number(o.body?.page || 1), take = Number(o.body?.take || 50);
    if (!Number.isInteger(page) || page < 1 || page > 100000 || !Number.isInteger(take) || take < 1 || take > 100) {
      throw new ApiError(400, 'Página o cantidad no válidas.', 'invalid_input');
    }
    const result = await request('/admin/qvapay/reconcile-page', { method: 'POST', body: { page, take } });
    summaryCache.clear();
    return result;
  }
  if (key === 'inferences' && method === 'POST' && path === '/recover') {
    const olderThanMinutes = Number(o.body?.olderThanMinutes || 30), limit = Number(o.body?.limit || 50);
    if (!Number.isInteger(olderThanMinutes) || olderThanMinutes < 1 || olderThanMinutes > 10080 || !Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new ApiError(400, 'Los parámetros de recuperación no son válidos.', 'invalid_input');
    }
    return request('/admin/inference/recover', { method: 'POST', body: { olderThanMinutes, limit } });
  }
  if (key === 'plans' && method === 'POST') {
    const name = String(o.body?.name || '').trim();
    const priceCents = Number(o.body?.priceCents), includedCredits = Number(o.body?.includedCredits || 0);
    const interval = String(o.body?.interval || 'month');
    const active = o.body?.active === true || o.body?.active === 'true';
    if (name.length < 2 || name.length > 120 || !Number.isInteger(priceCents) || priceCents < 1 || priceCents > 10000000 ||
        !['month', 'year'].includes(interval) || !Number.isInteger(includedCredits) || includedCredits < 0 || includedCredits > 1000000) {
      throw new ApiError(400, 'Los datos del plan no son válidos.', 'invalid_input');
    }
    const result = await request('/admin/plans', { method: 'POST', body: { name, priceCents, currency: 'USD', interval, includedCredits, active } });
    summaryCache.clear();
    return result;
  }
  if (key === 'gpuBridge' && method === 'GET') {
    const r = await request('/admin/gpu-bridge/summary');
    const rows = (r.workers || []).map(w => ({
      id: w.id,
      provider: w.provider || '—',
      label: w.label || '—',
      status: statusLabel(w.status),
      rawStatus: String(w.status || '').toLowerCase(),
      readiness: w.readiness || '—',
      capabilities: Array.isArray(w.capabilities) ? w.capabilities : (() => { try { return JSON.parse(w.capabilitiesJson || w.capabilities_json || '[]'); } catch { return []; } })(),
      hardware: w.hardware || w.hardwareJson || w.hardware_json || {},
      heartbeat: dateValue(w.lastHeartbeatAt || w.last_heartbeat_at),
      created: dateValue(w.createdAt || w.created_at)
    }));
    return { ...r, workers: rows };
  }
  if (key === 'compute' && method === 'GET') {
    const [summaryResult, nodeResult, modelResult, jobResult] = await Promise.all([
      request('/admin/compute/summary'),
      request('/admin/compute/nodes'),
      request('/admin/compute/models'),
      request('/admin/compute/jobs?limit=50')
    ]);
    return {
      summary: summaryResult,
      nodes: Array.isArray(nodeResult.nodes) ? nodeResult.nodes : [],
      models: Array.isArray(modelResult.models) ? modelResult.models : [],
      jobs: Array.isArray(jobResult.jobs) ? jobResult.jobs : []
    };
  }
  if (key === 'gpuBridge' && method === 'POST' && path === '/experiments') {
    const name = String(o.body?.name || '').trim();
    const notes = String(o.body?.notes || '').trim();
    let modelConfig;
    try { modelConfig = JSON.parse(String(o.body?.modelConfig || '')); }
    catch { throw new ApiError(400, 'La configuración del modelo debe ser JSON válido.', 'invalid_model_config_json'); }
    if (!name || name.length > 160 || !modelConfig || Array.isArray(modelConfig) || typeof modelConfig !== 'object' || notes.length > 4000) {
      throw new ApiError(400, 'Nombre, configuración o notas no válidos.', 'invalid_input');
    }
    return request('/admin/gpu-bridge/experiments', { method: 'POST', body: { name, modelConfig, notes } });
  }
  if (key === 'gpuBridge' && method === 'POST' && path === '/jobs') {
    const experimentId = String(o.body?.experimentId || '').trim();
    if (!experimentId) throw new ApiError(400, 'Selecciona un experimento válido.', 'invalid_experiment');
    return request('/admin/gpu-bridge/jobs', { method: 'POST', body: { experimentId } });
  }
  if (key === 'gpuBridge' && method === 'POST' && /\/jobs\/[^/]+\/authorize$/.test(path)) {
    const id = path.split('/')[2];
    const workerSessionId = String(o.body?.workerSessionId || '').trim();
    if (!workerSessionId) throw new ApiError(400, 'Indica el ID del trabajador registrado.', 'worker_required');
    const ttlMinutes = Number(o.body?.ttlMinutes || 120);
    if (!Number.isInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > 1440) throw new ApiError(400, 'La duración debe estar entre 1 y 1.440 minutos.', 'invalid_ttl');
    return request('/admin/gpu-bridge/jobs/' + encodeURIComponent(id) + '/authorize', { method: 'POST', body: { workerSessionId, ttlMinutes } });
  }
  if (key === 'gpuBridge' && method === 'POST' && path === '/workers') {
    const provider = String(o.body?.provider || '').trim();
    const label = String(o.body?.label || '').trim();
    const capabilities = String(o.body?.capabilities || '').split(',').map(x => x.trim()).filter(Boolean);
    const allowed = ['gpu.ai', 'onlinegpu', 'colab', 'kaggle', 'runpod_training', 'local', 'other'];
    if (!allowed.includes(provider) || !label || label.length > 160 || capabilities.length > 64 || capabilities.some(x => x.length > 96)) {
      throw new ApiError(400, 'Proveedor, nombre o capacidades no válidos.', 'invalid_input');
    }
    return request('/admin/gpu-bridge/workers', { method: 'POST', body: { provider, label, capabilities } });
  }
  if (key === 'gpuBridge' && method === 'POST' && /\/workers\/[^/]+\/register$/.test(path)) {
    const id = path.split('/')[2];
    let hardware = {};
    try { hardware = o.body?.hardware ? JSON.parse(String(o.body.hardware)) : {}; }
    catch { throw new ApiError(400, 'El hardware debe ser un JSON válido.', 'invalid_hardware_json'); }
    if (!hardware || Array.isArray(hardware) || typeof hardware !== 'object') throw new ApiError(400, 'El hardware debe ser un objeto JSON.', 'invalid_hardware_json');
    return request('/admin/gpu-bridge/workers/' + encodeURIComponent(id) + '/register', { method: 'POST', body: { hardware } });
  }
  if (key === 'gpuBridge' && method === 'POST' && /\/workers\/[^/]+\/(rotate-token|revoke)$/.test(path)) {
    const parts = path.split('/');
    const id = parts[2], action = parts[3];
    const result = await request('/admin/gpu-bridge/workers/' + encodeURIComponent(id) + '/' + action, { method: 'POST', body: {} });
    return result;
  }
  if (key === 'aeeGovernance' && method === 'POST' && ['/authorize', '/grants', '/approve'].includes(path)) {
    return request('/aee/governance' + path, { method: 'POST', body: o.body || {} });
  }
  if (key === 'aeeGovernance' && method === 'GET' && path === '/decisions') {
    const limit = Math.min(100, Math.max(1, Number(o.query?.limit || 100)));
    return request('/aee/governance/decisions?limit=' + encodeURIComponent(limit));
  }
  if (key === 'aeeGovernance' && method === 'GET' && path === '/decisions/verify') {
    return request('/aee/governance/decisions/verify');
  }
  if (key === 'aeeGovernance' && method === 'POST' && path === '/evidence') {
    return request('/aee/governance/evidence', { method: 'POST', body: o.body || {} });
  }
  if (key === 'aeeGovernance' && method === 'POST' && /^\/evidence\/[A-Za-z0-9._:-]{8,128}\/verify$/.test(path)) {
    const id = String(path.match(/^\/evidence\/([A-Za-z0-9._:-]{8,128})\/verify$/)?.[1] || '');
    return request('/aee/governance/evidence/' + encodeURIComponent(id) + '/verify', { method: 'POST', body: o.body || {} });
  }
  if (key === 'aeeGovernance' && method === 'GET' && /^\/evidence\/[A-Za-z0-9._:-]{8,128}\/verifications$/.test(path)) {
    const id = String(path.match(/^\/evidence\/([A-Za-z0-9._:-]{8,128})\/verifications$/)?.[1] || '');
    return request('/aee/governance/evidence/' + encodeURIComponent(id) + '/verifications');
  }
  if (key === 'aeeGovernance' && method === 'POST' && path === '/cycles') {
    return request('/aee/governance/cycles', { method: 'POST', body: o.body || {} });
  }
  if (key === 'aeeGovernance' && method === 'GET' && /^\/cycles\/[A-Za-z0-9._:-]{8,128}$/.test(path)) {
    const id = String(path.match(/^\/cycles\/([A-Za-z0-9._:-]{8,128})$/)?.[1] || '');
    return request('/aee/governance/cycles/' + encodeURIComponent(id));
  }
  if (key === 'aeeGovernance' && method === 'POST' && /^\/cycles\/[A-Za-z0-9._:-]{8,128}\/(advance|pause|resume|cancel)$/.test(path)) {
    const match = path.match(/^\/cycles\/([A-Za-z0-9._:-]{8,128})\/(advance|pause|resume|cancel)$/);
    return request('/aee/governance/cycles/' + encodeURIComponent(match[1]) + '/' + match[2], { method: 'POST', body: o.body || {} });
  }
  if (key === 'aeeOrchestration' && method === 'POST' && path === '/objectives') {
    return request('/aee/orchestration/objectives', { method: 'POST', body: o.body || {} });
  }
  if (key === 'aeeOrchestration' && method === 'POST' && path === '/cycles/run') {
    return request('/aee/orchestration/cycles/run', { method: 'POST', body: o.body || {} });
  }
  if (key === 'aeeOrchestration' && method === 'POST' && path === '/supervise') {
    return request('/aee/orchestration/supervise', { method: 'POST', body: o.body || {} });
  }
  if (key === 'aeeContracts' && method === 'POST' && path === '/workers/tasks') {
    return request('/aee/contracts/workers/tasks', { method: 'POST', body: o.body || {} });
  }
  if (key === 'aeeContracts' && method === 'POST' && /^\/workers\/tasks\/[A-Za-z0-9._:-]{8,128}\/complete$/.test(path)) {
    const taskId = String(path.match(/^\/workers\/tasks\/([A-Za-z0-9._:-]{8,128})\/complete$/)?.[1] || '');
    if (!taskId) throw new ApiError(400, 'ID de tarea no válido.', 'invalid_input');
    return request('/aee/contracts/workers/tasks/' + encodeURIComponent(taskId) + '/complete', { method: 'POST', body: o.body || {} });
  }
  if (key === 'aeeOrchestration' && method === 'POST' && /^\/workers\/[A-Za-z0-9._:-]{8,128}\/transition$/.test(path)) {
    const workerId = String(path.match(/^\/workers\/([A-Za-z0-9._:-]{8,128})\/transition$/)?.[1] || '');
    if (!workerId) throw new ApiError(400, 'ID de trabajador no válido.', 'invalid_input');
    return request('/aee/orchestration/workers/' + encodeURIComponent(workerId) + '/transition', { method: 'POST', body: o.body || {} });
  }
  if (key === 'aeeOrchestration' && method === 'POST' && /^\/objectives\/[A-Za-z0-9._:-]{8,128}\/(run|pause|resume|cancel)$/.test(path)) {
    const match = path.match(/^\/objectives\/([A-Za-z0-9._:-]{8,128})\/(run|pause|resume|cancel)$/);
    return request('/aee/orchestration/objectives/' + encodeURIComponent(match[1]) + '/' + match[2], { method: 'POST', body: o.body || {} });
  }
  if (key === 'aeeObjective' && method === 'GET') {
    const id = String(o.path || '').replace(/^\//, '');
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) throw new ApiError(400, 'ID de objetivo no válido.', 'invalid_input');
    return request('/aee/orchestration/objectives/' + encodeURIComponent(id));
  }
  if (key === 'aeeObjectiveMessages' && method === 'GET') {
    const id = String(o.path || '').replace(/^\//, '');
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) throw new ApiError(400, 'ID de objetivo no válido.', 'invalid_input');
    return request('/aee/orchestration/objectives/' + encodeURIComponent(id) + '/messages?limit=200');
  }
  if (key === 'aee' && method === 'GET') {
    const paths = [
      ['summary', '/aee/summary'],
      ['engines', '/aee/engines'],
      ['catalog', '/aee/workers/catalog'],
      ['contracts', '/aee/workers/contracts'],
      ['workers', '/aee/workers?limit=200'],
      ['tasks', '/aee/workers/tasks?limit=200'],
      ['persistence', '/aee/persistence'],
      ['policies', '/aee/governance/policies'],
      ['decisions', '/aee/governance/decisions?limit=100'],
      ['chain', '/aee/governance/decisions/verify'],
      ['orchestrationHealth', '/aee/orchestration/health'],
      ['orchestrationMetrics', '/aee/orchestration/metrics'],
      ['orchestrationWorkers', '/aee/orchestration/workers?limit=200'],
      ['objectives', '/aee/orchestration/objectives?limit=100']
    ];
    const entries = await Promise.all(paths.map(async ([key, url]) => {
      try { return [key, await request(url, { allowErrorResponse: true })]; }
      catch (error) { return [key, { ok: false, error: error?.message || 'request_failed' }]; }
    }));
    const result = Object.fromEntries(entries);
    result.available = Object.fromEntries(entries.map(([key, value]) => [key, !!value && value.httpStatus < 400 && value.ok !== false]));
    return result;
  }
  if (key === 'aeeObjective' && method === 'GET') {
    const id = String(path).replace(/^\//, '');
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) throw new ApiError(400, 'Identificador de objetivo no válido.', 'invalid_input');
    const encodedId = encodeURIComponent(id);
    const [detail, messages] = await Promise.all([
      request('/aee/orchestration/objectives/' + encodedId, { allowErrorResponse: true }),
      request('/aee/orchestration/objectives/' + encodedId + '/messages?limit=200', { allowErrorResponse: true })
    ]);
    return {
      detail,
      messages,
      available: { detail: detail.httpStatus < 400 && detail.ok !== false, messages: messages.httpStatus < 400 && messages.ok !== false }
    };
  }
  if (key === 'sessions' && method === 'DELETE' && path === '/current') {
    const result = await request(CFG.endpoints.logout, { method: 'POST' });
    clearAuth();
    return result;
  }
  if (key === 'assignableUsers' && method === 'GET') {
    const query = String(o.query?.q || '').trim();
    if (query.length > 120) throw new ApiError(400, 'La búsqueda de usuarios no puede superar 120 caracteres.', 'invalid_user_query');
    const params = new URLSearchParams({ limit: '100', offset: '0' });
    if (query) params.set('q', query);
    const result = await request('/admin/users/search?' + params.toString());
    return {
      items: (result.items || []).map(user => ({
        id: String(user.id || ''),
        email: String(user.email || '—'),
        name: String(user.display_name || user.displayName || user.email || 'Usuario')
      })).filter(user => user.id),
      total: Number(result.total || 0)
    };
  }
  if (key === 'overview') {
    const [s, h, inf, support] = await Promise.all([
      summary(Number(o.query?.days) || 30),
      request(CFG.endpoints.systemStatus).catch(() => ({ ok: false })),
      request(CFG.endpoints.inferenceStatus).catch(() => ({ provider: { configured: false } })),
      request('/admin/support/tickets?limit=1').catch(() => ({ total: null }))
    ]);
    const stats = s.stats || {};
    return {
      kpis: {
        users: stats.users == null ? null : Number(stats.users), active: stats.active == null ? null : Number(stats.active), newUsers: stats.newUsers == null ? null : Number(stats.newUsers),
        mrr: stats.mrrCents == null ? null : Number(stats.mrrCents) / 100,
        revenue: stats.revenueCents == null ? null : Number(stats.revenueCents) / 100,
        credits: stats.credits == null ? null : Number(stats.credits),
        inferences: stats.inferences == null ? null : Number(stats.inferences), tickets: support.total == null ? null : Number(support.total)
      },
      services: [
        { name: 'API de AXYRON', status: h.ok ? 'ok' : 'down' },
        { name: 'Inferencia IA', status: inf.provider?.configured ? 'ok' : 'warn' }
      ],
      series: (s.series || []).map(point => ({ d: point.d, users: point.users == null ? null : Number(point.users), inf: point.inf == null ? null : Number(point.inf), revenue: point.revenueCents == null ? null : Number(point.revenueCents) / 100 })), byModel: (s.byModel || []).map(item => ({ name: String(item.name || 'auto-model'), credits: item.credits == null ? null : Number(item.credits) }))
    };
  }
  if (key === 'audit' && method === 'GET' && o.query?.scope === 'support') {
    const page = Math.max(1, Number(o.query.page) || 1);
    const limit = 10;
    const query = String(o.query.q || '').trim();
    if (query.length > 120) throw new ApiError(400, 'La búsqueda de auditoría es demasiado larga.', 'invalid_audit_query');
    const params = new URLSearchParams({ limit: String(limit), offset: String((page - 1) * limit) });
    if (query) params.set('q', query);
    const result = await request('/admin/support/audit?' + params.toString());
    return { items: normalizeAudit(result.items || []), total: result.total == null ? null : Number(result.total) };
  }
  if (['users', 'subscriptions', 'payments', 'inferences', 'audit'].includes(key) && method === 'GET') {
    const s = await summary();
    let rows;
    if (key === 'users') rows = normalizeUsers(s.users || [], s.subscriptions || [], s.plans || []);
    else if (key === 'subscriptions') rows = normalizeSubscriptions(s.subscriptions || [], s.users || [], s.plans || []);
    else if (key === 'payments') rows = normalizeInvoices(s.invoices || [], s.users || []);
    else if (key === 'inferences') rows = normalizeJobs(s.jobs || [], s.users || []);
    else rows = normalizeAudit(s.audit || []);
    const page = paginate(rows, o.query || {});
    if (key === 'payments') {
      const [receiptData, reconciliationData, qvapayAutoReconciliation, financialCaseData] = await Promise.all([
        request('/admin/crypto-receipts?limit=100'),
        request('/admin/crypto-reconciliation?limit=100').catch(() => ({ items: [], summary: {}, unavailable: true })),
        request('/admin/qvapay/reconciliation-state').catch(() => ({ enabled: false, credentialsConfigured: false, summary: [], items: [], unavailable: true })),
        request('/admin/financial-cases?limit=200').catch(() => ({ cases: [] }))
      ]);
      const financialCasesByInvoice = new Map((financialCaseData.cases || []).map(item => [String(item.invoiceId), item]));
      page.items = page.items.map(item => ({ ...item, financialCase: financialCasesByInvoice.get(String(item.id)) || null }));
      const reconciliationRows = reconciliationData.reconciliations || reconciliationData.items || [];
      const cryptoReconciliation = reconciliationRows.map(item => {
        const rawStatus = item.reconciliationStatus || 'unknown';
        const normalizedStatus = rawStatus === 'awaiting_receipt' ? 'awaiting_payment'
          : rawStatus === 'awaiting_confirmations' ? 'awaiting_confirmations'
          : rawStatus === 'consistent' ? 'consistent' : 'attention';
        return {
          invoiceId: item.invoiceId,
          user: item.email || item.userId || '—',
          kind: item.invoiceKind || '—',
          invoiceStatus: item.invoiceStatus || '—',
          receiptStatus: item.receiptStatus || 'Sin comprobante',
          amount: item.invoiceAmountCents == null ? null : Number(item.invoiceAmountCents) / 100,
          currency: item.currency || 'USD',
          network: item.network || '—',
          subscriptionStatus: item.subscriptionStatus || '—',
          subscriptionPeriodEnd: dateValue(item.subscriptionPeriodEnd),
          expectedCredits: item.expectedCredits == null ? null : Number(item.expectedCredits),
          creditsMetadataValid: item.creditsMetadataValid === true,
          grantedCredits: item.grantedCredits == null ? null : Number(item.grantedCredits),
          subscriptionGrantCount: item.subscriptionGrantCount == null && item.grantCount == null ? null : Number(item.subscriptionGrantCount ?? item.grantCount),
          confirmations: item.confirmations == null ? null : Number(item.confirmations),
          receiptId: item.receiptId || '',
          reconciliationStatus: normalizedStatus,
          issues: Array.isArray(item.issues) ? item.issues : (normalizedStatus === 'attention' ? [rawStatus] : []),
          auditEvents: Array.isArray(item.auditEvents) ? item.auditEvents.slice(0, 20).map(event => ({
            action: String(event.action || 'evento'),
            actor: String(event.actorEmail || 'Sistema/usuario'),
            createdAt: dateValue(event.createdAt),
            network: String(event.network || ''),
            asset: String(event.asset || ''),
            confirmations: event.confirmations == null ? null : Number(event.confirmations),
            providerStatus: String(event.providerStatus || ''),
            reason: String(event.reason || '')
          })) : [],
          recoveryGuidance: rawStatus === 'awaiting_confirmations'
            ? 'El titular puede volver a verificar únicamente el mismo hash registrado; tras expirar la factura no se aceptan transacciones nuevas.'
            : (item.issues || []).includes('receipt_confirmed_invoice_unpaid')
              ? 'Estado anómalo: la liquidación usa una transacción atómica. No ajustar saldo; revisar persistencia y auditoría.'
              : (item.issues || []).includes('subscription_credit_grant_mismatch')
                ? 'No otorgar créditos manualmente. Revisar el grant de esta transacción y su clave de idempotencia.'
                : (item.issues || []).some(x => ['paid_invoice_missing_receipt','paid_invoice_receipt_not_confirmed'].includes(x))
                  ? 'No reconstruir el pago desde la factura. Exigir evidencia verificable de la transacción en cadena.'
                  : (item.issues || []).includes('invalid_credit_metadata')
                    ? 'Metadatos inválidos: corregir solo tras revisar plan, factura y auditoría; no modificar el ledger.'
                    : (item.issues || []).includes('receipt_rejected')
                      ? 'Comprobante rechazado. No reutilizarlo ni acreditar fondos; solicitar una transacción válida.'
                      : 'Sin reparación automática; conservar el estado hasta disponer de evidencia verificable.',
          txHash: item.txHash || '',
          paidAt: dateValue(item.paidAt),
          created: dateValue(item.invoiceCreatedAt)
        };
      });
      const cryptoReconciliationSummary = cryptoReconciliation.reduce((summary, item) => {
        const key = item.reconciliationStatus === 'awaiting_payment' ? 'awaitingPayment'
          : item.reconciliationStatus === 'awaiting_confirmations' ? 'awaitingConfirmations'
          : item.reconciliationStatus;
        summary[key] = (summary[key] || 0) + 1;
        return summary;
      }, {});
      const cryptoReceipts = (receiptData.receipts || []).map(receipt => ({
        id: receipt.id,
        invoiceId: receipt.invoiceId || receipt.invoice_id,
        user: receipt.email || receipt.userId || receipt.user_id || '—',
        network: receipt.network || '—',
        asset: receipt.asset || '—',
        txHash: receipt.txHash || receipt.tx_hash || '',
        amount: pick(receipt, 'amountCents', 'amount_usd_cents') == null ? null : Number(pick(receipt, 'amountCents', 'amount_usd_cents')) / 100,
        status: receipt.status || '—',
        invoiceStatus: receipt.invoiceStatus || '—',
        confirmations: receipt.confirmations == null ? null : Number(receipt.confirmations),
        blockNumber: pick(receipt, 'blockNumber', 'block_number'),
        created: dateValue(pick(receipt, 'createdAt', 'created_at')),
        verified: dateValue(pick(receipt, 'verifiedAt', 'verified_at'))
      }));
      return { ...page, cryptoReceipts, cryptoReconciliation, cryptoReconciliationSummary, cryptoReconciliationUnavailable: reconciliationData.unavailable === true, qvapayAutoReconciliation };
    }
    if (key === 'subscriptions') {
      const plans = s.plans || [];
      const subscriptions = s.subscriptions || [];
      const planSummary = plans.map(plan => {
        const planId = plan.id;
        const count = subscriptions.filter(sub => pick(sub, 'plan_id', 'planId') === planId && String(sub.status).toLowerCase() === 'active').length;
        const rawCents = pick(plan, 'price_cents', 'priceCents');
        const cents = rawCents == null ? null : Number(rawCents);
        const interval = String(plan.interval || 'month').toLowerCase();
        return { name: plan.name || planId, subs: count, mrr: cents == null ? null : (interval === 'year' ? cents / 12 : cents) / 100 };
      });
      const catalog = plans.map(plan => {
        const cents = pick(plan, 'price_cents', 'priceCents'), credits = pick(plan, 'included_credits', 'includedCredits');
        const activeValue = plan.active;
        const contractableValue = plan.contractable;
        return {
          id: plan.id, name: plan.name || plan.id,
          price: cents == null ? null : Number(cents) / 100,
          currency: plan.currency || 'USD',
          interval: plan.interval ? String(plan.interval).toLowerCase() : null,
          includedCredits: credits == null ? null : Number(credits),
          active: activeValue === true || activeValue === 1 || activeValue === 't' || activeValue === 'true',
          contractable: contractableValue === true || contractableValue === 1 || contractableValue === 't' || contractableValue === 'true'
        };
      });
      const assignablePlans = catalog.filter(plan => plan.active && plan.contractable && Number(plan.includedCredits) > 0);
      const assignableUsers = await request('/admin/users/search?limit=100&offset=0');
      return {
        ...page,
        summary: planSummary,
        plans: assignablePlans.map(plan => ({ id: plan.id, name: plan.name, interval: plan.interval })),
        users: (assignableUsers.items || []).map(user => ({ id: String(user.id), email: user.email || '—', name: user.email || 'Usuario' })),
        userTotal: Number(assignableUsers.total || 0),
        catalog
      };
    }
    return page;
  }
  if (key === 'plans' && method === 'PATCH') {
    const planId = path.startsWith('/') ? path.slice(1) : path;
    if (!planId || planId.length > 128 || typeof o.body?.active !== 'boolean') throw new ApiError(400, 'Plan o estado no válido.', 'invalid_input');
    const body = { active: o.body.active };
    if (typeof o.body.reason === 'string' && o.body.reason.trim()) body.reason = o.body.reason.trim();
    const result = await request('/admin/plans/' + encodeURIComponent(planId), { method: 'PATCH', body });
    summaryCache.clear();
    return result;
  }
  if (key === 'subscriptions' && method === 'POST' && /^\/[^/]+\/cancel$/.test(path)) {
    const id = path.split('/')[1];
    const reason = String(o.body?.reason || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) || reason.length < 3 || reason.length > 500) {
      throw new ApiError(400, 'Suscripción o motivo no válidos.', 'invalid_input');
    }
    const result = await request('/admin/subscriptions/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: { reason } });
    summaryCache.clear();
    return result;
  }
  if (key === 'subscriptions' && method === 'POST' && path === '/assign') {
    const userId = String(o.body?.userId || '').trim();
    const planId = String(o.body?.planId || '').trim();
    const periodDays = Number(o.body?.periodDays ?? 30);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId) ||
        !planId || planId.length > 128 || !Number.isInteger(periodDays) || periodDays < 1 || periodDays > 366) {
      throw new ApiError(400, 'Usuario, plan o duración no válidos.', 'invalid_input');
    }
    const result = await request('/admin/subscriptions/assign', { method: 'POST', body: { userId, planId, periodDays, status: 'active' } });
    summaryCache.clear();
    return result;
  }
  if (key === 'coreCatalog' && method === 'GET') {
    const params = new URLSearchParams();
    if (o.query?.type) params.set('type', String(o.query.type));
    if (o.query?.q) params.set('q', String(o.query.q));
    const suffix = params.toString() ? '?' + params.toString() : '';
    return request('/admin/core/catalog' + suffix);
  }
  if (key === 'corePlanPolicy' && method === 'GET') {
    const planId = String(o.path || '').replace(/^\//, '');
    if (!planId) throw new ApiError(400, 'Plan no válido.', 'invalid_input');
    return request('/admin/core/plan-policies/' + encodeURIComponent(planId));
  }
  if (key === 'corePlanPolicy' && method === 'PUT') {
    const planId = String(o.path || '').replace(/^\//, '');
    if (!planId) throw new ApiError(400, 'Plan no válido.', 'invalid_input');
    return request('/admin/core/plan-policies/' + encodeURIComponent(planId), { method: 'PUT', body: o.body || {} });
  }
  if (key === 'coreUserPolicy' && method === 'GET') {
    const userId = String(o.path || '').replace(/^\//, '');
    if (!userId) throw new ApiError(400, 'UUID de usuario obligatorio.', 'invalid_input');
    return request('/admin/core/user-policies/' + encodeURIComponent(userId));
  }
  if (key === 'coreUserPolicy' && method === 'PUT') {
    const userId = String(o.path || '').replace(/^\//, '');
    if (!userId) throw new ApiError(400, 'UUID de usuario obligatorio.', 'invalid_input');
    return request('/admin/core/user-policies/' + encodeURIComponent(userId), { method: 'PUT', body: o.body || {} });
  }
  if (key === 'coreAudit' && method === 'GET') {
    const query = o.query || {};
    const params = new URLSearchParams();
    params.set('limit', String(Math.min(100, Math.max(1, Number(query.limit) || 50))));
    params.set('offset', String(Math.max(0, Number(query.offset) || 0)));
    if (query.action) params.set('action', String(query.action));
    if (query.q) params.set('q', String(query.q));
    const r = await request('/admin/core/audit?' + params.toString(), { includeHttpStatus: true });
    return {
      httpStatus: r.httpStatus,
      items: (r.items || []).map(x => {
        let meta = {};
        try { meta = typeof x.meta_json === 'string' ? JSON.parse(x.meta_json) : (x.meta_json || {}); } catch {}
        return {
          id: x.id, action: x.action || '—',
          targetType: x.target_type || '—', targetId: x.target_id || '—',
          actor: x.actor_email || 'Sistema',
          target: x.target_email || x.target_id || '—',
          reason: meta.reason || '—', meta,
          created: dateValue(x.created_at)
        };
      }),
      total: Number(r.pagination?.total ?? (r.items || []).length)
    };
  }
  if (key === 'coreLeases' && method === 'POST' && String(o.path || '').endsWith('/revoke')) {
    const leaseId = String(o.path).split('/').filter(Boolean)[0] || '';
    const reason = String(o.body?.reason || '').trim();
    if (!leaseId || leaseId.length > 128 || reason.length < 3) throw new ApiError(400, 'Lease y motivo de revocación son obligatorios.', 'invalid_input');
    const result = await request('/admin/core/leases/' + encodeURIComponent(leaseId) + '/revoke', { method: 'POST', body: { reason } });
    summaryCache.clear();
    return result;
  }
  if (key === 'coreLeases' && method === 'GET') {
    const query = o.query || {};
    const params = new URLSearchParams();
    params.set('limit', String(Math.min(100, Math.max(1, Number(query.limit) || 100))));
    params.set('offset', String(Math.max(0, Number(query.offset) || 0)));
    if (query.status) params.set('status', String(query.status));
    if (query.q) params.set('q', String(query.q));
    const r = await request('/admin/core/leases?' + params.toString(), { includeHttpStatus: true });
    return {
      httpStatus: r.httpStatus,
      items: (r.leases || []).map(x => ({
        id:x.id, jti:x.jti, userId:x.user_id, email:x.email || '—',
        installationId:x.installation_id, deviceName:x.device_name || '—',
        plan:x.plan_name || '—', keyId:x.key_id || '—',
        issuedAt:typeof x.issued_at === 'number' ? new Date(x.issued_at * 1000).toISOString() : dateValue(x.issued_at),
        expiresAt:typeof x.expires_at === 'number' ? new Date(x.expires_at * 1000).toISOString() : dateValue(x.expires_at),
        offlineUntil:typeof x.offline_until === 'number' ? new Date(x.offline_until * 1000).toISOString() : dateValue(x.offline_until),
        revokedAt:typeof x.revoked_at === 'number' ? new Date(x.revoked_at).toISOString() : dateValue(x.revoked_at),
        revokeReason:x.revoke_reason || '—', revokedBy:x.revoked_by_email || '—',
        status:x.status || 'unknown'
      })),
      total:Number(r.pagination?.total ?? (r.leases || []).length)
    };
  }
  if (key === 'coreInstallations' && method === 'POST' && String(o.path || '').endsWith('/restore')) {
    const installationId = String(o.path).split('/').filter(Boolean)[0] || '';
    const reason = String(o.body?.reason || '').trim();
    if (!installationId || installationId.length > 128 || reason.length < 3) {
      throw new ApiError(400, 'Instalación y motivo de restauración son obligatorios.', 'invalid_input');
    }
    const result = await request('/admin/core/installations/' + encodeURIComponent(installationId) + '/restore', {
      method: 'POST', body: { reason }
    });
    summaryCache.clear();
    return result;
  }
  if (key === 'coreInstallations' && method === 'DELETE' && String(o.path || '').startsWith('/')) {
    const installationId = String(o.path).slice(1);
    if (!installationId || installationId.length > 128 || !String(o.body?.reason || '').trim()) {
      throw new ApiError(400, 'Instalación y motivo de revocación son obligatorios.', 'invalid_input');
    }
    const result = await request('/admin/core/installations/' + encodeURIComponent(installationId), {
      method: 'DELETE', body: { reason: String(o.body.reason).trim() }
    });
    summaryCache.clear();
    return result;
  }
  if (key === 'coreInstallations' && method === 'GET') {
    const query = o.query || {};
    const params = new URLSearchParams();
    params.set('limit', String(Math.min(100, Math.max(1, Number(query.limit) || 100))));
    params.set('offset', String(Math.max(0, Number(query.offset) || 0)));
    if (query.userId) params.set('userId', String(query.userId));
    if (query.status) params.set('status', String(query.status));
    const r = await request('/admin/core/installations?' + params.toString(), { includeHttpStatus: true });
    return {
      httpStatus: r.httpStatus,
      items: (r.installations || []).map(x => ({
        id: x.installation_id || x.id,
        userId: x.user_id || x.userId,
        email: x.email || '—',
        plan: x.plan_name || x.planName || '—',
        subscriptionStatus: statusLabel(x.subscription_status || x.subscriptionStatus),
        subscriptionEnd: dateValue(x.current_period_end || x.currentPeriodEnd),
        deviceName: x.device_name || x.deviceName || '—',
        platform: x.platform || '—',
        version: x.core_version || x.coreVersion || '—',
        status: statusLabel(x.status),
        created: dateValue(x.created_at || x.createdAt),
        lastSeen: dateValue(x.last_seen_at || x.lastSeenAt),
        revoked: dateValue(x.revoked_at || x.revokedAt)
      })),
      total: Number(r.pagination?.total ?? (r.installations || []).length)
    };
  }
  if (key === 'core' && method === 'GET') {
    const r = await request('/admin/core/plan-entitlements', { includeHttpStatus: true });
    const rows = (r.entitlements || []).map(x => ({
      id: x.plan_id || x.planId,
      plan: x.plan_name || x.planName || x.plan_id || x.planId,
      enabled: x.enabled === true || x.enabled === 1,
      maxDevices: x.max_devices == null && x.maxDevices == null ? null : Number(x.max_devices ?? x.maxDevices),
      offlineGraceHours: x.offline_grace_hours == null && x.offlineGraceHours == null ? null : Number(x.offline_grace_hours ?? x.offlineGraceHours),
      updated: dateValue(x.updated_at || x.updatedAt)
    }));
    return { ...paginate(rows, o.query || {}), releaseReady: r.releaseReady === true, httpStatus: r.httpStatus };
  }
  if (key === 'core' && method === 'PUT') {
    const planId = path.startsWith('/') ? path.slice(1) : path;
    if (!planId || planId.length > 128) throw new ApiError(400, 'Plan no válido.', 'invalid_input');
    const body = o.body || {};
    const enabled = body.enabled;
    const maxDevices = Number(body.maxDevices);
    const offlineGraceHours = Number(body.offlineGraceHours);
    if (typeof enabled !== 'boolean' || !Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 100 ||
        !Number.isInteger(offlineGraceHours) || offlineGraceHours < 0 || offlineGraceHours > 720) {
      throw new ApiError(400, 'Configuración de licencia no válida.', 'invalid_input');
    }
    const result = await request('/admin/core/plan-entitlements/' + encodeURIComponent(planId), {
      method: 'PUT', body: { enabled, maxDevices, offlineGraceHours }
    });
    summaryCache.clear();
    return result;
  }
  if (key === 'roles' && method === 'GET') {
    const r = await request('/admin/roles');
    const rows = (r.administrators || []).map(x => ({
      id: x.id, email: x.email || '—', role: x.role || 'admin',
      status: statusLabel(x.status), created: dateValue(x.createdAt || x.created_at)
    }));
    return paginate(rows, o.query || {});
  }
  if (key === 'incidents' && method === 'GET') {
    const r = await request('/admin/incidents?limit=200');
    const rows = (r.incidents || []).map(x => ({
      id: x.id,
      title: x.title || '—',
      severity: x.severity || 'medium',
      status: x.status || 'open',
      description: x.description || '—',
      source: x.source || 'admin',
      createdBy: x.createdByEmail || x.createdBy || '—',
      created: dateValue(x.createdAt),
      updated: dateValue(x.updatedAt),
      resolved: dateValue(x.resolvedAt)
    }));
    return paginate(rows, o.query || {});
  }
  if (key === 'incidents' && method === 'POST') {
    const body = o.body || {};
    if (!body.title || String(body.title).trim().length < 5 || !body.description || String(body.description).trim().length < 1) {
      throw new ApiError(400, 'Título y descripción son obligatorios.', 'invalid_input');
    }
    return request('/admin/incidents', { method: 'POST', body: {
      title: String(body.title).trim(),
      severity: body.severity || 'medium',
      description: String(body.description).trim(),
      source: body.source || 'admin'
    }});
  }
  if (key === 'incidents' && method === 'PATCH') {
    const id = path.startsWith('/') ? path.slice(1) : path;
    return request('/admin/incidents/' + encodeURIComponent(id), {
      method: 'PATCH',
      body: o.body || {}
    });
  }
  if (key === 'security' && method === 'POST' && path === '/ip-blocks') {
    const ip = String(o.body?.ip || '').trim();
    const reason = String(o.body?.reason || '').trim();
    if (!ip || reason.length < 3) throw new ApiError(400, 'IP y motivo son obligatorios.', 'invalid_input');
    return request('/admin/security/ip-blocks', { method: 'POST', body: { ip, reason } });
  }
  if (key === 'security' && method === 'DELETE' && path.startsWith('/ip-blocks/')) {
    const id = path.slice('/ip-blocks/'.length);
    if (!id) throw new ApiError(400, 'Bloqueo no válido.', 'invalid_input');
    return request('/admin/security/ip-blocks/' + encodeURIComponent(id), { method: 'DELETE' });
  }
  if (key === 'security' && method === 'GET') {
    const [r, h, blocks] = await Promise.all([
      request('/admin/security/login-attempts?limit=100'),
      api('health'),
      request('/admin/security/ip-blocks?limit=100')
    ]);
    const attempts = (r.attempts || []).map(x => ({
      id: x.id, email: x.email || '—', ip: x.ip || '—',
      result: 'Acceso rechazado', date: dateValue(x.createdAt || x.created_at)
    }));
    return {
      ...paginate(attempts, o.query || {}),
      readiness: h.readiness,
      system: h.system,
      ipBlocks: (blocks.blocks || []).map(x => ({
        id: x.id, ip: x.ip, reason: x.reason || '—',
        createdBy: x.createdByEmail || x.createdBy || '—',
        createdAt: dateValue(x.createdAt)
      }))
    };
  }
  if (key === 'models' && method === 'PUT') {
    const modelId = String(o.body?.modelId || '').trim();
    if (!modelId || typeof o.body?.enabled !== 'boolean') throw new ApiError(400, 'Modelo o estado no válido.', 'invalid_input');
    const body = { modelId, enabled: o.body.enabled };
    if (typeof o.body.reason === 'string' && o.body.reason.trim()) body.reason = o.body.reason.trim();
    return request('/admin/models', { method: 'PUT', body });
  }
  if (method !== 'GET') {
    throw new ApiError(501, 'Esta acción todavía no tiene una operación administrativa equivalente en el backend. No se realizó ningún cambio.', 'backend_action_missing');
  }
  if (key === 'models') {
    const [catalog, usageResult] = await Promise.all([
      request('/admin/models'),
      summary(30).then(value => ({ ok: true, value })).catch(() => ({ ok: false, value: null }))
    ]);
    const usage = new Map((usageResult.value?.byModel || []).flatMap(item => {
      const calls = Number(item.calls);
      if (!Number.isFinite(calls)) return [];
      return [[String(item.id || item.modelId || item.name), calls], [String(item.name), calls]];
    }));
    const models = Array.isArray(catalog.models) ? catalog.models : [];
    const providers = [...new Map(models
      .map(m => [String(m.provider || '').trim(), m.provider || ''])
      .filter(([id]) => id)
    ).values()].map(name => ({ name, status: 'Disponible', latency: null }));
    const price = (value, unit) => value == null ? '—' : Number(value).toFixed(4) + ' / ' + unit;
    return {
      providers,
      catalogAvailable: catalog.catalogAvailable === true,
      unmatchedOverrides: Array.isArray(catalog.unmatchedOverrides) ? catalog.unmatchedOverrides.map(x => ({
        id: x.modelId, enabled: x.enabled === true, reason: x.reason || null, updatedAt: dateValue(x.updatedAt)
      })) : [],
      usageAvailable: usageResult.ok,
      items: models.map(m => ({
        id: m.id,
        name: m.name || m.id,
        provider: m.provider || '—',
        context: m.contextLength == null ? null : Number(m.contextLength),
        inputPrice: price(m.customerPricing?.inputPerMillion, '1M tokens'),
        outputPrice: price(m.customerPricing?.outputPerMillion, '1M tokens'),
        cacheReadPrice: price(m.customerPricing?.cacheReadPer1k, '1K tokens'),
        cacheWritePrice: price(m.customerPricing?.cacheWritePer1k, '1K tokens'),
        status: m.enabled === true ? 'Activo' : m.enabled === false ? 'Desactivado' : 'En catálogo',
        enabled: m.enabled == null ? null : Boolean(m.enabled),
        cost: price(m.customerPricing?.inputPerMillion, '1M tokens'),
        calls: usageResult.ok ? (usage.get(String(m.id)) ?? usage.get(String(m.name)) ?? null) : null
      }))
    };
  }
  if (key === 'health') {
    const [h, inf, readiness, metrics, incidents] = await Promise.all([
      request(CFG.endpoints.systemStatus),
      request(CFG.endpoints.inferenceStatus).catch(() => ({ provider: { configured: false } })),
      request('/system/readiness', { allowErrorResponse: true }).catch(() => null),
      request('/system/metrics', { allowErrorResponse: true }).catch(() => null),
      request('/admin/incidents?limit=100', { allowErrorResponse: true }).catch(() => null)
    ]);
    return {
      services: [
        { name: 'API principal', status: h.ok ? 'ok' : 'down', latency: null, uptime: null },
        { name: 'Inferencia', status: inf.provider?.configured ? 'ok' : 'warn', latency: null, uptime: null }
      ],
      system: { env: h.env || '—', dbMode: h.dbMode || '—', version: h.version || '—', uptimeSec: h.uptimeSec == null ? null : Number(h.uptimeSec), timestamp: dateValue(h.timestamp) },
      readiness: readiness ? { ready: readiness.ready === true, environment: readiness.environment || '—', summary: readiness.summary || {}, checks: Array.isArray(readiness.checks) ? readiness.checks : [] } : null,
      metrics: metrics && metrics.httpStatus < 400 && metrics.metrics ? metrics.metrics : null,
      metricsUnavailable: !metrics || metrics.httpStatus >= 400,
      incidents: incidents && incidents.httpStatus < 400 && Array.isArray(incidents.incidents) ? incidents.incidents : null
    };
  }
  if (key === 'settings' && method === 'GET') {
    const r = await request('/admin/settings');
    return { settings: r.settings || null };
  }
  if (key === 'settings' && method === 'PATCH') {
    const body = o.body || {};
    if (typeof body.maintenanceEnabled !== 'boolean' || typeof body.maintenanceMessage !== 'string') {
      throw new ApiError(400, 'Los ajustes de mantenimiento no son válidos.', 'invalid_input');
    }
    const r = await request('/admin/settings', { method: 'PATCH', body });
    return { settings: r.settings || null };
  }
  if (['ledger', 'core'].includes(key)) {
    return unsupported(({ ledger: 'La consulta global del ledger', core: 'La administración de licencias', tickets: 'La gestión de tickets', security: 'La gestión de seguridad', settings: 'Los ajustes globales', roles: 'La administración de roles' })[key]);
  }
  return unsupported('La operación solicitada (' + key + ')');
}

Object.assign(globalThis, { CFG, DEMO, api, ApiError });
