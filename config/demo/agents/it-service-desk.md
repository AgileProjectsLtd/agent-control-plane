---
kind: AgentCard
schemaVersion: 1
id: it-service-desk
name: "IT Service Desk Agent (fictional)"
businessUnitId: technology
businessOwnerUserId: chloe.marchetti
technicalOwnerUserId: ravi.kapoor
risk: medium
purpose: "Resolve routine IT requests from the knowledge base and update the service ticket."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [meridian-70b]
toolRefs: [kb-read, ticket-write]
budgetRef: it-service-desk-budget
evaluationRef: service-evaluation
successMetric: request_resolved_without_escalation
benefitMethod: capacity_released
tags: [demo, fictional]
---
# IT Service Desk Agent (fictional)

## Purpose
Resolve routine IT requests from the knowledge base and update the service ticket.

## Limitations
37500000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
