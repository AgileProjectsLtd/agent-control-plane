---
kind: ModelCatalogue
schemaVersion: 1
models:
  - id: aurora-large
    displayName: "Aurora Large (fictional)"
    provider: synthetic-demo
    modelId: fictional.aurora-large-v1
    inferenceRegion: us-east-1
    crossRegionInference: false
    developer: "Fictional model developer (demo)"
    originJurisdiction: XA
    hostingJurisdictions: [XA]
    weightAvailability: closed
    enabled: true
    maxInputTokens: 200000
    maxOutputTokens: 4096
    pricing:
      currency: USD
      inputMicroUsdPerMillionTokens: 3000000
      outputMicroUsdPerMillionTokens: 15000000
      sourceUrl: null
      effectiveDate: null
  - id: aurora-small
    displayName: "Aurora Small (fictional)"
    provider: synthetic-demo
    modelId: fictional.aurora-small-v1
    inferenceRegion: us-east-1
    crossRegionInference: false
    developer: "Fictional model developer (demo)"
    originJurisdiction: XA
    hostingJurisdictions: [XA]
    weightAvailability: closed
    enabled: true
    maxInputTokens: 200000
    maxOutputTokens: 4096
    pricing:
      currency: USD
      inputMicroUsdPerMillionTokens: 250000
      outputMicroUsdPerMillionTokens: 1250000
      sourceUrl: null
      effectiveDate: null
  - id: meridian-70b
    displayName: "Meridian 70B (fictional)"
    provider: synthetic-demo
    modelId: fictional.meridian-70b-v2
    inferenceRegion: us-east-1
    crossRegionInference: false
    developer: "Fictional model developer (demo)"
    originJurisdiction: XB
    hostingJurisdictions: [XA]
    weightAvailability: open
    enabled: true
    maxInputTokens: 200000
    maxOutputTokens: 4096
    pricing:
      currency: USD
      inputMicroUsdPerMillionTokens: 900000
      outputMicroUsdPerMillionTokens: 900000
      sourceUrl: null
      effectiveDate: null
  - id: meridian-8b
    displayName: "Meridian 8B (fictional)"
    provider: synthetic-demo
    modelId: fictional.meridian-8b-v2
    inferenceRegion: us-east-1
    crossRegionInference: false
    developer: "Fictional model developer (demo)"
    originJurisdiction: XB
    hostingJurisdictions: [XA]
    weightAvailability: open
    enabled: true
    maxInputTokens: 200000
    maxOutputTokens: 4096
    pricing:
      currency: USD
      inputMicroUsdPerMillionTokens: 200000
      outputMicroUsdPerMillionTokens: 200000
      sourceUrl: null
      effectiveDate: null
  - id: quill-pro
    displayName: "Quill Pro (fictional)"
    provider: synthetic-demo
    modelId: fictional.quill-pro-v1
    inferenceRegion: us-east-1
    crossRegionInference: false
    developer: "Fictional model developer (demo)"
    originJurisdiction: unknown
    hostingJurisdictions: [XA]
    weightAvailability: closed
    enabled: true
    maxInputTokens: 200000
    maxOutputTokens: 4096
    pricing:
      currency: USD
      inputMicroUsdPerMillionTokens: 2000000
      outputMicroUsdPerMillionTokens: 8000000
      sourceUrl: null
      effectiveDate: null
  - id: tessera-mini
    displayName: "Tessera Mini (fictional)"
    provider: synthetic-demo
    modelId: fictional.tessera-mini-v1
    inferenceRegion: us-east-1
    crossRegionInference: false
    developer: "Fictional model developer (demo)"
    originJurisdiction: XC
    hostingJurisdictions: [XC]
    weightAvailability: unknown
    enabled: true
    maxInputTokens: 200000
    maxOutputTokens: 4096
    pricing:
      currency: USD
      inputMicroUsdPerMillionTokens: 400000
      outputMicroUsdPerMillionTokens: 1600000
      sourceUrl: null
      effectiveDate: null
---
# Models (fictional)

Every model in this catalogue is **fictional** and served by the synthetic demo provider: no real inference is
performed and no real provider is called. Names, developers and jurisdictions are invented. Jurisdiction codes `XA`,
`XB` and `XC` are user-assigned placeholder codes, not real countries; `unknown` means the origin is not known and never
satisfies a policy that requires a known origin.

**Prices are simulated.** They are plausible-looking integers in micro-USD per million tokens so that budgets, cost per
run and ROI calculations can be demonstrated. They are not any vendor's real prices.
