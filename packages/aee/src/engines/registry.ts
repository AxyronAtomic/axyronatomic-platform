import type { AeeEngineDescriptor } from "../types.ts";
export const AEE_ENGINES: AeeEngineDescriptor[] = [
  { id: "atomic_core", name: "Atomic Core", status: "base_local", notes: "Coordina motores, estado y gates. Sin ejecución real de infra/modelo." },
  { id: "memory", name: "Memory Engine", status: "base_local", notes: "Memoria/versionado local auditable (SQLite dev). Sin vector DB externa/servicio real." },
  { id: "learning", name: "Learning Engine", status: "base_local", notes: "Integración base con memoria/evaluaciones locales; sin autoaprendizaje real ni mutación de modelo." },
  { id: "research", name: "Research Engine", status: "base_local", notes: "Registro gobernado local de research; sin crawling/publicación/validación externa automática." },
  { id: "optimization", name: "Optimization Engine", status: "base_local", notes: "Propuestas locales con riesgo; sin aplicar cambios automáticamente a producción/código crítico." },
  { id: "training", name: "Training Engine", status: "base_local", integratesGpuBridge: true, notes: "Propuestas/coordinación boundary con GPU Bridge; sin ejecución de entrenamiento real." },
  { id: "experiment", name: "Experiment Engine", status: "base_local", integratesGpuBridge: true, notes: "Referencias/propuestas sobre experimentos/jobs GPU Bridge existentes; sin duplicación ni ejecución." },
  { id: "evaluation", name: "Evaluation Engine", status: "base_local", notes: "Registros/evidencia local; verdicts locales. Sin benchmarks reales inventados." },
  { id: "evolution", name: "Evolution Engine", status: "base_local", notes: "Versionado/lineage/promotion requests locales; promoción producción bloqueada por gates inmutables." },
  { id: "recovery", name: "Recovery Engine", status: "base_local", integratesGpuBridge: true, notes: "Diagnóstico/planes locales y lineage read-only; sin acciones infra reales." },
];
