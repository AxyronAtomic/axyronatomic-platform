import {
  AEE_WORKER_ENGINE_IDS,
  AEE_WORKER_TEAMS,
  type AeeWorkerCapability,
  type AeeWorkerContract,
  type AeeWorkerDefinition,
  type AeeWorkerEngineId,
  type AeeWorkerRisk,
  type AeeWorkerTaskEnvelope,
  type AeeWorkerTeam,
} from "@axyron/aee-contracts";
import type { AeeWorkerContractHandler } from "./implementations.ts";
import type { AeeEngineInvoker } from "./engine-adapter.ts";
import { AEE_WORKERS } from "./registry.ts";
import { AEE_WORKER_CONTRACTS, assertAeeWorkerContractCoverage } from "./contracts.ts";

export interface AeeWorkerCapabilityDescriptor {
  workerId: string;
  name: string;
  team: AeeWorkerTeam;
  specialty: string;
  capabilities: readonly AeeWorkerCapability[];
  engines: readonly AeeWorkerEngineId[];
  taskTypes: readonly string[];
  risk: AeeWorkerRisk;
  implemented: boolean;
  integrated: boolean;
  validated: boolean;
}

export interface AeeWorkerDiscoveryFilter {
  capabilities?: readonly AeeWorkerCapability[];
  engine?: AeeWorkerEngineId;
  team?: AeeWorkerTeam;
  taskType?: string;
  maxRisk?: AeeWorkerRisk;
}

export interface AeeWorkerCoverageReport {
  workersImplemented: number;
  workersTotal: number;
  workersIntegrated: number;
  workersValidated: number;
  enginesIntegrated: number;
  enginesTotal: number;
  engines: Record<AeeWorkerEngineId, { operations: number; workers: number }>;
  teamCounts: Record<string, number>;
  missingContracts: string[];
  missingHandlers: string[];
  invalidEngines: string[];
}

const RISK_RANK: Record<AeeWorkerRisk, number> = {
  read_only: 0, proposal: 1, controlled_write: 2,
};

/**
 * Discoverability registry. It exposes capabilities only for workers that have
 * a contract, a real handler and at least one permitted engine operation.
 */
export class AeeWorkerCapabilityRegistry {
  private readonly descriptors = new Map<string, AeeWorkerCapabilityDescriptor>();
  private readonly definitions = new Map<string, AeeWorkerDefinition>();
  private readonly contracts = new Map<string, AeeWorkerContract>();
  private readonly operationsByEngine = new Map<AeeWorkerEngineId, Set<string>>();

  constructor(
    definitions: readonly AeeWorkerDefinition[] = AEE_WORKERS,
    contracts: Readonly<Record<string, AeeWorkerContract>> = AEE_WORKER_CONTRACTS,
    handlers: Readonly<Record<string, AeeWorkerContractHandler>>,
    invoker: AeeEngineInvoker,
  ) {
    for (const operation of invoker.listOperations()) {
      const bucket = this.operationsByEngine.get(operation.engine) ?? new Set<string>();
      bucket.add(operation.operation);
      this.operationsByEngine.set(operation.engine, bucket);
    }
    for (const definition of definitions) {
      const contract = contracts[definition.id];
      const handler = handlers[definition.id];
      if (!contract) continue;
      const operations = contract.engines.reduce(
        (count, engine) => count + (this.operationsByEngine.get(engine)?.size ?? 0), 0,
      );
      const implemented = typeof handler === "function";
      const integrated = implemented && operations > 0;
      const validated = integrated
        && contract.structuredOutput.strict === true
        && contract.taskTypes.length > 0
        && contract.risk === definition.risk;
      this.definitions.set(definition.id, definition);
      this.contracts.set(definition.id, contract);
      this.descriptors.set(definition.id, Object.freeze({
        workerId: definition.id,
        name: definition.name,
        team: definition.team,
        specialty: definition.specialty,
        capabilities: Object.freeze([...definition.capabilities]),
        engines: Object.freeze([...contract.engines]),
        taskTypes: Object.freeze([...contract.taskTypes]),
        risk: definition.risk,
        implemented,
        integrated,
        validated,
      }));
    }
  }

  get(workerId: string): AeeWorkerCapabilityDescriptor | null {
    return this.descriptors.get(workerId) ?? null;
  }

  getDefinition(workerId: string): AeeWorkerDefinition | null {
    return this.definitions.get(workerId) ?? null;
  }

  getContract(workerId: string): AeeWorkerContract | null {
    return this.contracts.get(workerId) ?? null;
  }

  list(): readonly AeeWorkerCapabilityDescriptor[] {
    return [...this.descriptors.values()].sort((a, b) => a.workerId.localeCompare(b.workerId));
  }

  discover(filter: AeeWorkerDiscoveryFilter = {}): readonly AeeWorkerCapabilityDescriptor[] {
    const required = filter.capabilities ?? [];
    return this.list().filter((entry) => {
      if (filter.engine && !entry.engines.includes(filter.engine)) return false;
      if (filter.team && entry.team !== filter.team) return false;
      if (filter.taskType && !entry.taskTypes.includes(filter.taskType)) return false;
      if (filter.maxRisk && RISK_RANK[entry.risk] > RISK_RANK[filter.maxRisk]) return false;
      if (!entry.implemented || !entry.integrated) return false;
      return required.every((capability) => entry.capabilities.includes(capability));
    });
  }

  findForTask(task: Pick<AeeWorkerTaskEnvelope, "requiredCapabilities" | "taskType" | "team">): readonly AeeWorkerCapabilityDescriptor[] {
    return this.discover({
      capabilities: task.requiredCapabilities,
      taskType: task.taskType,
      team: task.team,
    });
  }

  requireTaskCandidate(task: Pick<AeeWorkerTaskEnvelope, "requiredCapabilities" | "taskType" | "team" | "targetWorkerId">): AeeWorkerCapabilityDescriptor {
    const target = this.descriptors.get(task.targetWorkerId);
    if (!target) throw new Error("worker_not_registered");
    if (!target.implemented) throw new Error("worker_not_implemented");
    if (!target.integrated) throw new Error("worker_not_integrated");
    if (target.team !== task.team) throw new Error("worker_team_mismatch");
    if (!target.taskTypes.includes(task.taskType)) throw new Error("worker_task_type_not_supported");
    if (!task.requiredCapabilities.every((capability) => target.capabilities.includes(capability))) {
      throw new Error("worker_capability_mismatch");
    }
    return target;
  }

  capabilityInventory(): Readonly<Record<AeeWorkerCapability, readonly string[]>> {
    const inventory = new Map<AeeWorkerCapability, string[]>();
    for (const entry of this.list()) {
      for (const capability of entry.capabilities) {
        const workers = inventory.get(capability) ?? [];
        workers.push(entry.workerId);
        inventory.set(capability, workers);
      }
    }
    return Object.freeze(Object.fromEntries(
      [...inventory.entries()].sort(([a], [b]) => a.localeCompare(b)),
    )) as unknown as Readonly<Record<AeeWorkerCapability, readonly string[]>>;
  }

  coverage(invoker?: AeeEngineInvoker): AeeWorkerCoverageReport {
    const contractCoverage = assertAeeWorkerContractCoverage();
    const list = this.list();
    const engines = Object.fromEntries(AEE_WORKER_ENGINE_IDS.map((engine) => [
      engine,
      {
        operations: invoker
          ? invoker.listOperations().filter((entry) => entry.engine === engine).length
          : this.operationsByEngine.get(engine)?.size ?? 0,
        workers: list.filter((entry) => entry.engines.includes(engine)).length,
      },
    ])) as AeeWorkerCoverageReport["engines"];
    const missingContracts: string[] = [];
    const missingHandlers: string[] = [];
    const invalidEngines: string[] = [];
    for (const definition of AEE_WORKERS) {
      const descriptor = this.descriptors.get(definition.id);
      if (!descriptor) {
        missingContracts.push(definition.id);
        continue;
      }
      if (!descriptor.implemented) missingHandlers.push(definition.id);
      if (!descriptor.integrated) invalidEngines.push(definition.id);
    }
    const teamCounts = Object.fromEntries(AEE_WORKER_TEAMS.map((team) => [
      team, list.filter((entry) => entry.team === team).length,
    ]));
    return {
      workersImplemented: list.filter((entry) => entry.implemented).length,
      workersTotal: AEE_WORKERS.length,
      workersIntegrated: list.filter((entry) => entry.integrated).length,
      workersValidated: list.filter((entry) => entry.validated).length,
      enginesIntegrated: AEE_WORKER_ENGINE_IDS.filter((engine) => engines[engine].workers > 0).length,
      enginesTotal: AEE_WORKER_ENGINE_IDS.length,
      engines,
      teamCounts,
      missingContracts: [...new Set([...missingContracts, ...contractCoverage.invalidContracts])],
      missingHandlers,
      invalidEngines,
    };
  }
}
