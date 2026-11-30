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

  // Catálogo público completo: refresca la lista y sus precios cada minuto.
  const modelCount = document.getElementById('model-count');
  const modelCountLabel = document.getElementById('model-count-label');
  const modelTableBody = document.getElementById('model-table-body');
  const modelCatalogUpdated = document.getElementById('model-catalog-updated');
  if (modelCount && modelCountLabel && modelTableBody) {
    const catalogUrl = 'https://api.axyronatomic.com/api/public/models';
    const formatContext = value => {
      if (!Number.isSafeInteger(value) || value <= 0) return 'No disponible';
      return value.toLocaleString('es-ES') + ' tokens';
    };
    const formatPrice = (value, currency) => {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 'No disponible';
      return new Intl.NumberFormat('es-ES', { style: 'currency', currency: currency || 'USD', maximumSignificantDigits: 6 }).format(value);
    };
    const addCell = (row, value, className = '') => {
      const cell = document.createElement('td');
      cell.textContent = value;
      if (className) cell.className = className;
      row.appendChild(cell);
    };
    const refreshModelCatalog = async () => {
      try {
        const response = await fetch(catalogUrl, { cache: 'no-store', credentials: 'omit' });
        if (!response.ok) throw new Error('catalog_unavailable');
        const data = await response.json();
        if (!data || data.ok !== true || !Array.isArray(data.models) ||
            !Number.isSafeInteger(data.count) || data.count !== data.models.length) {
          throw new Error('invalid_model_catalog');
        }
        const fragment = document.createDocumentFragment();
        if (data.models.length === 0) {
          const row = document.createElement('tr');
          addCell(row, 'No hay modelos disponibles en este momento.', 'model-table-state');
          row.firstElementChild.colSpan = 6;
          fragment.appendChild(row);
        } else {
          data.models.forEach(model => {
            if (!model || typeof model.id !== 'string' || typeof model.name !== 'string') return;
            const row = document.createElement('tr');
            const pricing = model.pricing && typeof model.pricing === 'object' ? model.pricing : {};
            const currency = typeof pricing.currency === 'string' ? pricing.currency : 'USD';
            addCell(row, model.name, 'model-name-cell');
            addCell(row, formatContext(model.contextLength));
            addCell(row, formatPrice(pricing.inputPerMillion, currency) + ' / 1M');
            addCell(row, formatPrice(pricing.outputPerMillion, currency) + ' / 1M');
            addCell(row, formatPrice(pricing.cacheReadPer1k, currency) + ' / 1K');
            addCell(row, formatPrice(pricing.cacheWritePer1k, currency) + ' / 1K');
            fragment.appendChild(row);
          });
        }
        modelTableBody.replaceChildren(fragment);
        startModelCarousel();
        modelCount.textContent = data.count.toLocaleString('es-ES');
        modelCountLabel.textContent = data.count === 1 ? 'modelo activo' : 'modelos activos';
        if (modelCatalogUpdated) {
          const updatedAt = new Date(data.updatedAt);
          modelCatalogUpdated.textContent = Number.isNaN(updatedAt.getTime())
            ? 'Catálogo actualizado. Próxima comprobación en 60 segundos.'
            : 'Última actualización: ' + updatedAt.toLocaleString('es-ES') + '. Próxima comprobación en 60 segundos.';
        }
      } catch {
        if (!modelTableBody.children.length || modelTableBody.querySelector('.model-table-state')) {
          const row = document.createElement('tr');
          addCell(row, 'No se pudo cargar el catálogo. Inténtalo de nuevo más tarde.', 'model-table-state');
          row.firstElementChild.colSpan = 6;
          modelTableBody.replaceChildren(row);
        }
        modelCount.textContent = '—';
        modelCountLabel.textContent = 'Catálogo no disponible';
        if (modelCatalogUpdated) modelCatalogUpdated.textContent = 'No se pudo actualizar el catálogo.';
      }
    };
    refreshModelCatalog();
    window.setInterval(refreshModelCatalog, 60000);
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
