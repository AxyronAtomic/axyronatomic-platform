(() => {
  /* ============================================================
     CONFIGURACIÓN DEL BACKEND
     Deja vacío lo que aún no exista. Mientras un endpoint esté vacío,
     los formularios solo validan y avisan "backend no conectado":
     no se simula ningún inicio de sesión.
     ============================================================ */
  const AUTH_CONFIG = {
    apiBase: 'https://api.axyronatomic.com',
    endpoints: {
      login: '/api/auth/login',
      register: '/api/auth/register',
      google: '/api/auth/oauth/google',
      github: '/api/auth/oauth/github',
      forgot: '/api/auth/password-reset/request'
    },
    redirectAfterAuth: '/dashboard.html#/inicio'
  };
  const TOKEN_KEYS = ['axyron_token', 'axyron.token'];
  const saveToken = token => { try { TOKEN_KEYS.forEach(key => localStorage.setItem(key, token)); } catch (e) {} };
  const consumeOAuthToken = () => {
    const match = location.hash.match(/(?:^|[#&])token=([^&]+)/);
    if (!match) return;
    saveToken(decodeURIComponent(match[1]));
    history.replaceState(null, '', location.pathname + location.search);
    location.replace(AUTH_CONFIG.redirectAfterAuth);
  };
  consumeOAuthToken();

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const url = k => AUTH_CONFIG.endpoints[k] ? AUTH_CONFIG.apiBase + AUTH_CONFIG.endpoints[k] : '';
  const NOT_CONNECTED = 'No se pudo conectar con el servicio. Inténtalo de nuevo.';

  /* ---------- Tema (sistema / claro / oscuro) ---------- */
  const KEY = 'axyron-theme', modes = ['system', 'light', 'dark'];
  const labels = { system: 'sistema', light: 'claro', dark: 'oscuro' };
  const themeBtn = $('#themeBtn'), mq = matchMedia('(prefers-color-scheme: dark)');
  let mode = 'system';
  try { mode = localStorage.getItem(KEY) || 'system'; } catch (e) {}
  const applyTheme = () => {
    const dark = mode === 'system' ? mq.matches : mode === 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.mode = mode;
    if (themeBtn) { themeBtn.title = 'Tema: ' + labels[mode]; themeBtn.setAttribute('aria-label', 'Tema: ' + labels[mode]); }
  };
  if (themeBtn) themeBtn.addEventListener('click', () => {
    mode = modes[(modes.indexOf(mode) + 1) % 3];
    try { localStorage.setItem(KEY, mode); } catch (e) {}
    applyTheme();
  });
  mq.addEventListener('change', () => { if (mode === 'system') applyTheme(); });
  applyTheme();

  /* ---------- Vistas (solo cuando login y registro están en la misma página) ---------- */
  const views = $$('[data-view]');
  if (views.length > 1) {
    const route = () => {
      const v = location.hash === '#registro' ? 'registro' : 'login';
      views.forEach(el => { el.hidden = el.dataset.view !== v; });
      document.title = (v === 'registro' ? 'Crear cuenta' : 'Iniciar sesión') + ' · AXYRON ATOMIC';
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', route);
    route();
  }

  /* ---------- Utilidades de formulario ---------- */
  const showAlert = (form, type, text) => {
    const a = $('.alert', form.closest('.auth-card'));
    a.className = 'alert show ' + type; a.textContent = text;
  };
  const clearAlert = form => { const a = $('.alert', form.closest('.auth-card')); a.className = 'alert'; a.textContent = ''; };
  const setError = (input, text) => {
    const f = input.closest('.field'); f.classList.toggle('has-error', !!text);
    $('.msg', f).textContent = text || '';
    input.setAttribute('aria-invalid', text ? 'true' : 'false');
  };
  const emailOk = v => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
  const score = p => {
    let s = 0;
    if (p.length >= 8) s++;
    if (/[a-z]/.test(p) && /[A-Z]/.test(p)) s++;
    if (/\d/.test(p)) s++;
    if (/[^A-Za-z0-9]/.test(p) || p.length >= 14) s++;
    return p ? Math.max(1, s) : 0;
  };

  // Mostrar/ocultar contraseña
  $$('.toggle-pass').forEach(b => b.addEventListener('click', () => {
    const i = $('input', b.parentElement), show = i.type === 'password';
    i.type = show ? 'text' : 'password'; i.classList.toggle('pw-shown', show);
    b.setAttribute('aria-label', show ? 'Ocultar contraseña' : 'Mostrar contraseña');
    b.setAttribute('aria-pressed', String(show));
  }));

  async function send(form, key, payload, okText) {
    const endpoint = AUTH_CONFIG.endpoints[key];
    if (!endpoint) { showAlert(form, 'error', 'Servicio no disponible.'); return; }
    const btn = $('.btn-submit', form), label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Procesando…';
    try {
      const res = await fetch(AUTH_CONFIG.apiBase + endpoint, {
        method: 'POST', credentials: 'omit',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        const messages = {
          invalid_credentials: 'Correo o contraseña incorrectos. Comprueba también que hayas verificado tu correo.',
          email_exists: 'Ya existe una cuenta con ese correo.',
          rate_limited: 'Demasiados intentos. Espera un momento e inténtalo de nuevo.',
          invalid_input: 'Revisa los datos introducidos.',
          oauth_provider_not_configured: 'Este proveedor de acceso aún no está configurado.'
        };
        throw new Error(messages[data.error] || data.error || 'No se pudo completar la solicitud (' + res.status + ').');
      }
      if (key === 'login') {
        if (!data.token) throw new Error('El servidor no devolvió una sesión válida.');
        saveToken(data.token);
        showAlert(form, 'success', 'Sesión iniciada. Abriendo tu panel…');
        setTimeout(() => location.replace(AUTH_CONFIG.redirectAfterAuth), 250);
      } else if (key === 'register') {
        const delivery = data.emailVerification && data.emailVerification.delivery;
        showAlert(form, 'success', delivery === 'sent'
          ? 'Cuenta creada. Revisa tu correo y verifica la dirección antes de iniciar sesión.'
          : 'Cuenta creada. La verificación de correo está pendiente; revisa tu bandeja de entrada.');
      } else {
        showAlert(form, 'success', okText);
      }
    } catch (err) {
      showAlert(form, 'error', err.message || NOT_CONNECTED);
    } finally { btn.disabled = false; btn.textContent = label; }
  }

  /* ---------- Login ---------- */
  $$('.login-form').forEach(form => {
    const email = form.elements.email, pass = form.elements.password;
    form.addEventListener('submit', e => {
      e.preventDefault(); clearAlert(form);
      const eErr = !emailOk(email.value.trim()) ? 'Escribe un correo válido.' : '';
      const pErr = !pass.value ? 'Escribe tu contraseña.' : '';
      setError(email, eErr); setError(pass, pErr);
      if (eErr || pErr) { (eErr ? email : pass).focus(); return; }
      send(form, 'login', { email: email.value.trim(), password: pass.value, remember: form.elements.remember.checked }, 'Sesión iniciada. Redirigiendo…');
    });
    $('[data-forgot]', form).addEventListener('click', ev => {
      ev.preventDefault(); clearAlert(form);
      if (!emailOk(email.value.trim())) { setError(email, 'Escribe tu correo y vuelve a pulsar “¿Olvidaste tu contraseña?”.'); email.focus(); return; }
      setError(email, '');
      send(form, 'forgot', { email: email.value.trim() }, 'Si el correo existe, recibirás instrucciones para restablecer tu contraseña.');
    });
  });

  /* ---------- Registro ---------- */
  $$('.register-form').forEach(form => {
    const { name, email, password, confirm, terms } = form.elements;
    const meter = $('.strength', form), mlabel = $('.strength-label', form);
    const names = ['', 'Débil', 'Regular', 'Buena', 'Excelente'];
    password.addEventListener('input', () => {
      const s = score(password.value); meter.dataset.s = s;
      mlabel.textContent = s ? 'Seguridad: ' + names[s] : 'Mínimo 8 caracteres, con letras y números.';
    });
    form.addEventListener('submit', e => {
      e.preventDefault(); clearAlert(form);
      const errs = [
        [name, name.value.trim().length < 2 ? 'Escribe tu nombre.' : ''],
        [email, !emailOk(email.value.trim()) ? 'Escribe un correo válido.' : ''],
        [password, password.value.length < 8 || !/\d/.test(password.value) || !/[A-Za-z]/.test(password.value) ? 'Mínimo 8 caracteres, con letras y números.' : ''],
        [confirm, confirm.value !== password.value ? 'Las contraseñas no coinciden.' : '']
      ];
      errs.forEach(([i, m]) => setError(i, m));
      const bad = errs.find(x => x[1]);
      if (bad) { bad[0].focus(); return; }
      if (!terms.checked) { showAlert(form, 'error', 'Debes aceptar los Términos y la Política de privacidad.'); terms.focus(); return; }
      send(form, 'register', { displayName: name.value.trim(), email: email.value.trim(), password: password.value, acceptTerms: true }, 'Cuenta creada.');
    });
  });

  /* ---------- Google y GitHub ---------- */
  $$('[data-oauth]').forEach(btn => btn.addEventListener('click', () => {
    const provider = btn.dataset.oauth, form = $('form', btn.closest('.auth-card'));
    const isRegister = !!form?.classList.contains('register-form');
    const terms = form?.elements?.terms;
    if (isRegister && !terms?.checked) { showAlert(form, 'error', 'Debes aceptar los Términos y la Política de privacidad.'); return; }
    const endpoint = AUTH_CONFIG.endpoints[provider];
    if (!endpoint) { showAlert(form, 'error', 'Proveedor de acceso no disponible.'); return; }
    const query = new URLSearchParams({ mode: isRegister ? 'register' : 'login', ...(isRegister ? { terms: '1' } : {}) });
    location.href = AUTH_CONFIG.apiBase + endpoint + '?' + query.toString();
  }));
})();
