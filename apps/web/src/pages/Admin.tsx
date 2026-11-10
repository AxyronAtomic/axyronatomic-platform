import { useEffect, useState } from "react";
import { api } from "../lib/api";

function badge(readiness?: string) {
  const map: Record<string, string> = { simulated: "SIMULADO", prepared: "PREPARADO", connected: "CONECTADO", validated_real_session: "VALIDADO SESIÓN REAL" };
  return map[readiness || ""] || "SIMULADO";
}

export function Admin() {
  const [data, setData] = useState<any>(null);
  const [bridge, setBridge] = useState<any>(null);
  const [aeeData, setAeeData] = useState<any>(null);
  const [aeeMemory, setAeeMemory] = useState<any>(null);
  const [aeeBoundary, setAeeBoundary] = useState<any>(null);
  const [aeeEngine, setAeeEngine] = useState("atomic_core");
  const [aeeAction, setAeeAction] = useState("status_snapshot");
  const [aeeResult, setAeeResult] = useState<any>(null);
  const [memKey, setMemKey] = useState("core-note");
  const [phaseData, setPhaseData] = useState<any>({});
  const [phaseMsg, setPhaseMsg] = useState("");
  const [planName, setPlanName] = useState("Starter");
  const [price, setPrice] = useState(0);
  const [inc, setInc] = useState(100);
  const [workerLabel, setWorkerLabel] = useState("colab-worker");
  const [workerProvider, setWorkerProvider] = useState("colab");
  const [expName, setExpName] = useState("axyron-native-exp");
  const [corpusId, setCorpusId] = useState("corpus-dev");
  const [expId, setExpId] = useState("");
  const [jobId, setJobId] = useState("");
  const [workerId, setWorkerId] = useState("");
  const [lastToken, setLastToken] = useState("");
  const [reconcileResult, setReconcileResult] = useState<any>(null);
  const [reconcilePage, setReconcilePage] = useState(1);

  async function load() {
    setData(await api("/api/admin/summary", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })));
    setBridge(await api("/api/admin/gpu-bridge/summary", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })));
    setAeeData(await api("/api/admin/aee/summary", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })));
    setAeeMemory(await api("/api/admin/aee/memory?limit=8", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })));
    setAeeBoundary(await api("/api/admin/aee/gpu-bridge/boundary", { auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })));
    const keys=[['evaluations','/api/admin/aee/evaluations'],['research','/api/admin/aee/research'],['optimizations','/api/admin/aee/optimizations'],['training','/api/admin/aee/training-proposals'],['versions','/api/admin/aee/evolution/versions'],['promotions','/api/admin/aee/evolution/promotions'],['recovery','/api/admin/aee/recovery']];
    const pd:any={}; for (const [k,u] of keys) pd[k]=await api(u,{auth:true}).catch((e:unknown)=>({ok:false,error:String(e)})); setPhaseData(pd);
  }
  useEffect(() => { load(); }, []);
  async function putAeeMemory() {
    await api("/api/admin/aee/memory", { method: "POST", auth: true, body: JSON.stringify({ namespace: "admin", kind: "note", key: memKey, content: { text: "AEE local note", ts: new Date().toISOString() }, source: "admin_ui" }) }).catch(() => null);
    load();
  }
  async function phasePost(url:string, body:any){ const r=await api(url,{method:"POST",auth:true,body:JSON.stringify(body)}).catch((e:unknown)=>({ok:false,error:String(e)})); setPhaseMsg(JSON.stringify(r)); load(); }
  async function runAeeAction() {
    const r = await api("/api/admin/aee/core/actions", { method: "POST", auth: true, body: JSON.stringify({ engine: aeeEngine, action: aeeAction, payload: { source: "admin_ui", localOnly: true } }) }).catch((e: unknown) => ({ ok: false, error: String(e) }));
    setAeeResult(r); load();
  }
  async function reconcilePageRun() { const r = await api("/api/admin/qvapay/reconcile-page", { method: "POST", auth: true, body: JSON.stringify({ page: reconcilePage, take: 50 }) }).catch((e: unknown) => ({ ok: false, error: String(e) })); setReconcileResult(r); if (r?.nextPage) setReconcilePage(r.nextPage); await load(); }
  async function reconcileInvoice(invoiceId: string) { const r = await api(`/api/admin/invoices/${invoiceId}/reconcile`, { method: "POST", auth: true }).catch((e: unknown) => ({ ok: false, error: String(e) })); setReconcileResult(r); await load(); }
  async function createPlan() { await api("/api/admin/plans", { method: "POST", auth: true, body: JSON.stringify({ name: planName, priceCents: price, currency: "USD", includedCredits: inc, active: true }) }); load(); }
  async function createWorker() { await api("/api/admin/gpu-bridge/workers", { method: "POST", auth: true, body: JSON.stringify({ provider: workerProvider, label: workerLabel, capabilities: ["training", "checkpoint", "polling"] }) }); load(); }
  async function registerWorker() { if (!workerId) return; const r = await api(`/api/admin/gpu-bridge/workers/${workerId}/register`, { method: "POST", auth: true, body: JSON.stringify({ hardware: {}, capabilities: ["training"] }) }); if (r?.workerTokenOnce) setLastToken(r.workerTokenOnce); load(); }
  async function revokeWorker() { if (!workerId) return; await api(`/api/admin/gpu-bridge/workers/${workerId}/revoke`, { method: "POST", auth: true }); load(); }
  async function createExperiment() {
    const modelConfig = { architecture: "transformer-decoder", init: "random", parameterCountTarget: "small-dev", tokenizer: { strategy: "train_new" }, corpus: { id: corpusId }, training: { objective: "causal_lm", maxSteps: 10, batchSize: 1, gradientAccumulation: 8, gradientCheckpointing: true, optimizer: "adamw", learningRate: 0.0002, scheduler: "cosine", checkpointEverySteps: 5, evaluationEverySteps: 5, precision: "bf16-or-fp16-validated-on-real-gpu" } };
    const r = await api("/api/admin/gpu-bridge/experiments", { method: "POST", auth: true, body: JSON.stringify({ name: expName, modelConfig, notes: "local/dev scaffold; no real training" }) });
    if (r?.id) setExpId(r.id); load();
  }
  async function queueJob() { if (!expId) return; const r = await api("/api/admin/gpu-bridge/jobs", { method: "POST", auth: true, body: JSON.stringify({ experimentId: expId }) }); if (r?.id) setJobId(r.id); load(); }
  async function authorizeJob() { if (!jobId || !workerId) return; await api(`/api/admin/gpu-bridge/jobs/${jobId}/authorize`, { method: "POST", auth: true, body: JSON.stringify({ workerSessionId: workerId, ttlMinutes: 120 }) }); load(); }

  return (
    <section className="panel">
      <h2>Panel administrativo</h2>
      <p className="muted">Acceso restringido backend (rol admin). Gestiona usuarios/planes/suscripciones/créditos/facturas/jobs/costes/auditoría. Inferencia comercial AXYRON ATOMIC 2 y GPU Bridge de entrenamiento permanecen separados.</p>
      <div className="form"><h3>Crear plan</h3><label>Nombre<input value={planName} onChange={e => setPlanName(e.target.value)} /></label><label>Precio centavos<input type="number" min={1} value={price} onChange={e => setPrice(Number(e.target.value))} /></label><label>Créditos incluidos<input type="number" value={inc} onChange={e => setInc(Number(e.target.value))} /></label><button onClick={createPlan}>Crear</button></div>
      <div className="form"><h3>Reconciliación QvaPay</h3>
        <p className="muted">Consulta el detalle oficial de una factura pendiente o recorre el listado paginado merchant. Solo procesa pagos cuando UUID, remote_id y monto coinciden; reutiliza el mismo handler idempotente del webhook.</p>\n        <button onClick={reconcilePageRun}>Reconciliar página QvaPay #{reconcilePage} (máx. 50)</button>
        {(data?.invoices || []).filter((invoice: any) => invoice.status === "pending" && invoice.provider === "qvapay" && (invoice.provider_invoice_id || invoice.providerInvoiceId)).map((invoice: any) => <article key={invoice.id}>
          <strong>{invoice.id}</strong><p>{invoice.provider_invoice_id || invoice.providerInvoiceId} · {(Number(invoice.amount_cents ?? invoice.amountCents) / 100).toFixed(2)} {invoice.currency}</p>
          <button onClick={() => reconcileInvoice(invoice.id)}>Consultar y reconciliar</button>
        </article>)}
        {reconcileResult && <pre>{JSON.stringify(reconcileResult, null, 2)}</pre>}
      </div>
      <div className="form"><h3>AXYRON AUTONOMOUS EVOLUTION ENGINE (AEE) — Atomic Core base</h3>
        <p className="muted"><strong>FASE 1 base local / NO VALIDADA EN SERVICIO REAL.</strong> Coordinación y policy gates inmutables activos; <strong>sin entrenamiento real, sin deploy/publicación real, sin créditos GPU reales, sin cambios productivos</strong>. Motores no-core en estado planificado.</p>
        <p className="muted">Core: {aeeData?.core?.mode || "n/d"} · {aeeData?.core?.status || "n/d"} · {aeeData?.core?.policyProfile || "n/d"} · {aeeData?.statusLabel || "cargando/no disponible"}</p>
        <label>Motor<select value={aeeEngine} onChange={e => setAeeEngine(e.target.value)}>{(aeeData?.engines||[{id:"atomic_core"}]).map((en:any)=><option key={en.id} value={en.id}>{en.id} ({en.status})</option>)}</select></label>
        <label>Acción<input value={aeeAction} onChange={e => setAeeAction(e.target.value)} placeholder="status_snapshot" /></label>
        <button onClick={runAeeAction}>Coordinar acción (local, con gates)</button>
        {aeeResult ? <pre>{JSON.stringify(aeeResult, null, 2)}</pre> : null}
        <label>Memory key<input value={memKey} onChange={e => setMemKey(e.target.value)} /></label>
        <button onClick={putAeeMemory}>Guardar memoria local versionada</button>
        <div><strong>Motores</strong>{(aeeData?.engines||[]).map((en:any)=><div key={en.id} className="muted">{en.name} · {en.status}{en.integratesGpuBridge ? " · integra GPU Bridge (read-only)" : ""} — {en.notes}</div>)}</div>
        <details><summary>GPU Bridge boundary (read-only, sin ejecución)</summary><pre>{JSON.stringify(aeeBoundary, null, 2)}</pre></details>
        <details><summary>Memory local (SQLite dev, versionada)</summary><pre>{JSON.stringify(aeeMemory, null, 2)}</pre></details>
        <div><strong>Fases 3-12 base local (sin efectos reales)</strong>
          <button onClick={()=>phasePost('/api/admin/aee/evaluations',{subjectType:'aee_version',subjectId:'local',suite:'smoke_local',score:80,metrics:{local:true,realBenchmark:false}})}>Registrar evaluación local</button>
          <button onClick={()=>phasePost('/api/admin/aee/research',{sourceType:'manual',title:'Research note',summary:'local governed record',payload:{local:true,crawling:false}})}>Registrar research local</button>
          <button onClick={()=>phasePost('/api/admin/aee/optimizations',{targetType:'runtime',proposal:{kind:'config',local:true},risk:'low'})}>Proponer optimización</button>
          <button onClick={()=>phasePost('/api/admin/aee/training-proposals',{experimentRef:'local-exp',config:{init:'random',real:false}})}>Propuesta training (no ejecuta)</button>
          <button onClick={()=>phasePost('/api/admin/aee/evolution/versions',{lineage:'axyron-atomic',version:`v-local-${Date.now()}`,manifest:{local:true}})}>Registrar versión evolución</button>
          <button onClick={()=>phasePost('/api/admin/aee/evolution/promotions',{versionId:(phaseData.versions?.items?.[0]?.id||'none'),targetEnvironment:'production'})}>Solicitar promoción producción (debe bloquear)</button>
          <button onClick={()=>phasePost('/api/admin/aee/recovery',{sourceType:'gpu_bridge_job',sourceId:'local-check',diagnosis:{local:true},actionPlan:{realInfraAction:false}})}>Registrar recovery local</button>
          {phaseMsg?<pre>{phaseMsg}</pre>:null}
          <details><summary>Phase data (API real admin)</summary><pre>{JSON.stringify({phaseStatus:aeeData?.phaseStatus, ...phaseData}, null, 2)}</pre></details>
        </div>
                <details><summary>Resumen AEE (API real admin)</summary><pre>{JSON.stringify(aeeData, null, 2)}</pre></details>
      </div>
      <div className="form"><h3>AXYRON ATOMIC GPU BRIDGE (control plane portable)</h3>
        <p className="muted"><strong>Simulado/Preparado local</strong>. <strong>Sin conexión real a Google Colab/GPU autorizada validada.</strong> VPS actual es infraestructura temporal; arquitectura preparada para migración cloud. HTTPS saliente desde worker (polling), tokens hasheados/expirables/revocables, autorización explícita por job, sin ejecución arbitraria, sin puertos admin abiertos.</p>
        <label>Worker label<input value={workerLabel} onChange={e => setWorkerLabel(e.target.value)} /></label>
        <label>Proveedor<select value={workerProvider} onChange={e => setWorkerProvider(e.target.value)}><option value="colab">colab</option><option value="kaggle">kaggle</option><option value="runpod_training">runpod_training</option><option value="local">local</option><option value="other">other</option></select></label>
        <button onClick={createWorker}>Crear worker</button>
        <label>Worker ID<input value={workerId} onChange={e => setWorkerId(e.target.value)} placeholder="id worker" /></label>
        <button onClick={registerWorker} disabled={!workerId}>Registrar/preparar + emitir token una vez</button>
        <button onClick={revokeWorker} disabled={!workerId}>Revocar worker</button>
        {lastToken ? <p className="muted"><strong>Token mostrado una vez (no se guarda en repo):</strong> <code>{lastToken}</code></p> : null}
        <label>Experimento<input value={expName} onChange={e => setExpName(e.target.value)} /></label>
        <label>Corpus ID<input value={corpusId} onChange={e => setCorpusId(e.target.value)} /></label>
        <button onClick={createExperiment}>Crear experimento (init=random)</button>
        <label>Experiment ID<input value={expId} onChange={e => setExpId(e.target.value)} placeholder="id experimento" /></label>
        <button onClick={queueJob} disabled={!expId}>Encolar job</button>
        <label>Job ID<input value={jobId} onChange={e => setJobId(e.target.value)} placeholder="id job" /></label>
        <button onClick={authorizeJob} disabled={!jobId || !workerId}>Autorizar job para worker</button>
        <p className="muted">Estados visuales: <strong>SIMULADO</strong> (mock/local), <strong>PREPARADO</strong> (registrado), <strong>CONECTADO</strong> (comunicación observada), <strong>VALIDADO SESIÓN REAL</strong> (solo tras prueba real autorizada; no usado aquí).</p>
        <div><strong>Workers</strong>{(bridge?.workers||[]).map((w:any)=><div key={w.id} className="muted">{w.id} · {w.provider} · {w.label} · {w.status} · {badge(w.readiness)} · GPU {w.hardwareJson ? JSON.parse(w.hardwareJson).gpuName || 'n/d' : 'n/d'}</div>)}</div>
        <pre>{JSON.stringify(bridge, null, 2)}</pre>
      </div>
      <h3>Resumen plataforma</h3><pre>{JSON.stringify(data, null, 2)}</pre>
    </section>
  );
}
