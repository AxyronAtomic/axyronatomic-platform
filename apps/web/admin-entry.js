// Punto de entrada Vite: inicializa primero la capa API y después el panel existente.
// El tema se aplica antes de montar el panel; se mantiene en un módulo (y no
// inline en el HTML) para que la CSP de producción pueda exigir script-src 'self'.
import './theme-init.js';
import './admin-data.js';
import './admin.js';
