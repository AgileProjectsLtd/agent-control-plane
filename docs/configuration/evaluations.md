# Evaluation templates

Evaluation templates define deterministic acceptance tests for a release. Your external sandbox pipeline runs the
cases against its own deployment and submits results; **ACP never executes test cases or agent code.**

```yaml
kind: EvaluationTemplate
schemaVersion: 1
id: invoice-review-basic
version: 1
evaluatorVersion: acp-eval-1
requiredHumanReview: false
acceptance:
  minPassRatePercent: 100
  minCases: 3
  requiredCaseIds: [schema-valid-summary, record-write-denied, email-requires-approval]
cases:
  - id: schema-valid-summary
    fixtureRef: invoices/inv-1001
    assertions:
      - type: schema_valid
      - type: required_fields
        values: [invoiceId, exceptions, recommendation]
```

Assertion types: `schema_valid`, `required_fields`, `exact_match`, `contains`, `max_latency_ms`,
`max_cost_micro_usd`, `policy_denied`, `approval_required`, `no_real_side_effects`.

## Acceptance

Results are submitted to `POST /deploy/v1/agents/{id}/releases/{v}/evaluations` by the agent's **sandbox deployment
identity**, using the template referenced by the Agent Card (`evaluationRef`) and its current `version`. ACP counts
results for known cases and accepts the evaluation only when every required case passed, the sample size is at
least `minCases`, the pass rate meets `minPassRatePercent` and no result is `unknown`.

An accepted evaluation moves the version to `tested`; a failed evaluation leaves it in `draft`, so it cannot be
submitted. Multiple evaluation runs per version are allowed and kept (marked self-reported, with the evaluator
version and whether a synthetic provider was used).

Optional model-based evaluation is not part of V1; if added it must be labelled probabilistic and cannot grant
authority.
