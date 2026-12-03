---
kind: ModelCatalogue
schemaVersion: 1
models:
  - id: demo-model
    displayName: Synthetic demo model (no inference, no cost)
    provider: synthetic-demo
    modelId: acp-synthetic-v1
    inferenceRegion: us-east-1
    developer: Agent Control Plane demo fixture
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
    displayName: Primary Bedrock model (configure before enabling)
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

The model catalogue maps stable aliases (`id`) used by Agent Cards to exact provider model IDs. ACP never
calls a model: it issues permits only for approved models, and each agent's workload role may invoke only
the approved models' exact ARNs.

- `demo-model` is a **synthetic** provider with no model behind it. Its permits are marked synthetic and cost zero;
  agents produce placeholder output themselves and their usage is labelled synthetic. It exists so a fresh installation
  can be exercised without accepting model terms or paying for inference. It is only usable while `deployment.md` has
  `inferenceMode: demo`, and never for production stage agents.
- `primary-model` must be populated with a model ID verified for your region, its developer and hosting
  jurisdictions, and current pricing (integer micro-USD per million tokens) before it is enabled. Then run
  the model preflight from **Models & Tools**.

Unknown metadata never satisfies a policy that requires a known value. There is no automatic fallback between
models and no cross-region inference unless explicitly configured with disclosed destinations.
