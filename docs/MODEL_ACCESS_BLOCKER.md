# AXYRON ATOMIC 2 — bloqueante de verificación técnica (FASE 0/9)

URL solicitada: `https://huggingface.co/Korzadi/AXYRON-ATOMIC-2/`

## Evidencia
- API/model page/tree: **HTTP 401 `Invalid username or password`** desde este entorno.
- Token proporcionado por usuario: probado contra `whoami-v2` y API del modelo → **401**. No se almacena en repo.

## Impacto
No es verificable desde aquí (sin inventar): arquitectura real, parámetros actuales, denso/MoE, formato/tamaño de pesos, tokenizer, contexto soportado real, cuantización, VRAM, compatibilidad de motores, viabilidad de servicio privado, licencia/uso comercial. La meta 250B/125K se trata como objetivo futuro.

## Qué se necesita del usuario (externo)
1. Token Hugging Face **válido** con permiso de lectura al repo, o
2. Export local verificable: `config.json`, `tokenizer_config.json`, model card/README, árbol de archivos con tamaños SHA/tamaños, y notas de licencia/uso comercial.
