# Model catalogue

`models.md` maps stable aliases used by Agent Cards to exact provider model IDs and records the metadata policies
need.

```yaml
models:
  - id: primary-model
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
```

| Field | Notes |
|---|---|
| `provider` | `aws-bedrock` or `synthetic-demo` |
| `modelId` | Exact Bedrock model ID; an enabled model cannot keep the `REPLACE_` placeholder |
| `inferenceProfileArn` | Required (with `crossRegionDestinations`) when `crossRegionInference: true` |
| `originJurisdiction`, `hostingJurisdictions` | Distinct attributes; `unknown` never satisfies a known-value policy |
| `weightAvailability` | `open`, `closed`, `unknown` |
| `pricing` | Integer micro-USD per million tokens; optional cache read/write rates. Unknown price ⇒ cost incomplete and budget-controlled inference blocked |

`demo-model` (provider `synthetic-demo`) returns deterministic text labelled synthetic, costs zero and works only in
demo inference mode. It exists so a fresh installation can be exercised without model access or cost.

V1 inference is non-streaming, text-only (multimodal or tool-use content blocks are rejected) and goes through the
Bedrock Converse API. Clients cannot pass model IDs, provider URLs or tool definitions; they pass an alias.
Prompts and responses are not persisted.
