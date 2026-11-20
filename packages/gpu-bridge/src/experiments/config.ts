import type { NativeModelConfig } from "../types.ts";
const FORBIDDEN = ["qwen", "deepseek", "atomic 1.1", "atomic-1.1"];
export function validateNativeModelConfig(cfg: NativeModelConfig): string[] {
  const issues: string[] = [];
  if (cfg.init !== "random") issues.push("init_must_be_random");
  if (!cfg.architecture?.trim()) issues.push("architecture_required");
  if (!cfg.tokenizer?.strategy) issues.push("tokenizer_required");
  if (!cfg.corpus?.id?.trim()) issues.push("corpus_required");
  if (!cfg.training?.objective?.trim()) issues.push("training_objective_required");
  const hay = JSON.stringify(cfg).toLowerCase();
  for (const f of FORBIDDEN) if (hay.includes(f) && (cfg.init as any) !== "random") issues.push(`forbidden_init:${f}`);
  for (const f of cfg.forbiddenBaseWeights || []) if (FORBIDDEN.some(x => f.toLowerCase().includes(x))) issues.push(`forbidden_base_weights:${f}`);
  return issues;
}
