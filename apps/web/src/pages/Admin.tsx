import { useEffect, useState } from "react";
import { api } from "../lib/api";

export function Admin() {
  const [data, setData] = useState<any>(null);
  const [bridge, setBridge] = useState<any>(null);
  const [planName, setPlanName] = useState("Starter");
  const [price, setPrice] = useState(0);
  const [inc, setInc] = useState(100);
  const [workerLabel, setWorkerLabel] = useState("colab-worker");
  const [workerProvider, setWorkerProvider] = useState("colab");
  const [expName, setExpName] = useState("axyron-native-exp");
  const [corpusId, setCorpusId] = useState("corpus-dev");
  const [expId, setExpId] = useState("");

  async function load() {
    setData(await api("/api/admin/summary", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })));
    setBridge(await api("/api/admin/gpu-bridge/summary", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })));
  }
  useEffect(() => { load(); }, []);
  async function createPlan() { await api("/api/admin/plans", { method: "POST", auth: true, body: JSON.stringify({ name: planName, priceCents: price, currency: "USD", includedCredits: inc, active: true }) }); load(); }
  async function createWorker() { await api("/api/admin/gpu-bridge/workers", { method: "POST", auth: true, body: JSON.stringify({ provider: workerProvider, label: workerLabel, capabilities: ["training", "checkpoint"] }) }); load(); }
  async function createExperiment() {
    const modelConfig = { architecture: "transformer-decoder", init: "random", parameterCountTarget: "small-dev", tokenizer: { strategy: "train_new" }, corpus: { id: corpusId }, training: { objective: "causal_lm", maxSteps: 10, checkpointEverySteps: 5, precision: "bf16-or-fp16-validated-on-real-gpu" } };
    const r = await api("/api/admin/gpu-bridge/experiments", { method: "POST", auth: true, body: JSON.stringify({ name: expName, modelConfig, notes: "local/dev scaffold; no real training" }) });
    if (r?.id) setExpId(r.id); load();
  }
  async function queueJob() { if (!expId) return; await api("/api/admin/gpu-bridge/jobs", { method: "POST", auth: true, body: JSON.stringify({ experimentId: expId }) }); load(); }

  return (
    <section className="panel">
      <h2>Panel administrativo</h2>
      <p className="muted">Acceso restringido backend (rol admin). Gestiona usuarios/planes/suscripciones/créditos/facturas/jobs/costes/auditoría.</p>
      <div className="form"><h3>Crear plan</h3><label>Nombre<input value={planName} onChange={e => setPlanName(e.target.value)} /></label><label>Precio centavos<input type="number" value={price} onChange={e => setPrice(Number(e.target.value))} /></label><label>Créditos incluidos<input type="number" value={inc} onChange={e => setInc(Number(e.target.value))} /></label><button onClick={createPlan}>Crear</button></div>
      <div className="form"><h3>AXYRON ATOMIC GPU BRIDGE (entrenamiento, separado de inferencia comercial)</h3>
        <p className="muted">Base local/mock. <strong>Sin conexión real a Google Colab validada</strong>, sin entrenamientos reales, sin despliegues, sin puertos admin abiertos. Workers efímeros intercambiables; init nativo solo <code>random</code>; sin pesos Qwen/DeepSeek/ATOMIC 1.1.</p>
        <label>Worker label<input value={workerLabel} onChange={e => setWorkerLabel(e.target.value)} /></label>
        <label>Proveedor<select value={workerProvider} onChange={e => setWorkerProvider(e.target.value)}><option value="colab">colab</option><option value="kaggle">kaggle</option><option value="runpod_training">runpod_training</option><option value="local">local</option><option value="other">other</option></select></label>
        <button onClick={createWorker}>Registrar worker (pendiente)</button>
        <label>Experimento<input value={expName} onChange={e => setExpName(e.target.value)} /></label>
        <label>Corpus ID<input value={corpusId} onChange={e => setCorpusId(e.target.value)} /></label>
        <button onClick={createExperiment}>Crear experimento (random init)</button>
        <label>Experiment ID<input value={expId} onChange={e => setExpId(e.target.value)} placeholder="id de experimento" /></label>
        <button onClick={queueJob} disabled={!expId}>Encolar job (mock/local)</button>
        <pre>{JSON.stringify(bridge, null, 2)}</pre>
      </div>
      <h3>Resumen plataforma</h3><pre>{JSON.stringify(data, null, 2)}</pre>
    </section>
  );
}
