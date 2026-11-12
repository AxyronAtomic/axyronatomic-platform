# AXYRON — diseño de retención segura de generaciones de checkpoints

**Fecha:** 2026-11-12  
**Estado:** bloqueo cooperativo parcial implementado; limpiador y borrado siguen sin implementar  
**Alcance:** checkpoints locales publicados mediante generaciones inmutables en Linux.  
**Restricción:** este documento no autoriza borrar checkpoints ni activar limpieza automática.

## 1. Estado actual observado

El trainer escribe cada checkpoint como una generación inmutable (payload y manifiesto) y cambia el enlace público mediante reemplazo atómico. Las generaciones anteriores se conservan. Esto evita que una publicación nueva destruya el checkpoint anterior, pero el espacio ocupado crece con cada guardado.

El lector actual resuelve el enlace, valida las entradas con `lstat`, abre el manifiesto y luego abre/hash/decodifica el payload. La validación estática rechaza enlaces simbólicos en el almacén, payload y manifiesto. No hay coordinación lector/limpiador, por lo que **no debe añadirse garbage collection que borre generaciones** mientras esta situación persista.

## 2. Requisitos de seguridad para cualquier limpieza futura

1. Nunca eliminar la generación actualmente publicada.
2. Nunca eliminar una generación que un lector pueda estar abriendo o decodificando.
3. La limpieza no puede depender de un escaneo de procesos ni de temporizadores de expiración de leases: ambos pueden fallar ante pausas, crashes o procesos lentos.
4. Si el mecanismo de bloqueo no está disponible o falla, la limpieza debe abortar sin borrar nada.
5. No borrar checkpoints legacy ni rutas que no cumplan exactamente el patrón del almacén de generaciones.
6. La política debe ser opt-in, con modo de simulación por defecto y retención mínima explícita.
7. Un fallo parcial debe dejar el checkpoint publicado y al menos una generación previa recuperable.

## 3. Protocolo candidato: bloqueo cooperativo del almacén

Usar un archivo de bloqueo estable por checkpoint, fuera del directorio de generaciones (por ejemplo, `.checkpoint.pt.lock`) y bloqueo advisory de Linux mediante `flock`.

- **Lector:** adquirir bloqueo compartido antes de resolver el enlace público; mantenerlo durante lectura del manifiesto, hash y deserialización del payload; liberarlo al terminar. Resolver el enlace antes del bloqueo reintroduciría una carrera y no es aceptable.
- **Escritor/publicador:** adquirir bloqueo compartido antes de resolver/crear el almacén y mantenerlo hasta que el enlace público nuevo esté publicado y sincronizado. Esto permite lectores/escritores concurrentes, pero excluye al limpiador.
- **Limpiador:** adquirir bloqueo exclusivo no bloqueante o con timeout; si no lo consigue, salir sin modificar archivos. Bajo el bloqueo exclusivo, volver a leer el enlace público, validar el almacén y calcular el conjunto de retención. No confiar en un inventario calculado antes de obtener el bloqueo.
- **Desbloqueo:** cerrar siempre el descriptor en `finally`; el kernel libera el bloqueo al terminar el proceso, evitando leases huérfanas.

El archivo de bloqueo debe permanecer estable y no formar parte de las generaciones eliminables. No debe borrarse/recrearse: hacerlo puede dividir la coordinación entre distintos inodos.

## 4. Política de retención candidata

Cuando el protocolo anterior esté implementado y probado:

- conservar siempre la generación actualmente apuntada;
- conservar además las últimas **dos** generaciones completas anteriores por defecto;
- permitir un mínimo de retención configurable, nunca menor que 2 anteriores;
- identificar generaciones únicamente por patrón exacto y manifiesto válido;
- no seguir enlaces simbólicos;
- no tocar archivos temporales, checkpoints legacy, generaciones de otro checkpoint ni archivos desconocidos;
- exponer primero un inventario/dry-run con rutas, pasos, tamaños y motivo de retención/eliminación;
- requerir una opción explícita de ejecución para borrar; ningún guardado normal ejecuta limpieza.

La política de dos anteriores es un punto inicial conservador, no una garantía de recuperación universal. Debe revisarse frente al tamaño de checkpoints, frecuencia de guardado, coste de disco y política de backups.

## 5. Pruebas obligatorias antes de implementar borrado

- Un lector mantiene bloqueo compartido mientras el limpiador intenta adquirir el exclusivo: no se elimina ninguna generación.
- Un escritor publica mientras el limpiador espera: al adquirir el exclusivo, el limpiador vuelve a leer el enlace y conserva la generación nueva.
- Un proceso lector termina abruptamente: el kernel libera el bloqueo y una limpieza posterior puede continuar.
- Dos limpiadores simultáneos: solo uno entra en la sección crítica.
- Enlace actual inválido, manifiesto inválido, symlink, archivo desconocido o error de permisos: abortar sin borrar.
- Error durante el borrado: el enlace actual y la generación actual permanecen intactos.
- Dry-run: inventario correcto y cero mutaciones.
- Pruebas multiproceso reales en Linux; mocks de `flock` no son evidencia suficiente.
- Confirmar comportamiento del bloqueo en el sistema de archivos de destino; no asumir que todos los montajes remotos implementan `flock` con semántica local.

## 6. Decisión para esta revisión

**No implementar todavía limpieza ni borrado automático.** La opción segura actual es conservar generaciones y monitorizar el espacio disponible. El siguiente cambio de código, si se aprueba tras esta auditoría, debe introducir primero el bloqueo cooperativo en lector y escritor, junto con pruebas multiproceso; el limpiador debe ser un componente separado, explícito y dry-run por defecto.

## 7. Límites

Este protocolo protege frente a carreras entre procesos cooperativos. No convierte un directorio de checkpoints modificable por un atacante hostil en un almacén seguro. La propiedad del directorio y sus permisos siguen siendo parte del límite de confianza. La validación dirfd/`O_NOFOLLOW` puede ser necesaria si el modelo de amenaza incluye procesos no cooperativos con permisos de escritura sobre el almacén.


## 8. Implementación inicial de coordinación — pruebas VPS pendientes

Se añadió a `training/native/atomic_native/torch_train.py` un archivo de bloqueo lateral estable (`<checkpoint>.lock`), ubicado junto al checkpoint y fuera del almacén de generaciones. Los caminos de lectura mantienen un bloqueo compartido durante la resolución del puntero, lectura del manifiesto, hash y deserialización. Los publicadores mantienen un bloqueo compartido durante la escritura y publicación de la generación. El diseño reserva el bloqueo exclusivo para un futuro limpiador.

Se añadieron dos pruebas multiproceso Linux: un lector activo impide adquirir el bloqueo exclusivo no bloqueante, y la terminación del proceso lector libera el bloqueo en el kernel. Estas pruebas deben ejecutarse en el VPS antes de considerar validado el protocolo.

**Límites actuales:** todavía no existe limpiador, inventario dry-run, retención configurable ni borrado. La coordinación solo protege procesos que respetan el mismo archivo de bloqueo. Los archivos `.lock` son persistentes intencionalmente y no deben eliminarse/recrearse. Un fallo al adquirir o usar el bloqueo debe abortar la operación; no debe recurrirse a acceso sin bloqueo.

**Estado de verificación:** pendiente de ejecutar `test_checkpoint_generation_publication.py` y las suites de checkpoint/streaming en Linux VPS. No se ha borrado ninguna generación.
