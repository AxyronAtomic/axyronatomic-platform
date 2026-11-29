(() => {
  const header = document.getElementById('header');
  const burger = document.getElementById('burger');
  const nav = document.getElementById('nav');
  const links = [...nav.querySelectorAll(':scope > a')];
  const faqs = [...document.querySelectorAll('.faq details')];

  // Año del copyright
  document.getElementById('year').textContent = new Date().getFullYear();

  // Menú móvil
  const setMenu = (open) => {
    nav.classList.toggle('open', open);
    burger.setAttribute('aria-expanded', String(open));
    burger.setAttribute('aria-label', open ? 'Cerrar menú' : 'Abrir menú');
  };
  burger.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
  links.forEach(a => a.addEventListener('click', () => setMenu(false)));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') setMenu(false); });
  window.addEventListener('resize', () => { if (innerWidth > 860) setMenu(false); });

  // Header con borde al hacer scroll
  const onScroll = () => header.classList.toggle('scrolled', scrollY > 10);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  // Enlace activo según la sección visible
  const sections = links
    .map(a => document.querySelector(a.getAttribute('href')))
    .filter(Boolean);
  const io = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      links.forEach(a => a.classList.toggle('active', a.getAttribute('href') === '#' + entry.target.id));
    });
  }, { rootMargin: '-45% 0px -50% 0px' });
  sections.forEach(s => io.observe(s));

  // Cantidad real de modelos activos: consulta el backend y actualiza periódicamente.
  const modelCount = document.getElementById('model-count');
  const modelCountLabel = document.getElementById('model-count-label');
  if (modelCount && modelCountLabel) {
    const countUrl = 'https://api.axyronatomic.com/api/public/models/count';
    const refreshModelCount = async () => {
      try {
        const response = await fetch(countUrl, { cache: 'no-store', credentials: 'omit' });
        if (!response.ok) throw new Error('catalog_unavailable');
        const data = await response.json();
        if (!data || data.ok !== true || !Number.isSafeInteger(data.count) || data.count < 0) {
          throw new Error('invalid_catalog_count');
        }
        modelCount.textContent = data.count.toLocaleString('es-ES');
        modelCountLabel.textContent = data.count === 1 ? 'modelo activo' : 'modelos activos';
      } catch {
        modelCount.textContent = '—';
        modelCountLabel.textContent = 'Cantidad no disponible';
      }
    };
    refreshModelCount();
    window.setInterval(refreshModelCount, 60000);
  }

  // FAQ: solo una pregunta abierta a la vez
  faqs.forEach(d => d.addEventListener('toggle', () => {
    if (d.open) faqs.forEach(o => { if (o !== d) o.open = false; });
  }));

  // Selector de tema: sistema -> claro -> oscuro
  const KEY = 'axyron-theme', modes = ['system', 'light', 'dark'];
  const themeBtn = document.getElementById('themeBtn');
  const mq = matchMedia('(prefers-color-scheme: dark)');
  const labels = { system: 'sistema', light: 'claro', dark: 'oscuro' };
  let mode = 'system';
  try { mode = localStorage.getItem(KEY) || 'system'; } catch (e) {}
  const applyTheme = () => {
    const dark = mode === 'system' ? mq.matches : mode === 'dark';
    const root = document.documentElement;
    root.dataset.theme = dark ? 'dark' : 'light';
    root.dataset.mode = mode;
    themeBtn.setAttribute('aria-label', 'Tema: ' + labels[mode]);
    themeBtn.title = 'Tema: ' + labels[mode];
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#030617' : '#f3f6ff';
  };
  themeBtn.addEventListener('click', () => {
    mode = modes[(modes.indexOf(mode) + 1) % modes.length];
    try { localStorage.setItem(KEY, mode); } catch (e) {}
    applyTheme();
  });
  mq.addEventListener('change', () => { if (mode === 'system') applyTheme(); });
  applyTheme();
})();
