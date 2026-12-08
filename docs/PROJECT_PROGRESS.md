## AXYRON AI MODEL ENGINE — Consistencia de proveedores y metadatos — 2026-12-05

- La validación de catálogos ahora exige que cada modelo use únicamente modos de acceso admitidos por su proveedor y modalidades reconocidas.
- El registro comprueba que el snapshot devuelto coincide con el proveedor registrado: estado de integración y modos de acceso. Esto evita que un adaptador declare un estado o permisos distintos al catálogo que entrega.
- Se añadieron pruebas para separar lectura de catálogo de autorización de inferencia y para impedir catálogos de proveedores deshabilitados. No se ejecutaron.
- Se revisó el lockfile: el workspace `@axyron/ai-model-engine` y su dependencia desde API están registrados.
- La verificación sigue siendo estática por inspección de archivos/commits. No se ha ejecutado typecheck, build ni test; por tanto, no se afirma que compile.
- Sin despliegue, sin Actions/CI, sin cambios al ledger ni al flujo de ejecución NanoGPT.

## AXYRON AI MODEL ENGINE — Integración inicial del catálogo NanoGPT — 2026-12-05

- Se separó el contrato de lectura de catálogos (`ModelCatalogAdapter`) del contrato de ejecución (`ModelProviderAdapter`). Un proveedor configurado/no verificado puede mostrar su catálogo, pero solo uno con estado `verified` y método de generación puede obtenerse para ejecutar inferencia.
- Se conectó el workspace `@axyron/ai-model-engine` a `apps/api` y se sincronizó `package-lock.json`.
- Se añadió un adaptador de catálogo para el NanoGPT ya existente. Reutiliza los modelos y precios normalizados del catálogo actual; clasifica todos exclusivamente como `premium` y mantiene `configured_unverified` para no declarar verificada la ejecución en vivo.
- `GET /api/chat/models` conserva intactos los campos anteriores y añade `engineCatalog` como metadato aditivo. La inferencia, reservas, liquidaciones y reconciliación siguen en la ruta NanoGPT actual; no se duplicó la facturación.
- Se añadieron pruebas para la conversión de catálogo y la clasificación premium. No se ejecutaron.
- Riesgo/pendiente: todavía no se ha ejecutado typecheck/build, por lo que la compatibilidad de compilación no está confirmada. Tampoco se han conectado proveedores gratuitos o BYOK ni se ha integrado el router de inferencia.
- No se modificó el frontend, las migraciones, el ledger, ni la configuración de producción. No hubo CI/Actions ni despliegue.
- **Estado:** integración de catálogo en API añadida; ejecución premium sigue en el flujo anterior y los modos Free/BYOK todavía no están operativos.

## AXYRON AI MODEL ENGINE — Endurecimiento de contratos y catálogo — 2026-12-05

- Se endureció la validación de snapshots de catálogo: proveedor esperado, identificadores únicos, fechas válidas y orden temporal, modelo vinculado al proveedor correcto, límites de contexto/salida y precios USD finitos/no negativos.
- El registro rechaza el acceso a catálogos cuando el adaptador no está marcado como verificado. Un proveedor configurado pero no validado no se presenta como operativo.
- Se corrigió un caso de prueba para que las referencias BYOK no incluyan identidad de propietario aportada por el cliente; la propiedad se debe resolver en servidor desde la sesión autenticada.
- Se añadieron casos de prueba para integridad de catálogos y bloqueo de proveedores no verificados. No se ejecutaron tests ni typecheck.
- Estos cambios siguen dentro de los contratos del motor. No se conectó todavía la API, no se añadieron proveedores reales ni se alteró el flujo de chat/premium.
- **Estado:** endurecimiento de contratos añadido; verificación de compilación y ejecución pendiente.

## AXYRON AI MODEL ENGINE — Fase 1: contratos neutrales — 2026-12-05

- Se creó el workspace `packages/ai-model-engine` con configuración TypeScript alineada al monorepo.
- Se añadieron contratos tipados para los tres modos (`free_shared`, `byok`, `premium`), catálogo/modelos, capacidades, estados de integración, referencias opacas de credenciales, uso, recibos de coste, resultados y errores de proveedor.
- Se añadió un registro de adaptadores que solo consulta catálogos de proveedores marcados como verificados; no descubre ni simula proveedores.
- Se incorporaron guardas de elegibilidad: el modo gratuito exige precio USD cero y evidencia explícita de revisión de términos y límites; BYOK exige una referencia opaca de credencial y los demás modos la rechazan.
- Se añadieron casos de prueba para los contratos. **No se ejecutaron**, conforme al alcance de esta tarea.
- No se conectó todavía el paquete a la API ni al frontend. No existen adaptadores reales nuevos, vault BYOK, cuotas compartidas, migraciones ni cambios al flujo premium NanoGPT. NanoGPT y su ledger permanecen intactos.
- No se ejecutaron tests, typecheck, build, CI/Actions ni despliegues. La verificación de esta fase es revisión de los archivos y commits en `main`; la compilación queda pendiente.
- **Estado:** Fase 1 parcialmente implementada; no se declara completada ni se aumenta el progreso global de la carrera.

## Correcciones de regresiones y validación CI — 2026-12-05

- Se corrigió la propagación de respuestas del middleware de autenticación Core para que los bearer revocados devuelvan 401 en vez de provocar un 500.
- Se corrigió el trigger SQLite del ledger para permitir débitos administrativos firmados (`adjust_admin`) sin permitir importes negativos en otros tipos de movimiento.
- Se bloqueó la asignación manual de suscripciones anuales sin factura pagada; el endpoint devuelve 409 con `annual_subscription_requires_paid_invoice`.
- Se actualizaron pruebas de ciclo de suscripción, liquidación anual QvaPay y aislamiento de CORS para que comprueben el comportamiento actual y no dependan del rate limiter de producción.
- CI #5787, commit `15a70af1818536743528e477c69e0810cfc12b2a`: job completo en SUCCESS. Pasaron edge import guard, typecheck, tests, build del workspace, Cloudflare Workers bundle dry run e integración PostgreSQL real. Los logs registran 800 ejecuciones de tests sumadas entre los comandos/workspaces, con 0 fallos y 0 skips; esta cifra es el total de ejecuciones reportadas, no un recuento de casos únicos.
- Security #4021: auditoría npm y generación/subida de SBOM CycloneDX terminaron en SUCCESS. El job de Gitleaks seguía ejecutando el escaneo del historial completo al actualizar este registro; el job general de seguridad permanece IN_PROGRESS y no se declara aprobado.
- No se desplegaron estos cambios de regresión en Railway. La validación CI no equivale a una validación funcional de producción.
- La carrera de corrección de regresiones queda pendiente de cerrar hasta que Gitleaks termine sin hallazgos bloqueantes. No se aumenta el porcentaje de progreso mientras el gate de seguridad siga abierto.

## Corrección del worker de créditos anuales y diagnóstico de CI — 2026-12-05

- Se corrigió la consulta de candidatos PostgreSQL: `SELECT DISTINCT` ahora incluye `s.current_period_end`, que también se usa en `ORDER BY`.
- Se corrigió el overflow de aritmética PostgreSQL en milisegundos: el término anual ahora resta `31536000000::bigint` en vez de multiplicar dos enteros de 32 bits. El límite de `generate_series` también se convierte a `int` después de acotarlo entre 0 y 11.
- Se añadió una prueba de regresión para las columnas de ordenación y las expresiones de límite/aritmética bigint.
- Railway producción desplegó el código del worker en commit `36107b62e4e7eca95d4148175ec5000e8cf0ea5d`, deployment `cf7e0748-53c0-47b8-9382-99b251dfb083`: SUCCESS. El build ejecutó `tsc -p tsconfig.json --noEmit`; el healthcheck `/api/system/live` pasó y los cinco servicios del entorno quedaron Online con 1/1 réplica.
- Los logs agregados anteriores contienen los errores históricos `integer out of range`; desde el arranque del deployment corregido no aparece `annual_credit_grant_failed` en la consulta posterior a `2026-12-05T02:45:30Z`. Esto verifica que el error dejó de repetirse en ese intervalo, pero no demuestra que se haya concedido un crédito a una suscripción concreta.
- Los workflows `ci` y `security` siguen terminando en FAILURE. Se añadieron artefactos de diagnóstico para preservar logs de typecheck/tests/build, Gitleaks y npm audit. Se compararon ejecuciones del repositorio Platform con las del repositorio AXYRON-CYBER-CORE: Platform es privado y sus jobs consultados (incluidos reintentos) no tienen pasos (`steps=[]`), URL de logs (`logs_url=null`) ni artefactos; la descarga devuelve `BlobNotFound`. En cambio, el workflow de Core, que es público, muestra pasos ejecutados y jobs exitosos. Esto apunta a un bloqueo previo al primer paso específico del contexto privado de Platform (por ejemplo, disponibilidad/billing de runners o política de Actions de organización/repositorio), pero no permite distinguir la causa exacta. No se atribuye el fallo a npm audit, Gitleaks, tests o YAML sin evidencia. Para desbloquearlo hay que revisar en GitHub la configuración Actions de la organización y del repositorio, además del límite/uso de cómputo incluido del propietario. La carrera CI/seguridad permanece bloqueada; no se declara aprobada.
- La carrera de CI/seguridad queda ABIERTA hasta recuperar diagnósticos y corregir la causa real. No se marca como aprobada ni se aumenta progreso por los cambios de observabilidad.

### Revocación explícita de sesiones OAuth de AXYRON-CYBER-CORE — 2026-12-05

- Se añadió `POST /api/core/oauth/revoke`, limitado a sesiones con una familia de refresh Core vinculada. Revoca la familia completa y sus sesiones dentro de una transacción, tanto en PostgreSQL como en SQLite; no revoca la instalación ni la suscripción.
- El middleware `core_service` permite esta única operación de cierre además de sus rutas preexistentes. Las sesiones web normales no pueden revocar una familia Core mediante este endpoint.
- Se añadieron pruebas de revocación de familia, invalidez posterior del access token y rechazo de sesiones de usuario ordinarias.
- Railway producción: deployment `730dd74c-3d54-40ee-bdeb-12e0245f6eb9`, commit `75b24f351b0d1958b7cea721cb1793c22e160cff`, estado `SUCCESS`. El build ejecutó `npm run build --workspace=@axyron/api` y `tsc -p tsconfig.json --noEmit`; el servicio quedó Online con 1/1 réplica y el healthcheck `/api/system/live` respondió 200.
- GitHub Actions para el commit de documentación posterior registró fallos en los jobs `ci` y `security`; los logs de esos jobs no pudieron recuperarse, por lo que el resultado de las pruebas automatizadas y del análisis de seguridad queda sin confirmar. El build de Railway sí completó.
- Durante el arranque se observó un error independiente del endpoint OAuth: el worker de créditos anuales falla con PostgreSQL `for SELECT DISTINCT, ORDER BY expressions must appear in select list`, en `apps/api/src/lib/annual-credit-grants.ts`. No se modificó porque queda fuera del alcance autorizado para esta tarea.
- No se ha ejecutado una prueba HTTP autenticada real del endpoint contra producción. El despliegue y healthcheck están verificados; la prueba funcional remota y la corrección del worker anual siguen pendientes.

## Ciclo operativo de contracargos — 2026-12-03

- Se incorporó un historial append-only de eventos por caso financiero desde las rutas de la aplicación: apertura, resolución favorable/desfavorable y metadatos de evidencia. No se añadió una garantía de inmutabilidad a nivel de permisos SQL. PostgreSQL y SQLite tienen migraciones separadas; el esquema Drizzle refleja la tabla y la referencia de evidencia del caso.
- Nuevas rutas administrativas: consulta del caso y su historial, listado de casos, apertura de disputa y resolución como ganada o perdida. Requieren `billing:manage`; no hay acciones disponibles para el usuario final.
- Abrir una disputa solo registra el caso: no revoca acceso ni retira créditos. Resolverla como ganada cierra el caso sin clawback.
- La pérdida confirmada aplica una sola reversión idempotente mediante `chargeback-loss:<invoiceId>`. Para suscripciones, la revocación se limita al período exacto de la factura; las renovaciones posteriores permanecen intactas. Si el saldo no alcanza, el período se revoca y el caso queda en `pending_credit_review`; no se crea saldo negativo y el administrador puede reintentar con el motivo original.
- La factura conserva un único caso financiero, por lo que un reembolso y un contracargo no pueden generar dos recuperaciones sobre el mismo pago.
- El panel Pagos incorpora acciones administrativas para abrir, ganar, perder y reintentar la revisión de créditos de un contracargo. La referencia de disputa se conserva al resolver; cada decisión exige motivo.
- Límites deliberados: las facturas de créditos solo admiten la correlación QvaPay ya validada; los períodos de suscripción con metadata/grants ausentes o ambiguos se bloquean en vez de inferirlos. No se llama a proveedores ni se mueve dinero.
- Railway: el API con el ciclo de contracargos y las migraciones está `SUCCESS` y Online en el commit `ded877989951da7fbb22667c750678322ec99585`; el servicio web está `SUCCESS`; el despliegue más reciente de Admin continúa `DEPLOYING` al actualizar este registro. No se ha ejecutado validación funcional autenticada.
- Auditoría estática de rutas de suscripción: los únicos gates de acceso por entitlement localizados están en `core.ts` y `chat.ts`; ambos consultan `subscription_period_revocations`. El worker anual también omite facturas revocadas. El resto de la plataforma mantiene el uso IA basado en créditos, sin otros gates de suscripción encontrados en esta búsqueda.
- No se ejecutaron tests, builds, typechecks, lint, CI/Actions ni llamadas reales. No se declara facturación cerrada hasta confirmar Admin en Railway y realizar una validación funcional autorizada; no se ejecutaron operaciones reales.

### Cierre de brecha de acceso tras reembolso de suscripción — 2026-12-03

- La revisión de todas las consultas de entitlement de AXYRON Core encontró tres comprobaciones que no consultaban `subscription_period_revocations`: registro/reactivación de instalaciones en PostgreSQL y SQLite, y revalidación transaccional de reservas de uso en ambos motores.
- Se añadieron filtros de período revocado en las dos rutas y motores. Ahora un período reembolsado no puede volver a registrar instalaciones ni crear reservas de uso; también se vuelve a comprobar dentro de la transacción para cerrar la ventana entre la comprobación inicial y la escritura.
- La ruta de registro/reactivación de instalaciones también excluye explícitamente el plan Free, aunque se configurase accidentalmente una fila de entitlement para ese plan.
- Las comprobaciones de entitlement de Core y chat fueron revisadas: las consultas encontradas aplican el filtro de revocación temporal.
- Cambio de API en `apps/api/src/routes/core.ts`, commit `83eb5ad0e4a9f390a2c55c3c6fc5a594c142590b`.
- El arreglo anterior de Drizzle ya está desplegado: Railway confirmó `SUCCESS` para `9ad02900292db88c6d0c96f2d3ab147fedc7aa7c`; API Online, una réplica activa, cero réplicas caídas y cero incidencias actuales.
- El nuevo cambio de Core está pendiente de su despliegue automático. No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions ni llamadas reales a proveedores.


### Endurecimiento del caso financiero único y reintentos — 2026-12-03

- Se vinculó cada caso financiero de factura al ticket aprobado y a la referencia/motivo exactos. Una factura no puede abrir otro ticket de reembolso cuando ya tiene un caso financiero, y la aprobación administrativa también se bloquea si ya existe un caso.
- La tabla unificada tiene clave primaria por factura y tipo `refund`/`chargeback`; los reembolsos históricos válidos se migran desde la metadata de factura para impedir una segunda recuperación posterior.
- El registro de suscripción valida también las asignaciones iniciales de cero créditos cuando el proveedor sí creó el asiento de importe cero. Los reintentos no duplican el débito, la revocación ni los eventos de auditoría de revisión pendiente.
- La transacción PostgreSQL bloquea usuario antes de suscripción, en el mismo orden que el worker anual de créditos, para evitar invertir el orden de bloqueo entre ambas operaciones.
- El panel administrativo aclara que el reembolso monetario debe haberse realizado fuera de la plataforma y que solo se revoca el período pagado por la factura.
- El flujo operativo de contracargos todavía no existe; la tabla unificada evita que una futura implementación cree un segundo caso para una factura que ya fue reembolsada.
- Railway: el panel web/admin con el texto actualizado figura como `SUCCESS`. La API sigue Online con el despliegue anterior; los despliegues de los cambios recientes de API han fallado en `BUILD_IMAGE` sin líneas de build disponibles para diagnosticar. No se afirma que las nuevas rutas/migraciones estén activas en producción.
- No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions, llamadas reales a proveedores ni movimientos de dinero.

### Política aprobada e implementación de reembolsos de suscripciones — 2026-12-03

- Regla permanente aprobada: reembolsar una factura de suscripción revoca exclusivamente su intervalo exacto `periodStart`–`periodEnd`; los períodos posteriores pagados por separado permanecen válidos. No se cancela globalmente la suscripción ni se fuerza Free por un reembolso parcial.
- El endpoint administrativo de registro de reembolsos ahora admite facturas de suscripción en PostgreSQL y SQLite, siempre que la factura esté pagada, la solicitud del ticket esté aprobada y la correlación sea verificable.
- Correlación de la asignación inicial:
  - QvaPay: `qvapay:<provider_invoice_id>`.
  - Trust Wallet: recibo confirmado único vinculado a la factura y su clave `trust_wallet:<network>:<tx_hash>`.
  - Saldo interno: `wallet-plan-grant:<invoiceId>`.
- Correlación de asignaciones mensuales anuales: solo se contabilizan entradas con `sourceInvoiceId` y límites `annualTermStart`/`annualTermEnd` coincidentes exactamente con el período de la factura. Si falta o es ambigua la correlación, el registro se bloquea; no se infiere a partir del ID de suscripción.
- El débito de créditos incluye la asignación inicial y los créditos mensuales ya concedidos para ese período. Si el saldo disponible no alcanza, la revocación de acceso se aplica igualmente y el caso pasa a revisión de créditos; nunca se genera un saldo negativo.
- Se añadió `invoice_financial_cases`, con una única fila por factura, para que un futuro flujo de contracargos no pueda abrir un segundo caso y revertir dos veces la misma factura. Los reembolsos históricos con metadata válida se migran a esta tabla.
- Las rutas de Core respetan el intervalo revocado y el worker anual no concede más créditos para una factura revocada. Los períodos posteriores permanecen elegibles.
- El registro continúa siendo exclusivo del administrador tras aprobación del ticket y confirmación de que el dinero ya se devolvió externamente. La plataforma no inicia transferencias ni llama al proveedor para ejecutar reembolsos.
- **Pendiente:** implementar el ciclo operativo de contracargos (apertura, evidencia, resolución y débito solo ante pérdida confirmada), revisar y corregir cualquier correlación histórica no verificable, y validar el despliegue/funcionalidad en producción. La tabla unificada es una salvaguarda de datos, no equivale a un flujo de contracargos ya terminado.
- No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions, llamadas reales a proveedores ni movimientos de dinero. Los despliegues recientes de API aparecen como fallidos en la fase `BUILD_IMAGE`; el servicio anterior continúa Online. No afirmar que el código nuevo está activo en producción hasta resolver y confirmar el despliegue.


### Corrección: reintento idempotente del registro de reembolso — 2026-12-03

- Se corrigió un defecto en el endpoint administrativo de registro de reembolsos: el bloque PostgreSQL contenía accidentalmente sentencias SQLite dentro de la rama de reintento idempotente.
- PostgreSQL ahora actualiza la solicitud y resuelve el ticket usando únicamente su conexión transaccional. SQLite realiza sus propias actualizaciones dentro de su transacción.
- Esto evita que un reintento que ya encontró el movimiento de ledger falle al ejecutar código del motor de base de datos equivocado y mantiene sincronizados el ticket y la solicitud.
- No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions ni operaciones reales con proveedores.

### Soporte del cliente: solicitud de reembolso desde un ticket — 2026-12-03

- La página de soporte del usuario ahora carga sus facturas pagadas desde la API autenticada y permite adjuntar una solicitud de reembolso a un ticket existente.
- El usuario debe seleccionar la factura y explicar el motivo. El formulario informa expresamente que enviar la solicitud no devuelve dinero ni modifica el saldo de créditos.
- La lista y el detalle del ticket muestran el estado de la solicitud y el motivo de la decisión administrativa cuando existe.
- No se añadió ninguna acción de ejecución, aprobación ni reversión de saldo al usuario. La aprobación/rechazo y el registro posterior siguen reservados al administrador autorizado.
- La página ofrece las facturas pagadas disponibles; el registro automático de la reversión continúa limitado al flujo implementado para facturas de compra de créditos QvaPay. Los casos de suscripción requieren completar la lógica financiera pendiente antes de poder registrarlos.
- No se ejecutaron pruebas, builds, typechecks, lint ni CI/Actions.

### Reembolsos: orden de bloqueo e idempotencia del ticket — 2026-12-03

- El registro administrativo de un reembolso exige un ticket aprobado y ahora bloquea los recursos en el mismo orden que la decisión administrativa: ticket, solicitud y factura. Esto reduce el riesgo de interbloqueos entre aprobación y registro concurrentes en PostgreSQL.
- Se comprueba que el ticket, la solicitud y la factura estén enlazados al mismo usuario y a la misma factura; no basta con proporcionar un identificador de ticket válido.
- Si el movimiento de ledger ya existe y coincide exactamente con actor, referencia, motivo, usuario, importe e idempotency key, el reintento idempotente también termina de marcar la solicitud como reembolsada y el ticket como resuelto en PostgreSQL y SQLite.
- La operación sigue siendo un registro posterior a una devolución externa ya ejecutada; no llama a proveedores ni mueve dinero.
- No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions ni operaciones reales de reembolso. El despliegue del backend debe confirmarse por separado.

### Soporte: aprobación de reembolsos vinculada a factura vigente — 2026-12-03

- El usuario solo puede **solicitar** un reembolso desde un ticket; no existe una acción de ejecución de reembolso para el usuario.
- Se endureció la decisión administrativa: antes de aprobar, la API bloquea la factura y verifica que pertenece al mismo usuario del ticket, continúa pagada y no tenga un reembolso previo registrado.
- La validación se aplica tanto en PostgreSQL como en SQLite. El rechazo administrativo no exige que la factura siga pagada, porque rechazar una solicitud no mueve dinero ni créditos.
- Se conservan los permisos `billing:manage`, el motivo obligatorio, la notificación al usuario y la auditoría de aprobación/rechazo.
- **Límites:** aprobar un ticket no devuelve dinero. La devolución monetaria debe realizarse externamente por el equipo y registrarse después. El endpoint de registro continúa limitado a facturas de compra de créditos QvaPay; los reembolsos de suscripciones todavía requieren completar su correlación de créditos y la política de derechos de acceso.
- No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions ni operaciones con proveedores. El despliegue de este commit debe confirmarse antes de afirmar disponibilidad en producción.

### QvaPay: autorización administrativa de pagos tardíos — 2026-12-03

- El propietario eligió la política A: un administrador con `billing:manage` puede autorizar expresamente la liquidación de un pago confirmado por QvaPay después de que la factura local haya sido cancelada.
- `POST /api/admin/invoices/:id/reconcile` ahora exige `authorizeLatePayment: true` y un motivo de auditoría cuando la factura está cancelada. Para facturas pendientes se conserva el flujo anterior.
- La API consulta QvaPay con credenciales App y exige coincidencia exacta de UUID, `remote_id`, estado `paid` e importe en centavos. No basta con una confirmación del navegador ni con los datos enviados por el cliente.
- Antes de invocar el procesador de liquidación compartido, una transacción bloquea la factura, registra la autorización y su motivo en metadata y añade `qvapay.late_payment_authorized` al audit log. La liquidación existente mantiene la atomicidad de factura, suscripción y ledger, además de su clave idempotente.
- Los recibos de eventos ahora distinguen `settled_after_admin_authorization` cuando el pago había quedado previamente rechazado por cancelación; se conserva la huella del evento y solo se actualiza el resultado si coincide exactamente.
- El panel de Pagos expone «Verificar pago tardío» para facturas QvaPay canceladas; solicita motivo y confirmación antes de enviar la autorización.
- La recuperación de la cola automática también marca como conciliados los elementos `attention` cuando la factura ya está pagada, evitando que un pago autorizado siga apareciendo como incidencia abierta.
- **Límites:** no se ha llamado a QvaPay, no se han liquidado facturas reales, no se han concedido créditos manualmente y no se ha activado la bandera del worker. No se ejecutaron pruebas, builds, typechecks ni CI/Actions por las restricciones vigentes.
- Los cambios se han enviado a `main`; el despliegue automático de Railway aún debe confirmarse antes de afirmar que la función está disponible en producción.

### Estado de despliegue de la conciliación QvaPay — 2026-12-03

- El último despliegue API que intentó incluir la nueva ruta de estado (`3149c0c4ac97e5d2a8b8922bbe70b9f1cec13905`) terminó `FAILED` en `BUILD_IMAGE`.
- Railway mantiene la API en línea con el despliegue anterior exitoso `716272ab-57a9-4ce3-beea-0ac2b6015646`; ese despliegue no contiene el worker automático nuevo.
- Railway no expone logs de build en esta cuenta (RailQL no habilitado) y el diagnóstico automático no entregó causa raíz. No atribuir el fallo a un archivo concreto sin evidencia.
- La variable `AXYRON_QVAPAY_RECONCILIATION_ENABLED` no se ha creado ni activado. No se han iniciado consultas autenticadas a QvaPay ni se han procesado facturas.
- No se ejecutaron pruebas, builds, typechecks ni CI/Actions. La siguiente verificación necesaria es diagnosticar el fallo de build antes de activar el worker.

### QvaPay: worker de conciliación automática — 2026-12-03

- Añadido `qvapay_reconciliation_state` con migración PostgreSQL `0047_qvapay_reconciliation_state.sql` y SQLite `0048_qvapay_reconciliation_state`.
- Nuevo worker `apps/api/src/lib/qvapay-reconciliation.ts`, integrado al ciclo de inicio/cierre de `node-server.ts`. Solo se ejecuta en PostgreSQL y cuando `AXYRON_QVAPAY_RECONCILIATION_ENABLED=true`.
- La cola descubre facturas QvaPay pendientes y canceladas con UUID de proveedor, las reclama con leases `FOR UPDATE SKIP LOCKED`, consulta `POST /v2/transactions/:uuid`, valida UUID/remote_id/estado/importe y reusa el procesador de webhook para los estados terminales.
- Los estados pendientes se vuelven a consultar con retraso configurable; errores del proveedor usan backoff acotado. Discrepancias de identidad/importe y pagos tardíos tras cancelación quedan en `attention`, sin conceder créditos automáticamente.
- Añadido `GET /api/admin/qvapay/reconciliation-state` y visualización en el panel de Pagos.
- Se normalizó la huella de evento por importe en centavos y se excluyó `tx_id` opcional de esa huella para que la entrega webhook y el polling autenticado representen el mismo evento; el `tx_id` sigue comparándose cuando ambos webhooks lo contienen.
- **No ejecuté pruebas, builds, typechecks ni CI/Actions.** No hice pagos ni consultas autenticadas reales. La bandera aún requiere habilitación explícita en Railway; no afirmar worker activo hasta confirmarlo.

### QvaPay: recibos durables y deduplicación de eventos — 2026-12-03

- Añadida la tabla `provider_webhook_events` mediante migración PostgreSQL `0046_qvapay_webhook_event_receipts.sql` y migración SQLite `0047_qvapay_webhook_event_receipts`.
- El webhook merchant genera una clave estable por factura/estado y persiste una huella SHA-256 de los campos relevantes, sin almacenar el cuerpo completo.
- La liquidación `paid`, la activación de suscripción, la concesión del ledger y el recibo se escriben dentro de la misma transacción; los reintentos revalidan importe, `tx_id` disponible e invariantes del ledger.
- Los recibos duplicados con una huella distinta se rechazan; las cancelaciones también dejan recibo terminal.
- La clave es derivada (`transaction_uuid:status`) porque no se ha confirmado un identificador único de entrega en el contrato merchant documentado. No se presenta como ID oficial de QvaPay.
- Una cancelación fuera de orden después de un pago queda registrada como `ignored_after_paid`; no cambia el estado pagado ni revierte créditos. Un pago fuera de orden tras una cancelación se registra como `rejected_after_cancellation` y exige reconciliación autenticada; no reactiva la factura ni concede créditos automáticamente.
- **Pruebas/typecheck/build:** no ejecutados. **CI/Actions:** no utilizados. **Pagos reales:** no ejecutados. **Producción:** despliegue automático en curso; aún no verificado para este HEAD.

### Chat: contexto conversacional en el prompt y typecheck de web — 2026-11-30

- El prompt de chat incorpora ahora el historial persistido de la conversación (hasta 20 mensajes, 40 en la capa de prompt y 16 000 caracteres) entre el bloque de sistema/contexto y el mensaje actual. Solo se incluyen mensajes del asistente cuyo trabajo GPU terminó en `succeeded` o que no dependen de un trabajo, para no enviar placeholders en curso.
- `packages/atomic-layers/src/prompt.ts` centraliza el prompt de sistema versionado (`2026-11-30.1`) y compone `[system]`, contexto, `[conversation_history]` y `[user]`.
- `GuardrailLayer` sigue revisando las instrucciones actuales (sistema y mensaje del usuario) pero ya no bloquea la solicitud por verbos como `publish` o `spend` presentes únicamente en el historial o en el contexto recuperado; esos bloques son datos, no órdenes de la petición actual.
- Se corrigió el typecheck preexistente de `apps/web/vite.config.ts`: `Connect.ServerResponse` no existe en la versión de Vite instalada; se usa `ServerResponse` de `node:http` y se tipan explícitamente los parámetros del middleware.
- Verificación: `npm run typecheck` y `npm run build` terminan con código 0. No se ejecutaron pruebas automatizadas ni inferencia real; el ciclo de créditos y la respuesta GPU siguen sin validarse end-to-end.

### Billing: coherencia SQLite en facturas de suscripción expiradas — 2026-11-30

- La creación de facturas de suscripción QvaPay en SQLite ya no queda bloqueada indefinidamente por una intención Trust Wallet cuyo plazo expiró.
- Se conserva el bloqueo para facturas QvaPay (su estado remoto requiere reconciliación), para intenciones Trust Wallet todavía vigentes y para metadatos de expiración malformados o ambiguos (fail-closed).
- Esta regla alinea SQLite con el criterio PostgreSQL existente y evita tratar toda factura pendiente como vigente sin comprobar su proveedor y expiración.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Ajustes administrativos: corregir escritura SQLite — 2026-11-30

- Corregido el INSERT ... ON CONFLICT de PATCH /api/admin/settings en SQLite: la sentencia incluía cinco placeholders después del valor fijo 'global', pero solo recibía cuatro parámetros.
- Ahora la cantidad de columnas, valores y parámetros coincide; evita que guardar el modo de mantenimiento falle en entornos SQLite.
- PostgreSQL no se modifica. No se ejecutaron pruebas, CI/Actions ni despliegues manuales.

### Admin: habilitar/deshabilitar modelos de forma persistente — 2026-11-30

- Migración PostgreSQL `0037_admin_model_overrides.sql` y migración SQLite `0037_admin_model_overrides`: tabla `admin_model_overrides` (`model_id`, `enabled`, `reason`, `updated_by`, `updated_at`). Sin fila el modelo está habilitado; un `CHECK` impide almacenar `auto-model`.
- Nuevos `GET /api/admin/models` (admin:read; catálogo real del proveedor + estado de cada override; indica `catalogAvailable: false` en lugar de inventar modelos) y `PUT /api/admin/models` (admin:write; cuerpo `{ modelId, enabled, reason? }`, el ID va en el cuerpo porque los IDs contienen `/`). Cada cambio escribe `admin.model.enabled`/`admin.model.disabled` en `audit_log` dentro de la misma transacción.
- Seguridad: `auto-model` no se puede modificar (400); un ID que no esté en el catálogo real se rechaza (404) y con el catálogo no disponible no se crean overrides (503). Solo se puede restaurar sin catálogo un override ya persistido. Habilitar un modelo sin override es una operación sin efecto, no escribe filas.
- Cumplimiento: `GET /api/chat/models` y `GET /api/public/models` filtran los modelos deshabilitados; `POST /api/chat/conversations/:id/messages` rechaza un modelo deshabilitado con 403 `model_disabled` antes de reservar créditos o contactar al proveedor. Si no se puede leer la política, falla cerrado (503) para modelos distintos de `auto-model`. La selección automática no se evalúa contra overrides. Las repeticiones idempotentes de envíos ya aceptados siguen devolviendo el resultado original.
- Panel Modelos (`admin-data.js`, `admin.js`): la columna Acciones muestra Deshabilitar (con confirmación y motivo obligatorio) o Habilitar (con confirmación); si el catálogo no está disponible se muestra un aviso y los overrides persistidos sin modelo en catálogo aparecen en una tabla aparte para poder restaurarlos. Sin cambios de diseño.
- Pendiente/limitaciones: el cambio se aplica de inmediato en las rutas de usuario (sin caché de overrides); no se cancelan trabajos ya enviados. No se añadió invalidación de la caché de 60 s del catálogo porque no afecta a los overrides.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado; la migración 0037 debe aplicarse antes de que el nuevo código atienda tráfico (se aplica en el arranque del runtime).
### Billing: sincronizar cancelación con liquidación de pagos — 2026-11-30

- La cancelación PostgreSQL bloquea primero la factura de renovación pendiente y después la suscripción, respetando el orden de bloqueo usado por la verificación cripto. Esto evita que una cancelación concurrente cambie el estado de la suscripción mientras una liquidación ya está procesando la factura.
- Una intención Trust Wallet expirada deja de bloquear la cancelación solo si no existe un recibo cripto `pending`; si hay una transacción enviada y pendiente de confirmaciones, la cancelación permanece bloqueada para no aceptar fondos y luego rechazar la renovación por suscripción cancelada.
- SQLite ahora aplica el mismo criterio temporal para intenciones Trust Wallet expiradas; QvaPay sigue bloqueando la cancelación hasta reconciliar el estado remoto.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Billing: validar el plan de la suscripción al liquidar renovaciones — 2026-11-30

- La factura de renovación conserva el `planId` que se utilizó al crear la intención de pago. Antes de extender el período y conceder créditos, el webhook ahora bloquea/lee la suscripción y comprueba que siga perteneciendo al mismo plan.
- Si el plan cambió mientras la factura estaba pendiente, la liquidación se rechaza con `subscription_plan_changed`; no se extiende el período ni se concede el crédito de un plan distinto. PostgreSQL y SQLite aplican la misma regla (SQLite devuelve conflicto sin confirmar la transacción).
- El período sigue avanzando únicamente tras la confirmación firmada del proveedor. No se alteró el cálculo de extensión ni la idempotencia de la concesión.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Billing: reintento seguro tras factura de suscripción cancelada — 2026-11-30

- Corregido `createSubscriptionInvoice`: una factura de suscripción marcada como `canceled` ya no se reutiliza como si siguiera siendo un intento válido.
- Un nuevo intento después de la cancelación confirmada recibe una clave de idempotencia nueva; las facturas `pending` —incluidas las de resultado externo ambiguo— siguen reutilizándose para evitar crear cargos duplicados en QvaPay.
- La protección transaccional existente contra facturas pendientes sigue controlando la concurrencia entre intentos.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Billing: actualización manual del estado real de pagos — 2026-11-30

- Añadido en la sección de facturas un control explícito para volver a consultar el estado de facturas, suscripciones y saldo desde los endpoints autenticados existentes.
- El control evita solicitudes simultáneas y muestra el estado de actualización; no interpreta el retorno del navegador como confirmación ni modifica el estado financiero localmente.
- La sincronización sigue dependiendo de los registros persistidos por el backend y del webhook QvaPay verificado. No se inventa un endpoint de consulta al proveedor ni se activa polling continuo que pueda ocultar retrasos del webhook.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Billing: verificación real tras retorno de QvaPay — 2026-11-30

- `apps/web/src/pages/Billing.tsx` ahora detecta `?payment=success`/`?payment=cancel` como señales de retorno, pero no las interpreta como confirmación de pago.
- Tras el retorno, consulta de nuevo `/api/billing/invoices`; el estado persistido de la factura sigue siendo la fuente de verdad y el webhook verificado continúa siendo quien concede créditos/activa la suscripción.
- La query de retorno se limpia del historial del navegador después de iniciar la actualización para evitar reutilizar una señal antigua al navegar dentro de Billing.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Billing: recuperación de pago QvaPay desde facturas — 2026-11-30

- `apps/web/src/pages/Billing.tsx` ahora recupera de forma segura `meta.paymentUrl` de las facturas reales y permite volver a abrir el checkout QvaPay mientras la factura siga pendiente.
- La interfaz también muestra el `providerStatus` persistido junto al proveedor, evitando que una factura pendiente quede sin contexto después de recargar la página.
- El enlace solo se acepta cuando es una URL HTTPS válida; no se ejecuta ni se confía en un valor arbitrario almacenado en metadata.
- Esto completa la continuidad frontend del flujo `checkout → factura pendiente → enlace de pago → confirmación por webhook`; la activación de suscripción/créditos continúa dependiendo exclusivamente del webhook verificado del servidor.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Bloqueos IP administrativos reales — 2026-11-30

- Creada la migración PostgreSQL/SQLite `0034_admin_ip_blocks`.
- Añadidos `GET/POST/DELETE /api/admin/security/ip-blocks` con RBAC y auditoría.
- El login consulta el registro persistente antes de validar credenciales y rechaza las IP bloqueadas.
- El panel Seguridad ahora permite bloquear y desbloquear IPs reales; desapareció el mensaje de “función no implementada”.
- No se implementan rangos/CIDR: el bloqueo actual es por dirección IP exacta para evitar reglas ambiguas.
- **Pruebas:** no ejecutadas. **CI/Actions:** no utilizados.

### Auditoría de incidentes — 2026-11-30

- La creación y actualización de incidentes administrativos generan ahora entradas en `audit_log` con actor, acción y recurso afectado.
- Se mantiene separación entre el registro operativo de incidentes y la auditoría inmutable de acciones administrativas.
- **Pruebas:** no ejecutadas. **CI/Actions:** no utilizados.

### Registro administrativo de incidentes conectado de extremo a extremo — 2026-11-30

- Creada la migración PostgreSQL `0033_admin_incidents.sql` y la migración SQLite equivalente para persistir incidentes administrativos reales.
- Añadidos endpoints protegidos `GET /api/admin/incidents`, `POST /api/admin/incidents` y `PATCH /api/admin/incidents/:id`.
- El panel Estado del sistema consume el registro real y permite crear incidentes y marcar incidentes como resueltos sin modificar el diseño del panel.
- La interfaz distingue entre “sin incidentes” y “registro no disponible”; no sustituye un fallo del backend por una lista vacía ficticia.
- **Pruebas:** no ejecutadas, según la instrucción del proyecto. **CI/Actions:** no utilizados.

### Integridad de datos del estado del sistema — 2026-11-30

- Eliminado el campo `incidents: []` generado artificialmente por `admin-data.js`; no representaba un registro real de incidentes del backend.
- El módulo de estado conserva únicamente datos obtenidos de `/system/status`, `/system/readiness` y `/system/metrics`.
- La ausencia de un endpoint real de incidentes no se sustituye por datos ficticios.
- **Pruebas:** no ejecutadas. **CI/Actions:** no utilizados.

### Corrección de despliegue del catálogo admin — 2026-11-30

- El primer despliegue del cambio de catálogo falló por un error de sintaxis en la construcción de la lista de proveedores.
- Corregida la expresión para derivar proveedores únicos desde el catálogo real sin alterar el contrato de la API.
- Railway inició un nuevo despliegue desde `main`; al registrar este avance permanece en estado `BUILDING`, por lo que todavía no se declara producción verificada.
- **Pruebas:** no ejecutadas. **CI/Actions:** no utilizados.

### Catálogo admin: proveedores y precios reales de modelos — 2026-11-30

- El panel administrativo deriva ahora los proveedores directamente del catálogo real devuelto por `GET /api/chat/models`; ya no mantiene una lista vacía estática.
- La tabla de modelos consume los campos reales de contexto, entrada, salida, lectura de caché y escritura de caché expuestos por el catálogo, mostrando `—` cuando el backend no aporta un valor.
- Las llamadas de 30 días se resuelven por ID o nombre contra los agregados reales de `/api/admin/summary`, sin convertir una estadística no disponible en cero.
- Se conserva el diseño existente del panel; el cambio es exclusivamente de datos y columnas informativas.
- **Pruebas:** no ejecutadas. **CI/Actions:** no utilizados.

# Estado y progreso — AXYRON ATOMIC Platform

**Corte documental:** 2026-11-26
**Repositorio:** `AxyronAtomic/axyronatomic-platform`  
**Alcance:** plataforma únicamente. El modelo nativo y sus activos específicos pertenecen al repositorio privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

> Este documento es el tablero vigente. No es una bitácora cronológica. Los cambios históricos permanecen trazables en Git; aquí solo se mantiene el estado actual.

## Estado ejecutivo

- **Producción:** no certificada.
- **CI remoto del HEAD:** no verificado en esta revisión.
- **Validación local de esta sesión (2026-11-26):** `npm run typecheck`, `npm test`, `npm run build`, `node scripts/check-edge-imports.mjs apps/api/src/worker.ts` y `npm audit --audit-level=high` (0 vulnerabilidades) en PASS; integración PostgreSQL aislada en PASS (`TOTAL tests=277 pass=277 fail=0`) con `scripts/run-postgres-integration-tests.mjs` contra PostgreSQL local efímero/aislado.
- **Ramas:** `main` y `master` deben permanecer idénticas; verificar en cada consolidación.
- **Prioridad activa:** cerrar gates externos/autorizados (PostgreSQL staging/prod, object storage real, QvaPay real, observabilidad/restore/rollback, seguridad adversarial, aceptación legal/IP).

## Avance por dominio

Las cifras son estimaciones de implementación y deben recalcularse desde tareas ponderadas y evidencias. No equivalen a validación externa ni a producción.

| Dominio | Avance estimado | Estado que falta demostrar |
|---|---:|---|
| Arquitectura / monorepo | 85% | Aceptación integral y CI vigente |
| AEE — 10 motores | 45% | Aceptación end-to-end de motores y persistencia |
| AEE — 30 trabajadores | 50% | Runtime/scheduler durable y aceptación operativa |
| Web / SaaS | 65% | E2E, accesibilidad y staging |
| Backend / API | 72% | Contratos y pruebas integradas en entorno autorizado |
| Persistencia | 75% | Matriz SQLite/PostgreSQL, concurrencia y restore |
| GPU Bridge / orquestación | 96% | Ejecución real autorizada y aceptación del proveedor |
| Inferencia privada | 85% | Endpoint/modelo real y ejecución GPU verificada |
| Seguridad / gobernanza | 65% | Pruebas adversariales y drills externos |
| Comercial / pagos | 75% | Contrato QvaPay, webhook y conciliación reales |
| IP / cumplimiento | 25% | Revisión legal y derechos/licencias aprobados |
| Operaciones / despliegue | 63% | Staging, observabilidad, restore y rollback certificados |
| Integración / aceptación | 68% | Matriz end-to-end completa y firmada |

**Avance global:** pendiente de recalcular con un inventario único de tareas, pesos, criterios de aceptación y evidencias. No se conserva un promedio histórico como si fuera una métrica vigente.

## Actualización técnica — regresión cerrada y endurecimiento AEE (2026-11-26)

### Correcciones aplicadas

- **F1 (AEE contracts):** el escalado de riesgo solo se comprobaba cuando cambiaba la pertenencia a `read_only`; un contrato `proposal` aceptaba `controlled_write`. Ahora se compara el rango completo y se falla cerrado con riesgos desconocidos.
- **F8 (AEE contracts):** `evaluateAeeWorkerAssignment` valida `worker`/`task` antes de leer `risk`, devolviendo `missing_capability` en vez de lanzar `TypeError`.
- **F9 (AEE queues):** SQLite y PostgreSQL redactan credenciales embebidas en `last_error` mediante `sanitizeAeeWorkerErrorText` antes de persistir.
- **Regresión de lease vencido:** los tests de SQLite, PostgreSQL y orquestación se alinearon con el contrato endurecido: `fail` tras expirar el lease no muta la tarea; `reapExpired` la dead-letteriza de forma determinista.

### Evidencia ejecutada en este HEAD

- `npm run typecheck` — PASS.
- `npm test` — PASS (todos los workspaces; 0 fallos).
- `npm run build` — PASS.
- `node scripts/check-edge-imports.mjs apps/api/src/worker.ts` — PASS.
- `npm audit --audit-level=high` — PASS, 0 vulnerabilidades.
- Integración PostgreSQL aislada (`scripts/run-postgres-integration-tests.mjs --only=all`) — PASS `277/277`.

### Pendiente tras esta actualización

- F2 (inanición del claim): implementación añadida en `main` con paginación keyset en SQLite/PostgreSQL y regresiones para más de 100 tareas incompatibles antes de una elegible; pruebas añadidas, pendientes de ejecución. No se marca PASS.
- F3 implementado en `main` (backoff lineal acotado en `fail`, columna `available_at_ms` y migraciones SQLite/PostgreSQL), pendiente de ejecutar pruebas. F6 verificado en `main` (secuencias fencing globales por dominio, incremento atómico y fail-closed), pendiente de ejecutar pruebas. F7 implementado en `main` (auditoría durable de `requeue` con actor, motivo y estado previo), pendiente de ejecutar pruebas. F5 (reloj de base de datos) sigue abierto.
- Validación externa autorizada (staging, object storage real, QvaPay real, inferencia GPU real), CI remoto del HEAD, drills de restore/rollback y aceptación legal/IP continúan pendientes.

## Implementado en el código (sin presumir validación externa)

- Control de identidad del modelo autorizado y gates de revisión inmutable/hash en producción.
- Readiness de producción para PostgreSQL, object storage y configuración crítica.
- Ciclo de jobs de inferencia, reservas, settlement/release y auditoría.
- Worker inference queue con claim token, recuperación de workers stale y presupuesto acotado de reintentos.
- Fencing por claim token en complete/fail/recovery y validación del claim dentro de las transacciones del ledger SQLite/PostgreSQL.
- Runtime privado de inferencia y agente de ejecución como componentes implementados; la existencia del código no demuestra una inferencia real ejecutada.
- AEE con contratos, workers, coordinación, persistencia y controles de concurrencia.
- Runbooks de backup/restore y operaciones; no constituyen certificación de RPO/RTO ni de recuperación productiva.

## Bloqueantes de aceptación

1. Ejecutar matriz de regresión SQLite y PostgreSQL: claim → crash → recovery → requeue → reclaim → intento obsoleto → settlement/release.
2. Cubrir cancelación concurrente, doble claim, reportes duplicados, retry limit y dead-letter; demostrar exactamente una liquidación o liberación.
3. Ejecutar typecheck, suite de tests y build sobre el HEAD vigente; registrar resultados reproducibles.
4. Validar PostgreSQL, object storage, QvaPay e inferencia real en entornos autorizados.
5. Completar seguridad, IP/licencias, staging, observabilidad, backup/restore y rollback.
6. Obtener aceptación global de todos los gates aplicables.

## Reglas de actualización

- Una capacidad se marca **implementada** solo cuando existe código.
- **PASS local** requiere comando, commit y resultado reproducible.
- **Validación externa** requiere evidencia del servicio/entorno real.
- **Producción** requiere todos los gates aplicables en PASS_PRODUCTION.
- No copiar bitácoras de commits, conversaciones o porcentajes antiguos a este tablero.
- Mantener decisiones, ADRs y evidencia técnica duradera; retirar únicamente documentos que contradigan el estado vigente.
- No reescribir el historial Git, no hacer force-push y no eliminar evidencia de pruebas que siga siendo relevante.


## Actualización técnica — validación local e integración PostgreSQL aislada (2026-11-25)

### Correcciones aplicadas

- **AEE/Orchestrator:** corregida recuperación de dead-letter para reflejar `attempts` del queue durable y alineadas expectativas de tests de fencing/recovery con el contrato vigente.
- **DB PostgreSQL outbox:** `retry` castea parámetros `available_at_ms` a `bigint` en `CASE`, evitando error `42804` en PostgreSQL real.
- **DB PostgreSQL worker-queue:** `complete` rechaza resultados no-objeto antes de mutar estado (`invalid_worker_result`), manteniendo paridad con SQLite.
- **DB PostgreSQL worker-receipts:** `claim` responde `completed`/`busy` para reentregas idempotentes antes de exigir un lease activo de outbox; nuevos claims siguen requiriendo outbox lease activo del mismo owner.
- **Tests PG:** actualizados para contrato de binding outbox-receipt, y correcciones de aserciones inconsistentes (deadline/expiry) detectadas por ejecución real.

### Evidencia ejecutada

- `npm run typecheck` — PASS
- `npm run test` — PASS (workspaces)
- `npm run build` — PASS
- `node scripts/check-edge-imports.mjs apps/api/src/worker.ts` — PASS
- `POSTGRES_TEST_ADMIN_URL=postgresql://axyron:axyron_dev@127.0.0.1:54329/postgres node scripts/run-postgres-integration-tests.mjs --only=all` — PASS, `TOTAL tests=277 pass=277 fail=0`

### Estado que sigue pendiente

- CI remoto del HEAD vigente: no verificado (billing GitHub Actions bloqueante externo).
- PostgreSQL/object storage/QvaPay/inferencia real en entornos autorizados: pendiente.
- Seguridad adversarial, observabilidad/alertas, backup/restore drill, rollback y staging: pendientes de evidencia autorizada.
- Producción: **NO CERTIFICADA**.


### Corrección de SQL detectada

- Corregido el orden de la cláusula PostgreSQL de claim concurrente: `ORDER BY ... LIMIT 1 FOR SHARE OF w FOR UPDATE OF g SKIP LOCKED`. La forma previa colocaba `FOR UPDATE SKIP LOCKED` antes de `LIMIT`, orden no válido en PostgreSQL.
- El claim bloquea en modo compartido la sesión del worker y en modo exclusivo la fila del job. Así, la revocación administrativa, que bloquea la sesión para actualizarla, se serializa frente a una asignación concurrente.
- PostgreSQL y SQLite verifican que el worker esté activo, tenga token registrado, no esté revocado y que el token no haya expirado antes de reclamar un trabajo.
- En SQLite, la comprobación de elegibilidad del worker, la selección del job, el UPDATE condicional y la lectura del claim token se ejecutan dentro de una transacción `IMMEDIATE`, que reserva el bloqueo de escritura antes de validar la sesión y serializa el claim frente a la revocación local.
- Los tests de contrato verifican el SQL de elegibilidad y el orden de los bloqueos; no sustituyen una ejecución real contra PostgreSQL.

### Cobertura de regresión añadida al código

- Query de claim PostgreSQL: orden de `LIMIT` y `FOR UPDATE SKIP LOCKED`.
- SQLite real en test fixture: claim persiste un token durable, el segundo poll no duplica el claim, y workers revocados/expirados no pueden reclamar.
- SQLite: un worker con claim antiguo no puede completar ni cancelar después de que el job recibe un claim nuevo.
- SQLite y PostgreSQL: recovery reencola jobs stale con compare-and-swap sin incrementar el contador de intentos; los intentos solo cuentan cuando un worker reclama realmente el job. Al llegar al límite de claims, recovery termina y libera la reserva.
- SQLite recovery: la lectura del estado actual del job/worker, la comprobación del heartbeat y el requeue/liberación se vuelven a ejecutar dentro de una transacción `IMMEDIATE`; así no se toma la decisión final usando solo el snapshot previo a la transacción.
- PostgreSQL recovery: cada candidato se vuelve a validar dentro de una transacción, bloqueando primero `worker_sessions`; el requeue vuelve a bloquear `gpu_jobs` y conserva CAS por sesión/token. El dead-letter adquiere después los locks `users` → `gpu_jobs`, comparte la misma transacción con el ledger y vuelve a validar el claim. El heartbeat se evalúa con el reloj de PostgreSQL. Se añadieron pruebas de orden de locks, heartbeat refrescado y liberación atómica de créditos al alcanzar el límite.
- Recovery PostgreSQL: el dead-letter al alcanzar el máximo ahora libera la reserva y marca el job como fallido dentro de la misma transacción que bloquea/revalida worker y job. El helper `releasePostgresInferenceInTransaction` reutiliza la conexión, bloquea el usuario y el job en el orden del ledger, vuelve a verificar el claim token y aplica la liberación idempotente; no hay ventana entre liberar los locks de recovery y liquidar créditos.
- Inference agent: el resultado generado ya no puede atribuirse a una referencia, revisión o SHA distinto del modelo cuya identidad confirmó `/ready`; si el runtime omite metadatos de generación, el agente informa la identidad verificada de `/ready`. Se añadieron pruebas unitarias para coincidencia, metadatos omitidos y tres clases de discrepancia.
- Inference agent: `/ready` ahora debe devolver referencia, revisión y SHA-256 completos y coincidentes con la identidad autorizada del job; se rechazan identidades incompletas o divergentes antes de ejecutar generación. Se añadieron pruebas para identidad incompleta del job/runtime y digest divergente.
- Build/workspaces: `workers/inference-agent` quedó incorporado a los workspaces npm y al `package-lock.json`, para que los comandos raíz de test/typecheck lo incluyan. Su dependencia interna usa la versión local `0.1.0`, no el protocolo `workspace:*` de pnpm.
- Inference agent: temperatura no finita vuelve al default y valores finitos se limitan al rango admitido `0..2` antes de llamar al runtime.
- Retry accounting: detectado y corregido el doble conteo de intentos en recovery stale. `worker_attempts` aumenta al reclamar un job, no al reencolarlo; el recovery solo libera la reserva cuando ya se alcanzó el máximo de claims.
- Worker antiguo intenta completar después de que otro worker haya reclamado el job.
- Worker antiguo intenta cancelar después del reclaim.
- PostgreSQL settlement y release: el claim esperado se valida después de bloquear la fila del job y antes de consultar/escribir el ledger.
- SQLite settlement y release: un claim antiguo se rechaza y el saldo, estado y claim vigente permanecen intactos.
- Se mantienen los casos existentes de retry limit/dead-letter, recovery con compare-and-swap, token durable y deduplicación de estados terminales.

### Estado de ejecución

- **Tests añadidos/modificados:** sí; incluye fixture SQLite real para claim/recovery/fencing y pruebas unitarias del contrato de identidad del inference agent.
- **Tests ejecutados en esta sesión:** no; el conector de GitHub permite modificar y consultar el repositorio, pero no ejecutar su runtime de pruebas.
- **PostgreSQL real / SQLite real en esta sesión:** no verificados.
- **Build/typecheck/CI del nuevo HEAD:** pendientes.
- No declarar esta matriz como PASS hasta ejecutar los comandos en un entorno con dependencias y PostgreSQL aislado configurados.

### Siguiente criterio de salida

Ejecutar `npm run test -w @axyron/gpu-bridge`, `npm run test -w @axyron/db`, `npm run test:inference-agent`, `npm run typecheck:inference-agent`; después ejecutar `npm run typecheck`, `npm test` y `npm run build`. Para integración PostgreSQL, configurar `TEST_DATABASE_URL` apuntando a una base aislada y desechable.


### Actualización técnica — carrera de recovery y liquidación (2026-11-23)

- Añadida una regresión para el caso en que el recovery lee un job stale, pero la finalización gana antes de que el recovery ejecute su actualización condicional. Si el UPDATE condicional con worker_session_id y worker_claim_token afecta cero filas, el recovery debe contabilizar el job como omitido y no como reencolado.
- Ampliado el contrato compartido SQLite/PostgreSQL con dos rutas terminales concurrentes sobre una misma reserva: settlement frente a release. El contrato acepta que la ruta perdedora reconozca el estado terminal o reciba el rechazo controlado de transición; el saldo final debe corresponder a una sola ruta, sin doble devolución.
- Estas pruebas quedan añadidas al repositorio, pero no ejecutadas en esta sesión. La carrera PostgreSQL real y la integración con base aislada siguen pendientes de ejecución.


### Cierre de dead-letter PostgreSQL — 2026-11-23

- La recuperación de workers stale ya no confirma una transacción y luego abre otra para liberar créditos cuando se alcanza el máximo de intentos.
- Se extrajo `releasePostgresInferenceInTransaction(client, ...)` para que el recovery ejecute el release con la misma conexión y transacción que mantiene bloqueada la sesión del worker.
- Orden de locks del camino terminal: `worker_sessions` → `users` → `gpu_jobs` → `credit_ledger`; se conserva la revalidación del `worker_session_id` y `worker_claim_token` antes de escribir el ledger.
- Se añadió una regresión que comprueba que el lock de worker, lock de usuario, lock de job, inserción de release y transición terminal ocurren dentro de una sola transacción.
- Implementación y pruebas añadidas; no ejecutadas. No declarar PASS hasta correr suites locales y PostgreSQL real aislado.


### Corrección de claims PostgreSQL AEE — 2026-11-23

- Detectado y corregido un orden SQL inválido en dos selectores concurrentes: outbox (aee_worker_outbox) y cola durable (aee_worker_tasks).
- La cláusula quedó como ORDER BY ... LIMIT ... FOR UPDATE SKIP LOCKED, respetando la gramática PostgreSQL. Antes estaba como ORDER BY ... FOR UPDATE SKIP LOCKED LIMIT, lo que impedía ejecutar esos claims en PostgreSQL real.
- La validación de integración de ambas rutas sigue pendiente de ejecutar contra una base PostgreSQL aislada; no se declara PASS por la corrección estática.


### Validación de entrada del claim AEE — 2026-11-23

- El claim PostgreSQL de la cola AEE ahora rechaza worker IDs vacíos o no-string antes de abrir una conexión o iniciar una transacción.
- Se añadió una regresión que confirma que valores inválidos no alcanzan la base de datos.
- Prueba escrita; pendiente de ejecución junto con la suite PostgreSQL aislada.


### Paridad de validación del claim AEE SQLite — 2026-11-23

- La cola SQLite ahora aplica la misma validación de `workerId` que PostgreSQL: rechaza valores vacíos o no-string antes de consultar la base de datos.
- Se añadió una regresión para ambos casos inválidos. Prueba escrita; todavía no ejecutada.


### Validación de errores de ejecución de trabajadores AEE — 2026-11-23

- Las colas PostgreSQL y SQLite rechazan motivos de fallo que no sean cadenas antes de iniciar una transacción o modificar una lease.
- Se añadieron regresiones: PostgreSQL comprueba que no se abre conexión; SQLite comprueba que la tarea conserva su lease y no registra un error inválido.
- Las pruebas están escritas y pendientes de ejecución. No se declara validación aprobada.


### Validación de transiciones del ciclo de vida AEE — 2026-11-23

- PostgreSQL y SQLite validan el identificador del trabajador y los estados `expected`/`next` antes de consultar o modificar la base de datos.
- Se añadieron regresiones para identificadores nulos y estados desconocidos; PostgreSQL comprueba cero consultas y SQLite comprueba que el estado persistido no cambia.
- Pruebas escritas, aún no ejecutadas. Las pruebas de integración PostgreSQL siguen requiriendo una base aislada.


### Validación de entrada al encolar tareas AEE — 2026-11-23

- PostgreSQL y SQLite ahora verifican que la tarea sea un objeto y que `id` y `type` sean cadenas no vacías antes de leer fechas o acceder a la persistencia.
- Se añadieron regresiones para tarea nula, ID nulo y tipo no textual; PostgreSQL comprueba cero consultas y SQLite comprueba que no se inserten filas.
- Las pruebas están escritas, pero no ejecutadas. La validación de fechas, payloads y flujos completos sigue formando parte de la batería final.


### Validación de la API compatible setWorkerStatus — 2026-11-23

- PostgreSQL y SQLite rechazan identificadores de trabajador vacíos/no textuales y estados fuera del enum antes de consultar la persistencia.
- Se añadieron pruebas de regresión para workerId nulo y estado desconocido; se verifica que no haya consultas ni cambios de estado.
- Las pruebas están escritas, no ejecutadas. Se mantiene pendiente la validación integrada de concurrencia y ciclo de vida.


### Validación de identificadores en mutaciones de leases AEE — 2026-11-23

- Los caminos compartidos de validación de lease PostgreSQL y SQLite ahora rechazan `taskId` no textual o vacío antes de buscar la asignación persistida.
- Añadidas regresiones para `complete()` con identificador nulo: PostgreSQL no llega a ejecutar la consulta de lease y SQLite no altera tareas.
- Revisión de esquema: ambos motores restringen los estados de tarea mediante CHECK; por ello los estados inesperados detectados al comparar `claimTask()` no son persistibles mediante el esquema normal.
- Las pruebas nuevas y existentes siguen pendientes de ejecución.


### Endurecimiento de entradas de recibos AEE PostgreSQL — 2026-11-23

- `claim()` ahora rechaza contenedores de entrada nulos/no objeto y payloads que no sean objetos JSON simples (incluidos arrays) antes de conectar a PostgreSQL.
- El validador común de tiempo exige una instancia `Date` válida y devuelve el error de dominio estable en vez de dejar escapar un `TypeError` al recibir tipos incorrectos.
- Añadidas regresiones para entrada nula, payload array y timestamp textual; verifican que no se abra conexión.
- Revisión de flujo: `completeAndAcknowledge()` conserva el orden de bloqueo outbox → receipt, coincidente con el camino de claim; recovery continúa siendo idempotente por etapas, no una transacción distribuida.
- Pruebas añadidas pero no ejecutadas.


### Protección de secuencias fencing AEE PostgreSQL — 2026-11-23

- Outbox y recibos de workers ahora detienen el claim si la secuencia global falta o alcanza el límite de enteros seguros de JavaScript (`Number.MAX_SAFE_INTEGER`).
- La actualización SQL solo incrementa valores inferiores al límite; se valida que exactamente una fila haya sido actualizada y que el token devuelto siga siendo un entero seguro positivo.
- Ante agotamiento o secuencia ausente, la transacción hace rollback antes de asignar el evento/recibo. Se añadieron regresiones con clientes PostgreSQL simulados para verificar que no se persista un claim sin token seguro.
- Pruebas añadidas, no ejecutadas. PostgreSQL real, typecheck y suite siguen pendientes.


### Límites consistentes en publicación de eventos AEE — 2026-11-23

- El coordinador PostgreSQL que completa tareas e inserta eventos en outbox ahora aplica los mismos máximos de longitud para ID, equipo y tópico que el publicador directo.
- `maxAttempts` queda limitado a 1–1000, igual que `createPostgresAeeOutbox.publish()`. Se evita que rutas internas acepten valores que la API pública rechaza o que la base de datos termine rechazando tardíamente.
- Se añadieron casos de regresión para cada límite. Las pruebas están escritas, no ejecutadas.


### Fencing tokens de la cola runtime AEE — 2026-11-23

- Se detectó que los claims de tareas AEE (PostgreSQL y SQLite) incrementaban `aee_worker_runtime_sequence` sin límite de entero seguro, a diferencia de las secuencias de recibos y Outbox.
- Ambos motores ahora bloquean el incremento cuando la secuencia alcanza `Number.MAX_SAFE_INTEGER`, verifican que la fila global exista y validan el token devuelto antes de asignarlo a una tarea.
- Se añadieron pruebas para agotamiento en `claim()` y `claimTask()`. Los claims fallidos revierten y no dejan tareas en estado `leased`.
- Las pruebas fueron añadidas, pero no ejecutadas en este entorno.


### Recuperación manual de tareas AEE desde dead-letter — 2026-11-23

- Se añadieron pruebas de paridad PostgreSQL/SQLite para la operación `requeue()`.
- La recuperación de una tarea con plazo vigente restablece el estado a `queued` y reinicia el contador de intentos, conforme al comportamiento existente.
- Una tarea cuyo plazo ya venció permanece en `dead_letter` después de la recuperación automática; `requeue()` no debe resucitarla.
- Las pruebas de PostgreSQL requieren la base aislada configurada. Ninguna prueba fue ejecutada en esta sesión.


### Endurecimiento de renovación de receipts AEE — 2026-11-24

- La renovación de leases de receipts PostgreSQL ahora rechaza expiraciones fuera del rango válido de Date, alineándose con los límites de la cola AEE.
- Se añadió cobertura para el borde superior del rango temporal.
- Las pruebas no se ejecutaron en esta sesión.


### Outbox AEE: recuperación de leases — 2026-11-24

- Se amplió la cobertura PostgreSQL del reaper de outbox: un lease vencido y aún recuperable vuelve a estado pendiente y puede reclamarse con un fencing token posterior.
- La recuperación es idempotente: una segunda ejecución sobre el mismo instante no vuelve a modificar la fila.
- También queda cubierta la transición a `dead_letter` tras agotar los intentos.
- Las pruebas reales no se ejecutaron en esta sesión; la cobertura PostgreSQL requiere una base aislada configurada.


### AEE receipts ↔ outbox: cierre de ventana de asociación — 2026-11-24

- `worker-receipts.claim()` ahora exige que el evento origen esté en estado `leased`, que la lease pertenezca al mismo `owner` y que siga vigente antes de crear o reclamar un receipt.
- Esto evita crear receipts huérfanos para eventos ya entregados, muertos o reclamados por otro consumidor, y reduce una condición TOCTOU entre el outbox y la idempotencia del worker.
- La secuencia de fencing del receipt ya no se consume si el outbox no está activo para ese consumidor.
- Se añadió una regresión que verifica que un evento `delivered` no puede crear un receipt y que la secuencia no se toca.
- La operación mantiene el orden lógico outbox → worker/receipt usado por las rutas de entrega; no se declara concurrencia PostgreSQL real como PASS hasta ejecutar la suite con una base aislada.
- **Pruebas añadidas:** sí. **Pruebas ejecutadas:** no.


### AEE recovery: expiración de receipts PostgreSQL — 2026-11-24

- Detectada una inconsistencia en `reapExpired()` de receipts: antes solo movía `lease_expires_at_ms` a `now`, dejando el receipt en `processing` y obligando a que el siguiente claim lo sobrescribiera.
- El recovery ahora elimina los receipts `processing` cuyo lease ya expiró. Esto hace explícita la liberación antes de requeuear el outbox y evita conservar estado de procesamiento huérfano.
- La operación sigue siendo segura frente a un claim concurrente por el bloqueo de fila de PostgreSQL; el claim que gana la fila puede renovar/reclamar el receipt y el reaper no debe borrar una lease ya reemplazada.
- Se añadió regresión para verificar que la recuperación elimina los receipts expirados.
- **Pruebas añadidas:** sí. **Pruebas ejecutadas:** no.


### AEE outbox: límite de Date en renovación/retry — 2026-11-24

- La auditoría de concurrencia encontró otro borde de tiempo en `worker-outbox` PostgreSQL: `renewLease()` y `retry()` aceptaban sumas `Number.isSafeInteger()` que todavía podían quedar fuera del rango representable por `Date`.
- Ahora ambas rutas rechazan resultados superiores a `8_640_000_000_000_000` ms antes de tocar PostgreSQL.
- Se añadieron regresiones para renovación y retry con overflow de fecha.
- Esto deja alineado el control de rango temporal entre outbox y receipts.
- **Pruebas añadidas:** sí. **Pruebas ejecutadas:** no.

### AEE receipts ↔ outbox: finalización frente a reclaim — 2026-11-24

- Detectada una ventana de concurrencia en worker-receipts.complete(): podía completar un receipt válido mientras el outbox correspondiente ya había sido recuperado por el reaper, porque complete() solo bloqueaba el receipt.
- La finalización ahora conserva el orden de recovery: bloquea primero el outbox y después el receipt, y exige que el evento siga leased, pertenezca al mismo owner y no haya expirado antes de marcar el receipt como completed.
- Esto evita confirmar idempotencia de un evento que ya volvió a pending/dead_letter.
- Se añadió una regresión PostgreSQL que recupera deliberadamente el outbox antes de completar el receipt y exige rechazo.
- La protección se apoya en locks de fila PostgreSQL y mantiene el mismo orden outbox → receipt que claim() y completeAndAcknowledge(); así se evita una inversión de locks entre rutas concurrentes. PostgreSQL mantiene los locks FOR UPDATE hasta el final de la transacción.
- **Pruebas añadidas:** sí. **Pruebas ejecutadas:** no.

### AEE fencing frente a reclaim — 2026-11-24

- Revisada la cadena outbox fencing → receipt fencing → renew → reclaim → complete → completeAndAcknowledge.
- El outbox invalida leases antiguas al recuperar el evento: limpia owner, expiración y fencing token; una nueva reclamación recibe un token superior.
- `acknowledge()` y `renewLease()` ya bloquean y verifican owner, expiración y fencing token, por lo que una lease antigua falla después de reclaim.
- `completeAndAcknowledge()` también falla cerrado si el outbox fue recuperado antes de la finalización y la transacción hace rollback, preservando el estado del evento.
- Se añadieron regresiones PostgreSQL para acknowledge/renew después de reclaim y para finalización atómica después de reclaim.
- **Pruebas añadidas:** sí. **Pruebas ejecutadas:** no.

### Fencing SQLite + dispatcher finalization — 2026-11-24

- Revisada la implementación SQLite real (`packages/db/src/aee/sqlite/worker-queue.ts`): los claims usan transacción `BEGIN IMMEDIATE`, fencing monotónico con límite seguro, y `reapExpired()` limpia worker/lease/fencing antes de volver a poner la tarea en cola.
- Se confirmó que la implementación SQLite actual es una cola durable de tareas; no existe un adapter SQLite paralelo de outbox/worker-receipts equivalente al PostgreSQL revisado.
- Revisado el dispatcher: mantiene renovación de outbox y receipt, valida ambos leases antes de finalizar y deja fallar cerrado la ruta cuando una lease se vuelve inválida.
- Revisado el coordinador PostgreSQL: `completeAndAcknowledge()` mantiene orden de locks `outbox → receipt`, valida ambos fencing tokens y hace rollback ante cualquier pérdida de lease.
- Añadida regresión SQLite para impedir `renewLease()`/`fail()` con una lease antigua después de reclaim.
- **Pruebas añadidas:** sí. **Pruebas ejecutadas:** no.

### Dispatcher lease-renewal race — 2026-11-24

- Detectado un race real en `packages/aee/src/workers/dispatcher.ts`: una renovación asíncrona podía seguir ejecutándose después de que el handler terminara y competir con `completeAndAcknowledge()`/`retry()`.
- Eso podía dejar al dispatcher usando una lease anterior mientras la renovación ya había actualizado la lease persistente.
- Corregido: el dispatcher serializa una renovación en vuelo, detiene nuevas renovaciones al salir de la ruta y espera la renovación en vuelo antes de hacer settlement o retry.
- Añadida regresión que fuerza una renovación en vuelo y verifica que el settlement espere su finalización.
- **Pruebas añadidas:** sí. **Pruebas ejecutadas:** no.

### Dispatcher recovery cleanup — 2026-11-24

- Detectado otro caso de resiliencia: si el handler fallaba y el cleanup del receipt fallaba primero, el dispatcher podía no llegar a ejecutar `outbox.retry()`, dejando el evento leased hasta expiración.
- Corregido: release del receipt y retry del outbox son acciones de recuperación independientes; el retry del outbox se intenta aunque falle el cleanup del receipt. El error de cleanup sigue siendo propagado después del scheduling.
- Añadida regresión para verificar que `outbox.retry()` ocurre incluso cuando `receipts.release()` lanza un error.
- **Pruebas añadidas:** sí. **Pruebas ejecutadas:** no.

### Dispatcher receipt-busy retry storm — 2026-11-24

- Detectado que `receipts.claim()` devolvía `busy` sin informar cuándo terminaba la lease. El dispatcher podía reintentar con el backoff normal (p. ej. 1 s) mientras otro worker seguía procesando el mismo evento, generando contención/reintentos innecesarios y pudiendo consumir `maxAttempts` antes de que la lease ocupada expirara.
- Corregido: el receipt devuelve `expiresAt` en estado `busy`; el dispatcher usa ese vencimiento para retrasar el retry al menos hasta que la lease ocupada pueda expirar.
- Añadida regresión que exige un retry de 5 s cuando la lease ocupada expira en 5 s, en lugar del backoff base de 1 s.
- **Pruebas añadidas:** sí. **Pruebas ejecutadas:** no.

### Receipt contention no longer consumes outbox attempts — 2026-11-24

- Detectado un problema más profundo en `receipt busy`: `outbox.claim()` incrementa `attempts` al tomar la lease, por lo que usar `retry()` para una entrega que nunca llegó al handler podía consumir el presupuesto de reintentos y terminar en `dead_letter` por mera contención entre workers.
- Corregido con `outbox.defer()`: libera la lease y reprograma el evento, pero devuelve el incremento de `attempts` asociado a ese claim (`attempts - 1`).
- El dispatcher usa `defer()` exclusivamente para `worker_event_receipt_busy:*`; los fallos reales de handler/validación siguen usando `retry()` y, por tanto, consumen sus intentos normalmente.
- Regresión actualizada para comprobar que la contención usa `defer`, no `retry`, y mantiene el delay hasta la expiración del receipt ocupado.
- **Pruebas añadidas:** sí. **Pruebas ejecutadas:** no.

### Dead-letter terminal scheduling — 2026-11-24

- Último chequeo de transición terminal del outbox: `retry()` podía dejar `available_at_ms` en el futuro aunque la fila ya hubiera pasado a `dead_letter`. No impedía el claim (que filtra `pending`), pero dejaba metadata de scheduling engañosa.
- Corregido: cuando el retry cruza `max_attempts`, `dead_letter` conserva `available_at_ms=now`; solo los retries que permanecen `pending` usan `now + delay`.
- Añadida regresión con `delayMs > 0` para verificar que un evento terminal no conserva un horario futuro.
- **Pruebas añadidas:** sí. **Pruebas ejecutadas:** no.

### Cierre de recovery/reaper terminal — 2026-11-24
- Revisado el camino `lease_expired → reapExpired() → dead_letter`: cuando el claim ya consumió el último intento, el reaper mantiene `attempts` en el límite, limpia owner/lease/fencing y deja `available_at_ms` en el instante de recuperación, sin scheduling futuro.
- Añadida regresión PostgreSQL para ese estado terminal exacto.
- No se cambió la semántica de los fallos pre-handler distintos de `receipt busy`: el contrato actual trata esos claims como intentos de entrega; `receipt busy` es la excepción porque no llegó a ejecutar el handler y usa `defer()`.
- **Pruebas añadidas:** sí. **Pruebas ejecutadas:** no.

### Outbox persistente de notificaciones de soporte — 2026-11-30

- Añadida la migración PostgreSQL `0033_support_notification_outbox` con estados `pending/processing/delivered/dead_letter`, leases, contador de intentos, backoff y campos de diagnóstico.
- La creación de tickets y las respuestas de clientes insertan el evento de notificación dentro de la misma transacción que guarda el cambio de soporte. En PostgreSQL ya no dependen de un envío inmediato posterior al commit.
- Añadido un worker independiente del subsistema AEE: reclama filas con `FOR UPDATE SKIP LOCKED`, evita ticks solapados, recupera leases expiradas, reintenta hasta ocho veces y mueve los fallos terminales a dead-letter.
- Las notificaciones a administradores reutilizan `createNotificationOnce` e identificadores idempotentes por evento/administrador. SQLite conserva el envío inmediato existente.
- El servidor inicia el worker solo en runtime PostgreSQL y espera su parada antes de cerrar el pool.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Notificaciones de soporte a clientes con outbox — 2026-11-30

- Extendida la cola persistente con audiencia explícita (`admins` o `user`) y destinatario validado mediante FK a `users`; los eventos antiguos mantienen la audiencia de administradores por defecto.
- Las respuestas del administrador y los cambios reales de estado insertan ahora su notificación al cliente dentro de la misma transacción PostgreSQL que guarda el mensaje/estado y la auditoría.
- El worker entrega los eventos al destinatario individual o a los administradores activos, manteniendo claves idempotentes por evento y destinatario.
- SQLite conserva el camino anterior. La entrega de correo sigue siendo best-effort según el contrato actual de `createNotificationOnce`; la cola garantiza la persistencia/reintento de la notificación en la aplicación, no una entrega SMTP confirmada.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Supervisión y recuperación administrativa de la outbox de soporte — 2026-11-30

- Añadido `GET /api/admin/support/notification-outbox`, protegido por autenticación, rol admin y permiso `admin:read`: devuelve conteos por estado y eventos paginados, con filtro validado por estado.
- La vista operativa expone solo metadatos de entrega (ID, tipo, audiencia, estado, intentos y marcas de tiempo); no devuelve el cuerpo de la notificación ni el detalle de errores, que podrían contener información sensible.
- Añadido `POST /api/admin/support/notification-outbox/:id/retry`, protegido por `admin:write`: solo reencola eventos `dead_letter`, reinicia su presupuesto de intentos y registra la acción en `audit_log` dentro de la misma transacción.
- Ambos endpoints responden explícitamente que requieren PostgreSQL; no simulan una cola durable sobre SQLite.
- OpenAPI actualizado con los dos contratos.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Gráficos administrativos conectados a agregados reales — 2026-11-30

- `GET /api/admin/summary` ahora devuelve una serie diaria de nuevos usuarios, inferencias e ingresos pagados para los períodos permitidos (7, 30 y 90 días), calculada directamente en PostgreSQL o SQLite.
- El mismo resumen devuelve el consumo de créditos agrupado por `providerModelId` real de los trabajos completados; el panel transforma esos resultados para alimentar los gráficos existentes.
- Se conserva el HTML/CSS y la composición visual del panel. Solo se amplía el contrato de datos entre backend y frontend.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Panel de soporte: supervisión de la cola de notificaciones — 2026-11-30

- Conectada la vista de soporte al endpoint administrativo real de la outbox: conteos por estado y eventos recientes.
- Se añadió la acción de reintento únicamente para eventos `dead_letter`; la API existente exige `admin:write` y registra la operación en auditoría.
- Si el backend usa SQLite o el endpoint no está disponible, la interfaz muestra el error y no inventa estados ni eventos. La lista de tickets sigue funcionando independientemente.
- Se conserva el diseño existente: se amplía la vista de soporte con una sección adicional, sin sustituir los tickets ni cambiar estilos.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Catálogo de modelos: consumo real de llamadas a 30 días — 2026-11-30

- El resumen administrativo calcula ahora, por modelo, tanto el número de trabajos completados como los créditos consumidos, usando consultas agregadas en PostgreSQL y SQLite.
- La vista existente de modelos consulta esos agregados para mostrar el número de llamadas de los últimos 30 días cuando la estadística está disponible.
- Si el agregado no puede consultarse, se muestra `—` en vez de presentar cero como si se hubiera confirmado ausencia de uso. El catálogo y los precios siguen procediendo de `/chat/models`.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Auditoría administrativa: identidad del actor — 2026-11-30

- El resumen administrativo ahora enriquece los eventos de auditoría con el correo del administrador que ejecutó la acción, mediante `LEFT JOIN` a usuarios en PostgreSQL y SQLite.
- La tabla de auditoría muestra primero el correo del actor; si el usuario ya no tiene una cuenta asociada, conserva el identificador disponible o `Sistema`.
- No se modificó el modelo de permisos ni se habilitaron acciones de escritura adicionales.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Panel admin: filtros y paginación de la outbox de soporte — 2026-11-30

- La sección de soporte del panel ahora filtra los eventos de la cola por pending, processing, delivered y dead_letter, además de permitir volver a la vista completa.
- Se añadió paginación de 50 eventos y actualización manual; el frontend envía status, limit y offset al endpoint administrativo real.
- La capa de datos valida los filtros y límites antes de llamar a la API y no introduce datos de demostración.
- Los reintentos existentes continúan limitados a eventos dead_letter y requieren confirmación explícita en el panel.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Usuarios: saldo de créditos y último inicio de sesión — 2026-11-30

- El resumen administrativo obtiene el saldo de créditos desde `credit_ledger` usando la misma regla contable que el servicio de ledger: concesiones, liberaciones, reembolsos y ajustes suman; reservas descuentan; consumos no vuelven a descontar una reserva ya debitada.
- PostgreSQL y SQLite calculan el saldo con consultas equivalentes.
- La fecha mostrada se deriva de la sesión más reciente creada. La columna se llama ahora «Último inicio de sesión» para no presentarla como actividad general; si no existe sesión, se muestra `—`.
- El frontend no convierte saldos ausentes en cero.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Auditoría de soporte: filtro operativo en el panel — 2026-11-30

- La vista de auditoría administrativa ahora permite alternar entre todos los eventos y los eventos de soporte.
- El filtro de soporte incluye acciones `support.*` y objetivos de tickets/outbox, por lo que permite localizar respuestas administrativas, cambios de estado y reintentos de notificaciones.
- El filtrado se aplica antes de la búsqueda y paginación local sobre los eventos reales que ya entrega el resumen administrativo; no añade un endpoint paralelo ni datos simulados.
- Se conserva la búsqueda, exportación CSV y paginación existentes. El acceso sigue protegido por la autenticación y los permisos de administración existentes.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Inferencias: latencia medida desde marcas de tiempo reales — 2026-11-30

- El panel calcula la latencia de cada trabajo a partir de `runningAt` y `settledAt` del registro persistido.
- Solo muestra milisegundos cuando ambas marcas existen y el intervalo es válido; trabajos sin marcas o con datos incoherentes siguen mostrando `—`.
- Tokens permanecen sin dato cuando el registro no aporta un contador real; no se estima a partir del texto de entrada o salida.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Auditoría de soporte: historial paginado desde PostgreSQL/SQLite — 2026-11-30

- Añadido `GET /api/admin/support/audit`, protegido por autenticación administrativa y permiso `admin:read`.
- El endpoint filtra acciones `support.*` y objetivos `support_ticket` / `support_notification_outbox`, obtiene el total y pagina en base de datos; admite búsqueda acotada por acción, objetivo e identidad del actor.
- La interfaz usa este endpoint cuando se selecciona el filtro «Soporte», por lo que ya no depende del límite de 100 eventos del resumen general. La vista «Todas» conserva el resumen administrativo existente.
- La consulta devuelve metadatos de auditoría y correo del actor, no cuerpos de mensajes ni detalles de notificaciones.
- OpenAPI actualizado. **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Auditoría de soporte: resultado operativo visible — 2026-11-30

- La tabla de auditoría ahora muestra un resultado resumido derivado de metadatos conocidos de soporte (`status`, `kind` o `audience`) sin exponer el `meta_json` completo en la interfaz.
- Esto permite distinguir directamente cambios de estado, respuestas y eventos de notificación/reintento sin abrir datos internos de la auditoría.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Soporte: trazabilidad por ticket en la conversación administrativa — 2026-11-30

- Añadido `GET /api/admin/support/tickets/{id}/audit`, protegido por `admin:read`, para consultar exclusivamente los eventos de `audit_log` cuyo objetivo es el ticket solicitado.
- PostgreSQL y SQLite devuelven acción, actor, fecha y metadatos de resultado sin exponer el cuerpo de los mensajes ni el `meta_json` completo en la interfaz.
- La conversación administrativa carga en paralelo el ticket y su historial de auditoría, mostrando una sección «Trazabilidad» junto a los mensajes y acciones del ticket.
- OpenAPI actualizado. **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

## Despliegue admin y desbloqueo de compilación API — 2026-11-30
- Se corrigió en `apps/web/admin-data.js` un bloque de catálogo de modelos mal cerrado y un fragmento duplicado al final del archivo que impedían el análisis de importaciones de Vite. El servicio `@axyron/admin` completó un despliegue SUCCESS en Railway desde `main`.
- Se verificó que `admin.axyronatomic.com` está asociado al servicio `@axyron/admin`, con DNS propagado y certificado TLS válido. Los registros HTTP de Railway muestran `GET /admin`, el CSS y el JavaScript compilados respondiendo 200.
- Se corrigió en `apps/api/src/routes/chat.ts` el alcance de `message` en la recuperación PostgreSQL de envíos: el contenido del mensaje asistente ahora se conserva en una variable declarada en el ámbito correcto. La compilación TypeScript de la API pasó en Railway y el despliegue de commit `fa3d758cbfd6226f0a1233eb63dd62815311dc9e` quedó en SUCCESS.
- La configuración del panel apunta a `https://api.axyronatomic.com`; la API monta `/api/admin` y la política CORS contempla `https://admin.axyronatomic.com`. El DNS y certificado de `api.axyronatomic.com` también aparecen verificados en Railway.
- Límite de verificación: no se inició sesión con credenciales de administrador, por lo que no se ejecutaron solicitudes autenticadas del panel ni se confirmó cada pantalla con datos reales. No se ejecutaron tests, GitHub Actions/CI ni despliegues manuales; Railway realizó los despliegues automáticos vinculados a `main`.

### Eliminación del indicador DEMO del panel admin — 2026-11-30

- Eliminado del HTML del panel el banner explícito `PANEL ADMIN · MODO DEMO · MOCK DATA`.
- Eliminada la lógica visual que mostraba ese banner y los mensajes de sesión/guardado condicionados a `DEMO`.
- Eliminado el CSS asociado al banner DEMO.
- Verificado en `apps/web/admin-data.js` que `DEMO = false` y que la capa administrativa usa la API real; no se sustituyeron respuestas por mocks.
- **Despliegue:** Railway admin quedó en cola/building para estos commits; todavía no se declara producción verificada.
- **Pruebas:** no ejecutadas. **CI/Actions:** no utilizados.

### Conexión adicional de datos reales del panel admin — 2026-11-30

- El resumen administrativo ahora consulta también `GET /api/admin/support/tickets?limit=1` para obtener el total real de tickets; ya no deja ese KPI como valor nulo por diseño.
- El catálogo de modelos conserva el estado real `enabled` cuando la API lo proporciona y no inventa un estado activo/desactivado cuando falta ese campo.
- Facturas y precios de suscripciones ya no convierten silenciosamente un importe ausente en `0`; se muestra ausencia de dato cuando el backend no lo entrega.
- No se creó ningún endpoint ficticio ni se añadieron datos simulados.
- **Pruebas:** no ejecutadas. **CI/Actions:** no utilizados.

### Soporte: ciclo completo de estados en panel administrativo — 2026-11-30

- La conversación administrativa permite ahora las tres transiciones de estado soportadas por la API: `open`, `pending` y `resolved`.
- Los controles se calculan a partir del estado actual para evitar acciones redundantes; cada transición continúa usando el endpoint administrativo existente y, por tanto, la auditoría backend ya asociada.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.
### Soporte: resultado de auditoría coherente para respuestas y cambios de estado — 2026-11-30

- La trazabilidad por ticket ya consulta el audit_log real del backend; se ajustó únicamente la normalización del frontend para interpretar los metadatos existentes según la acción auditada.
- support.ticket_replied ahora muestra "Respuesta enviada" cuando existe el messageId persistido, en lugar de dejar el resultado vacío.
- support.ticket_status_changed ahora muestra el estado real como "Estado: Abierto", "Estado: En espera" o "Estado: Resuelto"; si falta el metadato, conserva un resultado explícito de cambio registrado.
- Actor y fecha continúan procediendo de actorEmail/actorUserId y createdAt del evento real; no se generan datos de auditoría en el frontend.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.
### Soporte: auditoría del cambio de estado implícito en respuestas administrativas — 2026-11-30

- La respuesta administrativa a un ticket cambia su estado a `pending`; antes ese cambio implícito no generaba un evento separado `support.ticket_status_changed`.
- PostgreSQL y SQLite ahora registran el cambio de estado dentro de la misma transacción que inserta el mensaje y la auditoría de la respuesta.
- El evento adicional solo se crea cuando el estado anterior era distinto de `pending`, evitando eventos redundantes al responder un ticket que ya estaba en espera.
- La metadata del cambio conserva `previousStatus`, `status: pending` y `source: admin_reply`; el cuerpo del mensaje no se copia al audit_log.
- Esto deja la trazabilidad por ticket capaz de distinguir la respuesta administrativa de la transición de estado que esa respuesta provoca.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.
### Soporte: auditoría de reapertura causada por respuesta del cliente — 2026-11-30

- La respuesta de un cliente cambia el ticket a `open`; ese cambio implícito no tenía un evento separado de `support.ticket_status_changed`.
- PostgreSQL y SQLite ahora registran la transición `previousStatus → open` dentro de la misma transacción que persiste la respuesta.
- El evento solo se genera cuando el estado anterior no era `open`, evitando ruido cuando el ticket ya estaba abierto.
- La metadata identifica `source: customer_reply`; el cuerpo de la respuesta no se copia al `audit_log`.
- Con esto, respuestas administrativas y respuestas de cliente dejan trazable también el cambio de estado que provocan, no solo el mensaje creado.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.
### Soporte: cierre de la divergencia de notificaciones SQLite/PostgreSQL — 2026-11-30

- SQLite ya no persiste las notificaciones de soporte después del commit de la operación principal.
- Añadida la migración SQLite `0035_user_notifications` y una ruta de persistencia idempotente que permite insertar las notificaciones dentro de la misma transacción del ticket, respuesta o cambio de estado.
- Creación de ticket y respuesta de cliente persisten dentro de la transacción las notificaciones destinadas a administradores; respuesta administrativa y cambio de estado persisten dentro de la transacción la notificación destinada al cliente.
- El envío de email continúa después del commit y no forma parte de la garantía transaccional; `createNotificationOnce` reutiliza el registro persistido y evita duplicar la notificación in-app.
- PostgreSQL mantiene el outbox durable con reintentos/leases/dead-letter; SQLite queda consistente en la frontera crítica: si la transacción del soporte confirma, la notificación in-app también queda persistida.
- También se corrigió la consulta PostgreSQL de respuesta administrativa para recuperar realmente el `status` previo usado por la auditoría de transición.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Admin: importes ausentes no convertidos en datos ficticios — 2026-11-30

- El frontend administrativo deja de transformar campos monetarios o métricas de confirmación ausentes en `0` dentro de conciliación crypto, comprobantes y resumen de planes.
- Cuando la API no entrega el valor, el dato queda como ausente y la capa visual puede mostrar `—`, manteniendo la distinción entre cero real y dato no disponible.
- No se modificó el backend ni se introdujeron valores simulados.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** pendiente de verificación de Railway.


### Notificaciones de usuario: migración PostgreSQL y índice de no leídas — 2026-11-30

- Añadida la migración PostgreSQL `0035_user_notifications.sql` para crear de forma explícita la tabla `user_notifications` antes de depender de la creación defensiva en runtime.
- La migración crea los índices de ordenación por usuario y de notificaciones no leídas; esto alinea el esquema persistente con las consultas reales de `/api/auth/notifications` y `/api/auth/notifications/read-all`.
- SQLite conserva la migración `0035_user_notifications` y ahora incluye también el índice `user_notifications_unread_idx` para la misma ruta de lectura.
- La creación defensiva de `createNotificationOnce` se mantiene como compatibilidad/recovery y no se elimina.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.


### Notificaciones: fallback de esquema alineado con la migración — 2026-11-30

- `apps/api/src/lib/notifications.ts` ahora crea también el índice parcial de notificaciones no leídas en sus rutas defensivas PostgreSQL y SQLite.
- Esto evita que una base antigua creada mediante el fallback de runtime quede con un esquema funcional pero distinto al de la migración `0035_user_notifications`.
- No se cambió la semántica de idempotencia ni el envío de email: el registro in-app sigue siendo la fuente persistida y Resend conserva su misma clave de idempotencia.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### API Admin: eliminar registro duplicado de rutas — 2026-11-30

- Se detectaron dos juegos de rutas administrativas idénticas en `apps/api/src/routes/admin.ts` para conciliación QvaPay, recuperación de inferencias, planes, asignación de suscripciones, lookup/ajuste de créditos, estado de usuarios, roles e intentos de login.
- Se eliminó únicamente el segundo bloque duplicado; las rutas funcionales originales permanecen sin cambios.
- Esto evita mantener código administrativo muerto/duplicado y reduce el riesgo de divergencia futura entre dos implementaciones de la misma ruta.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** Railway iniciado automáticamente desde `main`; pendiente de resultado final.


### Notificaciones: fallback SQLite finalmente alineado — 2026-11-30

- Verificado que el fallback SQLite de `createNotificationOnce()` todavía no incluía el índice de no leídas aunque la migración `0035_user_notifications` sí lo incluía.
- Corregido `apps/api/src/lib/notifications.ts` para que el fallback runtime SQLite cree también `user_notifications_unread_idx`.
- Con esto quedan alineados migración SQLite, migración PostgreSQL y ambos fallbacks runtime respecto al índice de no leídas.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

### Admin: eliminar defaults numéricos que ocultaban datos ausentes — 2026-11-30

- Se auditó `apps/web/admin-data.js` y se corrigieron campos donde la ausencia de datos del backend se transformaba en valores numéricos aparentes.
- Series del resumen, créditos por modelo, grants de suscripción y parámetros de licencias ahora conservan `null` cuando la API no entrega el dato; la UI puede distinguir dato no disponible de cero real.
- No se alteraron contratos del backend ni se añadieron valores simulados.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** Railway pendiente de completar el despliegue de `main`.


### Admin: preservar contadores de notificaciones ausentes — 2026-11-30

- `apps/web/admin-data.js` deja de convertir `unreadCount` y `notification outbox attempts` ausentes en `0`.
- Cuando el backend no proporciona esos campos, permanecen como `null` para que la UI pueda distinguir dato no disponible de cero real.
- No se modificó el contrato del backend ni se introdujeron datos simulados.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados.
- **Despliegue:** Railway pendiente de verificar para este commit.


### Notificaciones: contrato PostgreSQL/SQLite normalizado — 2026-11-30

- `GET /api/auth/notifications` ya devuelve el mismo contrato de campos en PostgreSQL y SQLite: `readAt` y `createdAt` en camelCase.
- PostgreSQL dejó de devolver simultáneamente `read_at/readAt` y `created_at/createdAt`; el frontend no necesita depender de dos formas del mismo dato.
- El contador `unreadCount` sigue calculándose directamente sobre todas las notificaciones no leídas del usuario.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

- 2026-11-30: admin-data preserva importes monetarios, montos de ledger y totales de auditoría ausentes como `null` en lugar de convertirlos en cero/valor implícito; commit `7cf3e260e0343352d4a17c84c10149675bc6a7ec`.


### Billing: catálogo público PostgreSQL/SQLite alineado — 2026-11-30

- `GET /api/billing/public-catalog` ahora filtra también `active=true` en PostgreSQL, igual que SQLite.
- El campo `purchasable` ahora exige plan activo, créditos incluidos positivos y excluye intervalos anuales mientras la asignación periódica de créditos anuales siga bloqueada.
- Esto evita que el frontend reciba planes inactivos de PostgreSQL como si fueran parte del catálogo público y evita marcar planes anuales bloqueados como contratables.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.


### Pricing: mensual comprable vs anual informativo — 2026-11-30

- `apps/web/src/pages/Pricing.tsx` ya no bloquea toda una tarjeta de plan porque la variante anual esté publicada pero marcada como no comprable.
- La disponibilidad accionable del card se determina por la variante mensual; el precio anual continúa mostrándose como información del catálogo.
- También se añadió una clave estable basada en `id` o nombre para evitar cards con `key` indefinida cuando el agrupamiento del catálogo no aporta un identificador directo.
- Esto mantiene coherencia con el backend actual: mensual puede contratarse cuando está configurado; anual puede mostrarse sin prometer checkout anual.
- **Pruebas ejecutadas:** no. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.

- 2026-11-30: admin UI deja de convertir datos numéricos ausentes en cero al renderizar gráficas, distribución de modelos y contador de notificaciones; los elementos sin valor se excluyen o muestran `—`/estado sin datos. Commit `f85e6a0e7d50cba7153b7c330d8091097fc81d8a`.

- 2026-11-30: admin.js deja de presentar como cero los contadores operativos y aprobaciones administrativas cuando la API no entrega esos campos; conserva los ceros reales y muestra `—` para valores ausentes. Commit `44c1352e4c314436584aa5acfd433aea1d05028d`.

- 2026-11-30: reemplazado el placeholder de «Ajustes» por configuración administrativa real de modo mantenimiento. Añadida migración PostgreSQL/SQLite `0036_admin_settings`, `GET/PATCH /api/admin/settings`, auditoría de cambios, cache runtime e enforcement del modo mantenimiento sobre rutas de negocio; salud, autenticación y administración permanecen accesibles para recuperación. Frontend `admin.js/admin-data.js` conectado al endpoint real. No se ejecutaron tests ni CI/Actions.

### Admin: gestión de catálogo de planes y cancelación administrativa de suscripciones — 2026-11-30

- Auditoría de `admin.js` / `admin-data.js` contra las rutas reales: la página Suscripciones solo permitía crear planes y asignar suscripciones; su columna de acciones estaba vacía y el catálogo de planes no se listaba.
- Nuevo `PATCH /api/admin/plans/:id` (`billing:manage`): activa o desactiva un plan (`active`, motivo opcional). Precio, intervalo y créditos permanecen inmutables. Activar un plan anual con créditos incluidos devuelve 409, igual que la creación. Cambio en transacción con auditoría `plan.active_changed` en PostgreSQL y SQLite; repetir el mismo estado devuelve `changed: false` sin auditar.
- Nuevo `POST /api/admin/subscriptions/:id/cancel` (`billing:manage`, motivo obligatorio de 3–500 caracteres): cancela suscripciones `active`/`past_due` con las mismas garantías que la cancelación del titular (una factura de renovación viva bloquea con 409; mismo orden de bloqueo factura→suscripción en PostgreSQL). Auditoría `subscription.canceled_by_admin` con usuario, plan, estado previo y motivo. No modifica créditos ya otorgados.
- Ambas rutas documentadas en `openapi.ts`. No requieren migración: usan columnas existentes (`plans.active`, `subscriptions.status`).
- Frontend: `admin-data.js` expone el catálogo real de planes (valores ausentes quedan `null`) y las operaciones `plans|PATCH` y `subscriptions|POST|/:id/cancel`; `admin.js` añade la tabla «Catálogo de planes» con Activar/Desactivar y el botón «Cancelar» por suscripción, usando los componentes de diseño existentes.
- Revisión de ajustes (`GET/PATCH /api/admin/settings`): la invalidación del cache de mantenimiento ocurría antes de escribir, por lo que una lectura concurrente podía recachear el valor antiguo; ahora se invalida tras el commit. En PostgreSQL el upsert y su auditoría ahora van en una sola transacción. `updatedAt` se devuelve en ISO 8601 en ambos motores (antes: Date en PostgreSQL y milisegundos en SQLite).
- **Pruebas ejecutadas:** no. **Typecheck:** no (dependencias no instaladas). **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.


### GPU Bridge: validar transición real a cola antes de responder — 2026-11-30

- En el envío de inferencia privada, la API comprobaba que la sesión del worker estuviera activa, pero ignoraba el resultado del UPDATE condicional de `gpu_jobs` (`reserved` → `queued`). Una transición concurrente podía hacer que el endpoint respondiera `queued` e insertara un mensaje placeholder aunque el trabajo no hubiera entrado en cola.
- PostgreSQL y SQLite ahora verifican que exactamente un trabajo haya cambiado de `reserved` a `queued` antes de crear el mensaje y responder HTTP 202.
- Si la transición no ocurre, la API devuelve `409 inference_queue_state_conflict`, no crea el placeholder y conserva la reserva para reconciliación: no libera créditos porque el worker podría haber adquirido el trabajo en la carrera.
- Esto corrige la confirmación falsa de encolado; no demuestra todavía una ejecución GPU ni una respuesta real del modelo.
- **Pruebas ejecutadas:** no, por instrucción del proyecto. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.


### Observabilidad de inferencia: estado real de worker, tiempos y conciliación — 2026-11-30

- Nuevo `apps/api/src/lib/inference-observability.ts`: estado de conexión derivado del heartbeat persistido (`connected`/`stale`/`disconnected`/`revoked`/`prepared`/`unknown`), tiempos (`queueMs`, `queueWaitMs`, `executionMs`, `totalMs`), modelo/proveedor y sanitización de jobs para no exponer `request_json`/`result_json` ni el identificador interno de sesión de worker al usuario.
- El timeout de heartbeat se configura con `AXYRON_INFERENCE_WORKER_HEARTBEAT_TIMEOUT_MINUTES` (por defecto 5, limitado a 1–120). Un worker `registered`/`pending` se informa como `prepared`, no como conectado: el registro no sustituye un heartbeat real.
- `GET /api/inference/status` consulta la sesión de worker configurada y devuelve `worker.connection`, `worker.connected`, `inference.state`, `inference.canExecute` y `inference.mode`; si la base no responde, devuelve `unknown` en lugar de inventar un estado.
- `GET /api/inference/jobs` acepta `limit` (1–200) y devuelve el contrato sanitizado con modelo y tiempos; `GET /api/inference/jobs/:id` aplica el mismo contrato.
- Nuevo `GET /api/admin/inference/overview` (`admin:read`, `limit` 1–500, filtro opcional `status`): resumen por estado, workers con conexión derivada, consumo por modelo, errores recientes y jobs sanitizados.
- Ciclo de inferencia auditado en el `audit_log` existente (`target_type='gpu_job'`) con `inference.queued`, `inference.completed`, `inference.released`, `inference.submitted` e `inference.reconciliation_required`. La fila del job sigue siendo la fuente de verdad; un fallo al escribir el evento no falla la petición.
- Frontend de usuario: estado `WORKER GPU DESCONECTADO`, modelo/proveedor, espera/ejecución/tiempo total, reintentos, créditos consumidos y último estado del proveedor por job.
- Admin: tarjeta «04 · INFERENCE OBSERVABILITY» con métricas, workers, consumo por modelo, errores y jobs; conciliación de créditos de solo lectura (resumen e incidencias) sin reconstruir el orden histórico ni modificar saldos.
- **Pruebas ejecutadas:** no, por instrucción del proyecto. **Typecheck:** `npm run typecheck` PASS. **Build:** `npm run build` PASS. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.
- **Pendiente:** ejecución GPU real, liquidación/conciiación contra un proveedor real y prueba E2E de los estados `stale`/`disconnected` en un entorno autorizado.


### Conciliación financiera: coste real del proveedor y settlement — 2026-11-30

- La liquidación de inferencia ya no descarta el coste medido por el worker. `extractBillingMeta` (SQLite y PostgreSQL) normaliza `providerBilling` del resultado: proveedor, fuente, `measured`, coste de generación/warmup, coste total y run/instance IDs acotados a 128 caracteres.
- Cuando el worker reporta `providerBilling.measured=true`, el coste total se persiste como `providerCostUsd` en el `meta_json` de la entrada `consume` del ledger. Los costes explícitos `providerCostUsd`/`costUsd` y `axyronChargeUsd` del resultado directo siguen teniendo prioridad.
- El coste real es informativo: los créditos cobrados siguen siendo la cotización reservada (`consumedCredits`), no se recalcula la tarifa del cliente a partir del coste del proveedor. La reserva no puede sobrepasarse.
- La conciliación administrativa añade `providerMeasuredJobs` y `providerCostUsd` agregados de las entradas `consume`, para comparar coste real frente a créditos liquidados.
- La observabilidad admin expone por job `estimatedCostCredits`, `consumedCredits`, créditos liberados y, cuando existe, `billing.providerCostUsd` medido. No se expone el prompt ni el resultado.
- Sin cambios en idempotencia, fencing por claim, liberación de reservas en fallo/cancelación ni auditoría: esas garantías ya existían y se mantienen.
- **Pruebas ejecutadas:** no, por instrucción del proyecto. **Typecheck:** PASS. **Build:** PASS. **Verificación SQLite:** consulta de coste agregado validada con base en memoria. **PG:** sintaxis revisada, no ejecutada. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.
- **Pendiente:** ejecutar la conciliación contra PostgreSQL autorizado y una inferencia real con `providerBilling.measured=true`; decidir si el precio al cliente debe ajustarse al coste medido (hoy no se ajusta).


### OAuth/auth: pre-hijacking y endurecimiento del callback — 2026-11-30

- Se cerró el vector de pre-apropiación de cuenta: si un inicio OAuth coincide por correo con una cuenta existente cuyo correo nunca fue verificado, ya no se vincula automáticamente. El callback devuelve `oauth_account_unverified` y no crea sesión ni marca el correo como verificado. El usuario debe verificar el correo o iniciar sesión con su contraseña antes de vincular el proveedor.
- La comparación del `state` OAuth ahora es timing-safe y valida que `state`/`verifier` del payload firmado sean cadenas antes de usarlas.
- Se añadió rate limit dedicado a `/api/auth/oauth/*` (20/min fuera de tests) sobre el limitador distribuido existente.
- Sin cambios en PKCE, cookie firmada HttpOnly/Secure/SameSite=Lax, verificación de correo del proveedor, vinculación única por `(provider, provider_user_id)`, creación de sesión, auditoría ni notificación de seguridad.
- **Pruebas ejecutadas:** no, por instrucción del proyecto. **Typecheck:** PASS. **Build:** PASS. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.
- **Pendiente:** probar el flujo Google/GitHub real en un entorno autorizado y verificar que un usuario con correo sin verificar recibe el nuevo error sin crear sesión.


### Licencias AXYRON-Cyber-Core: auditoría de entitlements e instalaciones — 2026-11-30

- `PUT /api/admin/core/plan-entitlements/:planId` en PostgreSQL ahora escribe el entitlement y su auditoría en una sola transacción. Antes, si fallaba la auditoría, el cambio de licencia quedaba aplicado sin registro.
- La revocación de una instalación (`DELETE /api/core/installations/:id`) ahora registra `core.installation.revoked` en `audit_log` dentro de la misma transacción que el cambio de estado, en PostgreSQL y SQLite.
- Sin cambios en el flujo PKCE de Core, emisión/firma Ed25519 de leases, límite de dispositivos en registro, gracia offline ni verificación de entitlement activo.
- **Pruebas ejecutadas:** no, por instrucción del proyecto. **Typecheck:** PASS. **Build:** PASS. **CI/Actions:** no utilizados. **Despliegue:** no realizado ni verificado.
- **Pendiente:** ejecutar el flujo Core real (autorización, token, registro, lease, revocación) contra PostgreSQL autorizado; decidir si un downgrade de plan debe denegar leases a instalaciones por encima del nuevo límite.


### AEE cola: backoff de reintentos con `available_at_ms` (F3) — 2026-11-30

- `aee_worker_tasks` incorpora `available_at_ms` (SQLite `0038_aee_worker_available_at`, PostgreSQL `0038_aee_worker_available_at.sql`) con índice `(status, available_at_ms, created_at_ms, id)`.
- `claim` y `claimTask` solo reclaman tareas cuyo `available_at_ms <= now`; una tarea fallida deja de ser elegible inmediatamente.
- `fail` aplica un backoff lineal acotado: `now + min(300000, 1000 * attempts)` ms. Un fallo terminal (`max_attempts` o deadline vencido) deja `available_at_ms = now`.
- `reapExpired` mantiene la recuperación inmediata de leases vencidos (`available_at_ms = now`), porque representa pérdida de worker, no un fallo reportado por el handler. `requeue` también deja la tarea disponible de inmediato.
- `DurableWorkerTaskRecord` expone `availableAt` para observabilidad. Las pruebas SQLite/PostgreSQL de reintento se actualizaron para cubrir la ventana de backoff.
- **Pruebas ejecutadas:** no se ejecutó la suite. Se ejecutó una comprobación manual en SQLite en memoria: el fallo deja `availableAt = now + 1001 ms`, no se reclama a `+2 ms`, sí a `+1001 ms`, y completa correctamente. **Typecheck:** PASS. **Build:** PASS. **PostgreSQL real:** no ejecutado. **CI/Actions:** no utilizados.
- **Pendiente:** ejecutar las pruebas SQLite/PostgreSQL y aplicar/validar la migración en PostgreSQL autorizado.


### AEE cola: auditoría durable de `requeue` (F7) — 2026-11-30

- Nueva tabla `aee_worker_task_events` (SQLite `0039_aee_worker_task_events`, PostgreSQL `0039_aee_worker_task_events.sql`) con `task_id`, `action`, `actor_user_id`, `reason`, `meta_json` y `created_at_ms`.
- `requeue` ahora exige `{ actorUserId, reason }`; el evento se inserta en la misma transacción que el cambio de estado. El `meta_json` conserva `previousAttempts` y `previousLastError`. Un requeue rechazado (tarea no `dead_letter`, deadline vencido o carrera) no escribe evento.
- PostgreSQL `requeue` pasa a usar transacción con `SELECT ... FOR UPDATE`; además corrige el reset de `available_at_ms` que faltaba en esa implementación tras F3.
- El puerto `AeeTaskQueuePort` y el tipo exportado `AeeWorkerTaskRequeueAudit` reflejan la nueva firma. Las pruebas SQLite/PostgreSQL verifican el evento exitoso y la ausencia de evento en un requeue rechazado.
- **Pruebas ejecutadas:** no se ejecutó la suite. Comprobación manual en SQLite en memoria: evento con actor/motivo y estado previo, rechazo de motivo vacío y ausencia de evento en tarea expirada. **Typecheck:** PASS. **Build:** PASS. **PostgreSQL real:** no ejecutado. **CI/Actions:** no utilizados.
- **Pendiente:** ejecutar pruebas SQLite/PostgreSQL y aplicar/validar la migración `0039` en PostgreSQL autorizado.


### AEE fencing global (F6): verificación de cierre — 2026-11-30

- La cola de workers usa `aee_worker_runtime_sequence` (`id='global'`) en SQLite y PostgreSQL. `claim` y `claimTask` incrementan la secuencia y asignan el token dentro de la misma transacción que el lease; `renewLease` conserva el token y `complete`/`fail`/`reapExpired`/`requeue` lo limpian.
- Outbox y receipts usan sus propias secuencias globales por dominio (`aee_worker_outbox_sequence`, `aee_worker_receipt_sequence`), también incrementadas atómicamente en el claim. La separación evita contención entre subsistemas; el token sigue siendo monótono dentro de cada dominio.
- Si la fila de secuencia falta, no es un entero seguro o alcanza `9007199254740991`, el claim falla cerrado (`*_fencing_sequence_exhausted_or_missing`) en lugar de reutilizar un token.
- **Evidencia:** `packages/db/src/aee/sqlite/worker-queue.ts`, `packages/db/src/aee/postgres/worker-queue.ts`, `packages/db/src/aee/postgres/outbox.ts`, `packages/db/src/aee/postgres/worker-receipts.ts`; pruebas de agotamiento en `packages/db/src/aee/sqlite/worker-queue.test.ts` y `packages/db/src/aee/postgres/worker-queue.test.ts`, además de outbox/receipts.
- **Cambios de código:** ninguno; este bloque solo documenta la verificación. **Pruebas ejecutadas:** no. **Typecheck/Build:** no requeridos por no haber cambios de código.
- **Pendiente:** ejecutar las pruebas de agotamiento y concurrencia en SQLite/PostgreSQL autorizados.

### AXYRON-CORE capability boundary — 2026-12-01

- Added explicit installation-bound Core capability grants with agent/skill/tool/action/resource scope, risk level, approval requirement, limits and short expiry.
- Added customer read endpoint and administrator grant/revoke endpoints protected by the existing account authentication and `billing:manage` permission.
- Grant and revoke operations write durable capability events and the existing `audit_log` in the same transaction.
- Added PostgreSQL migration `0041_core_capability_grants.sql` and SQLite migration `0041_core_capability_grants`.
- Cyber-Core now loads the authenticated installation's active grants and enforces the exact agent → skill → tool → action/resource boundary before the existing local Policy Engine/tool executor.
- Offline signed-license grace deliberately does **not** preserve Platform capability grants; the capability snapshot is cleared when Platform is unreachable so revocation cannot be bypassed during offline grace.
- **Tests/CI:** CI/Actions started for the changes; final result pending at the time of this update.
- **Remaining:** the 400-skill source catalog still derives tool lists from domain defaults instead of carrying explicit per-skill tool declarations; production capability provisioning must therefore grant exact pairs and this catalog metadata should be normalized before enabling broad commercial grants.


## 2026-12-01 — AXYRON-CORE capability hardening continuation

- Core now uses a fail-closed 400-entry explicit per-skill tool requirement manifest instead of deriving skill tool lists from domain defaults.
- Core tool execution now enforces Platform grant risk compatibility, optional human-approval requirement, and `max_calls` grant limits before the handler runs.
- Core catalog runtime now receives the live Platform capability snapshot through the production `LocalSecurityRuntime -> wire_catalog -> register_catalog_agents` composition path.
- Fixed Core Platform connection OAuth import to the existing `core.licensing.oauth` implementation.
- CI review found a pre-existing privileged-cgroup test/environment mismatch and a stale release-doc assertion; those were corrected without weakening production sandbox enforcement.
- Explicitly not marked complete: per-skill least-privilege narrowing, end-to-end remote revocation acceptance against a live Platform installation, and full production inference/model capability authorization evidence.


### Security hardening boundary tests — 2026-12-02

- Added `apps/api/src/security-hardening.test.ts` with executable tests for production CORS wildcard rejection, security headers, trusted-proxy rate-limit fail-closed behavior, API body-size rejection, and QvaPay timestamp/signature replay boundaries.
- The tests are designed to run as part of the end-of-career repository gate; they are not counted as verified until GitHub Actions executes them successfully.
- No production bypass, mock provider, or simulated payment/inference path was introduced.


### Credit ledger career — 2026-12-02

- Added an API-level admin credit-adjustment test covering positive grant, idempotent replay, payload conflict, negative debit, and audit linkage.
- Corrected the SQLite/PostgreSQL admin-adjustment replay invariant so a stable idempotency key is validated against the request identity without requiring `refId === ledger.id` on replay.
- GitHub Actions CI on `main` passed the full typecheck/test/build/Cloudflare dry-run/PostgreSQL integration gate after the correction.
- Remaining R04 evidence is explicitly external: live provider-failure reconciliation and production distributed execution behavior are not claimed as verified by local/CI tests.


### Cyber-Core plan entitlement — Free onboarding continuation (2026-12-03)

- Added migration `0043_free_plan_default_assignment` for PostgreSQL and SQLite. It creates the non-contractable Free catalog plan and assigns it to existing accounts that do not have a current paid subscription.
- Email/password registration assigns Free in the same database transaction as account creation.
- Google/GitHub OAuth account completion and successful password login ensure an idempotent Free assignment when the account has no current paid subscription.
- Free has an explicit disabled Core entitlement; the migration deletes any Free capability matrix rows. The Core entitlement resolver independently excludes the Free plan, and the admin endpoint rejects enabling Core for Free.
- Paid checkout and QvaPay settlement no longer mistake the Free subscription for an existing paid subscription. Verified paid activation expires the Free assignment; administrator assignment of an active paid plan performs the same transition.
- Updated `docs/CORE_ENTITLEMENT_POLICY.md` with the implemented behavior and boundaries.
- **No tests, typechecks, or builds were run.** The configured Railway automatic deployment path remains in effect; no manual deployment action was requested or performed.
- **Status update:** Free restoration on paid cancellation is now implemented; the catalog snapshot is synchronized and validated for new grants; plan ceilings are checked at catalog agent/skill dispatch and tool execution. Remaining catalog work is automated cross-repository synchronization and review of historical grants.


### Cyber-Core entitlement catalog and dispatch enforcement — 2026-12-03

- Generated a versioned Platform catalog snapshot directly from Cyber-Core's `AgentRegistry`, `ToolCatalogRegistry`, `AGENT_CATALOG`, explicit skill-tool declarations, and `tool_risk` source at Core commit `4331c07dca80906b674f581d3399fc4f9b913652`.
- Snapshot content: 80 agents, 400 skills, 70 tools; 394 skills have explicit tool declarations and 6 remain review-required. Tool risk inventory: 48 read-only, 3 mutating, 19 active-external, 0 unclassified.
- Added PostgreSQL migration `0044_core_catalog_registry.sql` and SQLite migration `0044_core_catalog_registry`.
- Added authenticated admin catalog read endpoint `GET /api/admin/core/catalog`.
- Plan policies and user overrides now validate subject IDs against the catalog and reject review-required skills and unclassified tools.
- Capability grant creation now validates the exact agent → skill → tool relationship and catalog risk. Mutating/active-external tools require `controlled_write` and human approval.
- Cyber-Core now checks agent and skill plan permissions before catalog skill dispatch. The executor also binds grant risk to the local tool-risk catalog and denies mismatches/unknown tools.
- **No tests, typechecks, or builds were run.** Railway automatic deployment remains configured by the project owner; no manual deployment step was requested.
- **Still open:** this is a versioned cross-repository snapshot, not a live feed; synchronize on Core catalog changes. Existing historical grants are not migrated/reclassified automatically. Usage quotas (period counters, credits/model cost, storage/retention, concurrency, advanced security) remain stored but not enforced at their service boundaries. The special Platform inference agent is not part of the 80-agent catalog and needs an explicit, reviewed entitlement mapping before relying on direct-agent plan rules.

- Additional Free-tier hardening: stale active/past_due paid subscriptions are expired before Free restoration; all QvaPay and Trust Wallet checkout/settlement guards ignore Free and expired paid rows; confirmed crypto subscription activation expires Free; user/admin paid-plan cancellation restores Free immediately; production admin bootstrap scripts also assign Free; the Billing UI no longer shows renewal/cancel actions for Free.


### Cyber-Core durable quotas and model usage caps — 2026-12-03

- Added PostgreSQL migration `0045_core_usage_reservations.sql` and SQLite migration `0045_core_usage_reservations`. Reservation history is retained even if an installation is removed.
- Added `POST /api/core/usage/reservations`, `POST /api/core/usage/reservations/:id/settle`, and `GET /api/core/usage?installationId=...`.
- Request/execution quotas and `maxConcurrentExecutions` are checked transactionally with per-user serialization against the active paid entitlement. Stale reservations older than four hours no longer occupy concurrency slots; their attempted request/execution units remain counted for the period.
- Cyber-Core `PlatformCapabilitySet` now has fail-closed usage callbacks; `CorePlatformConnection` binds those callbacks to the authenticated installation and API session. `CatalogTaskAgent` reserves before dispatch and settles after completion/failure.
- Per-user numeric quota overrides are clamped to the plan ceiling; advanced-security feature overrides are intersected with plan-allowed features.
- Core-originated NanoGPT chat (conversation title prefix `AXYRON-CORE `) now requires an active paid Core entitlement and preflights period credit/model-cost ceilings using `NANOGPT_MAX_COST_USD_PER_REQUEST`; the existing ledger still reserves estimated credits before inference. These per-period model checks still need a transaction-level reservation to eliminate races between simultaneous inference requests.
- **Still open:** transactionally reserve per-period model credits/USD across concurrent chat requests; enforce storage-byte limits, log retention, and advanced-security feature gates at their owning services; automatically synchronize the Core catalog when its source changes; reclassify historical grants; review the special Platform inference agent mapping.
- No tests, typechecks, or builds were run. The configured Railway automatic deployment remains enabled for `main` as chosen by the project owner.


### Wallet balance is the source of truth for credits — 2026-12-03

- Clarified the billing model: a user's `credit_ledger` balance is the spendable wallet used for paid model requests; it is not a separate `creditsPerPeriod` Core quota.
- Removed the duplicate `creditsPerPeriod` preflight ceiling from Core-originated NanoGPT chat. Paid model inference remains gated by the actual wallet balance and the existing durable inference credit reservation/settlement ledger.
- Kept `modelCostUsdPerPeriod` as a separate provider-cost protection ceiling, distinct from the user's wallet balance.
- **Still open:** add wallet-funded subscription checkout. Existing subscription checkout still creates QvaPay/Trust Wallet payment intents; wallet-funded plan activation must atomically debit the same ledger before creating/activating the paid subscription. No early credit grants or display-only balance changes.

## Wallet-funded plan checkout — 2026-12-03

Implemented an authenticated `POST /api/billing/subscriptions/wallet-checkout` flow and connected it to the existing billing page.

- The user's existing `credit_ledger` balance is the only wallet. No separate Core credit wallet or `creditsPerPeriod` allowance was introduced.
- Added the dedicated `purchase_plan` ledger movement. It debits the same available balance used by inference reservations; SQLite and PostgreSQL balance readers now subtract it.
- Wallet checkout requires a valid `Idempotency-Key`, uses a payload fingerprint, and serializes PostgreSQL purchases with a user-row lock. SQLite uses an immediate transaction.
- The debit, paid wallet invoice, Free-subscription expiry, paid subscription activation, included plan-credit grant, and audit event are committed in one database transaction. A failure rolls the entire transaction back.
- Conversion uses only `CREDITS_PRICE_CENTS_PER_CREDIT` and rounds required credits upward. Missing or invalid configuration fails closed with HTTP 503. No conversion rate was invented.
- The plan's included subscription credits are granted into the same wallet only after the debit and activation are safely part of the same transaction, matching the existing verified external-payment settlement behavior.
- QvaPay and Trust Wallet flows remain separate and available as alternatives.
- Billing UI now shows the required wallet credits per plan and disables wallet checkout when the balance or configured conversion is unavailable/insufficient.
- OpenAPI lists the new endpoint.

Verification status: source changes are committed to `main`; no tests, typechecks, builds, CI, or production runtime verification were run by instruction. Do not mark this flow production-verified until those checks are explicitly authorized and completed. Railway automatic deployment remains configured by the user.

## Wallet checkout ledger audit follow-up — 2026-12-03

A subsequent ledger audit found and corrected two compatibility gaps before this flow can be considered ready:

- PostgreSQL's public balance reader now subtracts `purchase_plan` entries, matching the transaction-local balance calculation. This prevents the displayed wallet balance from being overstated after a plan purchase.
- SQLite's append-only ledger integrity trigger now explicitly allows the new ledger type. Forward migration `0046_wallet_plan_debit_ledger` replaces the existing trigger on databases that already applied migration 0005; the fresh-install trigger definition is updated too.
- Wallet checkout rechecks the plan's price, currency, interval and included-credit amount after acquiring the plan lock. If those values changed between catalog read and transaction, it rejects the purchase instead of charging a stale amount.
- Expired paid subscription rows are marked expired in the checkout transaction. Pending Trust Wallet invoices with missing expiry metadata block wallet checkout, matching SQLite's fail-closed behavior.

Still unverified: concurrent promotional-offer redemption across every payment rail and live production behavior. No tests, typechecks, builds, CI or manual database migration were run.

## Promotional redemption concurrency hardening — 2026-12-03

- Added one shared transactional promotion revalidation path for QvaPay subscription invoices, Trust Wallet crypto intents, and wallet-funded plan purchases.
- PostgreSQL locks the selected plan_offers row with FOR UPDATE, then recounts invoices whose status is not failed or canceled using the same meta_json.offerId rule as the catalog's exhaustion check. The invoice/debit is written before that transaction commits, so a competing buyer sees the committed redemption after waiting for the offer lock.
- SQLite repeats the same active-window, plan binding, promotional price and redemption-cap validation inside its existing immediate write transaction.
- All three checkout methods reject a stale/consumed displayed quote with HTTP 409 offer_no_longer_available; they do not silently fall back to the normal plan price.
- The billing UI now sends the displayed offer ID (including explicit null when no promotion was displayed) and final price to the checkout APIs. A stale offer therefore cannot be replaced with a different price without the user refreshing the catalog.
- Idempotency replay paths were preserved: QvaPay reuses its existing provider invoice and immutable amount; Trust Wallet looks up the existing invoice before resolving a fresh offer; wallet checkout replays its already-paid invoice before checking current offer availability.
- This protects redemptions across all three payment rails rather than only the wallet checkout path.

**Verification status:** source changes committed to main. No tests, typechecks, builds, CI/Actions, manual migrations, or production runtime checks were run. Railway automatic deployment remains configured; no manual deployment was initiated. The concurrency guarantee is based on the transaction/row-lock implementation and remains unverified by an executed concurrent integration test.

## API deployment incident review — 2026-12-03

- Railway reported one failed API deployment for commit 08639b4d625f132cc64380f8706e9423297e96ac (promotion redemption concurrency change). The failure stage was BUILD_IMAGE; Railway's diagnosis did not expose a more specific cause or build error.
- A later API deployment for commit 02f3be284a0c70b768b76b792697b6e42dc732a7 completed with SUCCESS. Railway environment status then reported @axyron/api online with 1/1 replicas running and no active warning or critical notifications.
- External health probes returned /api/system/live with live=true and /api/system/ready with ready=true. The readiness response reported PostgreSQL and object storage as ok.
- The most recent frontend-only commit 9ce665bb9b7dcfdce4f6a0674040d1e23e56cc46 was SKIPPED by the API service's configured watch patterns; this is expected because it only changes apps/web.
- Exact root cause of the earlier image-build failure remains undetermined: RailQL/log access is not enabled for this Railway account, and the generated deployment diagnosis contained no build-log details. Do not attribute it to TypeScript or application runtime without those logs.
- Current API health is verified at the time of this check; this does not prove all billing paths or promotion concurrency behavior. No tests, builds, typechecks, or manual deployment were run during this incident review.


### API image-build incident — static source comparison follow-up (2026-12-03)

- Recompared failed API commit `08639b4d625f132cc64380f8706e9423297e96ac` with the later successful API commit `02f3be284a0c70b768b76b792697b6e42dc732a7`. The only changed files in that range were `apps/api/src/routes/billing.ts`, `apps/web/src/pages/Billing.tsx`, and this progress document.
- The failed revision declared `assertOfferAvailableInTransaction` as `async`, then used `await assertOfferAvailableInTransaction(...)` inside three SQLite callbacks passed to synchronous `state.sqlite.transaction(() => { ... })` (QvaPay, Trust Wallet, and wallet checkout). Those callbacks are not async; an `await` expression there is a source-level syntax/compile defect.
- The later successful revision changed the helper to return `Promise<void> | void`: PostgreSQL keeps the asynchronous row-lock path, while SQLite validates synchronously. It also removed the three `await` expressions from the synchronous SQLite callbacks. This is a strong source-level explanation for the failed image build, but it is **not a confirmed Railway log diagnosis** because the account still does not expose build logs/RailQL and Railway only reports the generic `BUILD_IMAGE` failure.
- Current Railway check: `@axyron/api` is online, 1/1 replica running, active deployment `ed8fc125-f7e1-4d2b-86d0-8371d198f4bd` SUCCESS, no active warning/critical notifications, and no pending work. Railway still reports 9 failed deployments in its 24-hour window (including earlier unrelated commits); these historical failures do not mean the current replica is down. The API status is online but the incident counter remains nonzero.
- RailQL schema/log access was retried and again returned “RailQL is not enabled for this account”. No source changes were made to application code in this follow-up. No tests, typechecks, builds, CI/Actions, manual migrations, or manual deployment were run.


### QvaPay paid-webhook replay consistency — 2026-12-03

- Hardened both PostgreSQL and SQLite paths in `apps/api/src/routes/webhooks.ts`: when an invoice is already paid, a repeated `paid` event must still carry the exact invoice amount. If both the original settlement and replay contain `tx_id`, the identifiers must match.
- Mismatched replays are rejected with `paid_webhook_replay_mismatch` and recorded as `webhook.qvapay.replay_conflict`; they cannot alter the already settled invoice or ledger.
- This closes a payload-consistency gap in the existing state-based idempotency path. It does **not** add a durable provider-event receipt, and it does not replace provider-side authenticated reconciliation.
- QvaPay live transaction evidence, provider reconciliation, durable event receipt, out-of-order event policy, and PostgreSQL/SQLite concurrency validation remain open.
- No tests, typechecks, builds, CI/Actions, production payment calls, manual migrations, or manual deployments were run.


## Annual subscription credit-grant safeguards — 2026-12-03

- Serialized annual monthly-credit grants with the account user-row lock followed by a fresh subscription-row lock and state recheck. This prevents a stale worker candidate from granting after a cancellation has committed.
- Anchored the current annual term to `current_period_end - 365 days`, matching the renewal settlement rule that extends the term from the later of the existing period end or payment time. The idempotency key now includes this term start, avoiding overlap between late/early renewals and earlier annual terms.
- Fixed candidate starvation: the worker now selects only subscriptions with at least one due monthly grant whose term-specific idempotency key is still absent. Already-processed oldest subscriptions no longer occupy every batch on each tick.
- Admin-assigned annual subscriptions now require exactly 365 days in both PostgreSQL and SQLite paths. Previously the admin form defaulted to 30 days even when an annual plan was selected, creating a subscription that could never receive its annual monthly grants correctly.
- The PostgreSQL schema has a partial unique index on `credit_ledger.idempotency_key`; the worker's `ON CONFLICT (idempotency_key)` uses that invariant. The annual checkout path uses 365 days for `year` plans and grants the initial included allowance during paid settlement; the runner handles later monthly allowances.
- Railway API deployment for commit `2bf92132319a8903e2b7b739fb8f95e4e98b56bd` succeeded, with API online and 1/1 replica. Commit `d5d00d0793779cf05c6f06ffa6f0bbed4c43d4e1` (candidate starvation fix) and `16ad2700ad29d36ffdad22ed6ad184a7c6b034ad` (admin annual duration validation) were pushed afterward; their combined latest API deployment is still building at the time of this note.
- No tests, typechecks, builds, CI/Actions, payment calls, worker activation, or manual database operations were performed. The annual grant worker remains controlled by its explicit feature flag; it was not enabled as part of this work.


## Administrative subscription replacement audit — 2026-12-03

- Found that the administrator subscription-assignment endpoint previously expired only the user's Free subscription before inserting a new active plan. Existing active/past_due paid subscriptions were left active, which could leave multiple entitlements and allow an older annual subscription to remain eligible for monthly credit grants.
- Updated PostgreSQL and SQLite assignment transactions to expire all existing active/past_due subscriptions for the target user before inserting the newly assigned active subscription. This also handles assigning the same plan again without leaving the prior subscription active.
- This is an administrative replacement operation; it does not charge a provider, refund an invoice, or alter existing ledger entries. The assignment's existing audit record remains in place.
- Code commits: `3fa9f67506d5ca1cea05d1db638168f983797f70` and follow-up `e78b8ec546679c0857cde8cd0c7b90103a291547`.
- Railway deployment for the annual-duration guard succeeded at commit `16ad2700ad29d36ffdad22ed6ad184a7c6b034ad`. The latest admin-assignment replacement change is awaiting its automatic API deployment.
- No tests, typechecks, builds, CI/Actions, payment calls, or manual database operations were run.


## Subscription activation race hardening — 2026-12-03

- Static concurrency review identified a race between a paid QvaPay subscription activation and an administrator's manual subscription assignment: both could pass their own entitlement checks while operating concurrently.
- Added a per-account PostgreSQL row lock before paid subscription webhook activation checks, and added the same account lock to the administrator assignment transaction. Both paths now serialize entitlement replacement/activation against the same user row.
- The webhook still validates invoice correlation and then performs subscription activation and credit-ledger settlement in its existing transaction. Admin assignment continues to expire previous active/past_due entitlements atomically.
- Commits: `ad18362260a86f39cbfb499b9c424f8315308259` (webhook lock) and `01a030537206af5cc14e27123812717c7a2f4511` (admin lock).
- This is static source-level hardening only. No tests, typechecks, builds, CI/Actions, provider calls, payments, or manual database operations were run. Railway automatic deployment is pending confirmation.
## Auditoría de cierre de facturación — 2026-12-03

- Revisión estática adicional de apps/api/src/routes/billing.ts, apps/api/src/routes/webhooks.ts, apps/api/src/routes/admin.ts, apps/web/admin.js y apps/web/admin-data.js.
- Renovación: POST /api/billing/subscriptions/:id/renew-intent crea una factura manual; el período solo se extiende tras confirmación verificada. No existe cobro recurrente automático con QvaPay o Trust Wallet. El webhook QvaPay valida que el plan de la factura siga coincidiendo con el plan de la suscripción antes de renovar.
- Cancelación: la ruta de usuario bloquea la cancelación si hay una factura de renovación pendiente no expirada; después marca la suscripción como canceled, restaura Free y registra auditoría. Para Trust Wallet, una intención expirada deja de bloquear la cancelación; para QvaPay, permanece bloqueada hasta conocer el estado autoritativo del proveedor.
- Reembolsos/contracargos: no se encontró una ruta administrativa de reembolso ni un flujo de contracargo completo en las rutas y vistas inspeccionadas. El ledger admite tipos contables como refund, pero eso no demuestra que exista una operación de devolución de dinero, revocación de créditos y auditoría enlazada a la factura. La vista de Pagos tampoco expone una acción de reembolso.
- Política acordada para el siguiente cambio: devolución externa ejecutada fuera de la plataforma y registrada después por un administrador autorizado, con referencia verificable del reembolso, motivo obligatorio e historial auditable. La plataforma no debe llamar por sí misma al proveedor ni iniciar transferencias durante esta fase.
- Antes de implementar el registro de reembolso hay que cerrar la regla de créditos ya consumidos: no se debe permitir una devolución completa si la plataforma no puede reconciliar de forma segura los créditos concedidos, los ya consumidos y el saldo restante. No se debe crear saldo negativo ni borrar movimientos históricos.
- Esta auditoría no se considera cierre de facturación: el flujo de reembolso/contracargo sigue pendiente de implementación. No se ejecutaron pruebas, builds, typechecks, CI/Actions ni operaciones de proveedor.

## Registro administrativo de reembolsos de créditos — 2026-12-03

- Implementado `POST /api/admin/invoices/:id/refund`, protegido por `billing:manage`, para registrar un reembolso completo ya ejecutado fuera de la plataforma. No inicia transferencias ni realiza llamadas a QvaPay.
- Alcance deliberadamente limitado: facturas pagadas de compra de créditos, proveedor QvaPay y moneda USD. Las facturas de suscripción y los contracargos quedan fuera de este endpoint y requieren flujos separados.
- Exige referencia externa verificable y motivo obligatorio. La operación bloquea factura y cuenta en una transacción PostgreSQL, valida el otorgamiento original `qvapay:<providerInvoiceId>`, su usuario/tipo/origen/importe/referencia y la cantidad de créditos de los metadatos.
- Revierte el total de créditos otorgados mediante un movimiento negativo `adjust_admin` enlazado a la factura, conserva el ledger original, calcula el saldo resultante y rechaza la operación si el saldo disponible no cubre el débito. No crea saldo negativo ni borra movimientos.
- La clave de idempotencia es única por factura; una repetición con el mismo actor, referencia y motivo devuelve el resultado previo. Un payload diferente se rechaza. La actualización de metadatos de factura, el movimiento de ledger y el evento `invoice.refund_recorded` se confirman o revierten juntos.
- El panel Pagos expone la acción únicamente en facturas pagadas de compra de créditos QvaPay que aún no tengan reembolso registrado. Pide motivo y referencia externa y exige confirmar que la devolución de dinero ya ocurrió fuera de AXYRON ATOMIC.
- Si el saldo disponible no cubre la reversión completa, la devolución externa queda registrada como `pending_credit_review`, con referencia, motivo, actor y auditoría. No se crea todavía el débito. Un administrador puede repetir la misma operación (misma referencia y motivo) cuando el saldo sea suficiente; entonces se aplica el débito idempotente y queda auditada la finalización. No se fuerza una deuda ni se altera el historial.
- No se implementó todavía el registro de contracargos, reembolsos de suscripciones, reembolsos parciales ni un proceso de revisión/aprobación de saldo insuficiente. Por tanto, la facturación aún no puede declararse cerrada.
- Cambios de código: `aec595400405d03c8305f0c29871a19eeaaa85c7`, `0e94003ce77ec4b6fdd0d171f2970a3d0cd0c680`, `38a091ad2347c9238b4064eaa466aeaea3449226`, `705dd57c36163922ec6235e239822535112dc47f`, `91caa2ed84bed2004d8bd99d6b48091042d93dc1` y `b01961b58186f6b5dc9c2747d5087f4255fe6c6b`.
- Railway: API desplegada con éxito en commit `773125ec37a56c675e8b91b414430e02b2fca2a8`; panel web/admin desplegado con éxito en commit `f91b0a9dbb5c3b27051350d2d024d1b9b5facba7`. Los servicios API, web y admin aparecen Online con 1/1 réplicas y sin avisos activos; los commits posteriores solo de documentación fueron omitidos por los patrones de despliegue.
- No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions, llamadas a proveedores, reembolsos reales ni operaciones manuales de base de datos.


## Reembolsos con saldo insuficiente — seguimiento 2026-12-03

- Ampliado el flujo para no perder la trazabilidad cuando el reembolso externo ya ocurrió, pero los créditos gastados/reservados impiden revertir todo el otorgamiento.
- En ese caso la factura conserva un caso `pending_credit_review` con referencia externa, motivo, créditos requeridos/disponibles y auditoría. No se crea débito ni saldo negativo.
- La vista Pagos distingue el caso pendiente y ofrece completar la reversión usando la misma referencia y motivo una vez que el saldo sea suficiente. La finalización crea un único movimiento negativo enlazado a la factura.
- La operación continúa limitada a facturas USD pagadas de compra de créditos QvaPay. No incluye reembolsos de suscripción, reembolsos parciales ni contracargos.
- Commits: `773125ec37a56c675e8b91b414430e02b2fca2a8`, `3c0aab4a217c72f1faf68d2e3c9f5e97b24cd9a1`, `65b1a75a7bf7725ed0382c6064030a1b93ecbc83`, `f91b0a9dbb5c3b27051350d2d024d1b9b5facba7`.
- No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions ni operaciones reales con proveedores.


## Auditoría de reembolsos de suscripciones y contracargos — 2026-12-03

- La reversión de una factura de suscripción no puede reutilizar el flujo de compras de créditos: el otorgamiento inicial se vincula a la suscripción (`ref_type='subscription'`, `ref_id=subscriptionId`), no a la factura. La clave QvaPay sí identifica la factura, pero los créditos anuales posteriores usan claves `annual-sub-grant:<subscriptionId>:<termStart>:<month>` y metadatos de período.
- Trust Wallet confirma suscripciones con un recibo de cadena enlazado a la factura; el otorgamiento inicial también referencia la suscripción, y no se debe inferir su correspondencia solo por `ref_id`. Las asignaciones mensuales anuales tampoco apuntan a una factura individual.
- Por tanto, una devolución de renovación exige reconstruir exactamente el término pagado y separar los créditos iniciales/mensuales de otros términos o renovaciones. Descontar todos los movimientos de la suscripción podría retirar créditos legítimos de pagos anteriores; descontar solo el primer grant dejaría parte de la asignación del término sin revertir.
- La cancelación actual restaura Free y marca la suscripción como canceled, pero no es una operación de reembolso: no identifica la factura de origen ni registra una referencia externa de devolución. No se debe acoplar una devolución a una cancelación simple sin fijar qué período/entitlement se revoca.
- No existe todavía un flujo completo de contracargo con referencia de disputa, estado, evidencia, bloqueo de doble tratamiento frente a reembolso y política de acceso/ledger. Se requiere un caso financiero único por factura que impida que refund y chargeback reviertan dos veces la misma concesión.
- Siguiente trabajo: diseñar la correlación invoice → payment receipt/provider transaction → subscription term → initial/annual grants; luego implementar casos refund/chargeback idempotentes y auditados con decisión explícita de revocación de acceso. Hasta entonces no habilitar acciones de reembolso de suscripción ni contracargo.
- Esta auditoría fue estática. No se ejecutaron pruebas, builds, typechecks, CI/Actions ni llamadas a proveedores.


## Correlación financiera de suscripciones: auditoría de período — 2026-12-03

Se completó el rastreo de los caminos de cobro y de los otorgamientos para evitar una reversión incorrecta:

- **QvaPay:** la factura conserva `provider_invoice_id`; el webhook valida esa identidad y crea el grant inicial con clave `qvapay:<providerInvoiceId>`. El grant apunta a `subscriptionId`, no a `invoiceId`. En renovaciones, el webhook extiende `current_period_end` desde `GREATEST(current_period_end, paidAt)` por `periodDays`.
- **Trust Wallet:** `crypto_payment_receipts.invoice_id` es único y enlaza el recibo verificado con la factura. Los metadatos de la factura incluyen `subscriptionId`, `subscriptionAction`, `planId`, `periodDays` y datos de red; el grant inicial usa una clave basada en la transacción y referencia la suscripción.
- **Créditos anuales:** el worker calcula el término actual como `current_period_end - 365 días`. Los grants mensuales incluyen `annualTermStart`, `periodStart`, `monthIndex` y `termIndex`, pero no guardan el ID de la factura que financió ese término.
- **Riesgo corregido en el diseño:** no se debe retirar por `ref_id=subscriptionId` porque esa referencia agrupa grants iniciales y mensuales de diferentes renovaciones. Tampoco basta con buscar por hash de transacción en Trust Wallet o por UUID QvaPay si no se correlaciona cada grant mensual con el término facturado.
- **Correlación objetivo para pagos nuevos:** al liquidar cada factura de suscripción, persistir en sus metadatos el intervalo exacto financiado (`periodStart`, `periodEnd`) y la suscripción; en cada grant anual mensual, persistir además `sourceInvoiceId` y el mismo identificador de término. Para QvaPay, la factura se resuelve por UUID de proveedor; para Trust Wallet, por `crypto_payment_receipts.invoice_id`. La coincidencia del término debe ser exacta, no aproximada.
- **Datos históricos:** no se debe habilitar el reembolso automático de términos antiguos hasta demostrar que factura, período y grants se pueden asociar inequívocamente. Los casos históricos ambiguos deben quedar en revisión manual, sin debitar créditos ni revocar acceso automáticamente.
- **Política de acceso necesaria en el siguiente bloque:** una devolución solo puede afectar el período que esa factura financió; nunca debe cancelar una renovación posterior ya pagada. Un contracargo abierto no equivale a uno perdido: su apertura se registra sin doble reversión; la pérdida confirmada requiere un único caso financiero por factura y una decisión auditada sobre el período correspondiente.
- **Estado:** auditoría de código completada; implementación de correlación, modelo único refund/chargeback y UI de suscripciones todavía pendiente. No se añadió un botón de reembolso de suscripción porque hoy la relación invoice → término → grants no es suficientemente explícita.
- No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions, migraciones manuales, llamadas a proveedores ni movimientos de dinero.



## Correlación invoice → período de suscripción → créditos anuales — 2026-12-03

- QvaPay (PostgreSQL y SQLite): al liquidar una factura de suscripción se calcula una sola vez el intervalo exacto financiado. Para renovaciones, el inicio es `max(current_period_end, paidAt)`; para altas nuevas, es el instante de liquidación. Se guardan `periodStart` y `periodEnd` ISO-8601 en los metadatos de la factura pagada.
- Trust Wallet: al confirmar el recibo on-chain, la liquidación guarda el mismo intervalo exacto en la factura, junto con la suscripción y la referencia de transacción existente.
- Compra de suscripción con saldo interno: la factura pagada también guarda `periodStart` y `periodEnd`; no queda fuera de la correlación anual.
- Worker anual: antes de conceder cualquier crédito mensual, busca la factura pagada de suscripción que coincida exactamente con `subscriptionId + periodStart + periodEnd`. Solo continúa si encuentra exactamente una factura. Los términos históricos sin metadatos de período quedan omitidos de forma segura; no se infiere una factura por el ID de suscripción.
- Cada grant mensual nuevo incorpora `sourceInvoiceId` y `annualTermEnd` en sus metadatos, manteniendo la clave idempotente previa y el bloqueo/serialización del ledger.
- Esto establece trazabilidad para los nuevos períodos, pero **no implementa aún** reembolsos ni contracargos de suscripción. Todavía faltan el caso financiero único por factura, el débito idempotente del grant inicial y mensual, el tratamiento de saldo insuficiente, la política de acceso para el período afectado, la UI y la revisión manual de términos históricos ambiguos.
- Commits de código: `ea0d5c3fbc3fa1086c39d7daa701726786dfd1c8`, `2a89b55fb260336aefaf282f826fdf6c252e79b6`, `89218ad7d1f1562d08b0371de33dd0331d596e1e`, `5f9b149510a727f5ef8b548e23d442897f49e7f9`.
- No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions, llamadas a proveedores, movimientos de dinero ni migraciones manuales. Los despliegues automáticos de Railway estaban en curso al registrar esta entrada; el estado final se debe confirmar por servicio y commit.


### Despliegue de correlación de períodos — actualización 2026-12-03

- Railway API: commit `5f9b149510a727f5ef8b548e23d442897f49e7f9` terminó en `SUCCESS`; servicio `@axyron/api` Online, 1/1 réplicas.
- `@axyron/web`, `@axyron/admin`, `@axyron/inference-agent` y PostgreSQL permanecen Online con sus despliegues activos en SUCCESS; sin avisos críticos ni warnings activos en la lectura final.
- Los contadores de despliegues fallidos que Railway muestra corresponden a intentos anteriores; no son fallos del despliegue activo.
- Los cambios de documentación se omiten por los patrones de despliegue, como se espera.


### Panel administrativo Cyber Core — catálogo de planes e instalaciones — 2026-12-04

- Corregido el endpoint administrativo de derechos: ahora parte del catálogo completo de planes y usa LEFT JOIN con `core_plan_entitlements`. Los planes sin fila explícita aparecen como deshabilitados con límites conservadores, en vez de desaparecer de la respuesta.
- El endpoint de instalaciones incluye el correo del propietario y mantiene filtros por UUID/estado y paginación.
- El panel permite guardar por plan el permiso Cyber Core, máximo de dispositivos y gracia offline usando el endpoint existente y su auditoría. Free permanece bloqueado; en producción no se permite habilitar planes si la preparación criptográfica de licencias no está confirmada.
- La tabla de instalaciones muestra UUID y correo del usuario, permite filtrar por propietario/estado y paginar.
- No se implementaron en este bloque emisión/renovación/revocación administrativa de licencias ni overrides individuales de usuario; los endpoints existentes de políticas de plan/usuario aún requieren una interfaz dedicada. El runtime/instalador firmado y la distribución de claves siguen siendo bloqueantes para la comercialización.
- No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions ni se verificó despliegue en Railway.


### Panel administrativo Cyber Core — políticas y revocación de instalaciones — 2026-12-04

- Se conectó la interfaz de políticas por plan con los endpoints existentes `GET/PUT /admin/core/plan-policies/:planId` y el catálogo validado `GET /admin/core/catalog`. Permite cargar/guardar reglas JSON de capacidades y límites; el backend valida IDs de catálogo, reglas duplicadas, Free y registra auditoría transaccional.
- Se conectó la gestión de excepciones individuales con `GET/PUT /admin/core/user-policies/:userId`. La interfaz busca por UUID, muestra el correo real de la cuenta, carga overrides y límites actuales y guarda cambios con motivo obligatorio, expiración opcional y auditoría del backend. Estas excepciones no sustituyen ni crean una suscripción y el runtime sigue exigiendo entitlement activo.
- Se añadió revocación administrativa de instalaciones activas. La operación requiere motivo, marca la instalación revocada, revoca sus grants de capacidades y registra tanto auditoría administrativa como evento de capacidad en una sola transacción (PostgreSQL/SQLite).
- La tabla de instalaciones incorpora acción de revocación solo para instalaciones activas; las ya revocadas no ofrecen esa acción.
- No se implementó emisión/renovación manual de licencias firmadas: el backend actual no expone una operación administrativa segura para emitir leases o renovar suscripciones. No se debe simular con cambios de estado de instalación.
- No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions ni se verificó despliegue en Railway.


### Panel administrativo Cyber Core — auditoría y estado de entitlement por instalación — 2026-12-04

- Se añadió `GET /admin/core/audit`, con paginación y filtros por acción/texto, limitado a acciones `core.*`. Devuelve actor, cuenta objetivo, motivo y metadatos; la consulta es de solo lectura y está protegida por el permiso administrativo existente.
- La interfaz muestra historial de cambios de derechos, políticas de plan/usuario y revocaciones de instalaciones, con búsqueda por correo/UUID/acción y paginación.
- El inventario de instalaciones ahora incorpora el plan asociado, estado de la suscripción y fin del período facturado para distinguir instalación registrada de entitlement comercial vigente. Estos datos describen la suscripción; no prueban que un lease firmado siga instalado o vigente localmente.
- La emisión de leases sigue ligada al endpoint autenticado de la propia instalación y a la comprobación de suscripción activa. No se agregó emisión administrativa arbitraria: el administrador no debe fabricar una licencia para un dispositivo sin el flujo de autenticación y propiedad del usuario.
- El diseño actual no conserva un registro persistente de cada token de lease emitido; el panel no afirma mostrar tokens activos ni renovaciones ya firmadas. La gestión individual de leases requiere un diseño de registro/revocación criptográfica y compatibilidad del runtime local.
- No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions ni se verificó despliegue en Railway.


### AXYRON-CYBER-CORE — registro persistente y revocación de leases — 2026-12-04

- Se añadieron migraciones PostgreSQL `0053_core_license_leases.sql` y SQLite `0053_core_license_leases`. El registro almacena JTI único, hash SHA-256 del token (nunca el token), propietario, instalación, suscripción, plan, key ID, emisión, vencimiento y metadatos de revocación.
- `POST /api/core/installations/:id/lease` ahora incluye un JTI firmado y persiste el registro antes de devolver el lease. El endpoint autenticado `GET /api/core/installations/:id/lease/status` devuelve el estado de los últimos leases del propietario sin exponer tokens.
- Revocar una instalación desde el propietario o desde administración también revoca los leases persistidos y los grants de capacidades asociados.
- Se añadieron `GET /api/admin/core/leases` y `POST /api/admin/core/leases/:leaseId/revoke`, protegidos por `billing:manage`, con paginación, filtros y motivo obligatorio auditado. El inventario calcula estado efectivo teniendo en cuenta instalación, suscripción, entitlement y revocaciones de período.
- El panel de administración incorpora inventario y revocación individual de leases. La interfaz deja claro que una revocación del servidor no se aplica instantáneamente a un cliente desconectado.
- Se actualizaron OpenAPI, `API.md` y `docs/CORE_LICENSING.md`.
- No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions ni se verificó despliegue en Railway. La migración aún no se ha confirmado aplicada en producción.


### AXYRON-CYBER-CORE — control de revocación y recuperación administrativa — 2026-12-04

- Se añadió migración PostgreSQL/SQLite `0054_core_installation_revocation_source` para distinguir revocaciones del propietario, del administrador y registros históricos de origen desconocido.
- Se cerró una vía de reactivación: un usuario ya no puede volver a registrar silenciosamente una instalación revocada por administración. Las revocaciones antiguas sin origen conocido también requieren revisión administrativa.
- La revocación del propietario conserva la posibilidad de registrar de nuevo su propio dispositivo.
- Se añadió `POST /api/admin/core/installations/:installationId/restore`, con motivo obligatorio, auditoría, comprobación transaccional de suscripción elegible y límite de dispositivos.
- La restauración no revive leases ni grants revocados. El usuario debe reconectar para obtener un lease nuevo y la administración debe volver a conceder capacidades cuando corresponda.
- El panel permite restaurar instalaciones revocadas; la API rechaza la operación si la suscripción no es elegible o el plan ya alcanzó el límite de dispositivos.
- No se ejecutaron pruebas, builds, typechecks, lint, CI/Actions ni se verificó despliegue en Railway. La migración aún no se ha confirmado aplicada en producción.


### Panel Admin — ajustes de créditos y consistencia del ledger — 2026-12-04

- Se revisó el flujo de ajuste manual de créditos desde el formulario hasta POST /admin/credits/adjust, incluyendo resolución exacta de usuario por correo/UUID, clave de idempotencia, escritura del ledger y auditoría.
- Se reforzó la validación del motivo en la API: ahora elimina espacios exteriores y rechaza motivos que no tengan al menos tres caracteres efectivos.
- En el backend SQLite se valida explícitamente la existencia del usuario dentro de la transacción antes de aceptar o repetir un ajuste, alineando el comportamiento con PostgreSQL.
- Se confirmó por inspección que los débitos usan el tipo adjust_admin con importe negativo y que la lectura del saldo SQLite rechaza y revierte transacciones que dejarían saldo negativo. PostgreSQL calcula el saldo dentro de la transacción y aborta si queda negativo.
- No se ejecutaron pruebas automatizadas, typecheck ni CI/Actions. El despliegue API del commit b4ec877b502a9cfac2a8e5df5ad5c3f2d5420493 estaba en estado BUILDING al registrar esta nota; no se declara desplegado ni verificado en producción.


### Panel Admin — control de estado de usuarios — 2026-12-04

- La API ya admite los estados `active`, `suspended` y `blocked`; el adaptador del frontend solo traducía `Activo` y `Suspendido`, por lo que la acción de bloqueo disponible en backend no podía utilizarse desde el panel.
- Se amplió el adaptador para enviar `blocked` y se añadió la acción explícita **Bloquear** en la tabla de usuarios. Las cuentas suspendidas o bloqueadas pueden reactivarse desde el panel. La API revoca las sesiones activas al suspender o bloquear y mantiene la protección para impedir desactivar al último administrador.
- Se verificó sintácticamente `apps/web/admin.js` y `apps/web/admin-data.js` con el parser JavaScript del runtime; ambos pasaron. Esto no sustituye build, pruebas ni validación funcional autenticada.
- API: commit `365d6126f0bb9783d928fd04f5b85e01b1c84365` en Railway `SUCCESS`. Frontend: commits `34f657f25e79a834bea17c4e368268c725a5e555` (Admin `SUCCESS`) y `7aa21ebbaaa1d4d74ffafff3312fd2ac0b77f25f` (Web/Admin en `BUILDING` en la última consulta).
- No se ejecutaron pruebas automatizadas ni GitHub Actions. No se modificaron cuentas, suscripciones ni saldos reales.


### Facturación — conciliación de cancelaciones y comprobantes cripto — 2026-12-04

- Se detectó una diferencia entre PostgreSQL y SQLite en la cancelación de renovaciones: PostgreSQL bloquea la cancelación si existe un comprobante Trust Wallet pendiente de confirmación, incluso cuando la intención de pago ya expiró; las rutas SQLite de administración y autoservicio solo miraban la expiración.
- Se corrigieron ambas rutas SQLite para consultar `crypto_payment_receipts` y mantener bloqueada la cancelación mientras exista un recibo `pending`. Así se evita cancelar la suscripción mientras una transacción enviada aún está siendo confirmada.
- Cambios en `apps/api/src/routes/admin.ts` (commit `bfb0897b948d10ae36d20c9d03b3c7a51ffdaf6e`) y `apps/api/src/routes/billing.ts` (commit `1f8c5b4ef1e27095ae52979d25bbe6d1782afedd`).
- Railway API: ambos deployments figuraban `BUILDING` al registrar esta nota. No se declara desplegado hasta que el commit más reciente alcance `SUCCESS`.
- No se ejecutaron pruebas automatizadas ni Actions; falta validar ambos motores de base de datos con pruebas de integración antes de cerrar este bloque.

### Conciliación de reembolsos y contracargos — auditoría del estado actual — 2026-12-04

Esta entrada actualiza las notas anteriores que describían el flujo de contracargos como pendiente. La inspección del código actual de `main` encontró que ya existe una implementación operativa en las rutas administrativas y sus adaptadores de frontend:

- `POST /admin/invoices/:id/refund`: exige ticket aprobado y referencia externa; admite compras de créditos QvaPay y suscripciones con correlación exacta de período. Para suscripciones verifica el grant inicial, los grants mensuales anuales vinculados a `sourceInvoiceId`, el recibo Trust Wallet cuando aplica y la factura única del período.
- `POST /admin/invoices/:id/chargeback`: registra apertura, evidencia y resolución ganada/perdida. Abrir o ganar no revierte créditos. La pérdida confirmada calcula la reversión vinculada a la factura; para suscripciones revoca solo el período facturado.
- `invoice_financial_cases` mantiene un único caso por factura y bloquea el tratamiento cruzado refund/chargeback. `invoice_financial_case_events` y `audit_log` conservan el historial.
- Los débitos usan claves idempotentes y no permiten saldo negativo. Si el saldo no alcanza, el caso pasa a `pending_credit_review`; la revocación del período ya se registra y la interfaz permite reintentar la reversión cuando el saldo sea suficiente.
- La revocación por período se consulta en rutas de autorización de Core/chat y en el worker de créditos anuales. Los períodos posteriores no se revocan por compartir la misma suscripción.
- La interfaz Admin conecta las acciones de reembolso desde tickets aprobados y las acciones de apertura/resolución de contracargos desde Pagos. La devolución monetaria se ejecuta fuera de AXYRON ATOMIC; el panel solo registra su referencia y realiza la conciliación de créditos.

**Límites y verificaciones pendientes:**
- Reembolso de créditos: solo facturas QvaPay. Contracargo de créditos: solo QvaPay. Contracargo de suscripción: QvaPay y Trust Wallet. Los reembolsos de suscripción contemplan QvaPay, Trust Wallet y wallet interno según su grant verificable.
- Las facturas históricas sin metadatos de período/grants inequívocos fallan de forma cerrada y requieren revisión; no se infiere la correlación.
- La inspección fue estática. No se ejecutaron pruebas automatizadas, build, typecheck, ni escenarios concurrentes. Tampoco se ejecutó una devolución o contracargo real.
- El despliegue API del commit `1f8c5b4ef1e27095ae52979d25bbe6d1782afedd` figura `SUCCESS` en Railway. Web y Admin tienen como último despliegue satisfactorio observado el commit `7aa21ebbaaa1d4d74ffafff3312fd2ac0b77f25f`; los commits posteriores de API/documentación aparecen `SKIPPED` en esos servicios por sus rutas de despliegue.
- No se ha comprobado desde esta auditoría que las migraciones financieras estén aplicadas en la base de datos de producción. No se debe declarar la conciliación end-to-end cerrada hasta verificar migraciones, build y pruebas controladas en staging.

Esta entrada prevalece sobre las notas anteriores que indicaban que la implementación del ciclo de contracargos y su interfaz aún no existía; aquellas notas describían un estado previo del repositorio.

### Revisión de migraciones financieras y paridad de esquema — 2026-12-04

- Verificados en el repositorio los SQL PostgreSQL `0049_subscription_period_revocations.sql`, `0050_invoice_financial_cases.sql` y `0051_invoice_financial_case_events.sql`.
- Verificada la secuencia SQLite correspondiente en `packages/db/src/migrator.ts`: `0050_subscription_period_revocations`, `0051_invoice_financial_cases` y `0052_invoice_financial_case_events`. SQLite incluye además su migración propia `0049_support_refund_requests`; por eso los identificadores posteriores difieren en una unidad respecto a los archivos SQL PostgreSQL.
- La tabla de casos tiene `invoice_id` como clave primaria en ambos motores, impidiendo más de un caso financiero por factura. La tabla de revocaciones también usa `invoice_id` como clave primaria y restringe el borrado de la factura/suscripción/usuario. Los eventos tienen FK restrictiva al caso.
- PostgreSQL usa `TIMESTAMPTZ`, `JSONB` y `ADD COLUMN IF NOT EXISTS`; SQLite usa epoch en milisegundos, texto JSON y migraciones transaccionales marcadas en `schema_migrations`. Las restricciones funcionales de estado, referencia, motivo y período están representadas en ambos motores.
- La migración PostgreSQL `0050` hace backfill de reembolsos históricos con metadatos válidos y usa `ON CONFLICT (invoice_id) DO NOTHING`. La migración SQLite `0051` hace el backfill equivalente con `ON CONFLICT(invoice_id) DO NOTHING`.
- **No verificado:** no se consultó el catálogo de migraciones de la base de datos PostgreSQL de producción ni el estado de `schema_migrations` de una instalación SQLite activa. La existencia de los archivos en Git no demuestra que hayan sido aplicados a cada base.
- No se ejecutaron consultas mutantes, migraciones, pruebas, builds ni typecheck. No se alteraron datos.

Estado de esta unidad: **inspección estática de los esquemas aprobada; estado de aplicación en producción bloqueado por falta de acceso de solo lectura al catálogo de migraciones**.


### Autenticación de servicio de AXYRON-CORE — 2026-12-04

- Se añadió la migración PostgreSQL 0055 y su equivalente SQLite en packages/db/src/migrator.ts. Añade tipo de sesión y vínculo de instalación, además de core_service_refresh_tokens con hash único, familia, expiración, consumo, revocación y reemplazo.
- El intercambio PKCE ahora emite access token de servicio de 15 minutos y refresh token de 30 días. El refresh endpoint rota los tokens dentro de transacción, liga la familia a una instalación activa, exige suscripción Core activa y detecta reutilización; la reutilización revoca la familia y sus sesiones.
- El middleware limita sesiones core_service a rutas de Core, catálogo de modelos y operaciones de inferencia necesarias; no son sesiones web generales ni pueden acceder a rutas administrativas. Se añadieron límites de frecuencia al grupo OAuth de Core.
- El centro de seguridad revoca también las familias de refresh al revocar una sesión o cerrar todas las sesiones. Las cuentas bloqueadas pierden sus familias de refresh.
- Commits de implementación y correcciones: 2345ca54e3ab798d5cfee548356db99640872f30, 126bbbb07337dc75e1cc68aade6256117ab89133, 656403b3c4c7d8b2c8ff93c2c90d5a0eef053c6f, 23f5c28fcdab7df0c1749182ac23231b9af57e50, 8987bf336040d93079825fc956c1a1412b1600ee, d9ded231fc86e25fe2aa10da810cb1e672aca6ba, e654eea9f42b8561e7ee5f2cdcd20b09165eef3e y e364accda673ff91b9ccbde96b6df9fbb61dc5e9.
- No se aplicó la migración a una base de datos real ni se desplegó el servicio. No se ejecutaron tests, typecheck, build ni Actions. La inspección estática no demuestra que las migraciones o el flujo HTTP estén funcionando en producción.
- Progreso sin cambios; esta integración sigue ABIERTA hasta validar PostgreSQL/SQLite y el ciclo de autenticación real de Core.


### Carrera 2 — revocación de credenciales al perder la suscripción Core (2026-12-04)

- Si el endpoint de refresh detecta que ya no existe una suscripción activa con entitlement de Cyber-Core, ahora revoca la familia completa de refresh tokens y todas las sesiones de servicio de esa familia, tanto en PostgreSQL como en SQLite.
- Commit adicional: d5c7223e4ba7725bd9cf4f307235397e8d0a4485.
- La ruta responde 403 para entitlement inactivo; Core elimina la credencial local rechazada y requiere un nuevo inicio de sesión cuando vuelva a existir acceso elegible.
- No se ejecutaron pruebas de integración, migraciones reales, build, typecheck ni Actions.
- Progreso sin cambios; la integración sigue ABIERTA hasta validar ambos motores de base de datos y el ciclo de renovación real.


### Carrera 2 — recuperación idempotente de refresh OAuth para AXYRON-CYBER-CORE (2026-12-04)

- `POST /api/core/oauth/refresh` acepta ahora un `requestId` UUID opcional; opcional para no romper clientes Core antiguos.
- Para clientes nuevos, Platform conserva en la fila del refresh anterior el identificador de petición y el refresh token siguiente cifrado con AES-256-GCM derivado de `SESSION_SECRET`. La respuesta repetida solo se recupera durante cinco minutos, con la misma instalación y el mismo identificador, y si la cuenta, el entitlement, la instalación y el refresh hijo siguen activos/no consumidos.
- La recuperación emite un access token y una sesión nuevos y vuelve a vincular el refresh hijo a esa sesión. Si la petición no coincide, la ventana vence o el token hijo ya fue consumido/revocado, se conserva la detección de reutilización y la revocación de la familia.
- Migraciones: SQLite `0056_core_refresh_replay_recovery`; PostgreSQL `packages/db/migrations/sql/0056_core_refresh_replay_recovery.sql`. El cargador PostgreSQL descubre los SQL numerados automáticamente.
- `SESSION_SECRET` debe tener al menos 32 caracteres y mantenerse idéntico entre réplicas/reinicios mientras existan registros de recuperación. Si no está disponible o el ciphertext no puede descifrarse, Platform falla cerrado.
- Commits principales: `3cfe4653`, `19a9074f`, `dcd92c54`, `246b82e6`, `805c3826`, `fa0bc284`, `c494c313`, `3229437b`, `223d6597`, `6a381cb1`.
- No se aplicaron migraciones en producción ni se desplegó Railway. No se ejecutaron tests, build, typecheck ni Actions. Verificación estática únicamente.
- Pendiente: pruebas de integración reales en PostgreSQL/SQLite, casos de pérdida de respuesta y concurrencia entre réplicas. Progreso sin cambios; integración sigue ABIERTA.


### AXYRON AI Model Engine — base segura de credenciales y cuotas (2026-12-05)

- Se añadió la migración PostgreSQL `0057_model_engine_storage` y su equivalente SQLite. Crea almacenamiento de credenciales cifradas por usuario, buckets de cuota global/usuario, reservas idempotentes y la relación de cada reserva con sus buckets.
- Las tablas imponen estados válidos, límites no negativos, ventanas temporales válidas, unicidad de idempotencia por usuario y restricciones para que los contadores usados + reservados no superen los máximos.
- Se añadió cifrado AES-256-GCM para secretos BYOK. El AAD vincula el ciphertext al usuario, credencial, proveedor y versión de clave; cambiar cualquiera de esos datos impide descifrarlo. La clave maestra debe ser una variable independiente `MODEL_ENGINE_CREDENTIALS_KEY` en Base64 con exactamente 32 bytes. No hay fallback a `SESSION_SECRET`.
- Se añadieron pruebas unitarias para round-trip, aislamiento por identidad, manipulación de ciphertext y validación de clave/contexto.
- **Aún no conectado a endpoints ni al chat:** estas tablas y primitivas no activan BYOK ni cuotas por sí solas. No se ha activado OpenRouter, no se ha escrito ninguna clave de proveedor y el motor sigue pendiente de integrar operaciones transaccionales de reserva/settlement, APIs de credenciales y ejecución real.
- La migración es aditiva. No se han aplicado migraciones en producción ni se ha alterado configuración de Railway.
- Esta unidad solo se considerará completada tras CI, pruebas PostgreSQL/SQLite e integración HTTP/ejecución real. El progreso global permanece sin cambios.


## AXYRON AI MODEL ENGINE — Motor transaccional de cuotas — 2026-12-05

- Se añadió `apps/api/src/lib/model-engine-quotas.ts` con reservas de cuota por usuario y global, liquidación con uso real, liberación y estado `outcome_unknown`.
- PostgreSQL utiliza una transacción ACID y bloqueos de filas ordenados para serializar las reservas de los dos buckets. SQLite utiliza transacciones `IMMEDIATE`.
- Las claves de idempotencia se vinculan al usuario y a la petición; una reutilización con parámetros distintos se rechaza. Se corrigió también la carrera de inserción concurrente en PostgreSQL.
- Los buckets guardan una instantánea de límites por proveedor y ventana UTC; los cambios de política se aplican al siguiente bucket. Los resultados inciertos conservan la reserva para evitar liberar cuota que quizá ya se consumió.
- Se añadió una prueba SQLite de ciclo de reserva, replay idempotente, exceso de cuota, liquidación, liberación y resultado incierto. **La prueba todavía no se ha ejecutado**.
- Railway API deployment `44fdf138-1057-47d1-a9b5-c38108fe182d`: SUCCESS. El build ejecutó `tsc -p apps/api/tsconfig.json --noEmit` mediante el script del workspace y el healthcheck `/api/system/live` respondió 200.
- No se ha ejecutado todavía el conjunto de tests ni una prueba de concurrencia PostgreSQL sobre este nuevo módulo. La ejecución en Railway no demuestra que el módulo esté invocado por el chat.
- **Limitación importante:** el motor de cuotas es una capa de servicio todavía no conectada al flujo de inferencia gratuito. No se habilitó OpenRouter, no se validó una clave de proveedor y no se activó BYOK. El ledger de NanoGPT sigue sin cambios.
- No se aumenta el progreso global de la carrera: falta integración del motor, ejecución real de tests, proveedor verificado, endpoints BYOK y conexión frontend.


## AXYRON COMPUTE — Carrera 1: arquitectura y límites de integración — 2026-12-05

- Se documentó la arquitectura objetivo de AXYRON COMPUTE como subsistema integrado en AXYRON ATOMIC, sin crear un servicio o repositorio independiente.
- La auditoría previa identificó que GPU Bridge aporta identidad de worker, sesiones, heartbeats, autorización y transporte de jobs, pero su persistencia actual está acoplada a proveedores `gpu.ai`/NanoGPT. No se declara que sea todavía un scheduler comunitario.
- Se establece una cola de Compute separada de `gpu_jobs`, con aislamiento entre trabajos comunitarios, trabajos de nodos propios y la cola comercial existente.
- Se define un Compute Credit Ledger separado del ledger comercial NanoGPT. No se modifica ni reutiliza el ledger comercial.
- Se documentan los riesgos de privacidad de prompts en nodos comunitarios, la validación de resultados, la política de licencias de modelos y los controles del Node Agent.
- Se especifican contratos y entidades objetivo como diseño, no como migraciones, endpoints o funciones ya implementadas.
- No se modificó código de aplicación, esquemas, migraciones, frontend, configuración de Railway ni AXYRON-Cyber-Core. No se ejecutaron pruebas, builds, typechecks, CI/Actions ni despliegues.
- **Estado:** documentación arquitectónica inicial publicada. Las ocho carreras de implementación siguen pendientes; progreso funcional sin incremento.

## AXYRON COMPUTE — Carrera 5: cuotas Free diarias y mensuales — 2026-12-07

- Se añadió la migración dual `0063_compute_free_quota` con buckets por usuario y ventana UTC, reservas por job y relación reserva–bucket.
- La cuota se reserva en la misma transacción que crea el job y se libera en fallo terminal, cancelación o expiración; solo se liquida en `succeeded`.
- Los límites no tienen valores por defecto: se leen de `AXYRON_COMPUTE_FREE_DAILY_JOBS` y `AXYRON_COMPUTE_FREE_MONTHLY_JOBS` y fallan cerrados si faltan o son inválidos.
- Se añadieron `POST /api/compute/jobs`, `GET /api/compute/jobs/quota` y `GET /api/compute/jobs/:id` detrás de flags, sin duplicar auth ni suscripciones.
- Los planes no Free se rechazan explícitamente hasta definir la política comercial y Compute Credits.
- Verificación: typecheck de `@axyron/db`, `@axyron/api` y `@axyron/web`; build web; suite API 213 pasan, 0 fallan, 2 omitidas; migración validada en PostgreSQL real con `ROLLBACK`.
- Commit `ad6cc7db` desplegado en Railway con API, web y admin en `SUCCESS`. Las flags `AXYRON_COMPUTE_USER_JOBS_ENABLED` y `AXYRON_COMPUTE_FREE_QUOTA_ENABLED` permanecen en `false`; el resumen admin confirma las tablas y el enqueue de usuario responde `503`.
- **Limitación:** no hay frontend de usuario, Compute Credits, cancelación de usuario ni ejecución real. La activación comercial sigue pendiente.

## AXYRON COMPUTE — Carrera 6: Compute Credits (corte parcial) — 2026-12-07

- Se añadió la migración dual `0064_compute_credits` (PostgreSQL + espejo SQLite) con `compute_credit_accounts`, `compute_credit_rewards` y `compute_credit_ledger`. El ledger es independiente del comercial `credit_ledger`.
- Las recompensas solo se crean para jobs `succeeded`; el destinatario es el `owner_user_id` del nodo asignado, resuelto en servidor, no lo elige el caller.
- Estados `pending`, `credited`, `rejected`, `reversed` con motivo obligatorio y auditoría administrativa existente.
- Idempotencia: una recompensa por job (`job_id` único), `idempotency_key` único y asientos de ledger con claves `reward:<id>:credit` y `reward:<id>:reversal`; los reintentos no duplican saldo.
- Límite máximo de recompensa 1.000.000 unidades internas; la reversión no permite saldo negativo.
- Endpoints admin `POST/GET /api/admin/compute/rewards`, `GET /api/admin/compute/rewards/:id`, `POST /api/admin/compute/rewards/:id/credit`, `.../reject`, `.../reverse`; endpoint usuario `GET /api/compute/credits` limitado a la propia cuenta.
- Flag `AXYRON_COMPUTE_CREDITS_ENABLED=false` por defecto; el resumen admin incluye `credits` con `enabled`, límite, cuentas, recompensas y ledger.
- Sin recompensa automática por uptime ni por job sin revisión admin; sin gasto de créditos ni conversión a dinero; no se modifica el ledger comercial.
- Verificación: typecheck de `@axyron/db`, `@axyron/api` y `@axyron/web` 3/3 OK; prueba `apps/api/src/compute-node-runtime.test.ts` 7/7 pass; suite completa de API 216 tests, 214 pass, 0 fail, 2 skipped.
- Migración `0064` validada en PostgreSQL real con `ROLLBACK`: 3 tablas, 13 índices, constraints y rollback total; proxy TCP y script temporal eliminados.
- Revisión de seguridad aplicada: vista de usuario sin IDs internos, mutaciones con `admin:write`, idempotencia vacía normalizada, fallback de carrera PostgreSQL, 413 para payload grande, 404/503 distinguidos y orden estable.
- Commit `e578e5ef` desplegado en Railway (API, web y admin `SUCCESS`) con CI `48057550734` en verde. Producción responde `credits.enabled=false`; rewards, créditos de usuario y creación de recompensa devuelven `503 compute_credits_disabled`.
- **Pendiente:** activación comercial y política de gasto de créditos.
