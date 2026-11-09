import type { BridgeProvider, HardwareInfo } from "../types.ts";
export interface WorkerProviderAdapter { provider: BridgeProvider; normalizeHardware(input: unknown): HardwareInfo; portabilityNotes(): string[]; }
export class GenericProviderAdapter implements WorkerProviderAdapter {
  constructor(public readonly provider: BridgeProvider) {}
  normalizeHardware(input: any): HardwareInfo { return { gpuName: input?.gpuName ?? input?.gpu_name, gpuCount: input?.gpuCount ?? input?.gpu_count, vramMb: input?.vramMb ?? input?.vram_mb, cudaVersion: input?.cudaVersion ?? input?.cuda_version, driverVersion: input?.driverVersion, torchVersion: input?.torchVersion ?? input?.torch, pythonVersion: input?.pythonVersion ?? input?.python, platform: input?.platform, availability: input?.availability ?? "ephemeral" }; }
  portabilityNotes() { return ["No fixed IP", "HTTPS outbound polling", "Ephemeral sessions possible", "Hardware may vary per session"]; }
}
export const colabAdapter = new GenericProviderAdapter("colab");
export const kaggleAdapter = new GenericProviderAdapter("kaggle");
export const runpodTrainingAdapter = new GenericProviderAdapter("runpod_training");
