# FASE 12 — Controles de seguridad (preparación)

## Principios
- **Secretos fuera del repositorio:** credenciales/tokens/keys en entorno o secret store; nunca en git, logs, imágenes, manifiestos. Nombres sensibles prohibidos de exponer (`SPOT_API_KEY`, `HF_TOKEN`, etc.). Helper `scan_for_secret_exposure` para detección estática (preparación).
- **Acceso mínimo necesario:** principio de menor privilegio en cuentas/hosts/volúmenes; separación preparación/ejecución/publicación.
- **Comunicación y transferencia:** SSH por claves, transferencia cifrada preferida, verificación de integridad post-transferencia.
- **Integridad:** SHA-256 obligatorio para snapshots, manifiestos, tokenizer, checkpoints futuros y artefactos; sidecars/manifiestos verificables; escrituras atómicas para checkpoints futuros.
- **Auditoría:** registro de operaciones (quién/cuándo/qué/hash), sin credenciales en trazas; `run_metadata.py`/locks preparados.
- **Prevención de publicación accidental:** `execution_allowed=false`, pesos/checkpoints privados por defecto, sin publish automático; publicación HF bloqueada y sujeta a autorización separada.
- **Protección de pesos/checkpoints privados:** almacenamiento en `/mnt/vol` con permisos restringidos (política), sin copias no autorizadas; retención/limpieza segura sin borrar datos existentes.

## Recuperación y persistencia segura
- Checkpoints futuros: guardado atómico + verificación SHA-256 + reanudación desde último verificado (`torch_train.py`/plan preparado). Validación de linaje/config/hash antes de restaurar; fail-closed ante corrupción/incompatibilidad.

## Cumplimiento de restricciones Fase 12
- No se imprimen tokens/contraseñas/credenciales. No se modifican autorizaciones/alcances Fase 8–11 ni `packages/aee/src/`. `execution_allowed=false`; GSM8K test aislado para evaluación final autorizada únicamente.
