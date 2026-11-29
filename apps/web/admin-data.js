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