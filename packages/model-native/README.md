# `@axyron/model-native`

Platform-side metadata and future integration package for the native model
`AxyronAtomic-v1.0-APEX-AEE`.

The canonical Python runtime, tokenizer, checkpoints, and model-specific lifecycle
are maintained in the separate private repository:

https://github.com/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE

## Current status

This package is metadata/scaffold only. It is not an inference client and does not
load or execute the Python model. The platform's existing inference-job routes
manage GPU jobs; they are not the native model's generation API.

The versioned integration boundary is specified in
[`PLATFORM_INTEGRATION_CONTRACT_V1.md`](https://github.com/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE/blob/main/docs/model-native/PLATFORM_INTEGRATION_CONTRACT_V1.md).

## Ownership

- Native model repository: model architecture, tokenizer, inference runtime,
  training/checkpoint/evaluation code, and model-specific provenance.
- This platform package: TypeScript-side metadata and, in a later verified
  integration step, the typed service client.
- Main platform: user authentication, authorization, credits, billing,
  orchestration, workers, specialized engines, APIs, and observability.

Do not import Python training internals into Node services or duplicate model
weights in the platform repository. Preserve existing exports and platform
provider adapters while the integration is implemented and tested.
