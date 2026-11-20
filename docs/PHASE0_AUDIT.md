> **AVISO — REGISTRO HISTÓRICO:** este documento describe una auditoría de entorno del 2026-11-09, con rutas, recursos, repositorios y ramas anteriores. No representa el estado actual de master ni define la identidad o el modelo vigente de AXYRON ATOMIC. La referencia canónica actual es AxyronAtomic/axyronatomic-platform en master y el modelo AXYRONATOMIC-v1.0-APEX-AEE. Las referencias a AXYRON ATOMIC 2, Korzadi, ramas main o repositorios separados son históricas y no constituyen bloqueantes ni dependencias del proyecto actual. GPU.ai es el único proveedor GPU del primer entrenamiento; no existe un límite acumulado fijo de gasto. Verificar los fondos disponibles y todos los cargos antes de provisionar. No usar Colab, T4, OnlineGPU o RTX A4000.

# FASE 0 — Auditoría del entorno y del modelo (registro histórico)

> Este documento es una captura histórica del 2026-11-09. No representa la configuración ni el inventario actual de repositorios. El modelo nativo y su documentación específica se mantienen ahora en el repositorio privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`. El estado vigente de la plataforma está en `docs/PROJECT_PROGRESS.md`.

**Fecha:** 2026-11-09 (entorno VPS)  
**Directorio de trabajo (plataforma):** `/home/korzadi/axyronatomic-platform`  
**Repositorio plataforma:** `https://github.com/korzadi/axyronatomic-platform` (privado, origin confirmado). Rama `main`.  
**Repositorio modelo (separado, intacto):** `/home/korzadi/Axyron-Atomic` — remote `origin git@github-axion:korzadi/Axion-Atomic.git`. **No modificado.** `.env` y secretos presentes en ese directorio: **no leídos ni copiados**.

## Entorno (solo inspección)

- OS: Ubuntu 24.04.5 LTS (Noble), kernel 6.8.0-147-generic, x86_64
- Recursos: 4 vCPU, ~15 GiB RAM, swap 4 GiB, disco `/` ~193G (36% usado)
- Git 2.43.0, GitHub CLI 2.45.0 (cuenta `korzadi` autenticada)
- Node v22.23.4, npm 10.9.9
- Python 3.12.3
- Docker 29.9.2, Docker Compose v5.6.1 (**no se modificaron servicios/contenedores**)
- Go 1.26.0; PostgreSQL client `psql` 16.15
- **No instalado:** `wrangler` (CLI Cloudflare), `cargo` (Rust)
- Otros directorios relacionados en `/home/korzadi`: `Axyron-Atomic` (300M), `atomic` (81M), `atomic-code-1.0-7b` (27G) — **no alterados**.

## AXYRON ATOMIC 2 (Hugging Face) — verificación

- Referencia solicitada: https://huggingface.co/Korzadi/AXYRON-ATOMIC-2/tree/main
- Resultado desde este entorno (fetch HTTP): **401** en `/tree/main` y página del modelo. **No hay acceso verificado** desde aquí a metadatos técnicos (arquitectura, parámetros reales, formato de pesos, tokenizer, contexto soportado, cuantización, VRAM, compatibilidad de motores, licencias/uso comercial).
- **No se inventan** capacidades, requisitos de GPU ni precios. La meta “250B / 125K” se trata como objetivo futuro, no como hecho.
- ATOMIC 1.1 **no** se usa como profesor/base/corpus/dependencia. El modelo **no** se modifica/entrena en este proyecto.

## Acciones realizadas (FASE 0 / preparación)

1. Creado `/home/korzadi/axyronatomic-platform`, Git init, rama `main`.
2. Creado y verificado repo privado GitHub `korzadi/axyronatomic-platform`; `origin` conectado (autorizado por el usuario).
3. Añadidos `.gitignore` y `.env.example` (sin credenciales reales). Commit inicial subido y **push confirmado**.

## Riesgos / pendientes para fases siguientes

- Sin `wrangler`: desarrollo Cloudflare Workers/Pages requerirá instalación o flujo alternativo (no ejecutado sin necesidad; documentar en FASE 1/13).
- Integraciones QvaPay, GPU providers y endpoint privado del modelo: **solo tras verificar docs oficiales, acceso técnico y autorización**; sin pagos reales ni costes.
- FASE 4–6 requerirán estrategia de DB (Neon candidato) y migraciones; no usar DBs de producción existentes en VPS.
