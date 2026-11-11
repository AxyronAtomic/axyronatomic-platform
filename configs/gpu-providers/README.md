# Plantillas de configuración por proveedor GPU (preparación)

Estas plantillas son **ejemplos sin credenciales** para desacoplar la configuración del entrenamiento del proveedor elegido. No implican integración validada ni recursos contratados.

## Uso
1. Copiar la plantilla adecuada a un archivo local fuera de git o a un `.env`/config ignorado (no commitear secretos).
2. Completar valores reales al contratar: región, tipo de instancia, rutas de almacenamiento persistente, imagen CUDA/PyTorch, límites de coste/tiempo.
3. Mantener secretos en gestor del proveedor/entorno seguro.
4. Ejecutar siempre `hardware_cli`, `preflight_cli` y smoke test antes de entrenamientos largos.

## Archivos
- `common.env.example`: variables comunes de experimento.
- `runpod.yaml.example`, `lambda.yaml.example`, `vastai.yaml.example`, `aws.yaml.example`, `gcp.yaml.example`, `onprem.yaml.example`: perfiles orientativos.

## Nota
El motor nativo se invoca mediante `training/native/atomic_native/*` (`torch_cli`, `dataset_cli`, `preflight_cli`, `eval_cli`, `infer_cli`). Ajustar `PYTHONPATH`, imagen y montaje de volúmenes según plataforma.
