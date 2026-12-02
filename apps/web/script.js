(() => {
  const fetchWithTimeout = (url, options = {}, timeoutMs = 12000) => {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
    return fetch(url, { ...options, signal: controller.signal }).finally(() => window.clearTimeout(timeoutId));
  };
  const header = document.getElementById('header');
  const burger = document.getElementById('burger');
  const nav = document.getElementById('nav');
  const links = [...nav.querySelectorAll(':scope > a')];
  const faqs = [...document.querySelectorAll('.faq details')];

  // Carrusel de FAQ: tarjetas deslizables y una sola respuesta abierta
  const faqTrack = document.getElementById('faq-carousel');
  const faqPrev = document.querySelector('[data-faq-prev]');
  const faqNext = document.querySelector('[data-faq-next]');
  const faqCount = document.querySelector('.faq-carousel-count');
  if (faqTrack && faqs.length) {
    const faqStep = () => {
      const first = faqs[0];
      const gap = parseFloat(getComputedStyle(faqTrack).gap) || 16;
      return first.getBoundingClientRect().width + gap;
    };
    const updateFaqControls = () => {
      const index = Math.min(faqs.length, Math.max(1, Math.round(faqTrack.scrollLeft / faqStep()) + 1));
      if (faqCount) faqCount.textContent = String(index).padStart(2, '0') + ' / ' + String(faqs.length).padStart(2, '0');
      if (faqPrev) faqPrev.disabled = faqTrack.scrollLeft <= 2;
      if (faqNext) faqNext.disabled = faqTrack.scrollLeft + faqTrack.clientWidth >= faqTrack.scrollWidth - 2;
    };
    faqPrev?.addEventListener('click', () => faqTrack.scrollBy({ left: -faqStep(), behavior: 'smooth' }));
    faqNext?.addEventListener('click', () => faqTrack.scrollBy({ left: faqStep(), behavior: 'smooth' }));
    faqTrack.addEventListener('scroll', updateFaqControls, { passive: true });
    window.addEventListener('resize', updateFaqControls, { passive: true });
    updateFaqControls();
  }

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

  // Precios públicos: siempre se leen del catálogo real del backend.
  const pricingSection = document.getElementById('planes-comerciales');
  if (pricingSection) {
    const pricingUrl = 'https://api.axyronatomic.com/api/billing/public-catalog';
    const cards = [...pricingSection.querySelectorAll('.home-pricing-card')];
    const pricingRetry = pricingSection.querySelector('[data-pricing-retry]');
    const money = (cents, currency) => {
      const value = Number(cents);
      if (!Number.isFinite(value)) return 'No disponible';
      return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: currency || 'USD',
        maximumFractionDigits: 2,
      }).format(value / 100);
    };
    const refreshPricingCatalog = async () => {
      try {
        const response = await fetchWithTimeout(pricingUrl, { cache: 'no-store', credentials: 'omit' });
        if (!response.ok) throw new Error('pricing_catalog_unavailable');
        const data = await response.json();
        if (!data || data.ok !== true || !Array.isArray(data.plans)) {
          throw new Error('invalid_pricing_catalog');
        }

        const grouped = new Map();
        data.plans.forEach(plan => {
          if (!plan || typeof plan.name !== 'string') return;
          const key = plan.name.trim().toLowerCase();
          const item = grouped.get(key) || {};
          item[plan.interval === 'year' ? 'year' : 'month'] = plan;
          grouped.set(key, item);
        });

        cards.forEach(card => {
          const nameNode = card.querySelector('h3');
          const priceNode = card.querySelector('strong');
          const annualNode = card.querySelector('p');
          const linkNode = card.querySelector('a');
          if (!nameNode || !priceNode || !annualNode) return;

          const key = nameNode.textContent.trim().toLowerCase();
          if (key === 'enterprise') return;
          const plan = grouped.get(key) || {};
          const month = plan.month;
          const year = plan.year;

          priceNode.textContent = month ? money(month.price_cents ?? month.priceCents, month.currency) : 'No disponible';
          const suffix = document.createElement('small');
          suffix.textContent = month ? '/mes' : '';
          if (month) priceNode.appendChild(suffix);
          annualNode.textContent = year
            ? money(year.price_cents ?? year.priceCents, year.currency) + '/año'
            : 'Precio anual no disponible';

          if (linkNode) {
            const purchasable = Boolean(month?.active !== false && month?.purchasable);
            linkNode.textContent = purchasable ? 'Empezar →' : 'Ver disponibilidad →';
            linkNode.href = purchasable ? 'registro.html' : 'pricing.html';
          }
        if (pricingRetry) pricingRetry.hidden = true;
        });
      } catch (error) {
        cards.forEach(card => {
          const nameNode = card.querySelector('h3');
          const priceNode = card.querySelector('strong');
          const annualNode = card.querySelector('p');
          if (!nameNode || !priceNode || !annualNode || nameNode.textContent.trim().toLowerCase() === 'enterprise') return;
          priceNode.textContent = 'Precio no disponible';
          annualNode.textContent = 'No se pudo consultar el catálogo. Reintenta o revisa pricing.';
        });
        if (pricingRetry) pricingRetry.hidden = false;
      }
    };
    if (pricingRetry) pricingRetry.addEventListener('click', refreshPricingCatalog);
    refreshPricingCatalog();
  }

  // Catálogo público completo: refresca la lista y sus precios cada minuto.
  const modelCount = document.getElementById('model-count');
  const modelCountLabel = document.getElementById('model-count-label');
  const modelTableBody = document.getElementById('model-table-body');
  const modelCatalogUpdated = document.getElementById('model-catalog-updated');
  const modelRetry = document.getElementById('model-catalog-retry');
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
      if (modelRetry) modelRetry.disabled = true;
      if (modelCountLabel) modelCountLabel.textContent = 'Actualizando catálogo…';
      try {
        const response = await fetchWithTimeout(catalogUrl, { cache: 'no-store', credentials: 'omit' });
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
        if (typeof startModelCarousel === 'function') startModelCarousel();
        modelCount.textContent = data.count.toLocaleString('es-ES');
        modelCountLabel.textContent = data.count === 1 ? 'modelo activo' : 'modelos activos';
        if (modelRetry) modelRetry.hidden = true;
        if (modelCatalogUpdated) {
          const updatedAt = new Date(data.updatedAt);
          modelCatalogUpdated.textContent = Number.isNaN(updatedAt.getTime())
            ? 'Catálogo actualizado. Próxima comprobación en 60 segundos.'
            : 'Última actualización: ' + updatedAt.toLocaleString('es-ES') + '. Próxima comprobación en 60 segundos.';
        }
      } catch {
        if (!modelTableBody.children.length || modelTableBody.querySelector('.model-table-state')) {
          const row = document.createElement('tr');
          addCell(row, 'No se pudo cargar el catálogo. Comprueba la conexión e inténtalo de nuevo.', 'model-table-state');
          row.firstElementChild.colSpan = 6;
          modelTableBody.replaceChildren(row);
        }
        if (modelRetry) modelRetry.hidden = false;
        modelCount.textContent = '—';
        modelCountLabel.textContent = 'Catálogo no disponible';
        if (modelCatalogUpdated) modelCatalogUpdated.textContent = 'No se pudo actualizar el catálogo.';
        if (modelRetry) modelRetry.hidden = false;
      } finally {
        if (modelRetry) modelRetry.disabled = false;
      }
    };
    if (modelRetry) modelRetry.addEventListener('click', refreshModelCatalog);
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
