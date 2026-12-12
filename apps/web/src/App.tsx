import React, { useEffect, useState } from "react";
import { BrowserRouter, Link, Navigate, NavLink, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { APP_NAME } from "@axyron/shared";
import { Home } from "./pages/Home";
import { AuthPage, OAuthCallbackPage, CoreAuthorizePage } from "./pages/AuthPage";
import { AuthActionPage } from "./pages/AuthActionPage";
import { ChatPage } from "./pages/ChatPage";
import { Pricing } from "./pages/Pricing";
import { Docs } from "./pages/Docs";
import { Account } from "./pages/Account";
import { Support } from "./pages/Support";
import { PublicSupport } from "./pages/PublicSupport";
import { isAdminHost } from "./lib/hosts";
import { ComputePage } from "./pages/ComputePage";
import { ComputeJobPage } from "./pages/ComputeJobPage";
import { ByokCredentials } from "./pages/ByokCredentials";
import { Billing } from "./pages/Billing";
import { Credits } from "./pages/Credits";
import { Admin } from "./pages/Admin";
import { SimplePage } from "./pages/SimplePage";
import { api } from "./lib/api";

const TITLES: Record<string, string> = {
  "/": "AXYRON ATOMIC · Plataforma de IA, compute y facturación",
  "/pricing": "Planes y precios — AXYRON ATOMIC",
  "/docs": "Documentación — AXYRON ATOMIC",
  "/support": "Soporte — AXYRON ATOMIC",
  "/login": "Acceso — AXYRON ATOMIC",
  "/register": "Crear cuenta — AXYRON ATOMIC",
  "/auth/login": "Acceso seguro — AXYRON ATOMIC",
  "/auth/register": "Crear cuenta — AXYRON ATOMIC",
  "/oauth/callback": "Autenticación — AXYRON ATOMIC",
  "/core/authorize": "Autorizar AXYRON-CORE — AXYRON ATOMIC",
  "/auth/verify-email": "Verificación de correo — AXYRON ATOMIC",
  "/auth/reset-password": "Restablecer contraseña — AXYRON ATOMIC",
  "/app/chat": "Inferencia — AXYRON ATOMIC",
  "/app/credits": "Créditos — AXYRON ATOMIC",
  "/app/billing": "Facturación — AXYRON ATOMIC",
  "/app/account": "Mi cuenta — AXYRON ATOMIC",
  "/app/support": "Soporte — AXYRON ATOMIC",
  "/app/compute": "Compute — AXYRON ATOMIC",
  "/app/byok": "Claves de proveedor — AXYRON ATOMIC",
  "/chat": "Chat — AXYRON ATOMIC",
  "/credits": "Créditos — AXYRON ATOMIC",
  "/account": "Cuenta — AXYRON ATOMIC",
  "/billing": "Facturación — AXYRON ATOMIC",
  "/admin": "Administración — AXYRON ATOMIC",
};
const PUBLIC_PATHS = ["/", "/pricing", "/docs", "/support", "/login", "/register", "/oauth/callback"];

function PageMeta() {
  const { pathname } = useLocation();
  const adminHost = isAdminHost(window.location.hostname);
  useEffect(() => {
    const isComputeJob = pathname.startsWith("/app/compute/jobs/");
    document.title = adminHost
      ? (pathname === "/login" ? "Acceso administrativo — AXYRON ATOMIC" : "Administración — AXYRON ATOMIC")
      : (TITLES[pathname] ?? (isComputeJob ? "Ejecución Compute — AXYRON ATOMIC" : "Página no encontrada — AXYRON ATOMIC"));
    const set = (sel: string, make: () => HTMLElement, attr: string, val: string) => {
      let el = document.head.querySelector<HTMLElement>(sel);
      if (!el) { el = make(); document.head.appendChild(el); }
      el.setAttribute(attr, val);
    };
    const canonicalOrigin = adminHost ? window.location.origin : "https://axyronatomic.com";
    const canonicalPath = adminHost ? pathname : (PUBLIC_PATHS.includes(pathname) ? pathname : "/");
    set('link[rel="canonical"]', () => Object.assign(document.createElement("link"), { rel: "canonical" }), "href", `${canonicalOrigin}${canonicalPath}`);
    set('meta[name="robots"]', () => Object.assign(document.createElement("meta"), { name: "robots" }), "content", !adminHost && PUBLIC_PATHS.includes(pathname) ? "index,follow" : "noindex,nofollow");
    window.scrollTo(0, 0);
  }, [pathname, adminHost]);
  return null;
}

class AdminRenderBoundary extends React.Component<{ children: React.ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  componentDidCatch(error: unknown) {
    console.error("[admin-render-error]", error);
  }
  render() {
    if (this.state.error) {
      return <section className="panel admin-render-failure" role="alert">
        <h2>El panel encontró un error al actualizarse</h2>
        <p>La interfaz sigue activa; el error quedó aislado para evitar una pantalla negra.</p>
        <pre>{this.state.error}</pre>
        <button onClick={() => this.setState({ error: null })}>Reintentar panel</button>
      </section>;
    }
    return this.props.children;
  }
}

function AdminRoute() {
  const [state, setState] = useState<"loading" | "allowed" | "unauthenticated" | "forbidden">("loading");
  useEffect(() => {
    let active = true;
    api("/api/auth/me", { auth: true }).then((result) => {
      if (!active) return;
      if (!result.ok) setState("unauthenticated");
      else setState(result.user?.role === "admin" ? "allowed" : "forbidden");
    }).catch(() => { if (active) setState("unauthenticated"); });
    return () => { active = false; };
  }, []);
  if (state === "loading") return <section className="panel"><h2>Verificando acceso</h2><p className="muted">Comprobando permisos administrativos…</p></section>;
  if (state === "unauthenticated") return <Navigate to="/login" replace />;
  if (state === "forbidden") return <section className="panel"><h2>Acceso denegado</h2><p className="muted">Esta cuenta no tiene permisos administrativos.</p><Link to="/login">Iniciar sesión con otra cuenta</Link></section>;
  return <Admin />;
}

function AdminHostApp() {
  return (
    <BrowserRouter>
      <PageMeta />
      <a className="skip" href="#main">Saltar al contenido</a>
      <div className="shell admin-shell">
        <nav className="nav admin-topbar" aria-label="Administración">
          <Link to="/admin" className="brand">
            <img src="/logo.jpg" alt="" className="brand-logo" />
            <span>{APP_NAME}</span>
            <span className="admin-brand-label">ADMIN</span>
          </Link>
          <div className="links">
            <NavLink to="/admin">Panel administrativo</NavLink>
            <NavLink to="/login">Cambiar acceso</NavLink>
          </div>
        </nav>
        <main id="main" tabIndex={-1}>
          <Routes>
            <Route path="/" element={<Navigate to="/admin" replace />} />
            <Route path="/admin" element={<AdminRenderBoundary><AdminRoute /></AdminRenderBoundary>} />
            <Route path="/login" element={<AuthPage mode="login" />} />
            <Route path="*" element={<Navigate to="/admin" replace />} />
          </Routes>
        </main>
      </div>
    </BrowserRouter>
  );
}

function AdsKeeperLoading() {
  return (
    <section className="client-loading" aria-label="Verificando sesión segura">
      <div className="adskeeper-loading-inner">
        <div className="client-loading-status"><span className="client-pulse" /> Verificando sesión segura…</div>
      </div>
    </section>
  );
}

function ClientRoute() {
  const [status, setStatus] = useState<"loading" | "allowed" | "unauthenticated">("loading");
  useEffect(() => {
    let active = true;
    const loadingStartedAt = performance.now();
    const MIN_LOADING_MS = 2500;

    const finish = (nextStatus: "allowed" | "unauthenticated") => {
      const elapsed = performance.now() - loadingStartedAt;
      const remaining = Math.max(0, MIN_LOADING_MS - elapsed);
      window.setTimeout(() => {
        if (active) setStatus(nextStatus);
      }, remaining);
    };

    api("/api/auth/me", { auth: true }).then((result) => {
      finish(result?.ok ? "allowed" : "unauthenticated");
    }).catch(() => { finish("unauthenticated"); });

    return () => { active = false; };
  }, []);
  if (status === "loading") return <AdsKeeperLoading />;
  if (status === "unauthenticated") return <Navigate to="/auth/login" replace />;
  return <ClientShell />;
}

type UserNotification = {
  id: string; kind: string; title: string; message: string;
  href?: string | null; read_at?: string | null; readAt?: number | string | null;
  created_at?: string | null; createdAt?: number | string | null;
};

function NotificationCenter() {
  const [items, setItems] = useState<UserNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const refreshInFlight = React.useRef(false);

  async function refresh(quiet = false) {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    if (!quiet) setLoading(true);
    try {
      const result = await api("/api/auth/notifications", { auth: true });
      if (result?.ok && Array.isArray(result.notifications)) {
        setItems(result.notifications);
        setUnread(Number(result.unreadCount || 0));
        setError("");
      } else if (result?.status !== 401) {
        setError("No se pudieron cargar las notificaciones.");
      }
    } catch {
      setError("No se pudieron cargar las notificaciones. Comprueba tu conexión e inténtalo de nuevo.");
    } finally {
      refreshInFlight.current = false;
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { void refresh(true); }, 60000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);

  async function markRead(item: UserNotification) {
    if (item.read_at || item.readAt) return;
    try {
      const result = await api("/api/auth/notifications/" + encodeURIComponent(item.id) + "/read", { method: "POST", auth: true });
      if (!result?.ok) throw new Error("mark_read_failed");
      setItems(current => current.map(entry => entry.id === item.id ? { ...entry, readAt: entry.read_at || entry.readAt || new Date().toISOString() } : entry));
      if (result.changed !== false) setUnread(value => Math.max(0, value - 1));
      setError("");
    } catch {
      setError("No se pudo actualizar esta notificación. Inténtalo de nuevo.");
    }
  }

  async function markAllRead() {
    try {
      const result = await api("/api/auth/notifications/read-all", { method: "POST", auth: true });
      if (!result?.ok) throw new Error("mark_all_read_failed");
      const now = new Date().toISOString();
      setItems(current => current.map(item => ({ ...item, readAt: item.read_at || item.readAt || now })));
      setUnread(0);
      setError("");
    } catch {
      setError("No se pudieron marcar como leídas. Inténtalo de nuevo.");
    }
  }

  const dateLabel = (item: UserNotification) => {
    const raw = item.created_at || item.createdAt;
    const date = raw ? new Date(raw) : null;
    return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : "Fecha no disponible";
  };

  return (
    <div className="notification-center">
      <button type="button" className={open ? "notification-trigger active" : "notification-trigger"}
        aria-label={unread ? "Notificaciones, " + unread + " sin leer" : "Notificaciones"}
        aria-expanded={open} aria-haspopup="dialog" onClick={() => { setOpen(value => !value); if (!open) void refresh(true); }}>
        <span aria-hidden="true" className="notification-bell">⌁</span>
        {unread > 0 && <i>{unread > 99 ? "99+" : unread}</i>}
      </button>
      {open && <section className="notification-panel" role="dialog" aria-label="Centro de notificaciones">
        <header className="notification-panel-head">
          <div><span className="admin-kicker">AXYRON IDENTITY</span><h2>Notificaciones</h2><p>{unread} sin leer</p></div>
          <button type="button" aria-label="Cerrar notificaciones" onClick={() => setOpen(false)}>×</button>
        </header>
        {unread > 0 && <button type="button" className="notification-read-all" onClick={() => void markAllRead()}>Marcar todas como leídas</button>}
        {error && <p className="notification-error" role="alert">{error}</p>}
        <div className="notification-list" aria-live="polite">
          {loading && !items.length ? <p className="notification-empty">Cargando notificaciones…</p> :
            items.length ? items.map(item => {
              const isRead = Boolean(item.read_at || item.readAt);
              const href = item.href && item.href.startsWith("/") && !item.href.startsWith("//") ? item.href : null;
              const content = <><span className="notification-item-top"><b>{item.title}</b>{!isRead && <i aria-label="Sin leer" />}</span><span className="notification-message">{item.message}</span><time>{dateLabel(item)}</time></>;
              return <article className={isRead ? "notification-item read" : "notification-item"} key={item.id}>
                {href ? <Link to={href} onClick={() => { void markRead(item); setOpen(false); }}>{content}</Link> :
                  <button type="button" onClick={() => void markRead(item)}>{content}</button>}
              </article>;
            }) : <p className="notification-empty">Todavía no tienes notificaciones.</p>}
        </div>
        <footer className="notification-panel-foot"><span>Actualización automática cada minuto</span><button type="button" onClick={() => void refresh()}>↻ Actualizar</button></footer>
      </section>}
    </div>
  );
}

function ClientShell() {
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();
  useEffect(() => { setMenuOpen(false); }, [location.pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setMenuOpen(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [menuOpen]);
  return (
    <div className="client-platform">
      {menuOpen && <button className="client-menu-backdrop" type="button" aria-label="Cerrar navegación" onClick={() => setMenuOpen(false)} />}
      <aside id="client-navigation" className={menuOpen ? "client-sidebar open" : "client-sidebar"}>
        <Link to="/" className="client-brand"><img src="/logo.jpg" alt="" /><span>AXYRON <b>ATOMIC</b><small>USER PLATFORM</small></span></Link>
        <div className="client-nav-label">WORKSPACE</div>
        <nav className="client-nav" aria-label="Navegación de la plataforma">
          <NavLink to="/app/chat" onClick={() => setMenuOpen(false)}><span>◈</span> Inferencia</NavLink>
          <NavLink to="/app/compute" onClick={() => setMenuOpen(false)}><span>⬡</span> Compute</NavLink>
          <NavLink to="/app/byok" onClick={() => setMenuOpen(false)}><span>⌘</span> Claves IA</NavLink>
          <NavLink to="/app/credits" onClick={() => setMenuOpen(false)}><span>◇</span> Créditos</NavLink>
          <NavLink to="/app/billing" onClick={() => setMenuOpen(false)}><span>▤</span> Facturación</NavLink>
        </nav>
        <div className="client-nav-label client-account-label">ACCOUNT</div>
        <nav className="client-nav">
          <NavLink to="/app/account" onClick={() => setMenuOpen(false)}><span>◎</span> Mi cuenta</NavLink>
          <NavLink to="/app/account#activity" onClick={() => setMenuOpen(false)}><span>◷</span> Actividad</NavLink>
          <NavLink to="/app/support" onClick={() => setMenuOpen(false)}><span>?</span> Soporte</NavLink>
        </nav>
        <div className="client-sidebar-foot"><span className="client-online-dot" /> SESIÓN PROTEGIDA <small>AXYRON IDENTITY</small></div>
      </aside>
      <div className="client-main">
        <header className="client-topbar">
          <button className="client-menu-toggle" type="button" aria-label={menuOpen ? "Cerrar navegación" : "Abrir navegación"} aria-controls="client-navigation" aria-expanded={menuOpen} onClick={() => setMenuOpen(v => !v)}>{menuOpen ? "×" : "☰"}</button>
          <div><span>AXYRON ATOMIC</span><b> / USER PLATFORM</b></div>
          <div className="client-top-actions"><NotificationCenter /><Link to="/app/account" className="client-top-link">MI CUENTA ↗</Link></div>
        </header>
        <main id="main" tabIndex={-1} className="client-content"><Outlet /></main>
        <footer className="client-footer"><span>AXYRON ATOMIC · USER ENVIRONMENT</span><span>PRIVATE SESSION · ENCRYPTED ACCESS</span></footer>
      </div>
    </div>
  );
}

function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="auth-route-shell">
      <header className="auth-route-header">
        <Link to="/" className="auth-route-brand"><img src="/logo.jpg" alt="" /> AXYRON ATOMIC</Link>
        <span>IDENTITY & ACCESS MANAGEMENT</span>
        <Link to="/" className="auth-back-link">VOLVER AL SITIO ↗</Link>
      </header>
      {children}
      <footer className="auth-route-footer"><span>AXYRON IDENTITY</span><span>SECURE AUTHENTICATION · OAUTH 2.0</span></footer>
    </div>
  );
}

function PublicFooter() {
  return (
    <footer className="ax-footer">
      <div className="ax-wrap">
        <div className="ax-footer-grid">
          <div className="ax-footer-brand">
            <Link to="/" className="ax-brand"><img src="/logo-96.png" alt="" /><span>{APP_NAME}<small>COMPUTE PLATFORM</small></span></Link>
            <p>Plataforma de inferencia, cómputo y facturación para equipos que construyen con inteligencia artificial.</p>
          </div>
          <div>
            <h4>Plataforma</h4>
            <ul>
              <li><Link to="/pricing">Precios</Link></li>
              <li><Link to="/docs">Documentación</Link></li>
              <li><a href="https://api.axyronatomic.com/api/system/live" target="_blank" rel="noopener noreferrer">Estado del sistema ↗</a></li>
            </ul>
          </div>
          <div>
            <h4>Producto</h4>
            <ul>
              <li><Link to="/app/chat">Inferencia</Link></li>
              <li><Link to="/app/compute">Compute</Link></li>
              <li><a href="https://github.com/AxyronAtomic/Axyron-Cyber-Core" target="_blank" rel="noopener noreferrer">AXYRON-CYBER-CORE ↗</a></li>
            </ul>
          </div>
          <div>
            <h4>Cuenta</h4>
            <ul>
              <li><Link to="/auth/login">Iniciar sesión</Link></li>
              <li><Link to="/auth/register">Crear cuenta</Link></li>
              <li><Link to="/support">Soporte</Link></li>
              <li><a href="/terminos.html">Términos</a></li>
              <li><a href="/privacidad.html">Privacidad</a></li>
            </ul>
          </div>
        </div>
        <div className="ax-footer-bottom">
          <span>© {new Date().getFullYear()} AXYRON ATOMIC. TODOS LOS DERECHOS RESERVADOS.</span>
          <span>IDENTITY · INFERENCE · COMPUTE · BILLING</span>
        </div>
      </div>
    </footer>
  );
}

function PublicLayout() {
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();
  useEffect(() => { setMenuOpen(false); }, [location.pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setMenuOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [menuOpen]);
  return (
    <div className="ax-page">
      <header className="ax-nav">
        <div className="ax-wrap ax-nav-inner">
          <Link to="/" className="ax-brand" aria-label={APP_NAME}>
            <img src="/logo-96.png" alt="" />
            <span>{APP_NAME}<small>COMPUTE PLATFORM</small></span>
          </Link>
          <nav className="ax-nav-links" aria-label="Principal">
            <NavLink to="/" end>Producto</NavLink>
            <NavLink to="/pricing">Precios</NavLink>
            <NavLink to="/docs">Documentación</NavLink>
            <NavLink to="/support">Soporte</NavLink>
          </nav>
          <div className="ax-nav-actions">
            <Link to="/auth/login" className="ax-nav-signin">Iniciar sesión</Link>
            <Link to="/auth/register" className="ax-btn ax-btn--primary">Crear cuenta <span className="ax-arrow">→</span></Link>
            <button type="button" className="ax-nav-toggle" aria-label={menuOpen ? "Cerrar menú" : "Abrir menú"} aria-expanded={menuOpen} onClick={() => setMenuOpen((value) => !value)}>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                {menuOpen ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
              </svg>
            </button>
          </div>
        </div>
        {menuOpen && (
          <div className="ax-mobile-menu">
            <div className="ax-wrap">
              <nav aria-label="Navegación móvil">
                <NavLink to="/" end>Producto</NavLink>
                <NavLink to="/pricing">Precios</NavLink>
                <NavLink to="/docs">Documentación</NavLink>
                <NavLink to="/support">Soporte</NavLink>
                <NavLink to="/auth/login">Iniciar sesión</NavLink>
              </nav>
              <Link to="/auth/register" className="ax-btn ax-btn--primary ax-btn--block">Crear cuenta gratis <span className="ax-arrow">→</span></Link>
            </div>
          </div>
        )}
      </header>
      <main id="main" tabIndex={-1}><Outlet /></main>
      <PublicFooter />
    </div>
  );
}

function PublicNotFound() {
  return (
    <section className="ax-section">
      <div className="ax-wrap--narrow">
        <p className="ax-eyebrow">ERROR 404</p>
        <h1 className="ax-h1">Esta página no existe.</h1>
        <p className="ax-lede">El enlace puede haber cambiado o la sección ya no está disponible. Puedes volver al inicio o consultar la documentación.</p>
        <div className="ax-hero-actions">
          <Link to="/" className="ax-btn ax-btn--primary">Volver al inicio <span className="ax-arrow">→</span></Link>
          <Link to="/docs" className="ax-btn ax-btn--ghost">Ver documentación</Link>
        </div>
      </div>
    </section>
  );
}

export function App() {
  if (isAdminHost(window.location.hostname)) return <AdminHostApp />;
  return (
    <BrowserRouter>
      <PageMeta />
      <a className="skip" href="#main">Saltar al contenido</a>
      <Routes>
        <Route path="/app" element={<ClientRoute />}>
          <Route index element={<Navigate to="/app/chat" replace />} />
          <Route path="chat" element={<ChatPage />} />
          <Route path="credits" element={<Credits />} />
          <Route path="billing" element={<Billing />} />
          <Route path="account" element={<Account />} />
          <Route path="support" element={<Support />} />
          <Route path="compute" element={<ComputePage />} />
          <Route path="compute/jobs/:id" element={<ComputeJobPage />} />
          <Route path="byok" element={<ByokCredentials />} />
        </Route>
        <Route path="/auth/login" element={<AuthLayout><AuthPage mode="login" /></AuthLayout>} />
        <Route path="/auth/register" element={<AuthLayout><AuthPage mode="register" /></AuthLayout>} />
        <Route path="/oauth/callback" element={<AuthLayout><OAuthCallbackPage /></AuthLayout>} />
        <Route path="/core/authorize" element={<AuthLayout><CoreAuthorizePage /></AuthLayout>} />
        <Route path="/auth/verify-email" element={<AuthLayout><AuthActionPage mode="verify" /></AuthLayout>} />
        <Route path="/verify-email" element={<AuthLayout><AuthActionPage mode="verify" /></AuthLayout>} />
        <Route path="/auth/reset-password" element={<AuthLayout><AuthActionPage mode="reset" /></AuthLayout>} />
        <Route path="/reset-password" element={<AuthLayout><AuthActionPage mode="reset" /></AuthLayout>} />
        <Route path="/login" element={<Navigate to="/auth/login" replace />} />
        <Route path="/register" element={<Navigate to="/auth/register" replace />} />
        <Route path="/registro" element={<Navigate to="/auth/register" replace />} />
        <Route path="/chat" element={<Navigate to="/app/chat" replace />} />
        <Route path="/credits" element={<Navigate to="/app/credits" replace />} />
        <Route path="/account" element={<Navigate to="/app/account" replace />} />
        <Route path="/billing" element={<Navigate to="/app/billing" replace />} />
        <Route path="/dashboard" element={<Navigate to="/app/chat" replace />} />
        <Route path="/platform-react" element={<Navigate to="/" replace />} />
        <Route element={<PublicLayout />}>
          <Route path="/" element={<Home />} />
          <Route path="/pricing" element={<Pricing />} />
          <Route path="/docs" element={<Docs />} />
          <Route path="/support" element={<PublicSupport />} />
          <Route path="/api" element={<SimplePage title="API" text="La API vive bajo /api. Consulta la documentación y la especificación OpenAPI." />} />
          <Route path="*" element={<PublicNotFound />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
