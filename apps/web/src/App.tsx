import React, { useEffect, useState } from "react";
import { BrowserRouter, Link, Navigate, NavLink, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { APP_NAME } from "@axyron/shared";
import { Home } from "./pages/Home";
import { AuthPage, OAuthCallbackPage } from "./pages/AuthPage";
import { AuthActionPage } from "./pages/AuthActionPage";
import { ChatPage } from "./pages/ChatPage";
import { Pricing } from "./pages/Pricing";
import { Account } from "./pages/Account";
import { Billing } from "./pages/Billing";
import { Credits } from "./pages/Credits";
import { Admin } from "./pages/Admin";
import { SimplePage } from "./pages/SimplePage";
import { api } from "./lib/api";

const TITLES: Record<string, string> = {
  "/": "AXYRON ATOMIC — Acceso privado a AXYRON ATOMIC 2",
  "/pricing": "Planes y precios — AXYRON ATOMIC",
  "/login": "Acceso — AXYRON ATOMIC",
  "/register": "Crear cuenta — AXYRON ATOMIC",
  "/auth/login": "Acceso seguro — AXYRON ATOMIC",
  "/auth/register": "Crear cuenta — AXYRON ATOMIC",
  "/oauth/callback": "Autenticación — AXYRON ATOMIC",
  "/auth/verify-email": "Verificación de correo — AXYRON ATOMIC",
  "/auth/reset-password": "Restablecer contraseña — AXYRON ATOMIC",
  "/app/chat": "Inferencia — AXYRON ATOMIC",
  "/app/credits": "Créditos — AXYRON ATOMIC",
  "/app/billing": "Facturación — AXYRON ATOMIC",
  "/app/account": "Mi cuenta — AXYRON ATOMIC",
  "/chat": "Chat — AXYRON ATOMIC",
  "/credits": "Créditos — AXYRON ATOMIC",
  "/account": "Cuenta — AXYRON ATOMIC",
  "/billing": "Facturación — AXYRON ATOMIC",
  "/admin": "Administración — AXYRON ATOMIC",
};
const PUBLIC_PATHS = ["/", "/pricing", "/login", "/register", "/oauth/callback"];
const ADMIN_HOST = "admin.axyronatomic.com";

function PageMeta() {
  const { pathname } = useLocation();
  const isAdminHost = window.location.hostname === ADMIN_HOST;
  useEffect(() => {
    document.title = isAdminHost
      ? (pathname === "/login" ? "Acceso administrativo — AXYRON ATOMIC" : "Administración — AXYRON ATOMIC")
      : (TITLES[pathname] ?? "Página no encontrada — AXYRON ATOMIC");
    const set = (sel: string, make: () => HTMLElement, attr: string, val: string) => {
      let el = document.head.querySelector<HTMLElement>(sel);
      if (!el) { el = make(); document.head.appendChild(el); }
      el.setAttribute(attr, val);
    };
    const canonicalOrigin = isAdminHost ? `https://${ADMIN_HOST}` : "https://axyronatomic.com";
    const canonicalPath = isAdminHost ? pathname : (PUBLIC_PATHS.includes(pathname) ? pathname : "/");
    set('link[rel="canonical"]', () => Object.assign(document.createElement("link"), { rel: "canonical" }), "href", `${canonicalOrigin}${canonicalPath}`);
    set('meta[name="robots"]', () => Object.assign(document.createElement("meta"), { name: "robots" }), "content", !isAdminHost && PUBLIC_PATHS.includes(pathname) ? "index,follow" : "noindex,nofollow");
    window.scrollTo(0, 0);
  }, [pathname, isAdminHost]);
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

function ClientRoute() {
  const [status, setStatus] = useState<"loading" | "allowed" | "unauthenticated">("loading");
  useEffect(() => {
    let active = true;
    api("/api/auth/me", { auth: true }).then((result) => {
      if (active) setStatus(result?.ok ? "allowed" : "unauthenticated");
    }).catch(() => { if (active) setStatus("unauthenticated"); });
    return () => { active = false; };
  }, []);
  if (status === "loading") return <section className="client-loading"><span className="client-pulse" /> Verificando sesión segura…</section>;
  if (status === "unauthenticated") return <Navigate to="/auth/login" replace />;
  return <ClientShell />;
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
          <NavLink to="/app/credits" onClick={() => setMenuOpen(false)}><span>◇</span> Créditos</NavLink>
          <NavLink to="/app/billing" onClick={() => setMenuOpen(false)}><span>▤</span> Facturación</NavLink>
        </nav>
        <div className="client-nav-label client-account-label">ACCOUNT</div>
        <nav className="client-nav">
          <NavLink to="/app/account" onClick={() => setMenuOpen(false)}><span>◎</span> Mi cuenta</NavLink>
          <NavLink to="/app/account#activity" onClick={() => setMenuOpen(false)}><span>◷</span> Actividad</NavLink>
        </nav>
        <div className="client-sidebar-foot"><span className="client-online-dot" /> SESIÓN PROTEGIDA <small>AXYRON IDENTITY</small></div>
      </aside>
      <div className="client-main">
        <header className="client-topbar">
          <button className="client-menu-toggle" type="button" aria-label={menuOpen ? "Cerrar navegación" : "Abrir navegación"} aria-controls="client-navigation" aria-expanded={menuOpen} onClick={() => setMenuOpen(v => !v)}>{menuOpen ? "×" : "☰"}</button>
          <div><span>AXYRON ATOMIC</span><b> / USER PLATFORM</b></div>
          <Link to="/app/account" className="client-top-link">MI CUENTA ↗</Link>
        </header>
        <main className="client-content"><Outlet /></main>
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

export function App() {
  if (window.location.hostname === ADMIN_HOST) return <AdminHostApp />;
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
        </Route>
        <Route path="/auth/login" element={<AuthLayout><AuthPage mode="login" /></AuthLayout>} />
        <Route path="/auth/register" element={<AuthLayout><AuthPage mode="register" /></AuthLayout>} />
        <Route path="/oauth/callback" element={<AuthLayout><OAuthCallbackPage /></AuthLayout>} />
        <Route path="/auth/verify-email" element={<AuthLayout><AuthActionPage mode="verify" /></AuthLayout>} />
        <Route path="/verify-email" element={<AuthLayout><AuthActionPage mode="verify" /></AuthLayout>} />
        <Route path="/auth/reset-password" element={<AuthLayout><AuthActionPage mode="reset" /></AuthLayout>} />
        <Route path="/reset-password" element={<AuthLayout><AuthActionPage mode="reset" /></AuthLayout>} />
        <Route path="*" element={
          <div className="shell public-shell">
            <nav className="nav public-nav" aria-label="Principal">
              <Link to="/" className="brand"><img src="/logo.jpg" alt="" className="brand-logo" /><span>{APP_NAME}</span></Link>
              <div className="links">
                <NavLink to="/pricing">Planes</NavLink>
                <Link to="/auth/login">Acceso</Link>
                <Link to="/auth/register" className="public-nav-cta">Crear cuenta</Link>
              </div>
            </nav>
            <main id="main" tabIndex={-1}>
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/pricing" element={<Pricing />} />
                <Route path="/login" element={<Navigate to="/auth/login" replace />} />
                <Route path="/register" element={<Navigate to="/auth/register" replace />} />
                <Route path="/chat" element={<Navigate to="/app/chat" replace />} />
                <Route path="/credits" element={<Navigate to="/app/credits" replace />} />
                <Route path="/account" element={<Navigate to="/app/account" replace />} />
                <Route path="/billing" element={<Navigate to="/app/billing" replace />} />
                <Route path="/api" element={<SimplePage title="API" text="API bajo /api. Requiere autenticación para endpoints protegidos. Ver API.md." />} />
                <Route path="*" element={<SimplePage title="404 — Página no encontrada" text="La página que buscas no existe." />} />
              </Routes>
            </main>
          </div>
        } />
      </Routes>
    </BrowserRouter>
  );
}
