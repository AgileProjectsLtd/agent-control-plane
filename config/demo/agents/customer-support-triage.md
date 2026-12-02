---
kind: AgentCard
schemaVersion: 1
id: customer-support-triage
name: "Customer Support Triage Agent (fictional)"
businessUnitId: customer-service
businessOwnerUserId: sofia.lindqvist
technicalOwnerUserId: chloe.marchetti
risk: low
purpose: "Classify incoming support tickets, set priority and route them to the right queue."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [meridian-8b, tessera-mini]
toolRefs: [ticket-read, ticket-write]
budgetRef: customer-support-triage-budget
evaluationRef: service-evaluation
successMetric: ticket_routed_correctly
benefitMethod: capacity_released
tags: [demo, fictional]
---
# Customer Support Triage Agent (fictional)

## Purpose
Classify incoming support tickets, set priority and route them to the right queue.

## Limitations
4400000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
