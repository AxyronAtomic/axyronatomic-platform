// Platform-side identity and lineage metadata only. Native implementation is maintained in the private AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE repository.
export const modelNativePhase = "phase11-native-model";
export const modelName = "AxyronAtomic-v1.0-APEX-AEE";
export const lineageRules = {
  atomic11Teacher: false,
  atomic11Corpus: false,
  atomic11BaseWeights: false,
  pretrainedBaseWeights: false,
} as const;
