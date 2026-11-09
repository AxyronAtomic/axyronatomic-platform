# AXYRON ATOMIC 2 — Production Readiness (verificable)

**Repo:** `korzadi/axyronatomic-platform` (separado de `Axyron-Atomic`/modelo original, no modificado).  
**Dominio oficial:** `https://axyronatomic.com`  
**Última verificación local:** 2026-11-09 (sin despliegue, sin GPU jobs, sin pagos reales, sin costes).

## Leyenda
- **IMPLEMENTADO**: código/config presente.
- **PROBADO**: verificado por pruebas locales/compilación/migración dev.
- **VALIDADO EN SERVICIO REAL**: confirmado en proveedor real con credenciales/autorización/coste (si aplica).
- **PENDIENTE DE AUTORIZACIÓN / EXTERNO**: requiere credenciales, decisión legal, despliegue, GPU, DNS, presupuesto o proveedor.

## Resumen ejecutivo
| Área | Estado | Nota |
|---|---|---|
| Monorepo/frontend-backend | IMPLEMENTADO + PROBADO | typecheck/test/build OK; sin endpoints falsos de inferencia real; chat no simula respuestas. |
| DB/migraciones dev | IMPLEMENTADO + PROBADO | SQLite dev + migrador; Neon/Postgres productivo pendiente. |
| Auth/RBAC/sesiones | IMPLEMENTADO + PROBADO | Registro/login/logout/me, tokens verificación/reset persistidos/hash, rate limit básico login. |
| Créditos/ledger | IMPLEMENTADO + PROBADO | Reserva/settle/release idempotente; no doble cargo en paths probados. |
| QvaPay | IMPLEMENTADO parcial + PROBADO parcial | Paths `/v2` oficiales verificados; webhook HMAC + idempotencia; falta app credentials/contrato merchant webhook final/prueba real autorizada. |
| Modal/RunPod/orquestador | IMPLEMENTADO scaffold + PROBADO gates | `ALLOW_PAID_GPU_EXECUTION=false`; adapters no configurados bloquean; **sin deploy/run GPU**. |
| Cloudflare/Neon config | IMPLEMENTADO plantillas | `wrangler.toml` + env examples sin secretos; sin deploy. |
| Seguridad/secretos | IMPLEMENTADO + PROBADO parcial | `.gitignore` cubre `.env*`, keys, tokens; sin secretos en diff; no impresión de valores. |
| Legal/licencias | PENDIENTE EXTERNO | Textos finales + licencia AXYRON card incompleta + Apache-2.0 base Qwen a confirmar. |

## Checklist verificable

### 1) Modelo AXYRON ATOMIC 2 (HF)
| Requisito | Estado | Evidencia/prueba | Bloqueo |
|---|---|---|---|
| Auditoría real HF | IMPLEMENTADO+PROBADO (lectura API/archivos) | `docs/AXYRON_ATOMIC_2_AUDIT.md`; `sha 03bc98`, PEFT LoRA, base `Qwen/Qwen2.5-7B-Instruct`, r=16/alpha=32, targets q/k/v/o/gate/up/down, safetensors ~161MB. | — |
| No 250B/independiente/SD1.5 | IMPLEMENTADO | Código/docs/modelo verificado; Modal scaffold no usa SD. | — |
| Carga base+adapter correcta (código) | IMPLEMENTADO | `infra/modal/axyron_atomic_inference.py` usa base + `LoRARequest` a `Korzadi/AXYRON-ATOMIC-2`. | Validación runtime vLLM/LoRA pendiente autorización. |
| Compat vLLM/Transformers/PEFT | PROBADO análisis, no runtime | Versiones pinned candidatas; flags documentados. | Deploy/benchmark autorizado. |
| Contexto declarado vs validado | IMPLEMENTADO (honesto) | tokenizer `model_max_length` 131072 declarado; `MAX_MODEL_LEN` conservador; API/guards. | Benchmark real. |
| Licencias | PENDIENTE EXTERNO | Base Qwen Apache-2.0 verificado; card AXYRON incompleta. | Confirmación legal/comercial. |

### 2) Modal / RunPod / Orquestador
| Requisito | Estado | Evidencia/prueba | Bloqueo |
|---|---|---|---|
| Modal secreto `huggingface-secret` por nombre | IMPLEMENTADO | `modal.Secret.from_name("huggingface-secret")`; sin token en repo. | Secreto debe contener `HF_TOKEN` válido en Modal (autorizado). |
| Inferencia texto scaffold | IMPLEMENTADO | `health`, `infer`, `AXYRON_ALLOW_INFERENCE`, límites, timeout, scale-to-zero. | **VALIDADO EN SERVICIO REAL pendiente**. |
| Streaming SSE real | PENDIENTE | `infer_stream` devuelve 501 `streaming_not_validated` (honesto). | Validación async vLLM/LoRA autorizada. |
| RunPod alternativo | IMPLEMENTADO | `packages/gpu-orchestrator/src/adapters/runpod.ts`; misma interfaz. | Credenciales/endpoint/presupuesto. |
| Selección/proveedores extensibles | IMPLEMENTADO+PROBADO | `GpuOrchestrator`, 6 tests (bloqueos, presupuesto, validación). | — |
| Cancelación/resultado asíncrono real | PENDIENTE | APIs/estados previstos; no wiring real a proveedor autorizado. | Integración endpoint autorizada. |
| Sin GPU permanente/costes | IMPLEMENTADO | scale-to-zero, no min containers, `ALLOW_PAID_GPU_EXECUTION=false`, sin deploy/run. | — |

### 3) API/Backend comercial
| Requisito | Estado | Evidencia/prueba | Bloqueo |
|---|---|---|---|
| Auth (registro/login/logout/me/reset/verify) | IMPLEMENTADO+PROBADO | `apps/api/src/routes/auth.ts`; API tests; `auth_tokens` persistidos/hash. | Email provider real. |
| RBAC/admin | IMPLEMENTADO+PROBADO | 403 test, rutas admin protegidas, auditoría. | — |
| Chat sin demo/simulación | IMPLEMENTADO+PROBADO | Requiere auth+créditos; estados honestos; 402/202 tests. | Inferencia real autorizada. |
| Créditos ledger | IMPLEMENTADO+PROBADO | `packages/db/src/ledger.ts`; 5 DB tests (settle parcial, idempotencia, release fallo). | Atomicidad Postgres prod. |
| Suscripciones/planes | IMPLEMENTADO parcial + PROBADO API indirecto | Planes/admin, suscripción asignable, grant idempotente. | QvaPay recurrencia oficial no confirmada; UI/flows finales. |
| QvaPay factura/cliente | IMPLEMENTADO+PROBADO parcial | `POST /v2/info|balance|create_invoice` paths oficiales; 8 payments tests. | `app-id/app-secret` reales. |
| QvaPay webhook seguro | IMPLEMENTADO+PROBADO parcial | HMAC raw body (patrón TopUp verificado), idempotencia, no redirect credit. API test webhook firmado/idempotente. | Contrato exacto webhook factura merchant; `QVPAY_WEBHOOK_SECRET` oficial. |
| OpenAPI/headers/CORS | IMPLEMENTADO+PROBADO | `/api/openapi.json`, security headers, CORS configurable. | Hardening prod (distributed rate limit, cookies/CSRF strategy). |

### 4) Frontend
| Requisito | Estado | Evidencia/prueba | Bloqueo |
|---|---|---|---|
| Rutas oficiales | IMPLEMENTADO+PROBADO build/smoke | `/,/register,/login,/chat,/pricing,/account,/billing,/credits,/api,/admin`. | — |
| Integración API real (no fake inference) | IMPLEMENTADO | Consume `/api/*`; muestra estados honestos/errores. | — |
| UX legal/pago final | PENDIENTE EXTERNO | Avisos de revisión legal; precios admin-configurables. | Textos legales, datos comerciales finales. |

### 5) Persistencia / despliegue preparado
| Requisito | Estado | Evidencia/prueba | Bloqueo |
|---|---|---|---|
| Migraciones dev | IMPLEMENTADO+PROBADO | SQLite migrator + schema, DB tests. | Neon/Postgres transaccional. |
| Cloudflare config segura | IMPLEMENTADO | `apps/api/wrangler.toml`, `apps/web/wrangler.toml`, `apps/api/src/worker.ts`, `infra/cloudflare/workers.env.example`. | Deploy autorizado. |
| Neon config segura | IMPLEMENTADO plantilla | `infra/neon/.env.neon.example`. | DB autorizada + migración prod. |
| Modal config segura | IMPLEMENTADO plantilla | `infra/modal/.env.modal.example`, README. | Deploy autorizado. |

### 6) Seguridad y secretos
| Requisito | Estado | Evidencia/prueba | Bloqueo |
|---|---|---|---|
| `.env`/secretos fuera de Git | IMPLEMENTADO+PROBADO | `.gitignore` cubre `.env*` (excepto examples), keys/tokens/pem; `git diff --cached` sin secretos; credenciales compartidas en chat no commiteadas (solo `.env` local gitignored previo). | Rotación recomendada de credenciales expuestas en chat (usuario). |
| No imprimir tokens HF/QvaPay | IMPLEMENTADO | Código usa env/Modal secret name; sin logs de secretos. | — |
| Webhook/QvaPay seguro | IMPLEMENTADO parcial | Firma HMAC, idempotencia, fail closed sin secreto/signature. | Confirmar contrato factura merchant. |
| Pesos modelo no públicos | IMPLEMENTADO | HF/Modal inference privada; browser solo llama API. | — |

## Pruebas ejecutadas
```bash
npm run typecheck   # OK (api, web, db, gpu-orchestrator, payments, shared)
npm run test        # OK: 30 tests, 0 fallos
npm run build -w @axyron/web # OK (Vite)
```
Detalle tests: API 9, DB 5, GPU orchestrator 6, payments 8, web 1, shared 1. Mocks/fetch stubs solo en tests.

## Commits/push confirmados (fase reciente)
- `c4dd060` fix(payments): align QvaPay v2 client paths with official docs
- `fa1b487` feat: complete platform hardening - auth persistence, ledger settlement, GPU orchestration, QvaPay docs alignment, Modal/CF scaffolds
- `bd408c7` docs: add final delivery status

## Bloqueos externos mínimos para producción
1. **Legal/licencias:** textos T&C/privacidad finales; licencia comercial card AXYRON + cumplimiento Apache-2.0 Qwen.
2. **Credenciales/contratos oficiales:** QvaPay `app-id/app-secret`, `QVPAY_WEBHOOK_SECRET`/firma merchant final; rotar credenciales expuestas en chat.
3. **GPU autorizado:** Modal deploy + `HF_TOKEN` en `huggingface-secret` + benchmark vLLM/LoRA/SSE/coste + endpoint privado protegido; RunPod opcional.
4. **Infra autorizada:** Neon/Postgres transaccional, Cloudflare Pages/Workers/Queues, DNS `axyronatomic.com`, email provider, observabilidad sin PII/secretos.
5. **Operación:** habilitar `ALLOW_PAID_GPU_EXECUTION` y presupuesto solo tras validación real; reconciliación QvaPay en entorno oficial.

## No realizado (restricciones respetadas)
- Sin `modal deploy/serve/run`, sin jobs GPU, sin consumo de créditos.
- Sin pagos reales ni contratación de servicios.
- Sin despliegues producción, sin cambios DNS.
- Sin modificar otros proyectos VPS/contenedores/redes/volúmenes.
- Sin borrar datos ajenos.
- Sin mostrar/copiar valores de credenciales.
- Sin modificar repo del modelo `Axyron-Atomic`.
