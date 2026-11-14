# DEPLOYMENT — AXYRON ATOMIC

**Estado:** no se declara despliegue de producción hasta que los gates aplicables estén aprobados con evidencia.

## Entornos

- VPS actual: entorno temporal de desarrollo/preparación.
- Ruta registrada: /home/korzadi/axyronatomic-platform.
- Arquitectura portable: no depender permanentemente de las rutas, puertos, IP ni filesystem del VPS.
- Repositorio oficial: AxyronAtomic/axyronatomic-platform, rama master.

## Preparación pendiente

- Verificar proveedores de hosting, base de datos, almacenamiento y pagos mediante documentación oficial y condiciones vigentes.
- Configurar secretos en gestores seguros; nunca en Git ni logs.
- Preparar CI/CD, staging, observabilidad, backups restaurables, rollback y respuesta a incidentes.
- Migrar datos o modificar DNS/TLS/dominio solo con autorización expresa.
- Desplegar frontend/API y conectar servicios externos únicamente después de superar sus gates.
- La inferencia debe usar el modelo propio, con autenticación, autorización, límites de consumo y protección de artefactos.

## Restricciones del modelo y GPU

- GPU.ai es el único proveedor del primer entrenamiento.
- Techo máximo de gasto GPU: 25 USD.
- No usar Google Colab, T4, OnlineGPU ni RTX A4000.
- No crear instancias ni incurrir en gasto sin autorización independiente de ejecución.
- No entrenar, evaluar ni publicar sin las autorizaciones separadas correspondientes.
- No conectar ni desplegar AXYRON ATOMIC 2, Qwen/LoRA o modelos externos como sustitutos del modelo fundacional propio.
- Hugging Face canónico: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE, privado; publicación solo con autorización expresa.

## Desarrollo local

- API: npm run dev:api.
- Web: npm run dev:web.
- DB local: SQLite puede utilizarse para desarrollo, pero no equivale a PostgreSQL de producción.
- No modificar servicios, bases de datos ni contenedores de producción existentes en el VPS sin autorización.

## Condición de lanzamiento

No declarar producción hasta completar pruebas end-to-end, seguridad, pagos, inferencia, backups/restore, observabilidad, rollback, aceptación del propietario y todos los gates requeridos.
