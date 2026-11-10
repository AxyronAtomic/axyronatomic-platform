import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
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
export function App() {
  return (
    <BrowserRouter>
      <div className="shell">
        <nav className="nav"><Link to="/" className="brand">{APP_NAME}</Link><div className="links"><Link to="/pricing">Pricing</Link><Link to="/chat">Chat</Link><Link to="/credits">Créditos</Link><Link to="/account">Cuenta</Link><Link to="/admin">Admin</Link><Link to="/login">Acceso</Link></div></nav>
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
          <Route path="*" element={<SimplePage title="404" text="Ruta no encontrada." />} />
        </Routes>
      </div>
    </BrowserRouter>
  );
}
