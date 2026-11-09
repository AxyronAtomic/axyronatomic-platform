import type { HardwareInfo } from "../types.ts";

export function parseNvidiaSmiFixture(text: string): HardwareInfo {
  // Fixture parser for tests/local tooling; real detection runs inside worker notebook/script.
  const gpuName = /GPU Name:\s*(.+)/i.exec(text)?.[1]?.trim();
  const vram = /VRAM MB:\s*(\d+)/i.exec(text)?.[1];
  const cuda = /CUDA Version:\s*([\d.]+)/i.exec(text)?.[1];
  return { gpuName, vramMb: vram ? Number(vram) : undefined, cudaVersion: cuda, availability: "ephemeral" };
}

export function validateHardwareReport(h: HardwareInfo): string[] {
  const issues: string[] = [];
  if (!h.gpuName) issues.push("missing_gpu_name");
  if (!h.cudaVersion) issues.push("missing_cuda_version");
  if (h.vramMb != null && h.vramMb < 1024) issues.push("insufficient_vram");
  return issues;
}
