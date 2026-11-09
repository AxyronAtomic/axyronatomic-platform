import type { AeeEngineDescriptor } from "../types.ts";
export const AEE_ENGINES: AeeEngineDescriptor[] = [
  { id: "atomic_core", name: "Atomic Core", status: "base_local", notes: "Coordina motores, estado y gates. Sin ejecución real de infra/modelo." },
  { id: "memory", name: "Memory Engine", status: "base_local", notes: "Memoria/versionado local auditable (SQLite dev). Sin vector DB externa/servicio real." },
  { id: "learning", name: "Learning Engine", status: "planned", notes: "Aprendizaje gobernado planificado; sin autoaprendizaje real." },
  { id: "research", name: "Research Engine", status: "planned", notes: "Investigación/ingesta controlada planificada; sin crawling/publicación." },
  { id: "optimization", name: "Optimization Engine", status: "planned", notes: "Propuestas optimización planificadas; sin mutación automática." },
  { id: "training", name: "Training Engine", status: "base_local", integratesGpuBridge: true, notes: "Boundary read-only con GPU Bridge; inspección/coordinación local. Sin entrenamiento real." },
  { id: "experiment", name: "Experiment Engine", status: "base_local", integratesGpuBridge: true, notes: "Boundary read-only con experimentos/jobs GPU Bridge. Sin ejecución/duplicación de control." },
  { id: "evaluation", name: "Evaluation Engine", status: "planned", notes: "Evaluación/métricas/gates planificada; sin benchmarks inventados." },
  { id: "evolution", name: "Evolution Engine", status: "planned", notes: "Promoción/versionado gobernado planificado; no autónoma en prod." },
  { id: "recovery", name: "Recovery Engine", status: "base_local", integratesGpuBridge: true, notes: "Boundary read-only con recovery/checkpoints GPU Bridge. Sin acciones infra reales." },
];
