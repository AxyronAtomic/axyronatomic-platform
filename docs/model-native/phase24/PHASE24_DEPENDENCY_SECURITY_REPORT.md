# Fase 24 — Remediación Dependabot y seguridad de dependencias

**Base autorizada:** `bb053c572df458c029fbd89e6a55f2507a6e55d5` · **Rama:** `master` · **`execution_allowed=false`** · **Entrenamiento real: 0%**

> Remediación de dependencias exclusivamente. No se modificó la lógica de
> `packages/aee/src/`, ni la configuración canónica del modelo, ni corpus,
> tokenizer, autorizaciones, gates o controles. Sin modelo, pesos, GPU,
> créditos, checkpoints, publicación ni contacto con OnlineGPU.

## 1. Estado inicial de las alertas

Verificado con la API de GitHub antes de intervenir. Las tres alertas seguían
abiertas:

| Alerta | Paquete | Alcance | Rango vulnerable | Corregida | CVSS |
|---|---|---|---|---|---:|
| #30 | `@hono/node-server` | runtime, transitiva | `>= 2.0.0, < 2.1.6` | `2.1.6` | 5.3 |
| #31 | `@hono/node-server` | runtime, transitiva | `>= 2.0.0, < 2.1.6` | `2.1.6` | 5.3 |
| #12 | `esbuild` | development, transitiva | `<= 0.24.2` | `0.25.0` | 5.3 |

- **#30:** CVE-2026-126210 / GHSA-jpvv-r467-5p4w — backslash en la ruta se
  interpreta como separador y puede eludir reglas de proxy inverso.
- **#31:** CVE-2026-126343 / GHSA-qv5m-9pm6-hqp3 — `ECONNRESET` no capturado
  durante un upgrade WebSocket asíncrono puede terminar el proceso.
- **#12:** GHSA-67mh-4wv8-2f99 — el servidor de desarrollo de `esbuild` permite
  a un sitio web leer respuestas.

## 2. Causa raíz y rutas

### `@hono/node-server`

- Declarado en `apps/api/package.json` como `^2.1.3`.
- El lockfile resolvía `@hono/node-server@2.1.3`.
- Única ruta: `apps/api` → `@hono/node-server@2.1.3`.
- Uso único: `apps/api/src/node-server.ts` (`serve`).

### `esbuild`

Rutas vulnerables, todas a través de la dependencia de desarrollo
`drizzle-kit@0.24.2` en `packages/db`:

```
packages/db → drizzle-kit@0.24.2 → @esbuild-kit/esm-loader@2.6.5
  → @esbuild-kit/core-utils@3.3.2 → esbuild@0.18.20
packages/db → drizzle-kit@0.24.2 → esbuild@0.19.12
```

`@esbuild-kit/core-utils@3.3.2` fija `esbuild ~0.18.20`, por lo que actualizar
solo `drizzle-kit` no elimina la ruta: `drizzle-kit@0.31.11` (última estable)
sigue dependiendo de `@esbuild-kit/esm-loader`. Un override de `esbuild` sobre
`@esbuild-kit` sería una resolución forzada no validada y se descartó.

`drizzle-kit` no es funcional en este repositorio:

- no está referenciado en scripts, código, tests, CI ni configuración;
- no existe `drizzle.config.*`;
- las migraciones se ejecutan con el migrador propio
  (`packages/db/src/migrate.ts` → `migrateSchema`) y `migrate-postgres.ts`.

Se retiró la dependencia de desarrollo no utilizada. Las funciones de migración
del proyecto se conservan y se validaron.

## 3. Versiones antes y después

| Paquete | Antes | Después |
|---|---|---|
| `@hono/node-server` | `2.1.3` | **`2.1.8`** |
| `esbuild` (raíz, vía `tsx`) | `0.28.2` | `0.28.2` |
| `esbuild` (vía `vite`) | `0.25.12` | `0.25.12` |
| `esbuild` (vía `@esbuild-kit`) | `0.18.20` | **eliminado** |
| `esbuild` (vía `drizzle-kit`) | `0.19.12` | **eliminado** |
| `drizzle-kit` | `0.24.2` | **eliminado (no usado)** |
| `@esbuild-kit/esm-loader` | `2.6.5` | **eliminado** |
| `@esbuild-kit/core-utils` | `3.3.2` | **eliminado** |

El rango declarado pasa a `^2.1.6`; la instalación limpia resuelve `2.1.8`
(última estable, misma línea 2.1.x, corregida).

## 4. Archivos modificados

- `apps/api/package.json` — `@hono/node-server` `^2.1.3` → `^2.1.6`.
- `packages/db/package.json` — retirado `drizzle-kit` (no utilizado).
- `package-lock.json` — 57 entradas eliminadas, 1 versión actualizada,
  0 paquetes añadidos.

Sin cambios en código fuente, `packages/aee/src/`, contratos, `tsconfig`,
configuración canónica, datos, corpus, tokenizer, autorizaciones ni gates.

## 5. Eliminación de rutas vulnerables

Verificado sobre el lockfile final y el árbol instalado:

- `@esbuild-kit/core-utils` y `@esbuild-kit/esm-loader`: **0 entradas**.
- `drizzle-kit`: **0 entradas**.
- `esbuild`: solo `0.28.2` (raíz, `tsx`) y `0.25.12` (`vite`), ambos corregidos.
- `@hono/node-server`: `2.1.8`, corregido.
- `npm audit`: **0 vulnerabilidades** (info 0, low 0, moderate 0, high 0,
  critical 0).

## 6. Validación ejecutada

| Verificación | Resultado |
|---|---|
| `npm ci` desde el lockfile | **exit 0**, árbol reproducible |
| Typecheck global | **exit 0, 0 errores** |
| Build global | **exit 0** |
| Tests de todos los workspaces | **verde, 0 fallos** |
| API (incluye Hono) | **66 tests, 64 pass, 2 skipped, 0 fail** |
| API enfocado (`app`, `system`, `edge-app`) | **31 pass, 0 fail** |
| DB | **84 tests, 60 pass, 24 skipped, 0 fail** |
| `migrate:dev` en SQLite temporal | **exit 0, 45 tablas** |
| Edge import guard | **OK** |
| `npm audit` | **0 vulnerabilidades** |

Los skips corresponden a pruebas PostgreSQL que requieren `TEST_DATABASE_URL`
y base aislada, no configurada en este entorno; son preexistentes y no están
relacionados con las dependencias modificadas.

## 7. Compatibilidad

- **Hono:** `@hono/node-server@2.1.8` declara peer `hono ^4 || ^5.0.0-0`;
  instalado `hono@4.13.17`. API y tests verdes.
- **Node.js:** engines `>=20`; entorno `v22.23.4`.
- **TypeScript:** typecheck global sin errores.
- **DB y migraciones:** suite DB verde y migrador SQLite validado. Las
  migraciones PostgreSQL conservan su herramienta y tests (skip sin DB real).
- **Monorepo:** build y tests de todos los workspaces verdes.

## 8. Alertas restantes

Ninguna según `npm audit`. Las alertas de GitHub se verifican tras el push; al
depender del grafo de dependencias de GitHub pueden tardar en recalcularse. Si
alguna permaneciera abierta tras el push, será por latencia del grafo y no por
una ruta vulnerable en el lockfile, que ya no contiene las versiones afectadas.

## 9. Controles y regresiones

- `packages/aee/src/` sin cambios.
- `strict` de TypeScript intacto; sin `any`, `@ts-ignore` ni supresiones.
- Contratos F13–F23 conservados.
- Sin overrides, sin paquetes nuevos, sin versiones experimentales.
- `execution_allowed=false` activo y entrenamiento real en **0%**.
