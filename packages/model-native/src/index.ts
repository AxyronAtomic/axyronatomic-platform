// Phase 11 metadata only. Native model implementation lives in training/native (Python, isolated).
export const modelNativePhase = "phase11-native-model";
export const modelName = "AXYRON ATOMIC — Autonomous Evolution Engine";
export const lineageRules = {
  atomic11Teacher: false,
  atomic11Corpus: false,
  atomic11BaseWeights: false,
  pretrainedBaseWeights: false,
} as const;
