import React, { useEffect, useState } from "react";
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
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
  "/oauth/callback": "Autenticación — AXYRON ATOMIC",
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

export function App() {
  if (window.location.hostname === ADMIN_HOST) return <AdminHostApp />;
  return (
    <BrowserRouter>
      <PageMeta />
      <a className="skip" href="#main">Saltar al contenido</a>
      <div className="shell">
        <nav className="nav" aria-label="Principal">
          <Link to="/" className="brand">
            <img src="/logo.jpg" alt="" className="brand-logo" />
            <span>{APP_NAME}</span>
          </Link>
          <div className="links">
            <NavLink to="/pricing" className={({ isActive }) => isActive ? "active" : undefined}>Planes</NavLink>
            <NavLink to="/chat" className={({ isActive }) => isActive ? "active" : undefined}>Chat</NavLink>
            <NavLink to="/credits" className={({ isActive }) => isActive ? "active" : undefined}>Créditos</NavLink>
            <NavLink to="/account" className={({ isActive }) => isActive ? "active" : undefined}>Cuenta</NavLink>
            <NavLink to="/billing" className={({ isActive }) => isActive ? "active" : undefined}>Facturación</NavLink>
            <NavLink to="/login" className={({ isActive }) => isActive ? "active" : undefined}>Acceso</NavLink>
            <NavLink to="/register" className={({ isActive }) => isActive ? "active" : undefined}>Crear cuenta</NavLink>
          </div>
        </nav>
        <main id="main" tabIndex={-1}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/register" element={<AuthPage mode="register" />} />
            <Route path="/oauth/callback" element={<OAuthCallbackPage />} />
            <Route path="/login" element={<AuthPage mode="login" />} />
            <Route path="/verify-email" element={<AuthActionPage mode="verify" />} />
            <Route path="/reset-password" element={<AuthActionPage mode="reset" />} />
            <Route path="/chat" element={<ChatPage />} />
            <Route path="/pricing" element={<Pricing />} />
            <Route path="/account" element={<Account />} />
            <Route path="/billing" element={<Billing />} />
            <Route path="/credits" element={<Credits />} />
            <Route path="/api" element={<SimplePage title="API" text="API bajo /api. Requiere autenticación para endpoints protegidos. Ver API.md." />} />
            <Route path="*" element={<SimplePage title="404 — Página no encontrada" text="La página que buscas no existe." />} />
          </Routes>
        </main>
      </div>
    </BrowserRouter>
  );
}
