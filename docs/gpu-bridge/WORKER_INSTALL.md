# GPU Bridge Worker Install

> **Estado:** GPU.ai es el único proveedor autorizado para el primer entrenamiento del modelo nativo. Este documento describe el worker compartido de plataforma; no inicia entrenamiento ni autoriza provisión.

1. Un administrador crea el worker en la API/admin y registra una sesión solo cuando exista autorización explícita.
2. El token de worker se entrega una sola vez y debe almacenarse fuera del repositorio.
3. Ejecutar el worker únicamente en un entorno GPU.ai verificado y autorizado, con HTTPS saliente, sin puertos admin expuestos y sin ejecución arbitraria.
4. Reportar heartbeat, estado y checkpoints solo para jobs autorizados.
5. No iniciar entrenamiento real, no provisionar GPU y no gastar créditos sin aprobación explícita del propietario.
