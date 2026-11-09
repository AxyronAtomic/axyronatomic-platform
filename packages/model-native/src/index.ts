// Phase 11 metadata only. Native model implementation lives in training/native (Python, isolated).
export const modelNativePhase = "phase11-scaffold";
export const modelName = "AXYRON-ATOMIC-2";
export const lineageRules = {
  atomic11Teacher: false,
  atomic11Corpus: false,
  atomic11BaseWeights: false,
  pretrainedBaseWeights: false,
} as const;
