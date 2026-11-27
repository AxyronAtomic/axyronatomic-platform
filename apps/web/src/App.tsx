import { useEffect } from "react";
import { BrowserRouter, Link, Route, Routes, useLocation } from "react-router-dom";
import { APP_NAME } from "@axyron/shared";
import { Home } from "./pages/Home";
import { AuthPage } from "./pages/AuthPage";
import { AuthActionPage } from "./pages/AuthActionPage";
import { ChatPage } from "./pages/ChatPage";
import { Pricing } from "./pages/Pricing";
import { Account } from "./pages/Account";
import { Billing } from "./pages/Billing";
import { Credits } from "./pages/Credits";
import { Admin } from "./pages/Admin";
import { SimplePage } from "./pages/SimplePage";
const TITLES: Record<string, string> = { "/": "AXYRON ATOMIC — Acceso privado a AXYRON ATOMIC 2", "/pricing": "Planes y precios — AXYRON ATOMIC", "/login": "Acceso — AXYRON ATOMIC", "/register": "Crear cuenta — AXYRON ATOMIC", "/chat": "Chat — AXYRON ATOMIC", "/credits": "Créditos — AXYRON ATOMIC", "/account": "Cuenta — AXYRON ATOMIC", "/billing": "Facturación — AXYRON ATOMIC", "/admin": "Admin — AXYRON ATOMIC" };
const PUBLIC_PATHS = ["/", "/pricing", "/login", "/register"];
function PageMeta() {
  const { pathname } = useLocation();
  useEffect(() => {
    document.title = TITLES[pathname] ?? "Página no encontrada — AXYRON ATOMIC";
    const set = (sel: string, make: () => HTMLElement, attr: string, val: string) => {
      let el = document.head.querySelector<HTMLElement>(sel);
      if (!el) { el = make(); document.head.appendChild(el); }
      el.setAttribute(attr, val);
    };
    const canonicalPath = PUBLIC_PATHS.includes(pathname) ? pathname : "/";
    set('link[rel="canonical"]', () => Object.assign(document.createElement("link"), { rel: "canonical" }), "href", `https://axyronatomic.com${canonicalPath}`);
    set('meta[name="robots"]', () => Object.assign(document.createElement("meta"), { name: "robots" }), "content", PUBLIC_PATHS.includes(pathname) ? "index,follow" : "noindex,nofollow");
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}
export function App() {
  return (
    <BrowserRouter>
      <PageMeta />
      <a className="skip" href="#main">Saltar al contenido</a>
      <div className="shell">
        <nav className="nav" aria-label="Principal">
          <Link to="/" className="brand">{APP_NAME}</Link>
          <div className="links">
            <Link to="/pricing">Planes</Link>
            <Link to="/chat">Chat</Link>
            <Link to="/credits">Créditos</Link>
            <Link to="/account">Cuenta</Link>
            <Link to="/admin">Admin</Link>
            <Link to="/login">Acceso</Link>
          </div>
        </nav>
        <main id="main" tabIndex={-1}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/register" element={<AuthPage mode="register" />} />
            <Route path="/login" element={<AuthPage mode="login" />} />
            <Route path="/verify-email" element={<AuthActionPage mode="verify" />} />
            <Route path="/reset-password" element={<AuthActionPage mode="reset" />} />
            <Route path="/chat" element={<ChatPage />} />
            <Route path="/pricing" element={<Pricing />} />
            <Route path="/account" element={<Account />} />
            <Route path="/billing" element={<Billing />} />
            <Route path="/credits" element={<Credits />} />
            <Route path="/admin" element={<Admin />} />
            <Route path="/api" element={<SimplePage title="API" text="API bajo /api. Requiere autenticación para endpoints protegidos. Ver API.md." />} />
            <Route path="*" element={<SimplePage title="404 — Página no encontrada" text="La página que buscas no existe." />} />
          </Routes>
        </main>
      </div>
    </BrowserRouter>
  );
}
