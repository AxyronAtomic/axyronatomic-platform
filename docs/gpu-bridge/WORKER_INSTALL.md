# GPU Bridge Worker Install

> **Estado:** GPU.ai es el único proveedor autorizado para el primer entrenamiento del modelo nativo. Este documento no habilita la provisión ni el gasto por sí mismo.

1. Un administrador crea el worker en la API/admin y registra una sesión solo cuando exista autorización explícita.
2. El token de worker se entrega una sola vez y debe almacenarse fuera del repositorio.
3. Ejecutar el worker para el entrenamiento nativo únicamente en un entorno GPU.ai verificado y autorizado, con HTTPS saliente, sin puertos admin expuestos y sin ejecución arbitraria.
4. Preservar los adaptadores genéricos que puedan ser utilizados por otros servicios de la plataforma; no deben habilitar rutas alternativas para el entrenamiento nativo.
5. Reportar heartbeat, estado y checkpoints solo para jobs autorizados.
6. No iniciar entrenamiento real ni generar gasto sin las autorizaciones operativas correspondientes.
