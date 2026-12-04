---
kind: ModelCatalogue
schemaVersion: 1
models:
  - id: demo-model
    displayName: Example model (placeholder, no cost)
    provider: synthetic-demo
    modelId: acp-synthetic-v1
    inferenceRegion: us-east-1
    developer: Placeholder
    originJurisdiction: unknown
    hostingJurisdictions: [US]
    weightAvailability: unknown
    enabled: true
    maxOutputTokens: 1024
    pricing:
      currency: USD
      inputMicroUsdPerMillionTokens: 0
      outputMicroUsdPerMillionTokens: 0
      sourceUrl: null
      effectiveDate: null
  - id: primary-model
    displayName: Primary model (fill in before enabling)
    provider: aws-bedrock
    modelId: REPLACE_WITH_VERIFIED_REGION_MODEL_ID
    inferenceProfileArn: null
    inferenceRegion: us-east-1
    crossRegionInference: false
    originJurisdiction: unknown
    hostingJurisdictions: [US]
    weightAvailability: unknown
    enabled: false
    maxInputTokens: 200000
    maxOutputTokens: 4096
    pricing:
      currency: USD
      inputMicroUsdPerMillionTokens: null
      outputMicroUsdPerMillionTokens: null
      sourceUrl: null
      effectiveDate: null
---
# Models

The list of AI models your organisation uses. Register entries refer to a model by its `id`, and the prices here are
used to label recorded costs. Agent Control Plane never calls a model.

- `demo-model` is a placeholder with no model behind it and a price of zero, so a new installation has something to
  select before the real list is filled in.
- `primary-model` is disabled until you fill in the provider's model ID, where it is developed and hosted, and its
  current price (integer micro-USD per million tokens).

Unknown values are shown as unknown, never guessed.
