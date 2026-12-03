---
kind: AgentCard
schemaVersion: 1
id: customer-support-triage
name: "Customer Support Triage Agent"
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
# Customer Support Triage Agent

## Purpose
Classify incoming support tickets, set priority and route them to the right queue.

## Limitations
Sets priority and queue only. It never replies to customers or closes tickets.

## Notes
Runs in the owning team's own workload. Agent Control Plane governs its model and tool access and does not run its
code.
