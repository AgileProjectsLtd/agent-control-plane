---
kind: AgentCard
schemaVersion: 1
id: it-service-desk
name: "IT Service Desk Agent"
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
# IT Service Desk Agent

## Purpose
Resolve routine IT requests from the knowledge base and update the service ticket.

## Limitations
Handles routine requests from the knowledge base. It never changes access rights or resets credentials.

## Notes
Runs in the owning team's own workload. Agent Control Plane governs its model and tool access and does not run its
code.
